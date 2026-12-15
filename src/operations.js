// Install / update / remove packages in projects, aware of Central Package Management.

import fs from 'node:fs';
import path from 'node:path';
import { log } from './log.js';
import {
  addReference,
  buildPropsChain,
  hasReference,
  readCentralVersions,
  removeReference,
  removeReferenceAttr,
  setCentralVersion,
  setReferenceVersion,
} from './msbuild.js';
import { versionsEqual } from './nugetVersion.js';

class FileSet {
  constructor() {
    this.files = new Map();
  }
  get(file) {
    if (!this.files.has(file)) {
      const text = fs.readFileSync(file, 'utf8');
      this.files.set(file, { original: text, text });
    }
    return this.files.get(file).text;
  }
  set(file, text) {
    this.get(file);
    this.files.get(file).text = text;
  }
  commit() {
    const changed = [];
    for (const [file, { original, text }] of this.files) {
      if (text !== original) {
        fs.writeFileSync(file, text);
        changed.push(file);
      }
    }
    return changed;
  }
}

function rel(root, file) {
  return path.relative(root, file) || file;
}

/**
 * ops: [{ kind: 'install' | 'remove', id, version?, projects: [projectPath] }]
 * model: result of loadSolutionModel (current state, used to decide CPM strategy).
 */
export function applyOperations(root, model, ops) {
  const files = new FileSet();
  const notes = [];
  const byPath = new Map(model.projects.map((p) => [p.path, p]));
  const pkgInfo = (id) => model.packages.find((p) => p.id.toLowerCase() === id.toLowerCase());

  for (const op of ops) {
    const projects = op.projects.map((p) => byPath.get(p)).filter(Boolean);
    if (!projects.length) throw new Error(`No known project in operation for ${op.id}`);
    if (op.kind === 'install') install(op, projects);
    else if (op.kind === 'remove') remove(op, projects);
    else throw new Error(`Unknown operation ${op.kind}`);
  }

  function declaringFile(project, id) {
    if (hasReference(files.get(project.path), id)) return project.path;
    for (const f of buildPropsChain(project.path)) if (hasReference(files.get(f), id)) return f;
    return null;
  }

  function install({ id, version }, projects) {
    if (!version) throw new Error(`No version given for ${id}`);
    const cpmGroups = new Map();
    for (const project of projects) {
      if (project.cpm && project.centralProps) {
        if (!cpmGroups.has(project.centralProps)) cpmGroups.set(project.centralProps, []);
        cpmGroups.get(project.centralProps).push(project);
        continue;
      }
      const decl = declaringFile(project, id);
      if (decl) {
        files.set(decl, setReferenceVersion(files.get(decl), id, version));
        if (decl !== project.path) notes.push(`${id} is declared in ${rel(root, decl)}; updating it there affects every project that imports it.`);
      } else {
        files.set(project.path, addReference(files.get(project.path), id, { Version: version }));
      }
    }

    for (const [props, group] of cpmGroups) {
      const central = readCentralVersions(props).versions.get(id.toLowerCase());
      // Other projects (under the same Directory.Packages.props) that reference the package directly.
      const info = pkgInfo(id);
      const targets = new Set(group.map((p) => p.path));
      const others = (info ? info.direct : []).filter((d) => !targets.has(d.projectPath) && byPath.get(d.projectPath)?.centralProps === props);
      const othersWithoutOverride = others.filter((d) => !d.versionOverride);

      if (!central || othersWithoutOverride.length === 0) {
        // Nobody else depends on the central version: move it.
        files.set(props, setCentralVersion(files.get(props), id, version));
        for (const p of group) ensureCpmReference(p, id, null);
        if (central && !versionsEqual(central.version, version)) notes.push(`Central version of ${id} set to ${version} in ${rel(root, props)}.`);
      } else if (versionsEqual(central.version, version)) {
        for (const p of group) ensureCpmReference(p, id, null);
      } else {
        for (const p of group) ensureCpmReference(p, id, version);
        notes.push(
          `${id} ${central.version} is the central version used by ${others.map((o) => o.project).join(', ')}; ` +
            `set VersionOverride="${version}" in ${group.map((p) => p.name).join(', ')}. Use "Update all" to move the central version instead.`,
        );
      }
    }
  }

  function ensureCpmReference(project, id, override) {
    const decl = declaringFile(project, id);
    if (!decl) {
      files.set(project.path, addReference(files.get(project.path), id, override ? { VersionOverride: override } : {}));
      return;
    }
    if (override) files.set(decl, setReferenceVersion(files.get(decl), id, override, 'VersionOverride'));
    else files.set(decl, removeReferenceAttr(files.get(decl), id, 'VersionOverride'));
  }

  function remove({ id }, projects) {
    for (const project of projects) {
      const text = files.get(project.path);
      if (hasReference(text, id)) {
        files.set(project.path, removeReference(text, id).text);
        continue;
      }
      const decl = declaringFile(project, id);
      if (decl) throw new Error(`${id} is not declared in ${project.name} but in ${rel(root, decl)}; remove it there (it affects every project importing that file).`);
      throw new Error(`${id} is not referenced by ${project.name}.`);
    }
  }

  const changed = files.commit();
  for (const f of changed) log('ok', `Edited ${rel(root, f)}`);
  for (const n of notes) log('info', n);
  return { changed: changed.map((f) => rel(root, f)), notes };
}
