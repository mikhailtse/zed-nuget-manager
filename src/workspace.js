// Finds .NET solutions/projects under a folder and builds the "who uses which package" model.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readProjectFile, findCentralProps, readCentralVersions } from './msbuild.js';
import { minOfRange } from './nugetVersion.js';

const PROJECT_EXT = new Set(['.csproj', '.fsproj', '.vbproj']);
const SOLUTION_EXT = new Set(['.sln', '.slnx']);
const SKIP_DIRS = new Set(['node_modules', 'bin', 'obj', '.git', '.vs', '.idea', 'packages', 'artifacts', 'TestResults', '.worktrees', 'worktrees']);

function walk(root, maxDepth, onFile) {
  const stack = [[root, 0]];
  while (stack.length) {
    const [dir, depth] = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.') && !e.name.endsWith('.worktrees')) {
          stack.push([path.join(dir, e.name), depth + 1]);
        }
      } else if (e.isFile()) {
        onFile(path.join(dir, e.name), depth);
      }
    }
  }
}

/** Looks for solutions and projects in root (and, if nothing is found, a few levels above it). */
export function detectWorkspace(root) {
  const solutions = [];
  const projects = [];
  walk(root, 5, (file, depth) => {
    const ext = path.extname(file).toLowerCase();
    if (SOLUTION_EXT.has(ext)) solutions.push({ path: file, depth });
    else if (PROJECT_EXT.has(ext)) projects.push(file);
  });

  if (!solutions.length && !projects.length) {
    // The folder may be a sub-folder of a solution (e.g. a single project opened in Zed).
    let dir = path.dirname(root);
    for (let i = 0; i < 3 && dir !== path.dirname(dir); i++, dir = path.dirname(dir)) {
      const found = safeList(dir).filter((f) => SOLUTION_EXT.has(path.extname(f).toLowerCase()));
      if (found.length) {
        found.forEach((f) => solutions.push({ path: path.join(dir, f), depth: -1 }));
        break;
      }
    }
  }

  solutions.sort((a, b) => a.depth - b.depth || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return {
    root,
    solutions: solutions.map((s) => ({ path: s.path, name: path.basename(s.path) })),
    looseProjects: projects.sort(),
  };
}

function safeList(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

/** Project paths listed in a .sln or .slnx file. */
export function readSolutionProjects(solutionPath) {
  const dir = path.dirname(solutionPath);
  const text = fs.readFileSync(solutionPath, 'utf8');
  const result = [];
  if (solutionPath.toLowerCase().endsWith('.slnx')) {
    for (const m of text.matchAll(/<Project\b[^>]*\bPath\s*=\s*"([^"]+)"/gi)) result.push(m[1]);
  } else {
    for (const m of text.matchAll(/^Project\("\{[^}]+\}"\)\s*=\s*"[^"]*",\s*"([^"]+)"/gim)) result.push(m[1]);
  }
  return result
    .map((p) => path.resolve(dir, p.replace(/\\/g, '/')))
    .filter((p) => PROJECT_EXT.has(path.extname(p).toLowerCase()) && fs.existsSync(p));
}

function globalPackagesFolder(assets) {
  if (process.env.NUGET_PACKAGES) return process.env.NUGET_PACKAGES;
  const folders = assets && assets.packageFolders ? Object.keys(assets.packageFolders) : [];
  return folders[0] || path.join(os.homedir(), '.nuget', 'packages');
}

function projectNameOf(file) {
  return path.basename(file, path.extname(file));
}

/** Matches a target framework alias to its key in assets.targets (ignores RID-specific targets). */
function targetKeyFor(assets, alias, fwInfo) {
  const keys = Object.keys(assets.targets || {}).filter((k) => !k.includes('/'));
  if (keys.includes(alias)) return alias;
  const fw = fwInfo && fwInfo.framework;
  if (fw && keys.includes(fw)) return fw;
  return keys.find((k) => k.toLowerCase() === alias.toLowerCase()) || keys[0];
}

/**
 * Reads obj/project.assets.json and returns, per framework, the direct packages, the resolved
 * versions and the dependency graph, so implicit packages can be explained.
 */
function readAssets(projectPath) {
  const assetsPath = path.join(path.dirname(projectPath), 'obj', 'project.assets.json');
  if (!fs.existsSync(assetsPath)) return null;
  let assets;
  try {
    assets = JSON.parse(fs.readFileSync(assetsPath, 'utf8'));
  } catch {
    return null;
  }
  const libs = assets.libraries || {};
  // library "Name/1.0.0" (type project) -> absolute project path
  const projectLibByPath = new Map();
  for (const [key, lib] of Object.entries(libs)) {
    if (lib.type === 'project' && lib.path) {
      projectLibByPath.set(path.resolve(path.dirname(projectPath), lib.path).toLowerCase(), key.split('/')[0]);
    }
  }

  const frameworks = [];
  const pfw = (assets.project && assets.project.frameworks) || {};
  const rfw = (assets.project && assets.project.restore && assets.project.restore.frameworks) || {};
  for (const alias of Object.keys(pfw)) {
    const key = targetKeyFor(assets, alias, pfw[alias]);
    const target = (assets.targets || {})[key] || {};
    const nodes = new Map(); // lower-case name -> { name, version, type, deps: [names] }
    for (const [k, v] of Object.entries(target)) {
      const slash = k.lastIndexOf('/');
      const name = k.slice(0, slash);
      nodes.set(name.toLowerCase(), {
        name,
        version: k.slice(slash + 1),
        type: v.type,
        deps: Object.keys(v.dependencies || {}),
      });
    }
    const directPackages = [];
    for (const [name, dep] of Object.entries(pfw[alias].dependencies || {})) {
      if (dep.target && dep.target !== 'Package') continue;
      if (dep.autoReferenced) continue;
      const node = nodes.get(name.toLowerCase());
      directPackages.push({ name: node ? node.name : name, requested: dep.version, resolved: node ? node.version : null });
    }
    const projectRefs = [];
    for (const refPath of Object.keys((rfw[alias] && rfw[alias].projectReferences) || {})) {
      const n = projectLibByPath.get(path.resolve(refPath).toLowerCase());
      projectRefs.push(n || projectNameOf(refPath));
    }
    frameworks.push({ alias, nodes, directPackages, projectRefs });
  }
  return {
    frameworks,
    cpm: !!(assets.project && assets.project.restore && assets.project.restore.centralPackageVersionsManagementEnabled),
    globalPackagesFolder: globalPackagesFolder(assets),
    mtime: fs.statSync(assetsPath).mtimeMs,
  };
}

const MAX_CHAINS = 6;

/**
 * BFS from the project's direct packages and project references. Returns, for every reachable
 * package, up to MAX_CHAINS shortest dependency chains.
 */
function computeChains(projectName, fw) {
  const directSet = new Set(fw.directPackages.map((d) => d.name.toLowerCase()));
  const parents = new Map(); // lower name -> [parent lower names] ('' = the project itself)
  const depth = new Map();
  const queue = [];
  const seed = (lower) => {
    if (!fw.nodes.has(lower) || depth.has(lower)) return;
    depth.set(lower, 1);
    parents.set(lower, ['']);
    queue.push(lower);
  };
  fw.directPackages.forEach((d) => seed(d.name.toLowerCase()));
  fw.projectRefs.forEach((p) => seed(p.toLowerCase()));
  while (queue.length) {
    const cur = queue.shift();
    const node = fw.nodes.get(cur);
    for (const dep of node.deps) {
      const lower = dep.toLowerCase();
      if (!fw.nodes.has(lower)) continue;
      const d = depth.get(cur) + 1;
      if (!depth.has(lower)) {
        depth.set(lower, d);
        parents.set(lower, [cur]);
        queue.push(lower);
      } else if (depth.get(lower) === d) {
        parents.get(lower).push(cur);
      }
    }
  }
  const label = (lower) => {
    const n = fw.nodes.get(lower);
    return n.type === 'project' ? { name: n.name, kind: 'project' } : { name: n.name, version: n.version, kind: 'package' };
  };
  const chainsFor = (lower) => {
    const out = [];
    const rec = (cur, suffix) => {
      if (out.length >= MAX_CHAINS) return;
      for (const p of parents.get(cur) || []) {
        if (out.length >= MAX_CHAINS) return;
        if (p === '') out.push([{ name: projectName, kind: 'root' }, ...suffix]);
        else rec(p, [label(p), ...suffix]);
      }
    };
    rec(lower, [label(lower)]);
    return out;
  };
  const result = new Map();
  for (const [lower, node] of fw.nodes) {
    if (node.type !== 'package' || directSet.has(lower) || !depth.has(lower)) continue;
    result.set(lower, { name: node.name, version: node.version, chains: chainsFor(lower) });
  }
  return result;
}

/** Builds the full solution model: projects and every package they use directly or implicitly. */
export function loadSolutionModel(projectPaths) {
  const projects = [];
  const packages = new Map(); // lower id -> { id, direct: [], implicit: [] }
  const getPkg = (id) => {
    const lower = id.toLowerCase();
    if (!packages.has(lower)) packages.set(lower, { id, direct: [], implicit: [] });
    return packages.get(lower);
  };
  let globalPackages = path.join(os.homedir(), '.nuget', 'packages');
  const centralCache = new Map();

  for (const projectPath of projectPaths) {
    const name = projectNameOf(projectPath);
    const file = readProjectFile(projectPath);
    const centralProps = findCentralProps(projectPath);
    let central = null;
    if (centralProps) {
      if (!centralCache.has(centralProps)) centralCache.set(centralProps, readCentralVersions(centralProps));
      central = centralCache.get(centralProps);
    }
    const assets = readAssets(projectPath);
    if (assets) globalPackages = assets.globalPackagesFolder;
    const cpm = assets ? assets.cpm : !!(central && central.enabled);
    const tfms = assets ? assets.frameworks.map((f) => f.alias) : file.targetFrameworks;
    projects.push({
      name,
      path: projectPath,
      tfms,
      restored: !!assets,
      cpm,
      centralProps: cpm ? centralProps : null,
    });

    // Direct references.
    const directSeen = new Map(); // lower -> entry
    const addDirect = (pkgName, version, requested, tfm) => {
      const lower = pkgName.toLowerCase();
      let entry = directSeen.get(lower);
      if (!entry) {
        const decl = file.references.find((r) => r.id.toLowerCase() === lower);
        const centralVersion = central && central.versions.get(lower);
        entry = {
          project: name,
          projectPath,
          versions: [],
          requested: requested || null,
          tfms: [],
          declaredInProject: !!decl,
          versionOverride: decl ? decl.versionOverride : null,
          centralVersion: cpm && centralVersion ? centralVersion.version : null,
        };
        directSeen.set(lower, entry);
        getPkg(pkgName).direct.push(entry);
      }
      if (version && !entry.versions.includes(version)) entry.versions.push(version);
      if (tfm && !entry.tfms.includes(tfm)) entry.tfms.push(tfm);
    };

    if (assets) {
      for (const fw of assets.frameworks) {
        for (const d of fw.directPackages) addDirect(d.name, d.resolved || minOfRange(d.requested), d.requested, fw.alias);
      }
    } else {
      for (const r of file.references) {
        let v = r.versionOverride || r.version;
        if (!v && central) v = central.versions.get(r.id.toLowerCase())?.version;
        addDirect(r.id, v ? minOfRange(v) : null, v, null);
      }
    }

    // Implicit references.
    if (assets) {
      const implicitSeen = new Map();
      for (const fw of assets.frameworks) {
        for (const [lower, info] of computeChains(name, fw)) {
          if (directSeen.has(lower)) continue;
          let entry = implicitSeen.get(lower);
          if (!entry) {
            entry = { project: name, projectPath, versions: [], chains: [], tfms: [] };
            implicitSeen.set(lower, entry);
            getPkg(info.name).implicit.push(entry);
          }
          if (!entry.versions.includes(info.version)) entry.versions.push(info.version);
          if (!entry.tfms.includes(fw.alias)) entry.tfms.push(fw.alias);
          for (const c of info.chains) {
            const key = c.map((x) => x.name + (x.version || '')).join('>');
            if (entry.chains.length < MAX_CHAINS && !entry.chains.some((e) => e.key === key)) {
              entry.chains.push({ key, tfm: fw.alias, steps: c });
            }
          }
        }
      }
    }
  }

  return {
    projects,
    packages: [...packages.values()],
    globalPackagesFolder: globalPackages,
  };
}
