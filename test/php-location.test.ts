import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizePhpPath, locatePhp } from '../src/php-location.js';
import { Engine } from '../src/engine.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import { freshConfig, loadConfig } from '../src/config.js';
import { discoverPhp } from '../src/php.js';
import type { Runner } from '../src/types.js';
const info = 'PHP Version => 8.5.9\nPHP API => 20250925\nZend Extension => 420250925\nPHP Extension Build => API20250925,TS,VS17\nZend Extension Build => API420250925,TS,VS17\nArchitecture => x64\nThread Safety => enabled\nCompiler => Visual C++ 2022\nDebug Build => no\n';
const ok = (stdout: string) => ({ code: 0, stdout, stderr: '', cancelled: false, timedOut: false });
function setup() {
  const directory = mkdtempSync(join(tmpdir(), 'updatehub-php-path-'));
  const first = join(directory, 'first portable PHP'), second = join(directory, 'other PHP');
  for (const root of [first, second]) { mkdirSync(join(root, 'config'), { recursive: true }); mkdirSync(join(root, 'ext')); writeFileSync(join(root, 'php.exe'), 'fake'); writeFileSync(join(root, 'config', 'php.ini'), 'extension_dir=ext'); }
  const shim = join(directory, 'php.cmd'); writeFileSync(shim, 'fake wrapper');
  const calls: string[][] = []; let active = join(first, 'php.exe');
  const runner: Runner = async command => {
    calls.push(command); const executable = command[0] === shim ? join(first, 'php.exe') : command[0];
    if (command.includes('--ini')) return ok(`Configuration File (php.ini) Path:\nLoaded Configuration File: ${join(first, 'config', 'php.ini')}\nAdditional .ini files parsed: (none)`);
    if (command.includes('-i')) return ok(info);
    if (command.includes('-c')) return ok(JSON.stringify({ version: '8.5.9', binary: executable, ini: command[command.indexOf('-c') + 1], extdir: join(first, 'ext'), scanned: false, modules: ['Core'], zend: [] }));
    return ok(JSON.stringify({ binary: executable }));
  };
  return { directory, first, second, shim, calls, runner, find: (name: string) => name === 'php' ? active : undefined, setActive: (value: string) => { active = value; },
    clean: () => { assert.ok(!relative(tmpdir(), directory).startsWith('..')); rmSync(directory, { recursive: true, force: true }); } };
}
const metadata = { '8.5': { version: '8.5.12-1', 'ts-vs17-x64': { zip: { path: 'php-8.5.12-1-Win32-vs17-x64.zip', sha256: 'a'.repeat(64) } } } };
test('PHP paths accept quotes, spaces, environment variables and executable directories', () => {
  const ctx = setup();
  try {
    assert.equal(normalizePhpPath('"%php_home%"', { PHP_HOME: ctx.first }), join(ctx.first, 'php.exe'));
    assert.equal(normalizePhpPath(`'${join(ctx.first, 'php.exe')}'`), join(ctx.first, 'php.exe'));
    assert.throws(() => normalizePhpPath('%MISSING%\\php.exe', {}), /chưa được khai báo/);
    const file = join(ctx.directory, 'config.json'); writeFileSync(file, JSON.stringify({ php: { enabled: true, source: 'portable', executable: `"${ctx.first}"`, ini: join(ctx.first, 'config') } }));
    assert.equal(loadConfig(file).php?.executable, join(ctx.first, 'php.exe'));
    assert.equal(loadConfig(file).php?.ini, join(ctx.first, 'config', 'php.ini'));
  } finally { ctx.clean(); }
});
test('PATH wrapper resolves PHP_BINARY and its loaded INI without probing a second runtime', async () => {
  const ctx = setup();
  try {
    ctx.setActive(ctx.shim);
    const profile = await locatePhp('auto', ctx.runner, new AbortController().signal, ctx.find);
    assert.equal(profile.executable, join(ctx.first, 'php.exe')); assert.equal(profile.ini, join(ctx.first, 'config', 'php.ini'));
    assert.ok(ctx.calls.every(command => !command[0].startsWith(ctx.second)));
    const tool = await discoverPhp(profile, ctx.runner, new AbortController().signal, async () => metadata);
    assert.equal(tool?.status, 'outdated', tool?.detail); assert.equal(tool?.current, '8.5.9');
  } finally { ctx.clean(); }
});
test('first application scan pins the active PATH PHP and retains it when PATH later changes', async () => {
  const ctx = setup(), configFile = join(ctx.directory, 'app.json');
  const engine = new Engine(freshConfig(), new SessionLog(join(ctx.directory, 'logs')), ctx.runner, false,
    { store: new Store(join(ctx.directory, 'data')), configFile, find: ctx.find, autoPhp: true, json: async () => metadata });
  try {
    await engine.scan(); assert.equal(engine.config.php?.executable, join(ctx.first, 'php.exe'));
    assert.equal(engine.state.tools.find(tool => tool.id === 'php')?.status, 'outdated');
    assert.equal(JSON.parse(readFileSync(configFile, 'utf8')).php.executable, join(ctx.first, 'php.exe'));
    ctx.setActive(join(ctx.second, 'php.exe')); await engine.scan();
    assert.equal(engine.state.tools.find(tool => tool.id === 'php')?.path, join(ctx.first, 'php.exe'));
    assert.ok(ctx.calls.every(command => !command[0].startsWith(ctx.second)));
  } finally { await engine.close(); ctx.clean(); }
});
test('explicit disabled or missing PHP profiles do not silently switch to the PHP in PATH', async () => {
  const ctx = setup();
  try {
    for (const enabled of [false, true]) {
      const config = freshConfig(); config.php = { enabled, source: 'portable', executable: join(ctx.directory, 'missing', 'php.exe') };
      const engine = new Engine(config, new SessionLog(join(ctx.directory, 'logs')), ctx.runner, false, { find: ctx.find, autoPhp: true });
      try {
        await engine.scan(); assert.equal(engine.config.php?.executable, config.php.executable);
        if (enabled) { assert.equal(engine.state.tools.find(tool => tool.id === 'php')?.status, 'missing'); assert.match(engine.state.message, /S → P/); }
        else assert.ok(!engine.state.tools.some(tool => tool.id === 'php'));
      } finally { await engine.close(); }
    }
    assert.equal(ctx.calls.length, 0);
  } finally { ctx.clean(); }
});
test('PHP without php.ini remains recognized with a version and a specific held reason', async () => {
  const ctx = setup();
  try {
    const runner: Runner = (command, options) => command.includes('--ini') ? Promise.resolve(ok('Loaded Configuration File: (none)')) : ctx.runner(command, options);
    const tool = await discoverPhp({ enabled: true, source: 'portable', executable: join(ctx.first, 'php.exe') }, runner, new AbortController().signal, async () => metadata);
    assert.equal(tool?.current, '8.5.9'); assert.equal(tool?.status, 'held'); assert.match(tool?.detail ?? '', /php.ini/);
  } finally { ctx.clean(); }
});
test('legacy profiles without ini use the actual loaded INI instead of assuming runtime/php.ini', async () => {
  const ctx = setup();
  try {
    const tool = await discoverPhp({ enabled: true, source: 'portable', executable: join(ctx.first, 'php.exe') }, ctx.runner, new AbortController().signal, async () => metadata);
    assert.equal(tool?.status, 'outdated', tool?.detail); assert.equal(tool.php?.ini, join(ctx.first, 'config', 'php.ini'));
  } finally { ctx.clean(); }
});
