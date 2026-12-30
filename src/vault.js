import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../scripts/protect-session.ps1', import.meta.url));

export function protect(data, operation) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Saved sessions require Windows DPAPI.'));
  return new Promise((resolve, reject) => {
    const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Operation', operation],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Windows session protection timed out.')); }, 15000);
    child.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.length > 100000) child.kill();
    });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.once('error', () => { clearTimeout(timer); reject(new Error('Cannot start Windows session protection.')); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0 || !/^[A-Za-z0-9+/=\r\n]+$/.test(output)) reject(new Error('Cannot protect/read saved session. Configure again under the same Windows account.'));
      else resolve(Buffer.from(output.trim(), 'base64'));
    });
    child.stdin.end(Buffer.from(data).toString('base64'));
  });
}

export async function atomicWrite(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

export class SessionVault {
  constructor(directory) { this.directory = directory; }
  path(accountName) {
    const id = createHash('sha256').update(accountName.toLowerCase()).digest('hex');
    return join(this.directory, `${id}.dpapi`);
  }
  passwordPath(accountName) {
    return this.path(accountName).replace(/\.dpapi$/, '.password.dpapi');
  }
  async savePassword(accountName, password) {
    if (typeof password !== 'string' || password.length === 0 || password.length > 1024) throw new Error('Invalid password length.');
    const payload = JSON.stringify({ version: 1, kind: 'password', accountName: accountName.toLowerCase(), password });
    await atomicWrite(this.passwordPath(accountName), await protect(Buffer.from(payload), 'protect'));
  }
  async loadPassword(accountName) {
    const bytes = await readFile(this.passwordPath(accountName));
    if (bytes.length > 50000) throw new Error('Saved password file is too large.');
    const saved = JSON.parse((await protect(bytes, 'unprotect')).toString('utf8'));
    if (saved.version !== 1 || saved.kind !== 'password' || saved.accountName !== accountName.toLowerCase()
      || typeof saved.password !== 'string' || !saved.password.length || saved.password.length > 1024) {
      throw new Error('Saved password does not match this account.');
    }
    return saved.password;
  }
  async removePassword(accountName) { await rm(this.passwordPath(accountName), { force: true }); }
  async save(accountName, refreshToken) {
    if (typeof refreshToken !== 'string' || refreshToken.length < 20 || refreshToken.length > 20000) throw new Error('Invalid session token.');
    const payload = JSON.stringify({ version: 1, accountName: accountName.toLowerCase(), refreshToken });
    await atomicWrite(this.path(accountName), await protect(Buffer.from(payload), 'protect'));
  }
  async load(accountName) {
    const bytes = await readFile(this.path(accountName));
    if (bytes.length > 50000) throw new Error('Saved session file is too large.');
    const saved = JSON.parse((await protect(bytes, 'unprotect')).toString('utf8'));
    if (saved.version !== 1 || saved.accountName !== accountName.toLowerCase() || typeof saved.refreshToken !== 'string') throw new Error('Saved session does not match this account.');
    return saved.refreshToken;
  }
  async remove(accountName) {
    await this.removePassword(accountName);
    await rm(this.path(accountName), { force: true });
  }
}
