import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import type { Runner, Tool } from '../src/types.js';

function fixture(run: Runner) {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-feature-'));
  const config = freshConfig(); config.providers = []; config.retryDelaySeconds = 0;
  const store = new Store(join(dir, 'data'));
  const engine = new Engine(config, new SessionLog(join(dir, 'logs')), run, false, { store, configFile: join(dir, 'config.json') });
  return { dir, store, engine, clean: async () => { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); } };
}
const t = (id: string, priority = 0): Tool => ({ id, name: id, group: 'NPM', manager: 'npm', current: '1.0.0', latest: '2.0.0', status: 'outdated', selected: true, detail: '', resource: 'npm', update: ['update', id], priority });
const success = (name: string, version = '2.0.0') => ({ code: 0, stdout: JSON.stringify({ dependencies: { [name]: { version } } }), stderr: '', cancelled: false, timedOut: false });

test('network retry is bounded, permanent failures are not retried, and high-priority tasks run first', async () => {
  const order: string[] = []; let tries = 0;
  const ctx = fixture(async cmd => {
    if (cmd[0] === 'update') {
      order.push(cmd[1]);
      if (cmd[1] === 'high' && tries++ === 0) return { ...success('high'), code: 1, stdout: '', stderr: 'ECONNRESET' };
      if (cmd[1] === 'denied') return { ...success('denied'), code: 1, stdout: '', stderr: 'EACCES permission denied' };
      return success(cmd[1]);
    }
    return success(cmd[3]);
  });
  try {
    ctx.engine.state.tools = [t('low'), t('high', 9), t('denied')];
    await ctx.engine.update();
    assert.deepEqual(order, ['high', 'high', 'low', 'denied']);
    assert.equal(ctx.engine.state.tools.find(t => t.id === 'high')?.attempts, 2);
    assert.equal(ctx.engine.state.tools.find(t => t.id === 'denied')?.attempts, 1);
    const history = ctx.store.history()[0]; assert.equal(history.status, 'error'); assert.equal(history.tools.length, 3);
    assert.equal(history.tools[0].previous, '1.0.0');
  } finally { await ctx.clean(); }
});
test('verification uses the policy target rather than requiring the unrestricted latest version', async () => {
  const ctx = fixture(async cmd => success(cmd[0] === 'update' ? cmd[1] : cmd[3]));
  try {
    ctx.engine.state.tools = [{ ...t('major'), latest: '3.0.0', target: '2.0.0' }];
    await ctx.engine.update(); assert.equal(ctx.engine.state.tools[0].status, 'updated');
  } finally { await ctx.clean(); }
});
test('saved opt-in selection survives successful updates and a restart', async () => {
  const ctx = fixture(async cmd => success(cmd[0] === 'update' ? cmd[1] : cmd[3]));
  try {
    ctx.engine.state.tools = [t('chosen')];
    ctx.engine.toggle('chosen'); ctx.engine.toggle('chosen');
    await ctx.engine.update();
    assert.equal(ctx.engine.state.tools[0].selected, false);
    assert.equal(ctx.store.preferences().selected.chosen, true);
    ctx.engine.updateSettings({ workers: 6, retries: 3 });
    const saved = JSON.parse(readFileSync(join(ctx.dir, 'config.json'), 'utf8'));
    assert.equal(saved.workers, 6); assert.equal(saved.retries, 3);
  } finally { await ctx.clean(); }
});
test('resume rescans, runs only unfinished installed tools, and resolves the old interrupted entry', async () => {
  const calls: string[] = [];
  const ctx = fixture(async cmd => { calls.push(cmd.join(' ')); return success(cmd[0] === 'update' ? cmd[1] : cmd[3]); });
  try {
    ctx.store.saveHistory({ id: 'interrupted', startedAt: '2025-01-01T00:00:00Z', kind: 'update', status: 'running', dryRun: false, demo: false, logDirectory: ctx.dir, tools: [{ ...t('unfinished'), status: 'updating' }, { ...t('already'), status: 'updated' }] });
    ctx.engine.scan = async () => { ctx.engine.state.tools = [t('unfinished'), t('already'), t('other')]; };
    await ctx.engine.resume();
    assert.deepEqual(calls.filter(c => c.startsWith('update')), ['update unfinished']);
    assert.equal(ctx.store.unfinished(), undefined);
  } finally { await ctx.clean(); }
});
test('group selection does not dispatch unrelated tools and custom groups persist', async () => {
  const ctx = fixture(async () => success('x'));
  try {
    ctx.engine.state.tools = [{ ...t('git'), group: 'CLI' }, t('npm:tool')];
    ctx.engine.selectGroup('Git tools');
    assert.equal(ctx.engine.state.tools[0].selected, true); assert.equal(ctx.engine.state.tools[1].selected, false);
    ctx.engine.addGroup('Mine', ['git']);
    assert.deepEqual(JSON.parse(readFileSync(join(ctx.dir, 'config.json'), 'utf8')).groups.Mine, ['git']);
  } finally { await ctx.clean(); }
});
test('resume reconciles tools that became current or disappeared without executing updates', async () => {
  const ctx = fixture(async () => { throw new Error('Must not update'); });
  try {
    ctx.store.saveHistory({ id: 'old', startedAt: '2025-01-01T00:00:00Z', kind: 'update', status: 'running', dryRun: false, demo: false, logDirectory: ctx.dir, tools: [{ ...t('current'), status: 'updating' }, { ...t('gone'), status: 'queued' }] });
    ctx.engine.scan = async () => { ctx.engine.state.tools = [{ ...t('current'), current: '2.0.0', status: 'current' }]; };
    await ctx.engine.resume(); assert.equal(ctx.store.unfinished(), undefined);
    assert.equal(ctx.store.history().find(h => h.id === 'old')?.status, 'running');
  } finally { await ctx.clean(); }
});
