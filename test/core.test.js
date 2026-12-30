import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { validateConfig } from '../src/config.js';
import { parseBadges, fetchBadges, SessionExpired } from '../src/badges.js';
import { planGames } from '../src/planner.js';
import { FarmBot } from '../src/bot.js';

const account = { name: 'main', accountName: 'example', farmCards: true, idleAppIds: [10],
  farmBatchSize: 1, excludeAppIds: [], invisible: true };
const config = { pollMinutes: 5, rotationMinutes: 30, accounts: [account] };
// Synthetic fixture models the documented selectors; it is not a captured Steam response.
const row = (id, progress) => `<div class="badge_row"><div class="card_drop_info_dialog" id="card_drop_info_dialog_${id}"></div><span class="progress_info_bold">${progress}</span></div>`;
const cards = [{ appId: 20, drops: 2 }, { appId: 30, drops: 1 }];

test('config rejects duplicate logins, invalid IDs, unknown fields and string booleans', () => {
  for (const change of [{ idleAppIds: [-1] }, { idleAppIds: [1.5] }, { farmCards: 'false' }, { password: 'should-not-be-here' }]) {
    assert.throws(() => validateConfig({ accounts: [{ ...account, ...change }] }));
  }
  assert.throws(() => validateConfig({ accounts: [account, { ...account, name: 'second', accountName: 'EXAMPLE' }] }));
});

test('config enforces game cap and reserves a card slot', () => {
  const idleAppIds = Array.from({ length: 32 }, (_, i) => i + 1);
  assert.throws(() => validateConfig({ accounts: [{ ...account, idleAppIds }] }));
  assert.equal(validateConfig({ accounts: [{ ...account, farmCards: false, idleAppIds }] }).accounts[0].idleAppIds.length, 32);
});

test('config rejects idle/exclusion conflicts and empty work', () => {
  assert.throws(() => validateConfig({ accounts: [{ ...account, excludeAppIds: [10] }] }));
  assert.throws(() => validateConfig({ accounts: [{ ...account, farmCards: false, idleAppIds: [] }] }));
});

test('badge parser handles counts, exhausted games, event badges and pagination', () => {
  const parsed = parseBadges(row(20, '2 card drops remaining') + row(30, 'No card drops remaining')
    + '<div class="badge_row">Event badge</div><a class="pagelink" href="?p=3">3</a>');
  assert.deepEqual(parsed, { pages: 3, games: [{ appId: 20, drops: 2 }] });
});

test('badge parser does not turn unknown pages or drop text into zero drops', () => {
  assert.throws(() => parseBadges('<h1>Service unavailable</h1>'));
  assert.throws(() => parseBadges(row(20, 'new or localized text')));
  assert.throws(() => parseBadges(row(20, '2 card drops remaining') + '<a class="pagelink" href="?p=501">501</a>'));
  assert.throws(() => parseBadges('<input name="password">'), SessionExpired);
});

test('badge fetch pins origin, English, cookies, timeout and rejects redirect', async () => {
  let observed;
  await assert.rejects(fetchBadges('76561198000000000', ['sessionid=test'], new AbortController().signal,
    async (url, options) => {
      observed = { url, options };
      return new Response('', { status: 302, headers: { Location: 'https://other.invalid' } });
    }), SessionExpired);
  assert.equal(new URL(observed.url).hostname, 'steamcommunity.com');
  assert.equal(new URL(observed.url).searchParams.get('l'), 'english');
  assert.equal(observed.options.redirect, 'manual');
  assert.equal(observed.options.headers.Cookie, 'sessionid=test');
});

test('partial multi-page badge scans reject rather than publish incomplete results', async () => {
  let calls = 0;
  await assert.rejects(fetchBadges('76561198000000000', [], new AbortController().signal, async () => {
    calls++;
    if (calls === 2) return new Response('', { status: 429 });
    return new Response(row(20, '1 card drop remaining') + '<a class="pagelink" href="?p=2">2</a>');
  }), /429/);
  assert.equal(calls, 2);
});

