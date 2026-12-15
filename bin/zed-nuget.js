#!/usr/bin/env node
// Starts (or reuses) the NuGet manager for a folder and opens it in a browser window.
//
//   zed-nuget [--root <dir>] [--port <n>] [--browser app|default|none] [--idle-minutes <n>]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { startServer } from '../src/server.js';

function parseArgs(argv) {
  const args = { root: process.cwd(), port: 0, browser: 'app', idleMinutes: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--root') args.root = next();
    else if (a === '--port') args.port = Number(next());
    else if (a === '--browser') args.browser = next();
    else if (a === '--idle-minutes') args.idleMinutes = Number(next());
    else if (a === '--no-open') args.browser = 'none';
    else if (a === '-h' || a === '--help') {
      console.log('Usage: zed-nuget [--root <dir>] [--port <n>] [--browser app|default|none] [--idle-minutes <n>]');
      process.exit(0);
    } else if (!a.startsWith('-')) args.root = a;
  }
  // Zed passes $ZED_WORKTREE_ROOT; an unexpanded variable means no worktree is open.
  if (!args.root || args.root.startsWith('$')) args.root = process.cwd();
  args.root = path.resolve(args.root);
  return args;
}

function lockFile(root) {
  const dir = path.join(os.tmpdir(), 'zed-nuget-manager');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return path.join(dir, crypto.createHash('sha1').update(root).digest('hex') + '.json');
}

async function existingInstance(file) {
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    const res = await fetch(`http://127.0.0.1:${info.port}/api/ping`, { headers: { 'X-Token': info.token }, signal: AbortSignal.timeout(1500) });
    if (res.ok) return info;
  } catch {
    /* stale */
  }
  return null;
}

function findChrome() {
  if (process.platform === 'darwin') {
    for (const app of ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium']) {
      if (fs.existsSync(`/Applications/${app}.app`)) return { mac: app };
    }
    return null;
  }
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    if (spawnSync('which', [bin]).status === 0) return { bin };
  }
  return null;
}

function openBrowser(url, mode) {
  if (mode === 'none') return;
  const detached = { detached: true, stdio: 'ignore' };
  if (mode === 'app') {
    // A chromeless app window feels closer to an IDE tool window than a browser tab.
    const chrome = findChrome();
    if (chrome?.mac) {
      spawn('open', ['-na', chrome.mac, '--args', `--app=${url}`, '--window-size=1500,900'], detached).unref();
      return;
    }
    if (chrome?.bin) {
      spawn(chrome.bin, [`--app=${url}`, '--window-size=1500,900'], detached).unref();
      return;
    }
  }
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  spawn(opener, [url], detached).unref();
}

const args = parseArgs(process.argv.slice(2));
const lock = lockFile(args.root);
const existing = await existingInstance(lock);
if (existing) {
  const url = `http://127.0.0.1:${existing.port}/?t=${existing.token}`;
  console.log(`NuGet manager already running for ${args.root}\n${url}`);
  openBrowser(url, args.browser);
  process.exit(0);
}

// A port derived from the folder keeps the page origin stable across launches, so the UI's saved
// preferences (feeds, prerelease) survive. Falls back to a random port if it's taken.
const preferredPort = args.port || 40000 + (parseInt(crypto.createHash('sha1').update(args.root).digest('hex').slice(0, 8), 16) % 9000);
let started;
try {
  started = await startServer({ root: args.root, port: preferredPort });
} catch (e) {
  if (e.code !== 'EADDRINUSE' || args.port) throw e;
  started = await startServer({ root: args.root, port: 0 });
}
const { port, token, url, idleSince } = started;
fs.writeFileSync(lock, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
console.log(`NuGet manager for ${args.root}\n${url}\n(Ctrl+C to stop)`);
openBrowser(url, args.browser);

const cleanup = () => {
  try {
    const info = JSON.parse(fs.readFileSync(lock, 'utf8'));
    if (info.pid === process.pid) fs.unlinkSync(lock);
  } catch {
    /* ignore */
  }
  process.exit(0);
};
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('SIGHUP', cleanup);

if (args.idleMinutes > 0) {
  setInterval(() => {
    if (idleSince() > args.idleMinutes * 60000) {
      console.log('No activity, shutting down.');
      cleanup();
    }
  }, 30000).unref();
}
