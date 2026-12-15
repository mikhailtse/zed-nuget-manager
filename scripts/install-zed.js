#!/usr/bin/env node
// Adds a "NuGet: Manage Packages" task to Zed (~/.config/zed/tasks.json) and, with --keymap,
// a key binding that runs it. Leaves the files untouched if they can't be parsed (Zed allows
// comments in them) and prints the snippet to paste instead.
//
//   node scripts/install-zed.js [--keymap <keys>] [--dry-run]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const TASK_LABEL = 'NuGet: Manage Packages';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const keyIdx = args.indexOf('--keymap');
const keys = keyIdx >= 0 ? args[keyIdx + 1] || 'cmd-alt-n' : null;

const configDir = process.env.XDG_CONFIG_HOME ? path.join(process.env.XDG_CONFIG_HOME, 'zed') : path.join(os.homedir(), '.config', 'zed');

// Prefer the stable `node` on PATH (e.g. Homebrew's opt symlink) over the versioned binary.
function nodePath() {
  try {
    const p = execFileSync('which', ['node'], { encoding: 'utf8' }).trim();
    if (p) return p;
  } catch {
    /* fall through */
  }
  return process.execPath;
}

const task = {
  label: TASK_LABEL,
  command: nodePath(),
  args: [path.join(repo, 'bin', 'zed-nuget.js'), '--root', '$ZED_WORKTREE_ROOT'],
  use_new_terminal: false,
  // A second run finds the running server, reopens its window and exits.
  allow_concurrent_runs: true,
  reveal: 'never',
  hide: 'on_success',
  tags: ['nuget', 'dotnet'],
};

const binding = { context: 'Workspace', bindings: { [keys]: ['task::Spawn', { task_name: TASK_LABEL }] } };

function readJsonArray(file) {
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : null;
  } catch {
    return null; // JSONC with comments or trailing commas: don't rewrite it.
  }
}

function upsert(file, list, match, entry, what) {
  if (list === null) {
    console.log(`\n${file} has comments or isn't plain JSON, so it was left alone. Add this ${what} yourself:\n`);
    console.log(JSON.stringify(entry, null, 2));
    return;
  }
  const i = list.findIndex(match);
  if (i >= 0) list[i] = entry;
  else list.push(entry);
  if (dryRun) {
    console.log(`\n[dry run] ${file} would become:\n${JSON.stringify(list, null, 2)}`);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
  console.log(`${i >= 0 ? 'Updated' : 'Added'} the ${what} in ${file}`);
}

const tasksFile = path.join(configDir, 'tasks.json');
upsert(tasksFile, readJsonArray(tasksFile), (t) => t && t.label === TASK_LABEL, task, 'task');

if (keys) {
  const keymapFile = path.join(configDir, 'keymap.json');
  upsert(
    keymapFile,
    readJsonArray(keymapFile),
    (b) => b && b.context === 'Workspace' && b.bindings && Object.values(b.bindings).some((v) => Array.isArray(v) && v[1]?.task_name === TASK_LABEL),
    binding,
    'key binding',
  );
}

console.log(`\nIn Zed: open the command palette, run "task: spawn" and pick "${TASK_LABEL}"${keys ? `, or press ${keys}` : ''}.`);