test('planner retains active farms, rotates waiting games, and removes exhausted games', () => {
  assert.deepEqual(planGames(account, cards, [20], false).active, [10, 20]);
  assert.deepEqual(planGames(account, cards, [20], true).active, [10, 30]);
  assert.deepEqual(planGames(account, [cards[1]], [20], false).active, [10, 30]);
});

test('planner respects exclusions, deduplication and total slot limit', () => {
  assert.deepEqual(planGames({ ...account, excludeAppIds: [20] }, cards, [], false).active, [10, 30]);
  assert.deepEqual(planGames(account, [{ appId: 10, drops: 3 }], [], false).active, [10]);
  const result = planGames({ ...account, idleAppIds: Array.from({ length: 31 }, (_, i) => i + 1), farmBatchSize: 32 },
    [{ appId: 100, drops: 1 }, { appId: 101, drops: 1 }], [], false);
  assert.equal(result.active.length, 32);
});

class Client extends EventEmitter {
  steamID = { getSteamID64: () => '76561198000000000' };
  playingState = { blocked: false };
  played = [];
  renewals = 0;
  gamesPlayed(ids, force) { assert.equal(force, false); this.played.push([...ids]); }
  webLogOn() { this.renewals++; }
  logOff() { this.emit('disconnected'); }
}

function makeBot(scan = async () => cards) {
  const client = new Client();
  let now = 10000000;
  const bot = new FarmBot(account, config, client, { scan, log() {}, now: () => now });
  client.emit('loggedOn');
  bot.cookies = ['sessionid=test'];
  return { bot, client, advance: ms => { now += ms; } };
}

test('scan activates farms and manual games together', async () => {
  const { bot, client } = makeBot();
  await bot.tick();
  assert.deepEqual(client.played.at(-1), [10, 20]);
  bot.stop();
  assert.deepEqual(client.played.at(-1), []);
});

test('other play session clears games and resuming requires fresh cards', async () => {
  const { bot, client } = makeBot();
  await bot.tick();
  client.emit('playingState', true);
  assert.deepEqual(client.played.at(-1), []);
  client.emit('playingState', false);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(client.played.at(-1), [10, 20]);
  bot.stop();
});

test('late scan cannot restart games after stop', async () => {
  let finish;
  const { bot, client } = makeBot(() => new Promise(resolve => { finish = resolve; }));
  const pending = bot.tick();
  bot.stop();
  finish(cards);
  await pending;
  assert.deepEqual(client.played.at(-1), []);
  assert.deepEqual(bot.cards, []);
});

test('late scan after disconnect cannot restore stale cards', async () => {
  let finish;
  const { bot, client } = makeBot(() => new Promise(resolve => { finish = resolve; }));
  const pending = bot.tick();
  client.emit('disconnected');
  finish(cards);
  await pending;
  assert.deepEqual(bot.cards, []);
  assert.equal(bot.online, false);
  assert.deepEqual(bot.cookies, []);
  bot.stop();
});

test('scan failure removes automatic farms but preserves manual idle list', async () => {
  let fail = false;
  const { bot, client, advance } = makeBot(async () => {
    if (fail) throw new Error('test failure');
    return cards;
  });
  await bot.tick();
  fail = true;
  advance(300001);
  await bot.tick();
  assert.deepEqual(client.played.at(-1), [10]);
  assert.equal(bot.failures, 1);
  bot.stop();
});

test('expired session renews once and preserves backoff on replacement cookies', async () => {
  let calls = 0;
  const { bot, client } = makeBot(async () => { calls++; throw new SessionExpired('expired'); });
  await bot.tick();
  assert.equal(client.renewals, 1);
  client.emit('webSession', '', ['sessionid=replacement']);
  await bot.tick();
  assert.equal(calls, 1);
  bot.stop();
});

test('accounts keep their game lists isolated', async () => {
  const first = makeBot();
  const second = makeBot(async () => [{ appId: 50, drops: 1 }]);
  await Promise.all([first.bot.tick(), second.bot.tick()]);
  assert.deepEqual(first.client.played.at(-1), [10, 20]);
  assert.deepEqual(second.client.played.at(-1), [10, 50]);
  first.bot.stop();
  assert.equal(second.bot.online, true);
  second.bot.stop();
});
