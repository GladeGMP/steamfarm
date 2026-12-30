import { spawn } from 'node:child_process';
import { open, mkdir, rename, stat, access } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { control, running } from './control.js';
import { readConfig } from './config.js';
import { SessionVault } from './vault.js';
import { formatStatus } from './status-format.js';

const command = process.argv[2] ?? 'start';
const path = resolve(process.argv[3] ?? 'accounts.json');
const root = dirname(path);

async function main() {
  if (process.platform !== 'win32') throw new Error('Background launcher currently supports Windows.');
  if (!['start', 'stop', 'status'].includes(command)) throw new Error('Use start, stop or status.');
  const state = await running(path);
  if (command === 'status') { console.log(state ? formatStatus(state) : 'Not running.'); return; }
  if (command === 'stop') {
    if (!state) { console.log('Already stopped.'); return; }
    await control(path, 'stop');
    for (let i = 0; i < 40; i++) {
      await delay(250);
      if (!await running(path)) { console.log('Stopped.'); return; }
    }
    throw new Error('Stop requested; worker has not finished yet. Check status.cmd.');
  }
  if (state) { console.log(`Already running (PID ${state.pid}, ${state.phase}).`); return; }
  if (await running(resolve(root, '../steamfarm-test/accounts.json'))) throw new Error('Test steamfarm is running. Stop it before starting the main copy.');
  const config = await readConfig(path);
  const vault = new SessionVault(join(root, '.sessions'));
  let saved = 0;
  for (const account of config.accounts.filter(account => account.enabled)) {
    try { await access(vault.path(account.accountName)); saved++; }
    catch {
      try { await access(vault.passwordPath(account.accountName)); saved++; } catch { /* Worker reports missing credentials per account. */ }
    }
  }
  if (!saved) throw new Error('No saved credentials. Run configure.cmd and choose L to sign in first.');
  const runtime = join(root, '.runtime');
  await mkdir(runtime, { recursive: true });
  const logfile = join(runtime, 'worker.log');
  try { if ((await stat(logfile)).size > 5 * 1024 * 1024) await rename(logfile, join(runtime, 'worker.previous.log')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const log = await open(logfile, 'a');
  try {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), '--config', path], {
      cwd: root, detached: true, windowsHide: true, stdio: ['ignore', log.fd, log.fd]
    });
    await new Promise((resolveSpawn, reject) => { child.once('spawn', resolveSpawn); child.once('error', reject); });
    child.unref();
  } finally { await log.close(); }
  for (let i = 0; i < 40; i++) {
    await delay(250);
    const current = await running(path);
    if (current) { console.log(`Background worker started (PID ${current.pid}). Check status.cmd for login progress.`); return; }
  }
  throw new Error(`Worker did not become ready. See ${logfile}.`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
