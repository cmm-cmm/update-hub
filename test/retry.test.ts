import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transient, delay } from '../src/retry.js';
import type { RunResult } from '../src/types.js';
const fail = (stderr: string): RunResult => ({ code: 1, stderr, stdout: '', timedOut: false, cancelled: false });
test('retry classification allows transient network errors and rejects permission/configuration failures', () => {
  for (const message of ['ECONNRESET', 'EAI_AGAIN', 'HTTP 503', 'socket hang up', 'network unavailable']) assert.equal(transient(fail(message)), true);
  for (const message of ['EACCES permission denied', 'HTTP 404 not found', 'HTTP 403 forbidden', 'invalid argument', 'checksum mismatch', 'unknown failure']) assert.equal(transient(fail(message)), false);
  assert.equal(transient({ ...fail('ECONNRESET'), cancelled: true }), false);
});
test('cancellation interrupts an exponential-backoff wait immediately', async () => {
  const controller = new AbortController(); const started = Date.now();
  const waiting = delay(10_000, controller.signal); controller.abort(); await waiting;
  assert.ok(Date.now() - started < 1000);
});
