import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from '../src/ui.js';
import { Engine } from '../src/engine.js';
import { defaults } from '../src/config.js';
import { SessionLog } from '../src/log.js';

const settle = () => new Promise(resolve => setTimeout(resolve, 100));
test('Exit buttons work from dashboard actions, Info and Worker; redesigned views keep fixed bounds on resize', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine({ ...defaults, workers: 16 }, new SessionLog(directory), undefined, true); await engine.scan();
  let exits = 0;
  const ui = render(<App engine={engine} onQuit={() => { exits++; }}/>);
  const key = async (value: string) => { ui.stdin.write(value); await settle(); };
  try {
    await settle();
    for (const [columns, rows] of [[65, 24], [110, 36], [140, 42]]) {
      Object.defineProperty(ui.stdout, 'columns', { value: columns, configurable: true });
      Object.defineProperty(ui.stdout, 'rows', { value: rows, configurable: true }); ui.stdout.emit('resize'); await settle();
      await key('i'); assert.match(ui.lastFrame()!, /OVERVIEW/); assert.match(ui.lastFrame()!, /Q Exit/);
      assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('2'); assert.match(ui.lastFrame()!, /VERSION CHECK/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('3'); assert.match(ui.lastFrame()!, /APPLICATION/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('\u001b');
      Object.assign(engine.state.workerSlots[0], { status: 'running', stage: 'updating', name: 'Claude Code', progress: 42, lastLine: 'Downloading 42%', startedAt: Date.now() });
      engine.message('test progress'); await key('w');
      assert.match(ui.lastFrame()!, /WORKER CONTROL/); assert.match(ui.lastFrame()!, /42%/); assert.match(ui.lastFrame()!, /Q Exit/);
      assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('\u001b[F'); assert.match(ui.lastFrame()!, /W16/); assert.equal(ui.lastFrame()!.split('\n').length, rows - 1);
      await key('\t'); assert.match(ui.lastFrame()!, /QUEUE/); assert.match(ui.lastFrame()!, /Hàng đợi trống/);
      assert.equal(ui.lastFrame()!.split('\n').length, rows - 1); await key('\u001b');
      engine.state.workerSlots[0].status = 'idle';
    }
    await key('\t'); await key('\t'); await key('\u001b[D'); await key('\r'); assert.equal(exits, 1);
    await key('i'); await key('q'); assert.equal(exits, 2); await key('\u001b');
    await key('w'); await key('q'); assert.equal(exits, 3);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('U updates only the cursor tool and A updates all across filters immediately; Fix Update remains usable', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true);
  await engine.scan();
  engine.state.tools.forEach(t => { t.selected = false; });
  const failing = engine.state.tools.find(t => t.group === 'NPM')!;
  failing.status = 'error'; failing.detail = 'npm error EINTEGRITY checksum failed';
  const ui = render(<App engine={engine} onQuit={() => {}} dryRun/>);
  const key = async (value: string) => { ui.stdin.write(value); await settle(); };
  try {
    Object.defineProperty(ui.stdout, 'columns', { value: 65, configurable: true });
    Object.defineProperty(ui.stdout, 'rows', { value: 24, configurable: true }); ui.stdout.emit('resize'); await settle();
    assert.match(ui.lastFrame()!, /U Update.*A Update All.*I Info.*Q Exit/);
    await key('/'); await key('herdr'); await key('\r');
    await key('u'); assert.match(ui.lastFrame()!, /02 \/ WORKERS/); assert.doesNotMatch(ui.lastFrame()!, /UPDATE PLAN/);
    assert.equal(engine.state.planned, 1); assert.equal(engine.state.tools.find(t => t.id === 'herdr')?.status, 'dry-run');
    assert.equal(engine.state.tools.filter(t => t.status === 'dry-run').length, 1);
    await key('U'); assert.equal(engine.state.planned, 1); assert.match(ui.lastFrame()!, /02 \/ WORKERS/);
    const count = engine.planAll().length;
    await key('a'); assert.match(ui.lastFrame()!, /02 \/ WORKERS/); assert.doesNotMatch(ui.lastFrame()!, /UPDATE PLAN/);
    assert.equal(engine.state.planned, count); assert.equal(engine.state.tools.filter(t => t.status === 'dry-run').length, count);
    assert.equal(ui.lastFrame()!.split('\n').length, 23); assert.equal(engine.state.phase, 'idle');
    failing.status = 'error'; failing.detail = 'npm error EINTEGRITY checksum failed'; engine.message('failed');
    await key('e'); assert.match(ui.lastFrame()!, /FIX UPDATE/); assert.match(ui.lastFrame()!, /npm-cache/);
    assert.equal(ui.lastFrame()!.split('\n').length, 23);
    await key('d'); assert.match(ui.lastFrame()!, /EINTEGRITY/); assert.match(ui.lastFrame()!, /npm cache verify/);
    await key('\u001b'); await key('\r'); assert.match(ui.lastFrame()!, /FIX UPDATE PLAN/); assert.match(ui.lastFrame()!, /npm cache verify/);
    assert.equal(ui.lastFrame()!.split('\n').length, 23); assert.equal(engine.state.phase, 'idle');
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('I and i open read-only Info and full logs without changing version policies, even while busy', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true); await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  const key = async (value: string) => { ui.stdin.write(value); await settle(); };
  const before = structuredClone(engine.config.policies);
  try {
    Object.defineProperty(ui.stdout, 'columns', { value: 65, configurable: true });
    Object.defineProperty(ui.stdout, 'rows', { value: 24, configurable: true }); ui.stdout.emit('resize'); await settle();
    for (const input of ['i', 'I']) {
      await key(input); assert.match(ui.lastFrame()!, /INFO \/ Claude Code/);
      assert.match(ui.lastFrame()!, /Installed:/); assert.match(ui.lastFrame()!, /Source:/); assert.match(ui.lastFrame()!, /PATH:/);
      assert.equal(ui.lastFrame()!.split('\n').length, 23);
      await key('I'); assert.deepEqual(engine.config.policies, before);
      await key('\u001b'); assert.match(ui.lastFrame()!, /INSTALLED TOOLS/);
    }
    await key('i'); await key('3'); await key('\u001b[F'); assert.match(ui.lastFrame()!, /Logs:/);
    await key('d'); assert.match(ui.lastFrame()!, /TOOL DETAILS/);
    await key('i'); assert.match(ui.lastFrame()!, /INFO \/ Claude Code/); assert.deepEqual(engine.config.policies, before);
    await key('\u001b'); engine.state.phase = 'scanning'; engine.message('checking');
    await key('i'); assert.match(ui.lastFrame()!, /INFO \/ Claude Code/); assert.deepEqual(engine.config.policies, before);
    engine.state.phase = 'idle';
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Info remains available with an empty list and typing u/i in search never opens a view', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true);
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  const key = async (value: string) => { ui.stdin.write(value); await settle(); };
  try {
    await settle(); await key('I'); assert.match(ui.lastFrame()!, /INFO \/ CLI Update Hub/); assert.match(ui.lastFrame()!, /Runtime: Node/);
    await key('\u001b'); await key('/'); await key('u'); await key('i'); await key('\r');
    assert.equal(engine.state.preferences.query, 'ui'); assert.match(ui.lastFrame()!, /INSTALLED TOOLS/);
    await key('u'); assert.doesNotMatch(ui.lastFrame()!, /UPDATE ALL \/ /); assert.equal(engine.state.phase, 'idle');
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('TUI renders dashboard and supports selection, search, help and worker controls', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true);
  await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  try {
    await settle();
    assert.match(ui.lastFrame()!, /UPDATE HUB/); assert.match(ui.lastFrame()!, /Claude Code/);
    const before = engine.state.tools[0].selected;
    ui.stdin.write(' '); await settle(); assert.equal(engine.state.tools[0].selected, !before);
    ui.stdin.write('+'); await settle(); assert.equal(engine.state.workers, 5);
    ui.stdin.write('/'); await settle(); ui.stdin.write('herdr'); await settle(); ui.stdin.write('\r'); await settle();
    assert.match(ui.lastFrame()!, /Herdr/); assert.doesNotMatch(ui.lastFrame()!, /Claude Code/);
    ui.stdin.write('?'); await settle(); assert.match(ui.lastFrame()!, /KEYBOARD/);
    ui.stdin.write('\u001b'); await settle(); assert.doesNotMatch(ui.lastFrame()!, /KEYBOARD/);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('selection, multiline details, output and resize keep each pane inside a fixed viewport', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true);
  await engine.scan();
  engine.state.tools[1].name = 'A CLI with a very long name '.repeat(8);
  engine.state.tools[1].detail = 'Long details '.repeat(100) + '\nmore\nlines\n';
  engine.state.tools[1].update = ['example', ...Array(20).fill('--very-long-command-option')];
  engine.state.tools.push({ id: 'missing', name: 'SHOULD_NOT_BE_VISIBLE', group: 'CLI', current: '—', latest: '—', manager: '—', selected: false, status: 'missing', detail: '' });
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  const check = (frame: string, rows: number) => {
    assert.equal(frame.split('\n').length, rows - 1);
    assert.match(frame, /02 \/ WORKERS/); assert.match(frame, /03 \/ LIVE LOG/);
    assert.doesNotMatch(frame, /SHOULD_NOT_BE_VISIBLE/);
    return [frame.split('\n').findIndex(s => s.includes('02 / WORKERS')), frame.split('\n').findIndex(s => s.includes('03 / LIVE LOG'))];
  };
  try {
    await settle();
    let backwards = false;
    for (const [columns, rows] of [[140, 42], [115, 36], [80, 24], [65, 24], [100, 30]]) {
      Object.defineProperty(ui.stdout, 'columns', { value: columns, configurable: true });
      Object.defineProperty(ui.stdout, 'rows', { value: rows, configurable: true });
      ui.stdout.emit('resize'); await settle();
      const baseline = check(ui.lastFrame()!, rows);
      for (let i = 0; i < engine.state.tools.length; i++) {
        ui.stdin.write(backwards ? 'k' : 'j'); await new Promise(resolve => setTimeout(resolve, 35));
        assert.deepEqual(check(ui.lastFrame()!, rows), baseline);
      }
      backwards = !backwards;
      engine.write('system', 'multiline output\n'.repeat(8)); await settle();
      assert.deepEqual(check(ui.lastFrame()!, rows), baseline);
      ui.stdin.write('f'); await settle();
      assert.deepEqual(check(ui.lastFrame()!, rows), baseline);
    }
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('live worker progress is rendered on small and large screens without moving pane boundaries', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true);
  await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  try {
    await settle();
    for (const [columns, rows] of [[140, 42], [80, 24]]) {
      Object.defineProperty(ui.stdout, 'columns', { value: columns, configurable: true });
      Object.defineProperty(ui.stdout, 'rows', { value: rows, configurable: true });
      ui.stdout.emit('resize'); await settle();
      const before = ui.lastFrame()!.split('\n').findIndex(line => line.includes('03 / LIVE LOG'));
      Object.assign(engine.state.workerSlots[0], { status: 'running', stage: 'updating', name: 'Claude Code', progress: 42, lastLine: 'Downloading 42%', startedAt: Date.now() });
      engine.write('claude', 'Downloading 42%'); await settle();
      const frame = ui.lastFrame()!;
      assert.match(frame, /W01/); assert.match(frame, /UPDATE 42%/);
      assert.equal(frame.split('\n').length, rows - 1);
      assert.equal(frame.split('\n').findIndex(line => line.includes('03 / LIVE LOG')), before);
    }
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('all 16 worker IDs can be inspected using pages at the minimum terminal size', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine({ ...defaults, workers: 16 }, new SessionLog(directory), undefined, true);
  await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  try {
    await settle();
    Object.defineProperty(ui.stdout, 'columns', { value: 65, configurable: true });
    Object.defineProperty(ui.stdout, 'rows', { value: 24, configurable: true });
    ui.stdout.emit('resize'); await settle();
    assert.match(ui.lastFrame()!, /W01/);
    for (let i = 0; i < 7; i++) { ui.stdin.write(']'); await settle(); }
    assert.match(ui.lastFrame()!, /W16/); assert.match(ui.lastFrame()!, /page 8\/8/);
    ui.stdin.write('['); await settle(); assert.match(ui.lastFrame()!, /W14/);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('Z toggles missing supported software and the choice survives a restarted TUI', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const { Store } = await import('../src/store.js');
  const store = new Store(join(directory, 'data'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true, { store });
  await engine.scan(); engine.state.tools = engine.state.tools.filter(t => t.id !== 'agy');
  const ui = render(<App engine={engine} onQuit={() => {}}/>);
  try {
    await settle(); assert.equal(engine.listTools().some(t => t.id === 'agy'), false);
    ui.stdin.write('z'); await settle(); assert.equal(store.preferences().showMissing, true);
    assert.equal(engine.listTools(true).find(t => t.id === 'agy')?.status, 'missing');
    ui.stdin.write('/'); await settle(); ui.stdin.write('antigravity'); await settle(); ui.stdin.write('\r'); await settle();
    assert.match(ui.lastFrame()!, /Antigravity CLI/); assert.match(ui.lastFrame()!, /MISSING/);
    const restarted = new Engine(defaults, new SessionLog(directory), undefined, true, { store });
    assert.equal(restarted.state.preferences.showMissing, true); await restarted.close();
    ui.stdin.write('z'); await settle(); assert.equal(store.preferences().showMissing, false);
    assert.equal(engine.state.tools.some(t => t.status === 'missing'), false);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('N immediately updates marked tools and worker controls keep the minimum viewport fixed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-ui-'));
  const engine = new Engine(defaults, new SessionLog(directory), undefined, true); await engine.scan();
  const ui = render(<App engine={engine} onQuit={() => {}} dryRun/>);
  try {
    await settle(); Object.defineProperty(ui.stdout, 'columns', { value: 65, configurable: true }); Object.defineProperty(ui.stdout, 'rows', { value: 24, configurable: true }); ui.stdout.emit('resize'); await settle();
    ui.stdin.write(' '); await settle(); ui.stdin.write('n'); await settle(); assert.match(ui.lastFrame()!, /INSTALLED TOOLS/); assert.doesNotMatch(ui.lastFrame()!, /UPDATE PLAN/); assert.equal(engine.state.phase, 'idle'); assert.equal(ui.lastFrame()!.split('\n').length, 23);
    assert.equal(engine.state.tools.find(t => t.id === 'claude')?.status, 'outdated');
    assert.ok(engine.state.tools.some(t => t.status === 'dry-run'));
    ui.stdin.write('w'); await settle(); assert.match(ui.lastFrame()!, /WORKER CONTROL/); assert.equal(ui.lastFrame()!.split('\n').length, 23);
    ui.stdin.write('+'); await settle(); assert.equal(engine.state.workers, 5);
    ui.stdin.write('\t'); await settle(); assert.match(ui.lastFrame()!, /QUEUE/);
    ui.stdin.write('\u001b'); await settle(); assert.match(ui.lastFrame()!, /INSTALLED TOOLS/);
  } finally { ui.unmount(); ui.cleanup(); await engine.close(); rmSync(directory, { recursive: true, force: true }); }
});
