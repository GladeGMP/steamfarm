import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionVault } from '../src/vault.js';
import { control, running, serve } from '../src/control.js';
import { logOn, loginSaved } from '../src/auth.js';
import SteamUser from 'steam-user';

const windows = process.platform === 'win32';

test('Windows passwords round-trip exactly and remain separate from renewed sessions', { skip: !windows }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'steamfarm-password-test-'));
  try {
    const vault = new SessionVault(directory);
    const password = '  synthetic-É-password-$-test  ';
    await vault.savePassword('testaccount', password);
    const encrypted = await readFile(vault.passwordPath('testaccount'));
    assert.equal(encrypted.includes(Buffer.from(password)), false);
    assert.equal(await vault.loadPassword('TESTACCOUNT'), password);
    await vault.save('testaccount', 'synthetic-session-for-password-test');
    assert.equal(await vault.loadPassword('testaccount'), password);
    await vault.removePassword('testaccount');
    await assert.rejects(vault.loadPassword('testaccount'), { code: 'ENOENT' });
    assert.equal(await vault.load('testaccount'), 'synthetic-session-for-password-test');
    await vault.savePassword('testaccount', 'replacement-synthetic-password');
    await vault.remove('testaccount');
    await assert.rejects(vault.loadPassword('testaccount'), { code: 'ENOENT' });
    await assert.rejects(vault.load('testaccount'), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('saved login uses session without reading password when session works', async () => {
  const attempts = [];
  await loginSaved({ accountName: 'test' }, {
    load: async () => 'synthetic-token',
    loadPassword: async () => { throw new Error('Password must not be read.'); }
  }, async details => { attempts.push(details); });
  assert.deepEqual(attempts, [{ refreshToken: 'synthetic-token' }]);
});

test('expired session falls back to one saved password attempt', async () => {
  const attempts = [];
  await loginSaved({ accountName: 'test' }, {
    load: async () => 'synthetic-token', loadPassword: async () => 'synthetic-password'
  }, async details => {
    attempts.push(details);
    if (details.refreshToken) throw Object.assign(new Error('expired'), { eresult: SteamUser.EResult.Expired });
  });
  assert.deepEqual(attempts, [{ refreshToken: 'synthetic-token' }, { accountName: 'test', password: 'synthetic-password' }]);
});

test('missing session can use saved password, and rejected passwords are not retried', async () => {
  let attempts = 0;
  await assert.rejects(loginSaved({ accountName: 'test' }, {
    load: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    loadPassword: async () => 'synthetic-password'
  }, async details => {
    attempts++;
    assert.equal(details.accountName, 'test');
    throw Object.assign(new Error('rejected'), { eresult: SteamUser.EResult.InvalidPassword });
  }), /rejected/);
  assert.equal(attempts, 1);
});

test('network failures and Guard requests do not cause password fallback', async () => {
  for (const error of [new Error('guard required'), Object.assign(new Error('unavailable'), { eresult: SteamUser.EResult.ServiceUnavailable })]) {
    let reads = 0;
    await assert.rejects(loginSaved({ accountName: 'test' }, {
      load: async () => 'synthetic-token', loadPassword: async () => { reads++; return 'synthetic-password'; }
    }, async () => { throw error; }));
    assert.equal(reads, 0);
  }
});

test('Windows vault saves encrypted sessions, replaces them and removes them', { skip: !windows }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'steamfarm-vault-test-'));
  try {
    const vault = new SessionVault(directory);
    const token = 'synthetic-session-for-functional-test-only';
    await vault.save('testaccount', token);
    const bytes = await readFile(vault.path('testaccount'));
    assert.equal(bytes.includes(Buffer.from(token)), false);
    assert.equal(await vault.load('TESTACCOUNT'), token);
    await vault.save('testaccount', `${token}-replacement`);
    assert.equal(await vault.load('testaccount'), `${token}-replacement`);
    await vault.remove('testaccount');
    await assert.rejects(vault.load('testaccount'), { code: 'ENOENT' });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('local control supports status, duplicate protection and graceful stop', { skip: !windows }, async () => {
  const path = resolve(`.runtime/control-test-${process.pid}.json`);
  let stopped = false;
  const server = await serve(path, () => ({ pid: 123, phase: 'test' }), () => { stopped = true; });
  try {
    assert.deepEqual(await running(path), { pid: 123, phase: 'test' });
    await assert.rejects(serve(path, () => ({}), () => {}));
    assert.deepEqual(await control(path, 'stop'), { stopping: true });
    await delay(20);
    assert.equal(stopped, true);
  } finally { await new Promise(resolveClosed => server.close(resolveClosed)); }
  assert.equal(await running(path), null);
});

test('login wrapper handles success, rejection and timeout without dangling listeners', async () => {
  const client = new EventEmitter();
  client.logOn = () => queueMicrotask(() => client.emit('loggedOn'));
  await logOn(client, { refreshToken: 'synthetic' }, 100);
  assert.equal(client.listenerCount('loggedOn'), 0);
  client.logOn = () => queueMicrotask(() => client.emit('error', { eresult: 5 }));
  await assert.rejects(logOn(client, {}, 100), /Steam login failed/);
  client.logOn = () => {};
  await assert.rejects(logOn(client, {}, 20), /timed out/);
  assert.equal(client.listenerCount('error'), 0);
});

test('headless worker with missing sessions never prompts and stops through control', { skip: !windows, timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'steamfarm-worker-test-'));
  const path = join(directory, 'accounts.json');
  let child;
  let exited;
  try {
    await writeFile(path, JSON.stringify({ accounts: [{ name: 'test', accountName: 'synthetic', farmCards: false, idleAppIds: [10] }] }));
    child = spawn(process.execPath, [resolve('src/cli.js'), '--config', path], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    exited = once(child, 'exit');
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    let status;
    for (let attempt = 0; attempt < 50; attempt++) {
      status = await running(path);
      if (status?.phase === 'needs-configuration') break;
      await delay(100);
    }
    assert.equal(status?.phase, 'needs-configuration');
    assert.equal(status.accounts[0].stopped, true);
    assert.equal(output.includes('password (hidden)'), false);
    await control(path, 'stop');
    const [exitCode] = await exited;
    assert.equal(exitCode, 0);
  } finally {
    if (child && child.exitCode === null) { child.kill(); await exited; }
    await rm(directory, { recursive: true, force: true });
  }
});
