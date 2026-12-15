// NuGet version parsing and comparison (SemVer 2.0 + NuGet's 4-part legacy versions).

const VERSION_RE = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?\s*$/;

export function parseVersion(text) {
  if (text == null) return null;
  const m = VERSION_RE.exec(String(text));
  if (!m) return null;
  return {
    parts: [m[1], m[2], m[3], m[4]].map((p) => (p === undefined ? 0 : Number(p))),
    release: m[5] ? m[5].split('.') : [],
    original: String(text).trim(),
  };
}

export function isPrerelease(text) {
  const v = parseVersion(text);
  return !!v && v.release.length > 0;
}

function compareLabel(a, b) {
  const an = /^\d+$/.test(a);
  const bn = /^\d+$/.test(b);
  if (an && bn) return Number(a) - Number(b);
  if (an) return -1;
  if (bn) return 1;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  return al < bl ? -1 : al > bl ? 1 : 0;
}

/** Returns <0, 0, >0. Unparseable versions sort before parseable ones. */
export function compareVersions(a, b) {
  const va = typeof a === 'string' ? parseVersion(minOfRange(a)) : a;
  const vb = typeof b === 'string' ? parseVersion(minOfRange(b)) : b;
  if (!va && !vb) return 0;
  if (!va) return -1;
  if (!vb) return 1;
  for (let i = 0; i < 4; i++) {
    if (va.parts[i] !== vb.parts[i]) return va.parts[i] - vb.parts[i];
  }
  const ra = va.release;
  const rb = vb.release;
  if (ra.length === 0 && rb.length === 0) return 0;
  if (ra.length === 0) return 1; // release > prerelease
  if (rb.length === 0) return -1;
  for (let i = 0; i < Math.min(ra.length, rb.length); i++) {
    const c = compareLabel(ra[i], rb[i]);
    if (c !== 0) return c;
  }
  return ra.length - rb.length;
}

export function versionsEqual(a, b) {
  return compareVersions(a, b) === 0;
}

/** "[1.2.3, )" -> "1.2.3", "[1.0,2.0)" -> "1.0", "1.2.3" -> "1.2.3" */
export function minOfRange(range) {
  if (range == null) return range;
  const s = String(range).trim();
  if (!/^[[(]/.test(s)) return s;
  const inner = s.slice(1, -1);
  const [min, max] = inner.split(',').map((x) => (x ?? '').trim());
  return min || max || s;
}

export function sortVersionsDesc(list) {
  return [...list].sort((a, b) => compareVersions(b, a));
}

/** Normalizes for equality/dedup (1.0 == 1.0.0, case-insensitive prerelease). */
export function normalizeVersion(text) {
  const v = parseVersion(text);
  if (!v) return String(text).trim().toLowerCase();
  const parts = v.parts[3] ? v.parts : v.parts.slice(0, 3);
  return parts.join('.') + (v.release.length ? '-' + v.release.join('.').toLowerCase() : '');
}
