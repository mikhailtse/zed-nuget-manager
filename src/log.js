// In-memory operation log shown in the UI's Log tab.

const entries = [];
let seq = 0;
const MAX = 3000;

export function log(kind, text) {
  entries.push({ seq: ++seq, time: new Date().toISOString(), kind, text });
  if (entries.length > MAX) entries.splice(0, entries.length - MAX);
}

export function logSince(since) {
  return { seq, entries: entries.filter((e) => e.seq > since) };
}
