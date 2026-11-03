import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, renameSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { discoverPhp, compatibleBuild, parsePhpBuild, selectPhpRelease, extractPhp, restorePhp, updatePhp, downloadPhp } from '../src/php.js';
import { Engine } from '../src/engine.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import { freshConfig } from '../src/config.js';
import { applyPolicy } from '../src/policy.js';
import type { PhpConfig, Runner, Tool } from '../src/types.js';
const info = (version: string, abi = '20250925') => `PHP Version => ${version}\nPHP API => ${abi}\nZend Extension => 420250925\nPHP Extension Build => API${abi},TS,VS17\nZend Extension Build => API420250925,TS,VS17\nArchitecture => x64\nThread Safety => enabled\nCompiler => Visual C++ 2022\nDebug Build => no\n`;
type FakeRuntime = { version: string; abi?: string };
async function setup(options: { badChecksum?: boolean; badAbi?: boolean; stageWarning?: boolean; activationFailure?: boolean; missingModule?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-php-'));
  const root = join(dir, 'configured'), other = join(dir, 'other'); mkdirSync(join(root, 'ext'), { recursive: true }); mkdirSync(other);
  writeFileSync(join(root, 'php.exe'), JSON.stringify({ version: '8.5.9' })); writeFileSync(join(other, 'php.exe'), 'other-untouched');
  writeFileSync(join(root, 'ext', 'php_curl.dll'), 'old-bundled'); writeFileSync(join(root, 'ext', 'php_custom.dll'), 'thirdparty-compatible'); writeFileSync(join(root, 'ext', 'wrong_x86.dll'), 'unused');
  writeFileSync(join(root, 'php.ini'), `extension=curl\nextension=php_custom\nextension_dir="${join(root, 'ext')}"\n`);
  const bytes = zipSync({ 'php.exe': strToU8(JSON.stringify({ version: '8.5.12', abi: options.badAbi ? 'WRONG' : undefined })), 'ext/php_curl.dll': strToU8('new-bundled'), 'php8ts.dll': strToU8('new-core') });
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const metadata = { '8.5': { version: '8.5.12-1', 'ts-vs17-x64': { zip: { path: 'php-8.5.12-1-Win32-vs17-x64.zip', sha256: options.badChecksum ? '0'.repeat(64) : sha256 } } } };
  const calls: string[][] = [];
  const runner: Runner = async command => {
    calls.push([...command]);
    const exe = command[0]; const data = JSON.parse(readFileSync(exe, 'utf8')) as FakeRuntime;
    const result = (stdout = '', stderr = '') => ({ code: 0, stdout, stderr, cancelled: false, timedOut: false });
    if (command.includes('-i')) return result(info(data.version, data.abi));
    if (command.includes('-v')) return result(`PHP ${data.version} (cli)`);
    const stage = dirname(exe).includes('.updatehub-php-');
    if (options.stageWarning && stage || options.activationFailure && !stage && data.version === '8.5.12') return result('', 'PHP Warning: extension startup failed');
    const ini = command[command.indexOf('-c') + 1];
    const text = readFileSync(ini, 'utf8');
    const extdir = [...text.matchAll(/^extension_dir="([^"]+)"/gm)].at(-1)?.[1] ?? join(dirname(exe), 'ext');
    const modules = ['Core', 'curl']; if (existsSync(join(extdir, 'php_custom.dll')) && !(options.missingModule && stage)) modules.push('custom');
    return result(JSON.stringify({ version: data.version, binary: exe, ini, scanned: false, extdir, modules, zend: [] }));
  };
  const profile: PhpConfig = { enabled: true, executable: join(root, 'php.exe'), source: 'portable', requiredExtensions: ['custom'] };
  const config = freshConfig(); config.php = profile; config.includeNpm = false; config.providers = [];
  const store = new Store(join(dir, 'data')), log = new SessionLog(join(dir, 'logs'));
  const engine = new Engine(config, log, runner, false, { store, find: () => undefined, json: async () => metadata, phpDownload: async (_url, signal) => { signal.throwIfAborted(); return bytes; } });
  await engine.scan();
  return { dir, root, other, profile, bytes, metadata, engine, store, runner, calls,
    clean: async () => { await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); } };
}
test('PHP inventory exposes only the configured executable and respects official vendor revisions', async () => {
  const ctx = await setup();
  try {
    assert.deepEqual(ctx.engine.state.tools.map(t => t.id), ['php']);
    const tool = ctx.engine.state.tools[0]; assert.equal(tool.path, ctx.profile.executable); assert.equal(tool.latest, '8.5.12');
    assert.equal(tool.php?.archive?.packageVersion, '8.5.12-1'); assert.equal(tool.target, '8.5.12');
    const plan = ctx.engine.plan(); const originalHash = tool.php!.archive!.sha256; tool.php!.archive!.sha256 = '1'.repeat(64);
    await assert.rejects(ctx.engine.executePlan(plan), /thay đổi/); tool.php!.archive!.sha256 = originalHash;
    const absent = await discoverPhp({ ...ctx.profile, executable: join(ctx.other, 'missing', 'php.exe') }, ctx.runner, new AbortController().signal, async () => ctx.metadata);
    assert.equal(absent?.status, 'missing'); assert.equal(absent?.update, undefined);
    assert.ok(ctx.calls.every(c => !c[0].startsWith(ctx.other)));
  } finally { await ctx.clean(); }
});
test('PHP download resumes a terminated stream with Range and still validates the complete response size', async () => {
  const ranges: (string | null)[] = []; let attempt = 0;
  const fetcher: typeof fetch = async (_url, options) => {
    ranges.push(new Headers(options?.headers).get('Range'));
    if (attempt++ === 0) return new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); setTimeout(() => controller.error(new TypeError('terminated')), 0); } }), { headers: { 'content-length': '6' } });
    return new Response(new Uint8Array([4, 5, 6]), { status: 206, headers: { 'content-length': '3', 'content-range': 'bytes 3-5/6' } });
  };
  const bytes = await downloadPhp('https://downloads.php.net/~windows/releases/php-test.zip', new AbortController().signal, () => {}, { retries: 1, retryDelaySeconds: 0, fetcher });
  assert.deepEqual([...bytes], [1, 2, 3, 4, 5, 6]); assert.deepEqual(ranges, [null, 'bytes=3-']);
  await assert.rejects(downloadPhp('https://untrusted.test/php-test.zip', new AbortController().signal, () => {}, { fetcher }), /không được chấp nhận/);
});
test('PHP patch migrates enabled compatible DLLs/INI, keeps new bundled DLLs, verifies and supports full rollback', async () => {
  const ctx = await setup();
  try {
    await ctx.engine.updateTool('php'); const tool = ctx.engine.state.tools[0];
    assert.equal(tool.status, 'updated', tool.detail); assert.equal(tool.current, '8.5.12');
    assert.equal(readFileSync(join(ctx.root, 'ext', 'php_curl.dll'), 'utf8'), 'new-bundled');
    assert.equal(readFileSync(join(ctx.root, 'ext', 'php_custom.dll'), 'utf8'), 'thirdparty-compatible');
    assert.ok(!existsSync(join(ctx.root, 'ext', 'wrong_x86.dll')));
    assert.ok(!readFileSync(join(ctx.root, 'php.ini'), 'utf8').includes('.updatehub-php-'));
    assert.equal(readFileSync(join(ctx.other, 'php.exe'), 'utf8'), 'other-untouched');
    const tx = ctx.store.journal.list()[0]; assert.equal(tx.status, 'complete'); assert.ok(existsSync(tx.php!.backup));
    for (const step of ['download', 'migrate', 'validate', 'backup', 'activate', 'verify']) assert.ok(tx.events.some(e => e.step === step), step);
    assert.equal(ctx.engine.rollbackInfo('php').supported, true);
    await ctx.engine.scan(); assert.equal(ctx.engine.state.tools[0].status, 'current');
    await ctx.engine.executePlan(ctx.engine.rollbackPlan('php'));
    assert.equal(ctx.engine.state.tools[0].status, 'rolled-back', ctx.engine.state.tools[0].detail);
    assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.9');
    assert.equal(readFileSync(join(ctx.root, 'ext', 'php_curl.dll'), 'utf8'), 'old-bundled');
    assert.equal(ctx.engine.rollbackInfo('php').supported, false);
  } finally { await ctx.clean(); }
});
for (const [name, options, pattern] of [
  ['bad checksum', { badChecksum: true }, /SHA-256/],
  ['incompatible ABI', { badAbi: true }, /ABI/],
  ['startup warning despite exit zero', { stageWarning: true }, /startup/],
  ['missing required module', { missingModule: true }, /extension bắt buộc/],
] as const) test(`PHP rejects ${name} before replacing the original runtime`, async () => {
  const ctx = await setup(options);
  try {
    const before = readFileSync(ctx.profile.executable, 'utf8'); await ctx.engine.updateAll();
    assert.equal(ctx.engine.state.tools[0].status, 'error'); assert.match(ctx.engine.state.tools[0].detail, pattern);
    assert.equal(readFileSync(ctx.profile.executable, 'utf8'), before); assert.equal(readFileSync(join(ctx.other, 'php.exe'), 'utf8'), 'other-untouched');
    assert.equal(ctx.store.journal.list()[0].status, 'failed');
  } finally { await ctx.clean(); }
});
test('PHP restores its original runtime and extensions automatically when activation verification fails', async () => {
  const ctx = await setup({ activationFailure: true });
  try {
    await ctx.engine.updateTool('php'); assert.equal(ctx.engine.state.tools[0].status, 'error');
    assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.9');
    assert.equal(ctx.store.journal.list()[0].status, 'rolled-back');
    assert.equal(readFileSync(join(ctx.root, 'ext', 'php_custom.dll'), 'utf8'), 'thirdparty-compatible');
  } finally { await ctx.clean(); }
});
test('PHP cancellation during activation restores the old version and keeps the other environment unchanged', async () => {
  const ctx = await setup();
  try {
    ctx.engine.on('change', state => { if (state.workerSlots.some((s: { stage: string }) => s.stage === 'activate')) ctx.engine.cancel(); });
    await ctx.engine.updateTool('php'); assert.equal(ctx.engine.state.tools[0].status, 'cancelled');
    assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.9');
    assert.equal(readFileSync(join(ctx.other, 'php.exe'), 'utf8'), 'other-untouched'); assert.equal(ctx.store.journal.list()[0].status, 'rolled-back');
  } finally { await ctx.clean(); }
});
test('PHP rollback rejects a changed backup instead of replacing the active runtime', async () => {
  const ctx = await setup();
  try {
    await ctx.engine.updateTool('php'); const tx = ctx.store.journal.list()[0];
    writeFileSync(join(tx.php!.backup, 'ext', 'php_custom.dll'), 'tampered');
    await ctx.engine.executePlan(ctx.engine.rollbackPlan('php')); assert.equal(ctx.engine.state.tools[0].status, 'error');
    assert.match(ctx.engine.state.tools[0].detail, /Backup PHP/); assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.12');
  } finally { await ctx.clean(); }
});
test('PHP dry-run does not download, create a transaction or replace files', async () => {
  const ctx = await setup();
  try {
    const calls = ctx.calls.length; await ctx.engine.updateTool('php', true);
    assert.equal(ctx.calls.length, calls); assert.equal(ctx.store.journal.list().length, 0);
    assert.equal(ctx.engine.state.tools[0].status, 'dry-run'); assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.9');
  } finally { await ctx.clean(); }
});
test('PHP archive traversal, Windows names, duplicate case paths and cross-branch releases are rejected', async () => {
  const ctx = await setup();
  try {
    for (const entry of ['../escape.dll', 'C:/escape.dll', 'ext/NUL.dll', 'ext/file.dll:stream']) {
      const bytes = zipSync({ [entry]: strToU8('bad') }); assert.throws(() => extractPhp(bytes, join(ctx.dir, 'extracted')), /an toàn/);
    }
    assert.throws(() => extractPhp(zipSync({ 'ext/A.dll': strToU8('a'), 'ext/a.dll': strToU8('b') }), join(ctx.dir, 'extracted')), /trùng/);
    const build = parsePhpBuild(info('8.5.9')); assert.equal(compatibleBuild(build, { ...build, architecture: 'x86' }), false);
    assert.equal(compatibleBuild(build, { ...build, threadSafety: 'disabled' }), false);
    assert.throws(() => selectPhpRelease({ '8.5': { ...ctx.metadata['8.5'], version: '8.6.1' } }, build));
    const php = ctx.engine.state.tools[0]; assert.equal(applyPolicy(php, { level: 'major', range: '>=8.6' }).status, 'held');
  } finally { await ctx.clean(); }
});
test('PHP recovery handles a crash after backup rename without touching another configured environment', async () => {
  const ctx = await setup();
  try {
    const tool = ctx.engine.state.tools[0], tx = ctx.store.journal.begin(tool, 'php');
    // The adapter writes paths and manifest before starting its destructive phase.
    const controller = new AbortController();
    await assert.rejects(updatePhp(tool, { profile: ctx.profile, journal: ctx.store.journal, tx, runner: ctx.runner, signal: controller.signal,
      download: async () => ctx.bytes, step: step => { if (step === 'activate') throw new Error('simulated crash'); } }), /simulated crash/);
    // Automatic failure recovery is complete. Recreate just the crash gap using its durable manifest.
    tx.status = 'running'; tx.step = 'activate'; tx.php!.activated = false;
    renameSync(ctx.root, tx.php!.backup); ctx.store.journal.save(tx);
    await assert.rejects(restorePhp(tx, { ...ctx.profile, executable: join(ctx.other, 'php.exe') }, ctx.store.journal, ctx.runner, true), /không thuộc/);
    await ctx.engine.recover(tx.id);
    assert.equal(ctx.store.journal.list().find(t => t.id === tx.id)?.status, 'recovered');
    assert.equal(JSON.parse(readFileSync(ctx.profile.executable, 'utf8')).version, '8.5.9');
    assert.equal(readFileSync(join(ctx.other, 'php.exe'), 'utf8'), 'other-untouched');
  } finally { await ctx.clean(); }
});
