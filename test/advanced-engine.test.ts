import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Engine } from '../src/engine.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import { freshConfig } from '../src/config.js';
import { rollbackCommand } from '../src/plan.js';
import type { Tool, Runner } from '../src/types.js';
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', cancelled: false, timedOut: false });
const packageTool = (id = 'demo'): Tool => ({ id: `npm:${id}`, name: id, packageName: id, group: 'NPM', manager: 'npm', current: '1.0.0', latest: '2.0.0', target: '2.0.0', status: 'outdated', selected: true, resource: 'npm', detail: '', update: ['npm', 'install', '-g', `${id}@latest`], pinTemplate: ['npm', 'install', '-g', `${id}@{version}`] });
function setup(runner: Runner, workers = 2) {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-advanced-')); const config = freshConfig(); config.workers = workers; config.providers = []; config.retryDelaySeconds = 0;
  const store = new Store(join(dir, 'data'));
  const engine = new Engine(config, new SessionLog(join(dir, 'logs')), runner, false, { store, find: command => command === 'npm' ? '/fake/npm' : undefined });
  return { engine, store, clean: async () => { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); } };
}
test('a reviewed plan pins the exact version, records rollback and verifies a later rollback exactly', async () => {
  let installed = '1.0.0'; const writes: string[] = [];
  const ctx = setup(async cmd => {
    if (cmd[1] === 'install') { writes.push(cmd[3]); installed = cmd[3].split('@').at(-1)!; return ok('installed'); }
    return ok(JSON.stringify({ dependencies: { demo: { version: installed } } }));
  });
  try {
    ctx.engine.state.tools = [packageTool()];
    const plan = ctx.engine.plan(); assert.equal(plan[0].command?.at(-1), 'demo@2.0.0');
    assert.equal(writes.length, 0); await ctx.engine.executePlan(plan);
    assert.equal(installed, '2.0.0'); assert.equal(ctx.store.rollbackPoint('npm:demo')?.tool.current, '1.0.0');
    assert.equal(ctx.engine.rollbackInfo('npm:demo').supported, true);
    const rollback = ctx.engine.rollbackPlan('npm:demo'); assert.equal(rollback[0].tool.target, '1.0.0');
    await ctx.engine.executePlan(rollback);
    assert.equal(installed, '1.0.0'); assert.equal(ctx.engine.state.tools[0].status, 'rolled-back');
    assert.deepEqual(writes, ['demo@2.0.0', 'demo@1.0.0']);
    assert.ok(ctx.store.history().some(h => h.kind === 'rollback'));
    assert.equal(ctx.engine.rollbackInfo('npm:demo').supported, false);
  } finally { await ctx.clean(); }
});
test('plan validation rejects changed commands, deselected rows never run, and preflight blocks an external version change', async () => {
  let writes = 0;
  const ctx = setup(async cmd => { if (cmd[1] === 'install') writes++; return ok(JSON.stringify({ dependencies: { demo: { version: '3.0.0' } } })); });
  try {
    ctx.engine.state.tools = [packageTool()];
    const forged = ctx.engine.plan(); forged[0].command = ['unexpected', 'command'];
    await assert.rejects(ctx.engine.executePlan(forged), /thay đổi/);
    const none = ctx.engine.plan(); none[0].selected = false;
    await assert.rejects(ctx.engine.executePlan(none), /Chưa chọn/);
    await ctx.engine.executePlan(ctx.engine.plan());
    assert.equal(writes, 0); assert.equal(ctx.engine.state.tools[0].status, 'error');
    assert.match(ctx.engine.state.tools[0].detail, /đã đổi/);
  } finally { await ctx.clean(); }
});
test('direct update, Update All, retry and Fix never dispatch stale self rows', async () => {
  let processes = 0; const ctx = setup(async () => { processes++; throw new Error('Self must not run'); });
  try {
    ctx.engine.state.tools = [{ ...packageTool('cli-update-hub'), status: 'error', detail: 'HTTP 404' }];
    assert.deepEqual(ctx.engine.planAll(), []); assert.deepEqual(ctx.engine.repairPlan(), []);
    await ctx.engine.updateTool('npm:cli-update-hub'); await ctx.engine.updateAll(); await ctx.engine.retryFailed();
    assert.equal(processes, 0);
  } finally { await ctx.clean(); }
});
test('rollback adapters include the manager-specific downgrade flags and reject unsupported native sources', () => {
  const t = packageTool(); t.manager = 'dotnet'; t.pinTemplate = ['dotnet', 'tool', 'update', '-g', 'demo', '--version', '{version}'];
  assert.ok(rollbackCommand(t, '1.0.0')?.includes('--allow-downgrade'));
  t.manager = 'cargo'; assert.ok(rollbackCommand(t, '1.0.0')?.includes('--force'));
  t.manager = 'native'; assert.equal(rollbackCommand(t, '1.0.0'), undefined);
  assert.equal(rollbackCommand(packageTool(), '1.0.0;bad'), undefined);
});
test('cancel one worker leaves independent workers running; paused queues can resize and reprioritize', async () => {
  const pending = new Map<string, () => void>(); const started: string[] = [];
  const ctx = setup(async (cmd, options) => {
    if (cmd[0] === 'job') {
      started.push(cmd[1]);
      return new Promise(resolve => {
        pending.set(cmd[1], () => resolve(ok()));
        options!.signal!.addEventListener('abort', () => resolve({ ...ok(), code: -1, cancelled: true }), { once: true });
      });
    }
    return ok(JSON.stringify({ dependencies: { [cmd[3]]: { version: '2.0.0' } } }));
  });
  try {
    ctx.engine.state.tools = ['one', 'two', 'three', 'four'].map(id => ({ ...packageTool(id), id, name: id, packageName: id, resource: id, update: ['job', id] }));
    const running = ctx.engine.update(); await settle();
    ctx.engine.pauseQueue(); ctx.engine.cancelWorker(1); await settle();
    assert.equal(ctx.engine.state.tools[0].status, 'cancelled'); assert.equal(ctx.engine.state.tools[1].status, 'updating');
    assert.deepEqual(started, ['one', 'two']);
    ctx.engine.cancelQueued('three'); await ctx.engine.changePolicy('four', { priority: 9 });
    ctx.engine.setWorkers(-1); ctx.engine.pauseQueue(); await settle();
    assert.deepEqual(started, ['one', 'two']);
    pending.get('two')!(); await settle(); assert.deepEqual(started, ['one', 'two', 'four']);
    pending.get('four')!(); await running;
    assert.equal(ctx.engine.state.completed, 4); assert.equal(ctx.engine.state.tools[2].status, 'cancelled');
    assert.ok(ctx.engine.state.workerSlots.every(w => w.id <= 1));
  } finally { for (const finish of pending.values()) finish(); ctx.engine.cancel(); await ctx.clean(); }
});
test('cache preserves fresh installed versions, supports forced refresh, and labels stale fallback', async () => {
  let installed = '1.0.0', calls = 0, offline = false;
  const ctx = setup(async cmd => {
    if (cmd[1] === 'prefix') return ok('/global');
    if (cmd[1] === 'list') return ok(JSON.stringify({ dependencies: { demo: { version: installed } } }));
    if (cmd[1] === 'view') { calls++; return offline ? { ...ok(), code: 1, stderr: 'ECONNRESET network unavailable' } : ok('"2.0.0"'); }
    throw new Error(`Unexpected ${cmd.join(' ')}`);
  });
  try {
    await ctx.engine.scan(); assert.equal(calls, 1); assert.equal(ctx.engine.state.tools[0].cache?.source, 'live');
    installed = '1.5.0'; await ctx.engine.scan(); assert.equal(calls, 1);
    assert.equal(ctx.engine.state.tools[0].current, '1.5.0'); assert.equal(ctx.engine.state.tools[0].cache?.source, 'cache');
    await ctx.engine.scan(true); assert.equal(calls, 2);
    offline = true; await ctx.engine.scan(true); assert.equal(ctx.engine.state.tools[0].cache?.source, 'stale'); assert.equal(ctx.engine.state.tools[0].latest, '2.0.0');
  } finally { await ctx.clean(); }
});
