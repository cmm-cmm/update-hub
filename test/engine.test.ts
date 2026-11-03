import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaults } from '../src/config.js';
import { Engine } from '../src/engine.js';
import { SessionLog } from '../src/log.js';
import type { Runner, Tool } from '../src/types.js';

function setup(run: Runner) {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-test-'));
  const engine = new Engine(defaults, new SessionLog(directory), run);
  return { engine, directory, clean: () => rmSync(directory, { recursive: true, force: true }) };
}
const tool = (id: string, resource = 'npm'): Tool => ({ id, name: id === 'npm:npm' ? 'npm' : id, group: 'NPM', manager: 'npm', current: '1.0.0', latest: '2.0.0', status: 'outdated', selected: true, detail: '', resource, update: ['fake', id] });
test('updates preserve visible state, verify versions, isolate failures and write durable logs', async () => {
  const calls: string[] = [];
  const ctx = setup(async (cmd, options) => {
    calls.push(cmd.join(' ')); options?.onLine?.('download details', 'stdout');
    if (cmd[0] === 'fake' && cmd[1] === 'bad') return { code: 9, stdout: '', stderr: 'permission denied', timedOut: false, cancelled: false };
    return { code: 0, stdout: JSON.stringify({ dependencies: { good: { version: '2.0.0' }, npm: { version: '2.0.0' } } }), stderr: '', timedOut: false, cancelled: false };
  });
  try {
    ctx.engine.state.tools = [tool('npm:npm'), tool('bad'), tool('good')];
    await ctx.engine.update();
    assert.equal(ctx.engine.state.tools.find(t => t.id === 'good')?.status, 'updated');
    assert.equal(ctx.engine.state.tools.find(t => t.id === 'good')?.current, '2.0.0');
    assert.equal(ctx.engine.state.tools.find(t => t.id === 'bad')?.status, 'error');
    assert.equal(ctx.engine.state.completed, 3);
    assert.ok(calls.indexOf('fake npm:npm') > calls.indexOf('fake good'));
    const summary = JSON.parse(readFileSync(join(ctx.engine.log.directory, 'summary.json'), 'utf8'));
    assert.equal(summary.tools.find((t: Tool) => t.id === 'good').status, 'updated');
    assert.match(readFileSync(join(ctx.engine.log.directory, 'good.log'), 'utf8'), /download details/);
  } finally { ctx.clean(); }
});
test('dry run never invokes a process', async () => {
  const ctx = setup(async () => { throw new Error('Must not execute'); });
  try {
    ctx.engine.state.tools = [tool('one')]; await ctx.engine.update(true);
    assert.equal(ctx.engine.state.tools[0].status, 'dry-run'); assert.equal(ctx.engine.state.completed, 1);
  } finally { ctx.clean(); }
});
test('successful updater with stale PATH is reported as an error', async () => {
  const ctx = setup(async () => ({ code: 0, stdout: JSON.stringify({ dependencies: { stale: { version: '1.0.0' } } }), stderr: '', cancelled: false, timedOut: false }));
  try {
    ctx.engine.state.tools = [tool('stale')]; await ctx.engine.update();
    assert.equal(ctx.engine.state.tools[0].status, 'error'); assert.match(ctx.engine.state.tools[0].detail, /PATH/);
  } finally { ctx.clean(); }
});
test('cancel stops running tasks, cancels queue and retains summary', async () => {
  const ctx = setup(async (_cmd, options) => new Promise(resolve => {
    options!.signal!.addEventListener('abort', () => resolve({ code: -1, stdout: '', stderr: '', cancelled: true, timedOut: false }), { once: true });
  }));
  try {
    ctx.engine.state.tools = [tool('one'), tool('two')];
    const task = ctx.engine.update();
    setTimeout(() => ctx.engine.cancel(), 20); await task;
    assert.ok(ctx.engine.state.tools.every(t => t.status === 'cancelled'));
    assert.equal(ctx.engine.lastCancelled, true); assert.equal(ctx.engine.state.phase, 'idle');
  } finally { ctx.clean(); }
});

test('workers keep stable IDs through update, verification and slot reuse with streamed progress', async () => {
  const updates = new Map<string, () => void>();
  let finishVerify: (() => void) | undefined;
  const ctx = setup(async (cmd, options) => {
    const name = cmd[0] === 'fake' ? cmd[1] : cmd[3];
    if (cmd[0] === 'fake') {
      options?.onLine?.('Downloading 42%', 'stdout');
      await new Promise<void>(resolve => updates.set(name, resolve));
    } else if (name === 'one') await new Promise<void>(resolve => { finishVerify = resolve; });
    return { code: 0, stdout: JSON.stringify({ dependencies: { [name]: { version: '2.0.0' } } }), stderr: '', timedOut: false, cancelled: false };
  });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  try {
    ctx.engine.setWorkers(-2);
    ctx.engine.state.tools = [tool('one', 'npm'), tool('two', 'independent'), tool('three', 'npm')];
    const task = ctx.engine.update(); await settle();
    const [one, two] = ctx.engine.state.workerSlots;
    assert.equal(one.toolId, 'one'); assert.equal(two.toolId, 'two');
    assert.equal(one.progress, 42); assert.equal(one.status, 'running');
    updates.get('one')!(); await settle();
    assert.equal(one.stage, 'verifying'); assert.equal(one.progress, undefined);
    assert.equal(two.toolId, 'two'); assert.equal(two.status, 'running');
    assert.equal(updates.has('three'), false);
    finishVerify!(); await settle();
    assert.equal(one.toolId, 'three'); assert.equal(one.id, 1); assert.equal(one.completed, 1);
    assert.equal(two.toolId, 'two'); assert.equal(two.id, 2);
    updates.get('two')!(); updates.get('three')!(); await task;
    assert.ok(ctx.engine.state.workerSlots.every(w => w.status === 'done'));
    assert.equal(ctx.engine.state.completed, 3);
  } finally { await ctx.engine.close(); ctx.clean(); }
});

test('scan subprocesses use the configured worker limit and publish checking activity', async () => {
  let active = 0, max = 0, sawChecking = false;
  const ctx = setup(async cmd => {
    active++; max = Math.max(max, active);
    await new Promise(resolve => setTimeout(resolve, 5)); active--;
    let stdout = '1.0.0';
    if (cmd[0] === 'npm' && cmd[1] === 'list') stdout = '{"dependencies":{}}';
    else if (cmd[0] === 'npm' && cmd[1] === 'prefix') stdout = 'C:\\global';
    else if (cmd[0] === 'winget') stdout = '';
    return { code: 0, stdout, stderr: '', cancelled: false, timedOut: false };
  });
  try {
    ctx.engine.setWorkers(-3);
    ctx.engine.on('change', state => { if (state.workerSlots.some((w: { stage: string; status: string }) => w.stage === 'checking' && w.status === 'running')) sawChecking = true; });
    await ctx.engine.scan();
    assert.equal(max, 1); assert.equal(sawChecking, true);
    assert.ok(ctx.engine.state.workerSlots.every(w => w.status !== 'running'));
  } finally { ctx.clean(); }
});
