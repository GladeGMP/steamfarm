import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { requestGuardCode } from '../src/guard.js';

function helper(action) {
  let child;
  let argumentsUsed;
  return {
    get child() { return child; },
    get argumentsUsed() { return argumentsUsed; },
    spawnProcess(executable, args, options) {
      argumentsUsed = { executable, args, options };
      child = new EventEmitter();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.killed = false;
      child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('close', null)); };
      queueMicrotask(() => action?.(child));
      return child;
    }
  };
}

test('Guard helper returns submitted code over pipe and keeps it out of process arguments', async () => {
  const fake = helper(child => { child.stdout.write('AB123'); child.emit('close', 0); });
  assert.equal(await requestGuardCode('main', 'mobile', { spawnProcess: fake.spawnProcess }), 'AB123');
  assert.equal(fake.argumentsUsed.args.includes('AB123'), false);
  assert.equal(fake.argumentsUsed.options.windowsHide, true);
  assert.deepEqual(fake.argumentsUsed.options.stdio, ['ignore', 'pipe', 'pipe']);
});

test('Guard cancellation is reported without a code', async () => {
  const fake = helper(child => child.emit('close', 2));
  await assert.rejects(requestGuardCode('main', 'email', { spawnProcess: fake.spawnProcess }), /cancelled/);
});

test('stopping an account closes its pending Guard helper', async () => {
  const controller = new AbortController();
  const fake = helper(() => controller.abort());
  await assert.rejects(requestGuardCode('main', 'mobile', { spawnProcess: fake.spawnProcess, signal: controller.signal }), /cancelled/);
  assert.equal(fake.child.killed, true);
});

test('Guard timeout closes helper and malformed output is never returned', async () => {
  const pending = helper();
  await assert.rejects(requestGuardCode('main', 'mobile', { spawnProcess: pending.spawnProcess, timeoutMs: 20 }), /timed out/);
  assert.equal(pending.child.killed, true);
  const malformed = helper(child => { child.stdout.write('Unexpected output'); child.emit('close', 0); });
  await assert.rejects(requestGuardCode('main', 'mobile', { spawnProcess: malformed.spawnProcess }), /failed/);
});

test('already cancelled Guard requests do not open a window', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestGuardCode('main', 'mobile', {
    signal: controller.signal, spawnProcess: () => { assert.fail('Must not open a window.'); }
  }), /cancelled/);
});
