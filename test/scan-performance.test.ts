import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { SessionLog } from '../src/log.js';
import type { Tool } from '../src/types.js';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', cancelled: false, timedOut: false });
const clean = (dir: string) => { assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); };
test('a burst of 2000 process lines retains every log but emits bounded TUI state changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-stream-')); let changes = 0, logs = 0;
  const engine = new Engine(freshConfig(), new SessionLog(dir), async (command, options) => {
    if (command[1] === 'update') for (let i = 0; i < 2000; i++) options?.onLine?.(`burst-line-${i}`, 'stdout');
    return ok('2.0.0');
  });
  engine.on('change', () => { changes++; }); engine.on('log', entry => { if (entry.message.startsWith('burst-line-')) logs++; });
  try {
    const tool: Tool = { id: 'demo', name: 'demo', group: 'CUSTOM', manager: 'custom', current: '1.0.0', latest: '2.0.0', status: 'outdated', selected: true, detail: '', update: ['demo', 'update'], versionCommand: ['demo', '--version'] };
    engine.state.tools = [tool]; await engine.update();
    assert.equal(tool.status, 'updated'); assert.equal(logs, 2000); assert.ok(changes < 80, `Unexpected ${changes} state changes`);
    const persisted = readFileSync(join(engine.log.directory, 'session.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(persisted.filter(e => e.message.startsWith('burst-line-')).length, 2000);
    assert.ok(engine.state.logs.length <= 1000); assert.ok(engine.state.logs.some(e => e.message === 'burst-line-1999'));
    t.diagnostic(`2000 lines; ${changes} TUI state notifications; 2000 persisted/streamed log entries`);
  } finally { await engine.close(); clean(dir); }
});
test('HTTP metadata across multiple providers shares the worker limit and publishes checking activity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-http-')); const cfg = freshConfig(); cfg.providers = ['uv', 'dotnet', 'cargo']; cfg.workers = 2;
  let active = 0, maximum = 0, sawMetadata = false;
  const engine = new Engine(cfg, new SessionLog(dir), async command => {
    if (command[0] === 'dotnet') return ok(Array.from({ length: 6 }, (_, i) => `tool${i} 1.0.0 tool${i}`).join('\n'));
    return ok(Array.from({ length: 6 }, (_, i) => `app${i} v1.0.0`).join('\n'));
  }, false, { find: name => cfg.providers.includes(name as 'uv') ? `/fake/${name}` : undefined, json: async url => {
    active++; maximum = Math.max(maximum, active);
    try { await new Promise(r => setTimeout(r, 5)); return url.includes('pypi') ? { releases: { '2.0.0': [] } } : url.includes('nuget') ? { versions: ['2.0.0'] } : { versions: [{ num: '2.0.0' }] }; }
    finally { active--; }
  } });
  engine.on('change', state => { sawMetadata ||= state.workerSlots.some((slot: { toolId: string; status: string }) => slot.toolId === 'metadata' && slot.status === 'running'); });
  try { await engine.scan(); assert.equal(maximum, 2); assert.equal(sawMetadata, true); assert.equal(engine.state.tools.length, 18); assert.ok(engine.state.tools.every(tool => tool.status === 'outdated')); }
  finally { await engine.close(); clean(dir); }
});
test('cancelling an HTTP metadata worker cancels that check without an update error or a leaked slot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-http-cancel-')); const cfg = freshConfig(); cfg.providers = ['uv']; cfg.workers = 1;
  let began!: () => void; const started = new Promise<void>(resolve => { began = resolve; });
  const engine = new Engine(cfg, new SessionLog(dir), async () => ok('demo v1.0.0'), false, {
    find: name => name === 'uv' ? '/uv' : undefined, json: async (_url, signal) => {
      began(); return new Promise((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
    },
  });
  try {
    const scanning = engine.scan(); await started; engine.cancelWorker(1); await scanning;
    assert.equal(engine.state.tools[0].status, 'cancelled'); assert.equal(engine.state.tools[0].update, undefined);
    assert.ok(engine.state.workerSlots.every(slot => slot.status !== 'running' && slot.status !== 'error'));
  } finally { await engine.close(); clean(dir); }
});
