import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pool, PoolControl } from '../src/pool.js';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
test('workers overlap independent processes while writes to one manager are serialized', async () => {
  let active = 0, maxActive = 0;
  const busy = new Set<string>();
  const completed: number[] = [];
  const jobs = ['npm', 'npm', 'winget', 'native:a', 'winget', 'native:b'].map((key, id) => ({ key, id }));
  await pool(jobs, 3, t => t.key, async t => {
    assert.equal(busy.has(t.key), false);
    busy.add(t.key); active++; maxActive = Math.max(active, maxActive);
    assert.ok(active <= 3);
    await sleep(15);
    completed.push(t.id); active--; busy.delete(t.key);
  });
  assert.equal(maxActive, 3); assert.equal(completed.length, jobs.length);
  assert.ok(completed.indexOf(0) < completed.indexOf(1));
});
test('cancellation stops dispatching queued jobs and waits for active jobs', async () => {
  const controller = new AbortController();
  const started: number[] = [], finished: number[] = [];
  await pool([1, 2, 3, 4], 2, () => undefined, async id => {
    started.push(id); controller.abort(); await sleep(10); finished.push(id);
  }, controller.signal);
  assert.deepEqual(started.sort(), [1, 2]); assert.deepEqual(finished.sort(), [1, 2]);
});
test('a failed job drains active jobs before rejecting', async () => {
  let drained = false;
  await assert.rejects(pool([1, 2, 3], 2, () => undefined, async id => {
    if (id === 1) throw new Error('failure');
    await sleep(15); drained = true;
  }), /failure/);
  assert.equal(drained, true);
});
test('live pool pauses new dispatch, resizes capacity and reorders pending priorities', async () => {
  const control = new PoolControl(1); const jobs = [{ id: 'a', priority: 0 }, { id: 'b', priority: 0 }, { id: 'c', priority: 0 }];
  const started: string[] = [], finish = new Map<string, () => void>();
  const running = pool(jobs, 1, () => undefined, async item => { started.push(item.id); await new Promise<void>(resolve => finish.set(item.id, resolve)); }, undefined, { control, priority: j => j.priority });
  await sleep(10); control.paused = true; control.changed(); finish.get('a')!(); await sleep(10);
  assert.deepEqual(started, ['a']);
  jobs[2].priority = 9; control.limit = 2; control.paused = false; control.changed(); await sleep(10);
  assert.deepEqual(started, ['a', 'c', 'b']); finish.get('c')!(); finish.get('b')!(); await running;
});
