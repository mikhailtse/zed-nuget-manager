// Local HTTP server for the NuGet manager UI. Binds to 127.0.0.1 only and requires a per-launch
// token on every API call, so other web pages can't drive it.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { detectWorkspace, readSolutionProjects, loadSolutionModel } from './workspace.js';
import { listFeeds, search, getVersions, getLatest, getMetadata } from './nuget.js';
import { applyOperations } from './operations.js';
import { runDotnet } from './proc.js';
import { log, logSince } from './log.js';

const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SHARED_VERSION_JS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'nugetVersion.js');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

export function createApp({ root, token }) {
  const state = {
    root,
    workspace: null,
    solution: null, // selected solution path, or null for loose projects
    feeds: null,
    busy: null,
    lastRequest: Date.now(),
  };

  function rescan() {
    state.workspace = detectWorkspace(root);
    const sols = state.workspace.solutions;
    if (!state.solution || !sols.some((s) => s.path === state.solution)) state.solution = sols[0]?.path ?? null;
    state.feeds = null;
  }
  rescan();

  const cwd = () => (state.solution ? path.dirname(state.solution) : root);
  const projectPaths = () => (state.solution ? readSolutionProjects(state.solution) : state.workspace.looseProjects);
  const model = () => loadSolutionModel(projectPaths());

  async function feeds() {
    if (!state.feeds) state.feeds = await listFeeds(cwd());
    return state.feeds;
  }
  async function selectedFeeds(names) {
    const all = await feeds();
    if (!names) return all.filter((f) => f.enabled);
    const wanted = new Set(names.split(',').filter(Boolean));
    return all.filter((f) => wanted.has(f.name));
  }

  async function restore() {
    const targets = state.solution ? [state.solution] : state.workspace.looseProjects;
    let ok = true;
    for (const t of targets) {
      const r = await runDotnet(['restore', t], { cwd: cwd(), timeoutMs: 15 * 60000, stream: true });
      ok = ok && r.code === 0;
    }
    return ok;
  }

  async function exclusive(label, fn) {
    if (state.busy) throw Object.assign(new Error(`Busy: ${state.busy}`), { status: 409 });
    state.busy = label;
    try {
      return await fn();
    } finally {
      state.busy = null;
    }
  }

  const routes = {
    'GET /api/state': async () => {
      const ws = state.workspace;
      const hasDotnet = ws.solutions.length > 0 || ws.looseProjects.length > 0;
      if (!hasDotnet) return { root, hasDotnet, solutions: [], projects: [], packages: [] };
      const m = model();
      return {
        root,
        hasDotnet,
        solutions: ws.solutions,
        solution: state.solution,
        busy: state.busy,
        projects: m.projects,
        packages: m.packages,
      };
    },
    'POST /api/rescan': async () => {
      rescan();
      return { ok: true };
    },
    'POST /api/solution': async (q, body) => {
      if (!state.workspace.solutions.some((s) => s.path === body.path)) throw new Error('Unknown solution');
      state.solution = body.path;
      state.feeds = null;
      return { ok: true };
    },
    'GET /api/feeds': async (q) => {
      if (q.get('refresh')) state.feeds = null;
      return { feeds: await feeds() };
    },
    'GET /api/search': async (q) => {
      const f = await selectedFeeds(q.get('feeds'));
      return search(cwd(), f, q.get('q') || '', { prerelease: q.get('prerelease') === '1', take: Number(q.get('take') || 40) });
    },
    'GET /api/versions': async (q) => {
      const f = await selectedFeeds(q.get('feeds'));
      return getVersions(cwd(), f, q.get('id'), { prerelease: q.get('prerelease') === '1', refresh: q.get('refresh') === '1' });
    },
    'POST /api/latest': async (q, body) => {
      const f = await selectedFeeds(body.feeds);
      return { latest: await getLatest(cwd(), f, body.ids || [], { prerelease: !!body.prerelease }) };
    },
    'GET /api/metadata': async (q) => {
      const f = await selectedFeeds(q.get('feeds'));
      const m = model();
      return { metadata: await getMetadata(f, m.globalPackagesFolder, q.get('id'), q.get('version')) };
    },
    'POST /api/apply': async (q, body) =>
      exclusive('Applying changes', async () => {
        log('info', `── ${body.title || 'Apply'} ──`);
        const result = applyOperations(cwd(), model(), body.ops || []);
        const restored = result.changed.length ? await restore() : true;
        return { ...result, restored };
      }),
    'POST /api/restore': async () =>
      exclusive('Restoring', async () => {
        log('info', '── Restore ──');
        return { restored: await restore() };
      }),
    'GET /api/log': async (q) => logSince(Number(q.get('since') || 0)),
    'GET /api/ping': async () => ({ ok: true, root }),
  };

  const handler = async function handler(req, res) {
    state.lastRequest = Date.now();
    const url = new URL(req.url, 'http://127.0.0.1');
    const host = (req.headers.host || '').split(':')[0];
    if (host !== '127.0.0.1' && host !== 'localhost') return send(res, 403, { error: 'Bad host' });

    if (url.pathname.startsWith('/api/')) {
      const provided = req.headers['x-token'] || url.searchParams.get('t');
      if (!provided || !safeEqual(String(provided), token)) return send(res, 401, { error: 'Bad token' });
      const route = routes[`${req.method} ${url.pathname}`];
      if (!route) return send(res, 404, { error: 'Not found' });
      try {
        const body = req.method === 'POST' ? await readBody(req) : {};
        send(res, 200, await route(url.searchParams, body));
      } catch (e) {
        log('err', e.message);
        send(res, e.status || 500, { error: e.message });
      }
      return;
    }

    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    // The UI shares the version comparison code with the server.
    const full = file === 'version.js' ? SHARED_VERSION_JS : path.normalize(path.join(PUBLIC_DIR, file));
    if ((full !== SHARED_VERSION_JS && !full.startsWith(PUBLIC_DIR + path.sep)) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    fs.createReadStream(full).pipe(res);
  };

  handler.idleSince = () => Date.now() - state.lastRequest;
  return handler;
}

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 5e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

export function startServer({ root, port = 0, token = crypto.randomBytes(24).toString('hex') }) {
  const handler = createApp({ root, token });
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      resolve({ server, port: actualPort, token, url: `http://127.0.0.1:${actualPort}/?t=${token}`, idleSince: handler.idleSince });
    });
  });
}
