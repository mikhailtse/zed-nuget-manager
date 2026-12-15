// Reads and edits MSBuild project files and Directory.Packages.props as text, so the user's
// formatting, comments and attribute order survive the edit.

import fs from 'node:fs';
import path from 'node:path';

const OPEN_TAG = (tag) => new RegExp(`<${tag}\\b(?:[^>"']|"[^"]*"|'[^']*')*?>`, 'gi');

function attr(openTag, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(openTag);
  return m ? (m[1] ?? m[2]) : null;
}

/** All <tag> elements: { start, end, openTag, selfClosing, inner, include } */
export function findElements(text, tag) {
  const out = [];
  const re = OPEN_TAG(tag);
  let m;
  while ((m = re.exec(text))) {
    const openTag = m[0];
    const start = m.index;
    const selfClosing = /\/\s*>$/.test(openTag);
    let end = start + openTag.length;
    let inner = '';
    if (!selfClosing) {
      const close = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = text.slice(end);
      const cm = close.exec(rest);
      if (!cm) continue;
      inner = rest.slice(0, cm.index);
      end = end + cm.index + cm[0].length;
      re.lastIndex = end;
    }
    out.push({ start, end, openTag, selfClosing, inner, include: attr(openTag, 'Include'), update: attr(openTag, 'Update') });
  }
  return out;
}

function childValue(inner, name) {
  const m = new RegExp(`<${name}\\s*>([^<]*)</${name}\\s*>`, 'i').exec(inner);
  return m ? m[1].trim() : null;
}

function isInsideComment(text, index) {
  const open = text.lastIndexOf('<!--', index);
  if (open < 0) return false;
  const close = text.lastIndexOf('-->', index);
  return close < open;
}

function findPackageElements(text, tag, id) {
  const lower = id.toLowerCase();
  return findElements(text, tag).filter(
    (e) => !isInsideComment(text, e.start) && ((e.include && e.include.toLowerCase() === lower) || (!e.include && e.update && e.update.toLowerCase() === lower)),
  );
}

export function readProjectFile(projectPath) {
  const text = fs.readFileSync(projectPath, 'utf8');
  const tf = /<TargetFrameworks?\s*>([^<]+)<\/TargetFrameworks?\s*>/i.exec(text);
  const references = findElements(text, 'PackageReference')
    .filter((e) => e.include && !isInsideComment(text, e.start))
    .map((e) => ({
      id: e.include,
      version: attr(e.openTag, 'Version') ?? childValue(e.inner, 'Version'),
      versionOverride: attr(e.openTag, 'VersionOverride') ?? childValue(e.inner, 'VersionOverride'),
    }));
  return {
    targetFrameworks: tf ? tf[1].split(';').map((s) => s.trim()).filter(Boolean) : [],
    references,
  };
}

