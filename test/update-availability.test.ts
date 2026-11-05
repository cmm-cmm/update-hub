import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { discover } from '../src/discovery.js';
import { discoverProviders } from '../src/providers.js';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { SessionLog } from '../src/log.js';
import { Store } from '../src/store.js';
import { canUpdate, type Runner, type Tool } from '../src/types.js';
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '', cancelled: false, timedOut: false });
const config = () => ({ ...freshConfig(), providers: [] });
const discoverNpm = (run: Runner) => discover({ config: config(), run, signal: new AbortController().signal, find: name => name === 'npm' ? '/npm' : undefined, log: () => {}, progress: () => {} });
test('local file/link/git and private npm packages stay visible without registry queries or update commands', async () => {
  const prefix = mkdtempSync(join(tmpdir(), 'updatehub-private-'));
  try {
    mkdirSync(join(prefix, 'node_modules', 'private-cli'), { recursive: true }); writeFileSync(join(prefix, 'node_modules', 'private-cli', 'package.json'), '{"private":true}');
    const queries: string[] = [];
    const tools = await discoverNpm(async cmd => {
      if (cmd[1] === 'list') return ok(JSON.stringify({ dependencies: {
        'file-cli': { version: '1.0.0', resolved: 'file:D:/dev/file-cli' }, 'linked-cli': { version: '2.0.0', link: true },
        'git-cli': { version: '1.0.0', resolved: 'git+https://example.test/tool.git' }, 'legacy-local': { version: '1.0.0', _from: 'legacy-local@file:D:/dev/legacy' }, 'private-cli': { version: '1.0.0' }, published: { version: '1.0.0' },
      } }));
      if (cmd[1] === 'prefix') return ok(prefix);
      queries.push(cmd[2]); return ok('"2.0.0"');
    });
    assert.deepEqual(queries, ['published']); assert.equal(tools.length, 6);
    for (const tool of tools.filter(t => t.name !== 'published')) { assert.equal(tool.status, 'unavailable'); assert.equal(tool.update, undefined); assert.equal(canUpdate(tool), false); assert.match(tool.detail, /không khả dụng/); }
    assert.equal(tools.find(t => t.name === 'published')?.status, 'outdated');
  } finally { assert.ok(!relative(tmpdir(), prefix).startsWith('..')); rmSync(prefix, { recursive: true, force: true }); }
});
for (const [reason, output, expected] of [
  ['not published', { ...ok(), code: 1, stderr: 'npm error code E404 Not Found' }, 'unavailable'],
  ['missing target', { ...ok(), code: 1, stderr: 'npm error code ETARGET No matching version found' }, 'unavailable'],
  ['no release', ok('null'), 'unavailable'],
  ['network', { ...ok(), code: 1, stderr: 'ECONNRESET' }, 'check-failed'],
  ['auth', { ...ok(), code: 1, stderr: 'HTTP 403 Forbidden' }, 'check-failed'],
  ['invalid metadata', ok('{bad-json'), 'check-failed'],
] as const) test(`npm ${reason} is not an update error and cannot be selected for updating`, async () => {
  const tools = await discoverNpm(async cmd => cmd[1] === 'list' ? ok('{"dependencies":{"demo":{"version":"1.0.0"}}}') : cmd[1] === 'prefix' ? ok('/missing-global') : output);
  assert.equal(tools[0].status, expected); assert.equal(tools[0].current, '1.0.0'); assert.equal(canUpdate(tools[0]), false); assert.equal(tools[0].selected, false);
});
test('partial npm inventory survives ELSPROBLEMS and a failed prefix lookup', async () => {
  for (const prefixOk of [true, false]) {
    const tools = await discoverNpm(async cmd => cmd[1] === 'list' ? { ...ok('{"dependencies":{"demo":{"version":"1.0.0"}}}'), code: 1, stderr: 'ELSPROBLEMS' } : cmd[1] === 'prefix' ? prefixOk ? ok('/global') : { ...ok(), code: 1, stderr: 'prefix unavailable' } : ok('"2.0.0"'));
    assert.equal(tools[0].status, prefixOk ? 'outdated' : 'check-failed'); assert.equal(tools[0].name, 'demo');
  }
});
test('pnpm local packages and missing/empty registry releases are unavailable rather than ready/error', async () => {
  const cfg = freshConfig(); cfg.providers = ['pnpm']; const queries: string[] = [];
  const tools = await discoverProviders({ config: cfg, signal: new AbortController().signal, find: () => '/pnpm', log: () => {}, progress: () => {}, run: async cmd => {
    if (cmd[1] === 'list') return ok(JSON.stringify([{ dependencies: { local: { version: '1.0.0', resolved: 'file:../local' }, absent: { version: '1.0.0' } } }]));
    queries.push(cmd[2]); return { ...ok(), code: 1, stderr: 'E404' };
  } });
  assert.deepEqual(queries, ['absent']); assert.ok(tools.every(t => t.status === 'unavailable' && !canUpdate(t)));
  const uv = await discoverProviders({ config: { ...cfg, providers: ['uv'] }, signal: new AbortController().signal, find: () => '/uv', log: () => {}, progress: () => {}, run: async () => ok('app v1.0.0'), json: async () => ({ releases: {} }) });
  assert.equal(uv[0].status, 'unavailable');
});
test('npm registry misses are cached and refresh retries them; update failure remains ERROR', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-metadata-')); let queries = 0, installs = 0;
  const engine = new Engine(config(), new SessionLog(join(dir, 'logs')), async cmd => {
    if (cmd[1] === 'list') return ok('{"dependencies":{"demo":{"version":"1.0.0"}}}');
    if (cmd[1] === 'prefix') return ok('/missing-global');
    if (cmd[1] === 'install') { installs++; return { ...ok(), code: 1, stderr: 'EACCES update failed' }; }
    queries++; return { ...ok(), code: 1, stderr: 'E404 Not Found' };
  }, false, { store: new Store(join(dir, 'data')), find: name => name === 'npm' ? '/npm' : undefined });
  try {
    await engine.scan(); await engine.scan(); assert.equal(queries, 1); assert.equal(engine.state.tools[0].status, 'unavailable');
    await engine.updateAll(); assert.equal(installs, 0); assert.ok(engine.state.workerSlots.every(slot => slot.status !== 'error'));
    await engine.scan(true); assert.equal(queries, 2);
    engine.state.tools = [{ id: 'npm:demo', name: 'demo', packageName: 'demo', group: 'NPM', manager: 'npm', current: '1.0.0', latest: '2.0.0', status: 'outdated', selected: true, detail: '', update: ['npm', 'install', '-g', 'demo@2.0.0'] }];
    await engine.update(); assert.equal(installs, 1); assert.equal(engine.state.tools[0].status, 'error');
  } finally { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
test('WinGet no applicable upgrade is unavailable after verification instead of a stale-target update error', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-no-upgrade-'));
  const engine = new Engine(config(), new SessionLog(dir), async command => command[0] === 'winget' ? { ...ok(), code: 0x8a15002b } : ok('1.0.0'));
  try {
    engine.state.tools = [{ id: 'git', name: 'Git', manager: 'winget', group: 'CLI', current: '1.0.0', latest: '2.0.0', status: 'ready', selected: true, detail: '', update: ['winget', 'upgrade'], versionCommand: ['git', '--version'] }];
    await engine.update(); assert.equal(engine.state.tools[0].status, 'unavailable'); assert.equal(engine.state.tools[0].current, '1.0.0');
  } finally { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
