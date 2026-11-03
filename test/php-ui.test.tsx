import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { App } from '../src/ui.js';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import type { Tool } from '../src/types.js';
const settle = () => new Promise(r => setTimeout(r, 120));
test('PHP extension/journal tabs and worker stages retain fixed bounds; Info recovers an interrupted command without an installer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'updatehub-php-ui-'));
  const store = new Store(join(dir, 'data')); let calls = 0;
  const engine = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), async () => { calls++; return { code: 0, stdout: 'PHP 8.5.9', stderr: '', timedOut: false, cancelled: false }; }, false, { store });
  const tool: Tool = { id: 'php', name: 'Configured PHP', path: join(dir, 'php.exe'), versionCommand: [join(dir, 'php.exe'), '-n', '-v'], group: 'CLI', manager: 'php-portable', current: '8.5.9', latest: '8.5.12', status: 'outdated', selected: true, detail: 'configured only',
    php: { executable: join(dir, 'php.exe'), directory: dir, ini: join(dir, 'php.ini'), extensionDirectory: join(dir, 'ext'), modules: ['sqlsrv'], zendModules: [], scanned: [], extensions: [{ name: 'sqlsrv', action: 'KEEP', detail: 'required' }],
      build: { version: '8.5.9', api: '20250925', zendApi: '420250925', extensionBuild: 'API20250925,TS,VS17', zendBuild: 'API420250925,TS,VS17', architecture: 'x64', threadSafety: 'enabled', compiler: 'Visual C++ 2022', debug: 'no' } } };
  engine.state.tools = [tool]; const tx = store.journal.begin(tool, 'command');
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  const key = async (input: string) => { ui.stdin.write(input); await settle(); };
  try {
    await settle();
    for (const [columns, rows] of [[65, 24], [110, 36], [140, 42]]) {
      Object.defineProperty(ui.stdout, 'columns', { value: columns, configurable: true }); Object.defineProperty(ui.stdout, 'rows', { value: rows, configurable: true }); ui.stdout.emit('resize'); await settle();
      await key('i'); await key('4'); assert.match(ui.lastFrame()!, /EXTENSION MIGRATION|CONFIGURED PHP ONLY/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('5'); assert.match(ui.lastFrame()!, /TRANSACTIONS/); assert.match(ui.lastFrame()!, /R Recover/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('\u001b'); engine.state.workerSlots[0] = { ...engine.state.workerSlots[0], status: 'running', stage: 'migrate', name: 'Configured PHP', toolId: 'php', startedAt: Date.now(), lastLine: 'INI and extensions' };
      engine.message('test'); await key('w'); assert.match(ui.lastFrame()!, /MIGRATE/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('\u001b'); engine.state.workerSlots[0].status = 'idle';
      await key('s'); await key('p'); assert.match(ui.lastFrame()!, /PHP ENVIRONMENT/); assert.match(ui.lastFrame()!, /Auto PATH/);
      assert.equal(ui.lastFrame()!.split('\n').length, rows - 1); await key('\u001b');
    }
    await key('i'); await key('5'); await key('r'); assert.equal(store.journal.list().find(t => t.id === tx.id)?.status, 'recovered'); assert.equal(calls, 1);
    assert.doesNotMatch(ui.lastFrame()!, /R Recover/);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
