import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/steam-guard.ps1', import.meta.url));

export function requestGuardCode(accountLabel, kind, { signal, timeoutMs = 150000, spawnProcess = spawn } = {}) {
  if (signal?.aborted) return Promise.reject(new Error('Steam Guard cancelled.'));
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawnProcess(executable, ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
      '-File', helper, '-AccountLabel', accountLabel, '-Kind', kind], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let settled = false;
    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (error) { child.kill(); reject(error); }
      else resolve(code);
    };
    const cancel = () => finish(new Error('Steam Guard cancelled.'));
    const timer = setTimeout(() => finish(new Error('Steam Guard code entry timed out.')), timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.length > 64) finish(new Error('Invalid Steam Guard response.'));
    });
    child.stderr.resume();
    child.once('error', () => finish(new Error('Cannot open Steam Guard window.')));
    child.once('close', code => {
      if (code === 2) finish(new Error('Steam Guard cancelled.'));
      else if (code !== 0 || !/^[A-Z0-9]{5,10}$/.test(output.trim())) finish(new Error('Steam Guard window failed.'));
      else finish(null, output.trim());
    });
  });
}
