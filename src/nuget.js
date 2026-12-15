// Talks to NuGet feeds. Search goes through `dotnet package search` so NuGet's own config,
// credentials and credential providers apply. Version lists and nuspecs use the feed's flat
// container over HTTP (fast, parallel) and fall back to the CLI when the feed refuses.

import fs from 'node:fs';
import path from 'node:path';
import { runDotnet } from './proc.js';
import { compareVersions, isPrerelease, normalizeVersion, sortVersionsDesc } from './nugetVersion.js';

// ---------- feeds ----------

export async function listFeeds(cwd) {
  const { code, stdout, stderr } = await runDotnet(['nuget', 'list', 'source', '--format', 'detailed'], { cwd });
  if (code !== 0) throw new Error(`dotnet nuget list source failed: ${stderr || stdout}`);
  const feeds = [];
  const lines = stdout.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*\d+\.\s+(.+?)\s+\[(Enabled|Disabled)\]\s*$/.exec(lines[i]);
    if (m) {
      const url = (lines[i + 1] || '').trim();
      feeds.push({ name: m[1], url, enabled: m[2] === 'Enabled', local: !/^https?:\/\//i.test(url) });
    }
  }
  return feeds;
}

// ---------- search ----------

export async function search(cwd, feeds, term, { prerelease, take = 40 } = {}) {
  if (!feeds.length) return { packages: [], problems: ['No feed selected.'] };
  const args = ['package', 'search'];
  if (term) args.push(term);
  for (const url of new Set(feeds.map((f) => f.url))) args.push('--source', url);
  args.push('--format', 'json', '--verbosity', 'detailed', '--take', String(take));
  if (prerelease) args.push('--prerelease');
  const { stdout, stderr, code } = await runDotnet(args, { cwd, timeoutMs: 60000 });
  const json = parseJsonLoose(stdout);
  if (!json) throw new Error(`dotnet package search failed (${code}): ${(stderr || stdout).slice(0, 2000)}`);
  const byId = new Map();
  const problems = (json.problems || []).map((p) => (typeof p === 'string' ? p : p.text || JSON.stringify(p)));
  for (const src of json.searchResult || []) {
    const matching = feeds.filter((f) => f.url === src.sourceName || f.name === src.sourceName);
    const feedName = matching.length ? matching.map((f) => f.name).join(', ') : src.sourceName;
    if (src.problems) problems.push(...src.problems.map((p) => `${feedName}: ${p.text || p}`));
    for (const p of src.packages || []) {
      const lower = p.id.toLowerCase();
      const existing = byId.get(lower);
      if (!existing) {
        byId.set(lower, {
          id: p.id,
          latestVersion: p.latestVersion,
          description: p.description || '',
          owners: p.owners || '',
          totalDownloads: p.totalDownloads || 0,
          projectUrl: p.projectUrl || '',
          feeds: [feedName],
        });
      } else {
        if (!existing.feeds.includes(feedName)) existing.feeds.push(feedName);
        if (compareVersions(p.latestVersion, existing.latestVersion) > 0) existing.latestVersion = p.latestVersion;
        if (!existing.description && p.description) existing.description = p.description;
      }
    }
  }
  return { packages: [...byId.values()], problems };
}

function parseJsonLoose(text) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

// ---------- HTTP flat container ----------

const serviceIndexCache = new Map();

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) {
    const err = new Error(`${res.status} ${res.statusText} for ${url}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

function serviceIndex(feed) {
  if (serviceIndexCache.has(feed.url)) return serviceIndexCache.get(feed.url);
  const p = fetchJson(feed.url);
  serviceIndexCache.set(feed.url, p);
  p.catch(() => serviceIndexCache.delete(feed.url));
  return p;
}

async function resourceUrl(feed, typePrefix) {
  const index = await serviceIndex(feed);
  const res = (index.resources || []).find((r) => String(r['@type']).startsWith(typePrefix));
  if (!res) throw new Error(`${feed.name} has no ${typePrefix} resource`);
  return res['@id'].replace(/\/?$/, '/');
}

const flatContainerBase = (feed) => resourceUrl(feed, 'PackageBaseAddress');

/** Metadata from the registration resource, for feeds (e.g. GitLab) that don't serve .nuspec files. */
async function registrationMetadata(feed, id, version) {
  const base = await resourceUrl(feed, 'RegistrationsBaseUrl');
  const index = await fetchJson(`${base}${id.toLowerCase()}/index.json`);
  const want = normalizeVersion(version);
  for (const page of index.items || []) {
    if (page.lower && page.upper && (compareVersions(version, page.lower) < 0 || compareVersions(version, page.upper) > 0)) continue;
    const items = page.items || (await fetchJson(page['@id'])).items || [];
    const leaf = items.find((it) => it.catalogEntry && normalizeVersion(it.catalogEntry.version) === want);
    if (!leaf) continue;
    const e = leaf.catalogEntry;
    return {
      id: e.id || id,
      version: e.version,
      description: e.description || e.summary || '',
      authors: Array.isArray(e.authors) ? e.authors.join(', ') : e.authors || '',
      projectUrl: e.projectUrl || '',
      license: e.licenseExpression || e.licenseUrl || '',
      tags: Array.isArray(e.tags) ? e.tags.join(' ') : e.tags || '',
      groups: (e.dependencyGroups || []).map((g) => ({
        tfm: g.targetFramework || '',
        dependencies: (g.dependencies || []).map((d) => ({ id: d.id, range: d.range || '' })),
      })),
    };
  }
  return null;
}

function localVersions(feed, id) {
  const lower = id.toLowerCase();
  const dir = feed.url;
  const out = new Set();
  // Hierarchical layout: <root>/<id>/<version>/
  for (const name of [lower, id]) {
    const d = path.join(dir, name);
    if (fs.existsSync(d) && fs.statSync(d).isDirectory()) {
      for (const v of fs.readdirSync(d)) if (fs.statSync(path.join(d, v)).isDirectory()) out.add(v);
    }
  }
  // Flat layout: <root>/<id>.<version>.nupkg
  try {
    for (const f of fs.readdirSync(dir)) {
      const fl = f.toLowerCase();
      if (fl.startsWith(lower + '.') && fl.endsWith('.nupkg')) {
        const v = f.slice(lower.length + 1, -'.nupkg'.length);
        if (/^\d/.test(v)) out.add(v);
      }
    }
  } catch {
    /* not a folder */
  }
  return [...out];
}

async function feedVersions(cwd, feed, id) {
  if (feed.local) return localVersions(feed, id);
  try {
    const base = await flatContainerBase(feed);
    const json = await fetchJson(`${base}${id.toLowerCase()}/index.json`);
    return json.versions || [];
  } catch (e) {
    if (e.status === 404) return [];
    // Authenticated feeds etc.: let the dotnet CLI deal with it.
    const { stdout } = await runDotnet(
      ['package', 'search', id, '--exact-match', '--source', feed.url, '--format', 'json', '--prerelease'],
      { cwd, timeoutMs: 60000 },
    );
    const json = parseJsonLoose(stdout);
    if (!json) throw e;
    return (json.searchResult || []).flatMap((s) => (s.packages || []).map((p) => p.version)).filter(Boolean);
  }
}

const versionsCache = new Map();

/** All versions of a package across feeds, newest first: [{ version, feeds: [...] }] */
export async function getVersions(cwd, feeds, id, { prerelease, refresh } = {}) {
  const merged = new Map();
  const problems = [];
  await Promise.all(
    feeds.map(async (feed) => {
      const key = `${feed.url}|${id.toLowerCase()}`;
      let p = !refresh && versionsCache.get(key);
      if (!p) {
        p = feedVersions(cwd, feed, id);
        versionsCache.set(key, p);
        p.catch(() => versionsCache.delete(key));
      }
      try {
        for (const v of await p) {
          const n = normalizeVersion(v);
          if (!merged.has(n)) merged.set(n, { version: v, feeds: [] });
          merged.get(n).feeds.push(feed.name);
        }
      } catch (e) {
        problems.push(`${feed.name}: ${e.message}`);
      }
    }),
  );
  let list = [...merged.values()];
  if (!prerelease) list = list.filter((v) => !isPrerelease(v.version));
  list.sort((a, b) => compareVersions(b.version, a.version));
  return { versions: list, problems };
}

export async function getLatest(cwd, feeds, ids, { prerelease } = {}) {
  const out = {};
  const queue = [...ids];
  const worker = async () => {
    while (queue.length) {
      const id = queue.shift();
      try {
        const { versions } = await getVersions(cwd, feeds, id, { prerelease });
        out[id] = versions.length ? versions[0].version : null;
      } catch {
        out[id] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return out;
}

// ---------- nuspec / metadata ----------

const nuspecCache = new Map();

async function readNuspec(feeds, globalPackagesFolder, id, version) {
  const lower = id.toLowerCase();
  const vLower = normalizeVersionForPath(version);
  const candidates = [path.join(globalPackagesFolder, lower, vLower, `${lower}.nuspec`), path.join(globalPackagesFolder, lower, version.toLowerCase(), `${lower}.nuspec`)];
  for (const c of candidates) if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8');
  for (const feed of feeds) {
    if (feed.local) {
      for (const dir of [path.join(feed.url, lower, vLower), path.join(feed.url, id, version)]) {
        const f = path.join(dir, `${lower}.nuspec`);
        if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
      }
      continue;
    }
    try {
      const base = await flatContainerBase(feed);
      const res = await fetch(`${base}${lower}/${vLower}/${lower}.nuspec`, { signal: AbortSignal.timeout(20000) });
      if (res.ok) return await res.text();
    } catch {
      /* try next feed */
    }
  }
  return null;
}

function normalizeVersionForPath(version) {
  // Flat container and the global packages folder use the normalized, lower-cased version.
  return normalizeVersion(version.split('+')[0]);
}

function tagText(xml, tag) {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(xml);
  return m ? decodeXml(m[1].trim()) : '';
}

function decodeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export function parseNuspec(xml) {
  const groups = [];
  const deps = /<dependencies\s*>([\s\S]*?)<\/dependencies>/i.exec(xml);
  if (deps) {
    const body = deps[1];
    const groupRe = /<group\b([^>]*?)(?:\/>|>([\s\S]*?)<\/group>)/gi;
    let m;
    let sawGroup = false;
    while ((m = groupRe.exec(body))) {
      sawGroup = true;
      const tfm = /targetFramework\s*=\s*"([^"]*)"/i.exec(m[1]);
      groups.push({ tfm: tfm ? tfm[1] : '', dependencies: parseDeps(m[2] || '') });
    }
    if (!sawGroup) groups.push({ tfm: '', dependencies: parseDeps(body) });
  }
  const license = /<license\b[^>]*>([^<]*)<\/license>/i.exec(xml);
  return {
    id: tagText(xml, 'id'),
    version: tagText(xml, 'version'),
    description: tagText(xml, 'description'),
    authors: tagText(xml, 'authors'),
    projectUrl: tagText(xml, 'projectUrl'),
    license: license ? license[1].trim() : tagText(xml, 'licenseUrl'),
    tags: tagText(xml, 'tags'),
    groups,
  };
}

function parseDeps(xml) {
  const out = [];
  for (const m of xml.matchAll(/<dependency\b([^>]*)\/?>/gi)) {
    const id = /\bid\s*=\s*"([^"]*)"/i.exec(m[1]);
    const ver = /\bversion\s*=\s*"([^"]*)"/i.exec(m[1]);
    if (id) out.push({ id: id[1], range: ver ? ver[1] : '' });
  }
  return out;
}

export async function getMetadata(feeds, globalPackagesFolder, id, version) {
  const key = `${id.toLowerCase()}@${normalizeVersion(version)}`;
  if (!nuspecCache.has(key)) {
    const p = readNuspec(feeds, globalPackagesFolder, id, version).then(async (xml) => {
      if (xml) return parseNuspec(xml);
      for (const feed of feeds.filter((f) => !f.local)) {
        try {
          const md = await registrationMetadata(feed, id, version);
          if (md) return md;
        } catch {
          /* try next feed */
        }
      }
      return null;
    });
    nuspecCache.set(key, p);
    p.catch(() => nuspecCache.delete(key));
  }
  return nuspecCache.get(key);
}

export { sortVersionsDesc };
