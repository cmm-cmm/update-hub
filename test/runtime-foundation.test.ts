import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { applicationDirectory, migrateLegacy } from '../src/paths.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import { redact, sanitized } from '../src/secrets.js';
import { applyPolicy } from '../src/policy.js';
import { freshConfig, validateConfig } from '../src/config.js';
import { Engine } from '../src/engine.js';
import type { Tool, Runner } from '../src/types.js';
import { displayCommand } from '../src/process.js';
const temp = () => mkdtempSync(join(tmpdir(), 'updatehub-foundation-'));
const clean = (dir: string) => { assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); };
const tool = (): Tool => ({ id: 'npm:demo', name: 'demo', group: 'NPM', manager: 'npm', packageName: 'demo', current: '1.2.0', latest: '2.0.0', status: 'outdated', selected: true, resource: 'npm', detail: '',
  update: ['npm', 'install', '-g', 'demo@latest'], pinTemplate: ['npm', 'install', '-g', 'demo@{version}'], availableVersions: ['1.2.0', '1.2.3', '1.3.0', '2.0.0'] });
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', timedOut: false, cancelled: false });
test('central paths do not depend on cwd; legacy import preserves central preferences and history', () => {
  const dir = temp();
  try {
    assert.equal(applicationDirectory({ LOCALAPPDATA: dir }, 'win32'), join(dir, 'updatehub'));
    const old = join(dir, 'old'), target = join(dir, 'central');
    mkdirSync(join(old, '.update-hub', 'history'), { recursive: true }); mkdirSync(target);
    writeFileSync(join(old, 'update-hub.config.json'), '{"workers":7}');
    writeFileSync(join(old, '.update-hub', 'preferences.json'), '{"workers":7}');
    writeFileSync(join(old, '.update-hub', 'history', 'one.json'), '{}');
    writeFileSync(join(target, 'preferences.json'), '{"workers":3}');
    migrateLegacy(target, old); migrateLegacy(target, old);
    assert.equal(JSON.parse(readFileSync(join(target, 'preferences.json'), 'utf8')).workers, 3);
    assert.equal(JSON.parse(readFileSync(join(target, 'update-hub.config.json'), 'utf8')).workers, 7);
    assert.ok(existsSync(join(target, 'history', 'one.json')));
  } finally { clean(dir); }
});
test('patch/minor/range policies pin the highest eligible version and invalid ranges are rejected', () => {
  assert.equal(applyPolicy(tool(), { level: 'patch' }).target, '1.2.3');
  assert.equal(applyPolicy(tool(), { level: 'minor' }).target, '1.3.0');
  assert.equal(applyPolicy(tool(), { range: '>=1.2.1 <1.3' }).target, '1.2.3');
  assert.equal(applyPolicy(tool(), { range: '<1' }).status, 'held');
  const c = freshConfig(); c.policies.demo = { range: 'garbage' }; assert.throws(() => validateConfig(c), /Policy/);
});
test('two data directories share a machine resource lock while independent resources remain available', () => {
  const dir = temp();
  try {
    const first = new Store(join(dir, 'one'), join(dir, 'locks')), second = new Store(join(dir, 'two'), join(dir, 'locks'));
    const release = first.acquireResourceLock('npm');
    assert.throws(() => second.acquireResourceLock('NPM'), /phiên updatehub khác/);
    const other = second.acquireResourceLock('php:C:\\php\\php.exe'); other(); release();
    second.acquireResourceLock('npm')();
  } finally { clean(dir); }
});
test('waiting for another instance is cancellable and writes no installer command', async () => {
  const dir = temp(); let writes = 0;
  const store = new Store(join(dir, 'data'), join(dir, 'locks')), other = new Store(join(dir, 'other'), join(dir, 'locks'));
  const release = other.acquireResourceLock('npm');
  const runner: Runner = async command => { if (command[1] === 'install') writes++; return ok(); };
  const engine = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), runner, false, { store });
  try {
    engine.state.tools = [tool()]; const updating = engine.update();
    await new Promise(r => setTimeout(r, 30)); assert.equal(engine.state.workerSlots[0].stage, 'waiting');
    engine.cancel(); await updating; assert.equal(writes, 0); assert.equal(engine.state.tools[0].status, 'cancelled');
  } finally { release(); await engine.close(); clean(dir); }
});
test('two sessions in the same central directory serialize npm and skip an update completed while waiting', async () => {
  const dir = temp(); let installed = '1.2.0', writes = 0;
  let start!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; }), ready = new Promise<void>(resolve => { finish = resolve; });
  const runner: Runner = async command => {
    if (command[1] === 'install') { writes++; start(); await ready; installed = '2.0.0'; }
    return ok(JSON.stringify({ dependencies: { demo: { version: installed } } }));
  };
  const a = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), runner, false, { store: new Store(join(dir, 'data')) });
  const b = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), runner, false, { store: new Store(join(dir, 'data')) });
  try {
    a.state.tools = [tool()]; b.state.tools = [tool()];
    const first = a.updateTool('npm:demo'); await started; const second = b.updateTool('npm:demo');
    await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(b.state.workerSlots[0].stage, 'waiting');
    finish(); await Promise.all([first, second]); assert.equal(writes, 1); assert.equal(b.state.tools[0].status, 'current');
  } finally { finish(); await Promise.all([a.close(), b.close()]); clean(dir); }
});
test('journals survive reopening and block a second installer until interrupted state is inspected', async () => {
  const dir = temp(); let installed = '1.2.0', writes = 0;
  const store = new Store(join(dir, 'data'));
  const tx = store.journal.begin(tool(), 'command'); store.journal.step(tx, 'activate', 'installer started');
  const runner: Runner = async command => {
    if (command[1] === 'install') { installed = '2.0.0'; writes++; }
    return ok(JSON.stringify({ dependencies: { demo: { version: installed } } }));
  };
  const engine = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), runner, false, { store: new Store(store.directory) });
  try {
    engine.state.tools = [tool()]; await engine.update(); assert.equal(writes, 0); assert.match(engine.state.tools[0].detail, /--recover/);
    await engine.recover(tx.id); assert.equal(store.journal.list()[0].status, 'recovered');
    await engine.updateTool('npm:demo'); assert.equal(writes, 1);
    assert.ok(store.journal.list().some(t => t.status === 'complete' && t.events.some(e => e.step === 'verify')));
  } finally { await engine.close(); clean(dir); }
});
test('logs and reports redact credentials, rotate, retain operation filtering, and flush on close', () => {
  const dir = temp();
  try {
    const text = 'url=https://user:pass@example.test?token=abc123 password="super secret" --api-key xyz123 Bearer abcdef npm_abcdefghijklmnopqrstuvwxyz';
    const redacted = redact(text);
    for (const secret of ['user:pass', 'abc123', 'super secret', 'xyz123', 'abcdef', 'npm_abcdefghijklmnopqrstuvwxyz']) assert.ok(!redacted.includes(secret), secret);
    assert.deepEqual(sanitized(['cmd', '--token', 'secretvalue']), ['cmd', '--token', '[REDACTED]']);
    assert.doesNotMatch(displayCommand(['cmd', '--token', 'secretvalue', '--password', 'two words']), /secretvalue|two words/);
    const log = new SessionLog(dir, { retentionDays: 1, maxTotalMB: 1, maxFileMB: 0.001, rotations: 2 });
    for (let i = 0; i < 10; i++) { log.write('demo', 'stdout', `${i} ${'x'.repeat(300)} password=badpassword`, 'op'); log.flush(); }
    log.summary([{ ...tool(), detail: text }], 'test'); log.close();
    assert.ok(readdirSync(log.directory).includes('session.1.jsonl'));
    assert.ok(!readFileSync(join(log.directory, 'summary.json'), 'utf8').includes('super secret'));
    assert.ok(!existsSync(join(log.directory, 'owner.json')));
    const old = join(dir, '2000-01-01T00-00-00-000Z-abcdef'); mkdirSync(old); writeFileSync(join(old, 'summary.json'), '{}'); utimesSync(old, new Date(0), new Date(0));
    const next = new SessionLog(dir); next.close(); assert.ok(!existsSync(old));
  } finally { clean(dir); }
});
