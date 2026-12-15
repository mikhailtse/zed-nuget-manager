import { spawn } from 'node:child_process';
import { log } from './log.js';

/** Runs `dotnet <args>` and collects output. Never logs environment or credentials. */
export function runDotnet(args, { cwd, timeoutMs = 120000, stream = false } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const shown = `dotnet ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
    if (stream) log('cmd', shown);
    const child = spawn('dotnet', args, {
      cwd,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' },
    });
    let stdout = '';
    let stderr = '';
    const onData = (kind) => (chunk) => {
      const s = chunk.toString();
      if (kind === 'out') stdout += s;
      else stderr += s;
      if (stream) s.split(/\r?\n/).filter((l) => l.trim()).forEach((l) => log(kind, l));
    };
    child.stdout.on('data', onData('out'));
    child.stderr.on('data', onData('err'));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      stderr += `\nTimed out after ${timeoutMs} ms`;
    }, timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr + e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stream) log(code === 0 ? 'ok' : 'err', `${shown} exited with ${code} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
      resolve({ code, stdout, stderr });
    });
  });
}