/** Nearest Directory.Packages.props above the project (the one MSBuild would import). */
export function findCentralProps(projectPath) {
  let dir = path.dirname(projectPath);
  for (;;) {
    const candidate = path.join(dir, 'Directory.Packages.props');
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function readCentralVersions(propsPath) {
  const text = fs.readFileSync(propsPath, 'utf8');
  const enabled = /<ManagePackageVersionsCentrally\s*>\s*true\s*<\/ManagePackageVersionsCentrally\s*>/i.test(text);
  const versions = new Map();
  for (const e of findElements(text, 'PackageVersion')) {
    if (!e.include || isInsideComment(text, e.start)) continue;
    versions.set(e.include.toLowerCase(), { id: e.include, version: attr(e.openTag, 'Version') ?? childValue(e.inner, 'Version') });
  }
  return { enabled, versions };
}

// ---------- pure text edits (unit-tested) ----------

function lineIndent(text, index) {
  const lineStart = text.lastIndexOf('\n', index - 1) + 1;
  const m = /^[ \t]*/.exec(text.slice(lineStart));
  return m[0];
}

function eol(text) {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function setAttr(openTag, name, value) {
  const re = new RegExp(`(\\b${name}\\s*=\\s*)(?:"[^"]*"|'[^']*')`, 'i');
  if (re.test(openTag)) return openTag.replace(re, `$1"${value}"`);
  return openTag.replace(/\s*(\/?)>$/, (m, slash) => ` ${name}="${value}"${slash ? ' /' : ''}>`);
}

function removeAttr(openTag, name) {
  return openTag.replace(new RegExp(`\\s+${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i'), '');
}

function replaceElement(text, el, newOpenTag, newInner) {
  const inner = newInner ?? el.inner;
  const body = el.selfClosing ? newOpenTag : newOpenTag + inner + text.slice(el.start + el.openTag.length + el.inner.length, el.end);
  return text.slice(0, el.start) + body + text.slice(el.end);
}

/** Sets an attribute (Version / VersionOverride) on an element, or its child element if it uses one. */
function setVersionOn(text, el, name, value) {
  if (!el.selfClosing && new RegExp(`<${name}\\s*>`, 'i').test(el.inner) && attr(el.openTag, name) == null) {
    const inner = el.inner.replace(new RegExp(`(<${name}\\s*>)[^<]*(</${name}\\s*>)`, 'i'), `$1${value}$2`);
    return replaceElement(text, el, el.openTag, inner);
  }
  return replaceElement(text, el, setAttr(el.openTag, name, value));
}

function assertNotProperty(current, what) {
  if (current && current.includes('$(')) {
    throw new Error(`${what} is set through an MSBuild property (${current}); change that property instead.`);
  }
}

export function setReferenceVersion(text, id, version, name = 'Version') {
  const els = findPackageElements(text, 'PackageReference', id);
  if (!els.length) throw new Error(`No PackageReference for ${id}`);
  const el = els[0];
  assertNotProperty(attr(el.openTag, name) ?? childValue(el.inner, name), `The version of ${id}`);
  return setVersionOn(text, el, name, version);
}

export function removeReferenceAttr(text, id, name) {
  const els = findPackageElements(text, 'PackageReference', id);
  if (!els.length) return text;
  const el = els[0];
  let out = replaceElement(text, el, removeAttr(el.openTag, name));
  if (!el.selfClosing) {
    const fresh = findPackageElements(out, 'PackageReference', id)[0];
    const inner = fresh.inner.replace(new RegExp(`[ \\t]*<${name}\\s*>[^<]*</${name}\\s*>\\r?\\n?`, 'i'), '');
    out = replaceElement(out, fresh, fresh.openTag, inner);
  }
  return out;
}

function removeWholeLines(text, start, end) {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const before = text.slice(lineStart, start);
  let lineEnd = end;
  const after = /^[ \t]*(\r?\n)?/.exec(text.slice(end));
  if (/^[ \t]*$/.test(before) && after) {
    lineEnd = end + after[0].length;
    return text.slice(0, lineStart) + text.slice(lineEnd);
  }
  return text.slice(0, start) + text.slice(end);
}

function removeElements(text, tag, id) {
  const els = findPackageElements(text, tag, id);
  if (!els.length) return { text, removed: 0 };
  let out = text;
  for (const el of els.reverse()) out = removeWholeLines(out, el.start, el.end);
  // Drop an ItemGroup that became empty.
  out = out.replace(/\r?\n[ \t]*<ItemGroup\s*>\s*<\/ItemGroup\s*>/g, '');
  return { text: out, removed: els.length };
}

export function removeReference(text, id) {
  return removeElements(text, 'PackageReference', id);
}

export function removeCentralVersion(text, id) {
  return removeElements(text, 'PackageVersion', id);
}

/** Inserts `<tag Include="id" .../>` next to its siblings (alphabetically if they are sorted). */
function insertElement(text, tag, id, attrs) {
  const nl = eol(text);
  const attrText = Object.entries(attrs)
    .filter(([, v]) => v != null)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('');
  const element = `<${tag} Include="${id}"${attrText} />`;
  const siblings = findElements(text, tag).filter((e) => e.include && !isInsideComment(text, e.start));
  if (siblings.length) {
    const ids = siblings.map((s) => s.include.toLowerCase());
    const sorted = ids.every((v, i) => i === 0 || ids[i - 1].localeCompare(v) <= 0);
    let anchor = siblings[siblings.length - 1];
    let before = false;
    if (sorted) {
      const idx = ids.findIndex((v) => v.localeCompare(id.toLowerCase()) > 0);
      if (idx >= 0) {
        anchor = siblings[idx];
        before = true;
      }
    }
    const indent = lineIndent(text, anchor.start);
    if (before) {
      const lineStart = text.lastIndexOf('\n', anchor.start - 1) + 1;
      return text.slice(0, lineStart) + indent + element + nl + text.slice(lineStart);
    }
    return text.slice(0, anchor.end) + nl + indent + element + text.slice(anchor.end);
  }
  const close = text.search(/<\/Project\s*>/i);
  if (close < 0) throw new Error('Not an MSBuild file: </Project> not found');
  const m = /\n([ \t]+)</.exec(text);
  const unit = m ? m[1] : '  ';
  const lineStart = text.lastIndexOf('\n', close - 1) + 1;
  const block = `${nl}${unit}<ItemGroup>${nl}${unit}${unit}${element}${nl}${unit}</ItemGroup>${nl}`;
  return text.slice(0, lineStart).replace(/\s*$/, '') + nl + block + text.slice(lineStart);
}

export function addReference(text, id, attrs = {}) {
  return insertElement(text, 'PackageReference', id, attrs);
}

export function setCentralVersion(text, id, version) {
  const els = findPackageElements(text, 'PackageVersion', id);
  if (!els.length) return insertElement(text, 'PackageVersion', id, { Version: version });
  assertNotProperty(attr(els[0].openTag, 'Version'), `The central version of ${id}`);
  return setVersionOn(text, els[0], 'Version', version);
}

export function hasReference(text, id) {
  return findPackageElements(text, 'PackageReference', id).length > 0;
}

/** Files above the project that MSBuild imports implicitly and that may declare PackageReferences. */
export function buildPropsChain(projectPath) {
  const files = [];
  let dir = path.dirname(projectPath);
  for (;;) {
    for (const name of ['Directory.Build.props', 'Directory.Build.targets']) {
      const f = path.join(dir, name);
      if (fs.existsSync(f)) files.push(f);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return files;
}
