import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { parseBinarySchema, achievementSnapshot, unlockDelta } from '../src/achievement-schema.js';
import { requestStatsMessage, AchievementBackend } from '../src/achievement-backend.js';
import { AchievementScheduler, randomDelay } from '../src/achievement-scheduler.js';
import { validateConfig } from '../src/config.js';

const require = createRequire(import.meta.url);
const Schema = require('steam-user/protobufs/generated/_load.js');
const EMsg = require('steam-user/enums/EMsg.js');
const steamRequire = createRequire(require.resolve('steam-user'));
const ByteBuffer = steamRequire('bytebuffer');
const tree = { '10': { stats: { '2': { type: '4', bits: {
  '0': { name: 'FIRST' }, '1': { name: 'PROTECTED', permission: '1' },
  '2': { name: 'PROGRESS', progress: {} }, '31': { name: 'LAST' }
} } } } };
const response = { game_id: '10', eresult: 1, crc_stats: 123, stats: [{ stat_id: 2, stat_value: 8 }] };
function binary(object) {
  const chunks = [];
  for (const [key, value] of Object.entries(object)) {
    chunks.push(Buffer.from([typeof value === 'object' ? 0 : 1]), Buffer.from(key + '\0'));
    chunks.push(typeof value === 'object' ? binary(value) : Buffer.from(String(value) + '\0'));
  }
  chunks.push(Buffer.from([8])); return Buffer.concat(chunks);
}
test('bounded schema parser reads nested data and rejects truncation/trailing bytes', () => {
  const data = binary(tree);
  assert.equal(parseBinarySchema(data)['10'].stats['2'].bits['0'].name, 'FIRST');
  assert.throws(() => parseBinarySchema(data.subarray(0, -1)));
  assert.throws(() => parseBinarySchema(Buffer.concat([data, Buffer.from([8])])));
  assert.throws(() => parseBinarySchema(Buffer.from([1, 65])));
  assert.throws(() => parseBinarySchema(Buffer.alloc(4 * 1024 * 1024 + 1)));
});
test('unlock preserves unrelated bits including unsigned bit 31', () => {
  const snapshot = achievementSnapshot(10, response, tree);
  assert.equal(unlockDelta(snapshot, '2:0').stat_value, 9);
  assert.equal(unlockDelta(snapshot, '2:31').stat_value, 2147483656);
  assert.equal(snapshot.values.get(2), 8);
});
test('protected and progress-dependent targets are not writable', () => {
  const snapshot = achievementSnapshot(10, response, tree);
  assert.throws(() => unlockDelta(snapshot, '2:1'));
  assert.throws(() => unlockDelta(snapshot, '2:2'));
  assert.throws(() => unlockDelta(snapshot, '9:0'));
});
test('successful empty stats initialize untouched groups; partial explicit stats fail', () => {
  assert.equal(unlockDelta(achievementSnapshot(10, { ...response, stats: [] }, tree), '2:0').stat_value, 1);
  assert.throws(() => achievementSnapshot(10, { ...response, stats: [{ stat_id: 2 }] }, tree));
  assert.throws(() => achievementSnapshot(10, { ...response, crc_stats: undefined }, tree));
});
test('failed response, wrong app, duplicate stats and unknown layouts fail closed', () => {
  for (const change of [{ eresult: 2 }, { game_id: '11' }, { stats: [...response.stats, ...response.stats] }]) {
    assert.throws(() => achievementSnapshot(10, { ...response, ...change }, tree));
  }
  assert.throws(() => achievementSnapshot(10, response, {}));
});
test('already unlocked targets and out-of-range schema bits are rejected', () => {
  assert.throws(() => unlockDelta(achievementSnapshot(10, { ...response, stats: [{ stat_id: 2, stat_value: 1 }] }, tree), '2:0'));
  const invalid = structuredClone(tree); invalid['10'].stats['2'].bits['32'] = { name: 'INVALID' };
  assert.throws(() => achievementSnapshot(10, response, invalid));
});
function fakeClient() { const c = new EventEmitter(); c.steamID = { getSteamID64: () => '76561198000000000' }; return c; }
test('transport accepts the library ByteBuffer reply and rejects mismatched message type', async () => {
  const client = fakeClient();
  const encoded = Schema.CMsgClientGetUserStatsResponse.encode(Schema.CMsgClientGetUserStatsResponse.fromObject(response)).finish();
  client._send = (_, body, callback) => callback(ByteBuffer.wrap(encoded), { msg: EMsg.ClientGetUserStatsResponse });
  assert.equal((await requestStatsMessage(client, 'read', 10, {})).crc_stats, 123);
  client._send = (_, body, callback) => callback(encoded, { msg: EMsg.ClientStoreUserStatsResponse });
  await assert.rejects(requestStatsMessage(client, 'read', 10, {}));
});
test('transport timeout and cancellation clean event listeners', async () => {
  const client = fakeClient(); client._send = () => {};
  await assert.rejects(requestStatsMessage(client, 'read', 10, {}, { timeoutMs: 5 }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(requestStatsMessage(client, 'read', 10, {}, { signal: controller.signal }));
  assert.equal(client.listenerCount('error'), 0); assert.equal(client.listenerCount('disconnected'), 0);
});
test('backend reads fresh state, writes one delta and verifies read-back', async () => {
  const client = fakeClient(); const calls = [];
  const request = async (_, kind, app, body) => {
    calls.push(kind);
    if (kind === 'write') { assert.deepEqual(body.stats, [{ stat_id: 2, stat_value: 9 }]); return { eresult: 1 }; }
    return { ...response, schema: binary(tree), stats: [{ stat_id: 2, stat_value: calls.length > 1 ? 9 : 8 }] };
  };
  const backend = new AchievementBackend(client, { allowedAppIds: [10], request });
  assert.equal((await backend.unlock(10, '2:0')).unlocked, true);
  assert.deepEqual(calls, ['read', 'write', 'read']);
});
test('backend does not report success when read-back is unchanged', async () => {
  const backend = new AchievementBackend(fakeClient(), { allowedAppIds: [10], request: async (_, kind) => kind === 'write' ? {} : { ...response, schema: binary(tree) } });
  await assert.rejects(backend.unlock(10, '2:0'), /not confirmed/);
});
test('backend blocks out-of-scope games and paused accounts before network work', async () => {
  let calls = 0;
  const client = fakeClient();
  const backend = new AchievementBackend(client, { allowedAppIds: [10], request: async () => { calls++; } });
  await assert.rejects(backend.read(11));
  client.playingState = { blocked: true }; await assert.rejects(backend.read(10));
  assert.equal(calls, 0);
});

const schedulerAccount = { name: 'test', accountName: 'example', idleAppIds: [10], excludeAppIds: [], achievements: { enabled: true, minMinutes: 1, maxMinutes: 2, dailyLimit: 1 } };
function schedulerFixture(changes = {}) {
  let time = Date.UTC(2026, 11, 30), allowed = true, writes = 0;
  const saved = [];
  const backend = { read: async () => ({ achievements: [{ key: '2:0', writable: true, unlocked: false, displayName: 'Test' }] }), unlock: async () => { writes++; return { displayName: 'Test' }; } };
  const scheduler = new AchievementScheduler({ account: schedulerAccount, backend, path: 'unused', active: () => [10], allowed: () => allowed, log: () => {}, now: () => time,
    random: min => min, read: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }, save: async (_, state) => { saved.push(structuredClone(state)); }, ...changes });
  return { scheduler, saved, backend, advance: ms => { time += ms; }, pause: () => { allowed = false; }, writes: () => writes };
}
test('random interval includes both configured endpoints', () => {
  assert.equal(randomDelay(1, 2, min => min), 60000);
  assert.equal(randomDelay(1, 2, (_, max) => max - 1), 120000);
  assert.throws(() => randomDelay(2, 1));
});
test('scheduler waits, journals before writing, verifies, and respects daily cap', async () => {
  const f = schedulerFixture(); await f.scheduler.tick(); assert.equal(f.writes(), 0);
  f.advance(60000); await f.scheduler.tick(); assert.equal(f.writes(), 1);
  assert(f.saved.some(s => s.pending?.key === '2:0' && s.count === 1));
  assert.equal(f.saved.at(-1).pending, null);
  f.advance(60000); await f.scheduler.tick(); assert.equal(f.writes(), 1);
  f.advance(86400000); await f.scheduler.tick(); assert.equal(f.writes(), 2);
});
test('paused scheduler does not write or create a journal', async () => {
  const f = schedulerFixture(); f.pause(); await f.scheduler.tick(); assert.equal(f.saved.length, 0); assert.equal(f.writes(), 0);
});
test('pending write on restart halts automatic changes', async () => {
  const f = schedulerFixture({ read: async () => ({ version: 1, account: 'example', day: '', count: 1, nextAt: 0, halted: false, pending: { appId: 10, key: '2:0' } }) });
  await f.scheduler.tick(); f.advance(60000); await f.scheduler.tick();
  assert.equal(f.writes(), 0); assert.equal(f.scheduler.status.halted, true);
});
test('write failure is persistent and never retries a different achievement', async () => {
  const f = schedulerFixture(); let calls = 0;
  f.backend.unlock = async () => { calls++; throw new Error('unknown outcome'); };
  await f.scheduler.tick(); f.advance(60000); await f.scheduler.tick(); f.advance(60000); await f.scheduler.tick();
  assert.equal(calls, 1); assert.equal(f.scheduler.status.halted, true); assert(f.saved.at(-1).pending);
});
test('schema read failures never consume write budget', async () => {
  const f = schedulerFixture(); f.backend.read = async () => { throw new Error('offline'); };
  await f.scheduler.tick(); f.advance(60000); await f.scheduler.tick();
  assert.equal(f.writes(), 0); assert.equal(f.scheduler.status.attemptsToday, 0);
});
test('cancellation during schema read prevents a later write', async () => {
  const f = schedulerFixture(); let release;
  f.backend.read = () => new Promise(resolve => { release = resolve; });
  await f.scheduler.tick(); f.advance(60000);
  const work = f.scheduler.tick(); await new Promise(resolve => setImmediate(resolve));
  f.scheduler.cancel(); release({ achievements: [{ key: '2:0', writable: true, unlocked: false }] });
  await work; assert.equal(f.writes(), 0);
});
test('config defaults achievements on for new accounts and rejects invalid settings', () => {
  const account = { name: 'test', accountName: 'example', idleAppIds: [10], farmCards: false };
  assert.equal(validateConfig({ accounts: [account] }).accounts[0].achievements.enabled, true);
  assert.equal(validateConfig({ accounts: [account] }).accounts[0].achievements.dailyLimit, 10);
  assert.equal(validateConfig({ accounts: [{ ...account, achievements: { enabled: false } }] }).accounts[0].achievements.enabled, false);
  for (const achievements of [{ enabled: 'yes' }, { minMinutes: 10, maxMinutes: 1 }, { dailyLimit: 0 }, { unexpected: true }]) assert.throws(() => validateConfig({ accounts: [{ ...account, achievements }] }));
});
