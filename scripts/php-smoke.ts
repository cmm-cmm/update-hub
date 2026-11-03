/** Optional network smoke test: copy an existing portable PHP to TEMP, update/rollback only that copy. */
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import { run } from '../src/process.js';
const source = realpathSync(resolve(process.argv[2] ?? 'C:\\php\\php.exe'));
const originalIni = join(dirname(source), 'php.ini');
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const before = { executable: sha(source), ini: sha(originalIni) };
const dir = mkdtempSync(join(tmpdir(), 'updatehub-php-smoke-'));
assert.equal(dirname(dir), resolve(tmpdir()));
const runtime = join(dir, 'isolated-runtime');
cpSync(dirname(source), runtime, { recursive: true, dereference: false });
const iniPath = join(runtime, 'php.ini');
let ini = readFileSync(iniPath, 'utf8');
for (const form of [dirname(source), dirname(source).replaceAll('\\', '/')]) ini = ini.replaceAll(form, runtime.replaceAll('\\', '/'));
writeFileSync(iniPath, `${ini}\nextension_dir="${join(runtime, 'ext').replaceAll('\\', '/')}"\n`);
const config = freshConfig(); config.php = { enabled: true, source: 'portable', executable: join(runtime, 'php.exe') }; config.includeNpm = false; config.providers = [];
const engine = new Engine(config, new SessionLog(join(dir, 'logs')), run, false, { store: new Store(join(dir, 'data')), find: () => undefined });
let lastProgress = 0;
engine.on('change', state => {
  if (Date.now() - lastProgress > 5000 && state.workerSlots[0]?.status === 'running') { lastProgress = Date.now(); console.error(state.workerSlots[0].lastLine || state.workerSlots[0].stage); }
});
try {
  await engine.scan();
  const initial = engine.state.tools.find(t => t.id === 'php'); assert.ok(initial?.php, initial?.detail);
  const modules = initial.php.modules;
  const version = initial.current, target = initial.target, packageVersion = initial.php.archive?.packageVersion;
  assert.notEqual(initial.status, 'current', 'No new package to exercise update/rollback.');
  await engine.updateTool('php'); const updated = engine.state.tools[0]; assert.equal(updated.status, 'updated', updated.detail); assert.equal(updated.current, target);
  assert.ok(engine.rollbackInfo('php').supported);
  await engine.executePlan(engine.rollbackPlan('php')); assert.equal(engine.state.tools[0].status, 'rolled-back', engine.state.tools[0].detail);
  assert.equal(engine.state.tools[0].current, version);
  assert.deepEqual({ executable: sha(source), ini: sha(originalIni) }, before, 'Original PHP must stay unchanged.');
  console.log(JSON.stringify({ passed: true, scope: 'temporary copy only', before: version, updated: target, officialPackage: packageVersion, restored: engine.state.tools[0].current, preservedModules: modules, originalUnchanged: true }, null, 2));
} finally {
  await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..') && dirname(dir) === resolve(tmpdir())); rmSync(dir, { recursive: true, force: true });
}
