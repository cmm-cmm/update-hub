import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Engine } from '../src/engine.js';
import { SessionLog } from '../src/log.js';
import { Store } from '../src/store.js';
import { freshConfig } from '../src/config.js';
import { suggestRepair } from '../src/repair.js';
import { discoverProviders, providerUpdate } from '../src/providers.js';
import type { Tool, Runner } from '../src/types.js';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', cancelled: false, timedOut: false });
const tool = (name = 'demo'): Tool => ({ id: `npm:${name}`, name, packageName: name, manager: 'npm', group: 'NPM', resource: 'npm', status: 'error', selected: false,
  current: '1.0.0', latest: '2.0.0', target: '2.0.0', detail: 'npm error EINTEGRITY checksum failed', update: ['npm', 'install', '-g', `${name}@latest`], pinTemplate: ['npm', 'install', '-g', `${name}@{version}`] });
function setup(runner: Runner) {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-repair-'));
  const store = new Store(join(dir, 'data')); const config = freshConfig(); config.retries = 0;
  const engine = new Engine(config, new SessionLog(join(dir, 'logs')), runner, false, { store });
  return { engine, store, clean: async () => { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); } };
}
test('direct update targets only the cursor ID, pins and verifies it; Update All includes other eligible tools and skips held ones', async () => {
  const installed: Record<string, string> = { one: '1.0.0', two: '1.0.0', held: '1.0.0' }; const writes: string[] = [];
  const ctx = setup(async cmd => {
    if (cmd[1] === 'install') { const [name, target] = cmd[3].split('@'); installed[name] = target; writes.push(cmd[3]); return ok('installed'); }
    return ok(JSON.stringify({ dependencies: Object.fromEntries(Object.entries(installed).map(([name, version]) => [name, { version }])) }));
  });
  try {
    ctx.engine.state.tools = [{ ...tool('one'), selected: false }, { ...tool('two'), selected: true }, { ...tool('held'), status: 'held', selected: true }];
    await ctx.engine.updateTool('npm:one');
    assert.deepEqual(writes, ['one@2.0.0']); assert.equal(ctx.engine.state.tools[0].status, 'updated'); assert.equal(installed.two, '1.0.0');
    await ctx.engine.updateAll(); assert.deepEqual(writes, ['one@2.0.0', 'two@2.0.0']); assert.equal(installed.held, '1.0.0');
    await ctx.engine.updateTool('npm:held'); await ctx.engine.updateTool('absent'); assert.equal(writes.length, 2);
    assert.ok(ctx.store.history().some(h => h.tools.some(t => t.id === 'npm:one' && t.status === 'updated')));
  } finally { await ctx.clean(); }
});
test('Update All ignores saved selection and filters, leaves policies and selection intact while reviewing', async () => {
  const ctx = setup(async () => { throw new Error('Preview must not execute'); });
  try {
    ctx.engine.state.tools = [tool('one'), tool('two'), { ...tool('held'), status: 'held' }, { ...tool('managed'), status: 'managed' }, { ...tool('missing'), status: 'missing' }, { ...tool('current'), status: 'current' }];
    ctx.engine.savePreferences({ query: 'one', group: 'AI CLI', filter: 'selected', selected: { 'npm:two': false } });
    assert.equal(ctx.engine.plan().length, 0);
    assert.deepEqual(ctx.engine.planAll().map(p => p.tool.id), ['npm:one', 'npm:two']);
    assert.ok(ctx.engine.state.tools.every(t => !t.selected)); assert.equal(ctx.store.preferences().query, 'one');
    await ctx.engine.executePlan(ctx.engine.planAll(), true);
    assert.deepEqual(ctx.engine.state.tools.slice(0, 2).map(t => t.status), ['dry-run', 'dry-run']);
    assert.equal(ctx.engine.state.tools[2].status, 'held');
  } finally { await ctx.clean(); }
});
test('npm cache repair runs before the pinned update and records steps, worker stage, verification and history', async () => {
  const calls: string[][] = []; let installed = '1.0.0'; let sawFix = false;
  const ctx = setup(async cmd => { calls.push([...cmd]); if (cmd[1] === 'install') installed = '2.0.0'; return ok(cmd[1] === 'list' ? JSON.stringify({ dependencies: { demo: { version: installed } } }) : 'complete'); });
  try {
    ctx.engine.state.tools = [tool()]; ctx.engine.on('change', state => { sawFix ||= state.workerSlots.some((w: { stage: string }) => w.stage === 'repairing'); });
    const plan = ctx.engine.repairPlan(); assert.equal(plan[0].command?.at(-1), 'demo@2.0.0');
    await ctx.engine.executePlan(plan);
    assert.deepEqual(calls.map(c => c[1]), ['list', 'cache', 'install', 'list']);
    assert.deepEqual(calls[1], ['npm', 'cache', 'verify']); assert.equal(sawFix, true);
    assert.equal(ctx.engine.state.tools[0].status, 'updated'); assert.equal(ctx.engine.repairOptions().length, 0);
    assert.equal(ctx.store.history().find(h => h.kind === 'update')?.tools[0].repair?.kind, 'npm-cache');
    assert.ok(ctx.engine.state.logs.some(l => l.message.includes('[repair] Process exit: 0')));
    assert.equal(ctx.engine.state.tools[0].repair, undefined);
  } finally { await ctx.clean(); }
});
test('repair dry-run logs maintenance and updater without executing; forged maintenance is rejected', async () => {
  const ctx = setup(async () => { throw new Error('Must not execute'); });
  try {
    ctx.engine.state.tools = [tool()];
    const forged = ctx.engine.repairPlan(); forged[0].repair!.commands = [['npm', 'cache', 'clean', '--force']];
    await assert.rejects(ctx.engine.executePlan(forged), /Phương án sửa lỗi/);
    await ctx.engine.executePlan(ctx.engine.repairPlan(), true);
    assert.equal(ctx.engine.state.tools[0].status, 'dry-run');
    assert.ok(ctx.engine.state.logs.some(l => l.message.includes('npm cache verify')));
    assert.equal(ctx.store.rollbackPoint('npm:demo'), undefined);
  } finally { await ctx.clean(); }
});
test('failed or cancelled maintenance never starts the update', async () => {
  for (const cancel of [false, true]) {
    const calls: string[] = [];
    const ctx = setup(async (cmd, options) => {
      calls.push(cmd[1]);
      if (cmd[1] === 'cache') {
        if (cancel) { ctx.engine.cancelWorker(1); assert.equal(options?.signal?.aborted, true); return { ...ok(), code: -1, cancelled: true }; }
        return { ...ok(), code: 1, stderr: 'cache verify failed' };
      }
      return ok(JSON.stringify({ dependencies: { demo: { version: '1.0.0' } } }));
    });
    try {
      ctx.engine.state.tools = [tool()]; await ctx.engine.executePlan(ctx.engine.repairPlan());
      assert.deepEqual(calls, ['list', 'cache']); assert.equal(ctx.engine.state.tools[0].status, cancel ? 'cancelled' : 'error');
    } finally { await ctx.clean(); }
  }
});
test('repair recognizes known failures but never bypasses permissions, authentication, PATH conflicts or policies', () => {
  assert.equal(suggestRepair(tool(), 'ECONNRESET network').repair?.kind, 'retry');
  assert.equal(suggestRepair({ ...tool(), manager: 'winget' }, '0x8a15000f source data is missing').repair?.kind, 'winget-source');
  for (const error of ['EPERM cache integrity', 'EBUSY file locked', '401 unauthorized network', 'certificate expired network', 'Updater kết thúc nhưng PATH vẫn chạy 1.0.0', 'unrecognized failure']) assert.equal(suggestRepair(tool(), error).repair, undefined, error);
  assert.equal(suggestRepair({ ...tool(), status: 'held' }, 'EINTEGRITY').repair, undefined);
});
test('restart restores the last actual update error, while success, changed source/version and demo errors suppress it', async () => {
  const ctx = setup(async () => ok());
  const save = (id: string, snapshot: Tool, demo = false) => ctx.store.saveHistory({ id, startedAt: id, status: 'complete', kind: 'update', demo, dryRun: false, logDirectory: '', tools: [snapshot] });
  try {
    const current = { ...tool(), status: 'outdated' as const, detail: 'fresh scan' }; ctx.engine.state.tools = [current];
    save('2026-01-01', tool()); assert.equal(ctx.engine.repairPlan().length, 1);
    current.current = '1.1.0'; assert.equal(ctx.engine.repairPlan().length, 0); current.current = '1.0.0';
    current.manager = 'pnpm'; assert.equal(ctx.engine.repairPlan().length, 0); current.manager = 'npm';
    save('2026-01-02', { ...tool(), status: 'updated' }); assert.equal(ctx.engine.repairOptions().length, 0);
    save('2026-01-03', tool(), true); assert.equal(ctx.engine.repairOptions().length, 0);
  } finally { await ctx.clean(); }
});
test('pnpm self discovery reads the active executable rather than stale global inventory and uses self-update', async () => {
  const config = freshConfig(); config.providers = ['pnpm']; const calls: string[][] = [];
  const tools = await discoverProviders({ config, signal: new AbortController().signal, find: () => '/fake/pnpm', log: () => {}, progress: () => {},
    run: async cmd => { calls.push([...cmd]); return ok(cmd[1] === 'list' ? JSON.stringify([{ dependencies: { '@pnpm/exe': { version: '10.0.0' } } }]) : cmd[1] === '--version' ? '12.6.0\n' : '"12.16.1"'); } });
  assert.equal(tools[0].current, '12.6.0'); assert.equal(tools[0].inventory, undefined); assert.equal(tools[0].status, 'outdated');
  assert.deepEqual(tools[0].versionCommand, ['pnpm', '--version']); assert.deepEqual(tools[0].update, ['pnpm', 'self-update', 'latest']);
  assert.ok(calls.some(c => c[1] === 'view' && c[2] === 'pnpm'));
  assert.equal(suggestRepair(tools[0], 'ERR_PNPM_GLOBAL_PNPM_INSTALL Use pnpm self-update').repair?.kind, 'pnpm-self');
});
test('pnpm self repair waits for other pnpm packages and verifies its executable after the pinned update', async () => {
  let installed = '1.0.0', otherVersion = '1.0.0'; const calls: string[][] = [];
  const ctx = setup(async cmd => { calls.push([...cmd]); if (cmd[1] === 'self-update') installed = cmd[2]; if (cmd[1] === 'add') otherVersion = '2.0.0'; return ok(cmd[1] === '--version' ? installed : JSON.stringify([{ dependencies: { other: { version: otherVersion } } }])); });
  try {
    const self: Tool = { ...tool('@pnpm/exe'), id: 'pnpm:@pnpm/exe', manager: 'pnpm', group: 'PNPM', resource: 'pnpm', detail: 'ERR_PNPM_GLOBAL_PNPM_INSTALL', versionCommand: ['pnpm', '--version'], ...providerUpdate('pnpm', { name: '@pnpm/exe', version: '1.0.0' }) };
    const other: Tool = { ...tool('other'), id: 'pnpm:other', manager: 'pnpm', group: 'PNPM', resource: 'pnpm', status: 'outdated', inventory: 'pnpm', versionCommand: ['pnpm', 'list', '-g', '--json'], ...providerUpdate('pnpm', { name: 'other', version: '1.0.0' }) };
    ctx.engine.state.tools = [self, other];
    const plan = ctx.engine.planAll(); plan[0].repair = ctx.engine.repairPlan()[0].repair;
    await ctx.engine.executePlan(plan);
    assert.ok(calls.findIndex(c => c[1] === 'add') < calls.findIndex(c => c[1] === 'self-update'));
    assert.deepEqual(calls.find(c => c[1] === 'self-update'), ['pnpm', 'self-update', '2.0.0']);
    assert.equal(self.status, 'updated'); assert.equal(self.current, '2.0.0');
  } finally { await ctx.clean(); }
});
