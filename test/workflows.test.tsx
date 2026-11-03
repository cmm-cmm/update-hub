import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { App } from '../src/ui.js';
import { Engine } from '../src/engine.js';
import { freshConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { SessionLog } from '../src/log.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 110));
test('detail, history, settings, custom CLI, groups and schedule are usable from the TUI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-workflow-'));
  const store = new Store(join(dir, 'data')); const file = join(dir, 'config.json');
  const schedules: { enabled: boolean; mode: string }[] = [];
  const engine = new Engine(freshConfig(), new SessionLog(join(dir, 'logs')), undefined, true, { store, configFile: file, schedule: async schedule => { schedules.push(schedule); return 'applied'; } });
  await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  const key = async (value: string) => { ui.stdin.write(value); await settle(); };
  const frame = () => ui.lastFrame()!;
  try {
    await settle();
    Object.defineProperty(ui.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(ui.stdout, 'rows', { value: 24, configurable: true });
    ui.stdout.emit('resize'); await settle();
    await key('\r'); assert.match(frame(), /TOOL DETAILS/); assert.match(frame(), /Before/); assert.equal(frame().split('\n').length, 23);
    await key('\u001b');
    await key('h'); assert.match(frame(), /HISTORY/); await key('\r'); await key('\r'); assert.match(frame(), /FULL LOG/); await key('\u001b'); await key('\u001b'); await key('\u001b');
    await key('s'); assert.match(frame(), /SETTINGS/); await key('\u001b[C'); await key('\r');
    assert.equal(engine.state.workers, 5); assert.equal(JSON.parse(readFileSync(file, 'utf8')).workers, 5);
    await key('c'); assert.match(frame(), /ADD CUSTOM/);
    const fields = ['mycli', 'My CLI', 'missing-test-cli', '["missing-test-cli","--version"]', '', '["missing-test-cli","update"]', 'custom', ''];
    for (let i = 0; i < fields.length; i++) { if (fields[i]) await key(fields[i]); if (i < fields.length - 1) await key('\t'); }
    await key('\r'); assert.equal(engine.config.customTools[0].id, 'mycli'); assert.match(frame(), /INSTALLED TOOLS/); await settle();
    await key('G'); assert.match(frame(), /SAVE GROUP/); await key('My tools'); assert.match(frame(), /My tools/); await key('\r'); assert.ok(engine.config.groups['My tools']?.length > 0, frame());
    await key('L'); assert.match(frame(), /TASK SCHEDULER/); await key(' '); await key('\t'); await key('\t'); await key(' '); await key('\r');
    assert.equal(schedules[0].enabled, true); assert.equal(schedules[0].mode, 'update');
    await key('v'); assert.equal(store.preferences().filter, 'updates');
    await key('o'); assert.equal(store.preferences().sort, 'name');
    await key('g'); assert.equal(store.preferences().group, 'AI CLI');
    await key('/'); await key('claude'); await key('\r'); assert.equal(store.preferences().query, 'claude');
    assert.equal(frame().split('\n').length, 23);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
