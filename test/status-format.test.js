import test from 'node:test';
import assert from 'node:assert/strict';
import { formatStatus } from '../src/status-format.js';

test('status formats remaining time without mutating worker data', () => {
  const now = Date.UTC(2026, 11, 31, 19, 17, 0);
  const nextAt = now + 75 * 60000;
  const state = { pid: 123, accounts: [{ active: [730], achievements: { nextAt, attemptsToday: 0, pending: null } }] };
  const output = JSON.parse(formatStatus(state, now));
  assert.equal(output.accounts[0].achievements.nextAt, '1 hour 15 minutes');
  assert.equal(state.accounts[0].achievements.nextAt, nextAt);
  assert.deepEqual(output.accounts[0].active, [730]);
  assert.equal(output.accounts[0].achievements.attemptsToday, 0);
  assert.equal(output.accounts[0].achievements.pending, null);
});

test('remaining time handles minute and hour boundaries and overdue checks', () => {
  const now = 1798670000000;
  for (const [minutes, expected] of [
    [-1, 'Due now'], [0, 'Due now'], [0.1, '1 minute'],
    [1, '1 minute'], [45, '45 minutes'], [59, '59 minutes'],
    [60, '1 hour'], [61, '1 hour 1 minute'],
    [120, '2 hours'], [125, '2 hours 5 minutes']
  ]) {
    assert.equal(JSON.parse(formatStatus({ nextAt: now + minutes * 60000 }, now)).nextAt, expected);
  }
});

test('status preserves unscheduled nulls and handles invalid deadlines', () => {
  assert.equal(JSON.parse(formatStatus({ nextAt: null })).nextAt, null);
  for (const nextAt of [0, -1, NaN, Infinity, 'invalid']) {
    assert.equal(JSON.parse(formatStatus({ nextAt })).nextAt, 'Not scheduled');
  }
  assert.equal(JSON.parse(formatStatus({ nextAt: 1e20 })).nextAt, 'Invalid timestamp');
  assert.deepEqual(JSON.parse(formatStatus({ achievements: { enabled: false } })), { achievements: { enabled: false } });
});
