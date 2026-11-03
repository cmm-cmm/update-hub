import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../src/config.js';
import { compare, discover, parseWinget, version } from '../src/discovery.js';
import type { Runner } from '../src/types.js';

test('versions handle Windows Git builds, prereleases and newer local builds', () => {
  assert.equal(version('git version 2.56.0.windows.2'), '2.56.0.2');
  assert.equal(compare('2.56.0.2', '2.56.0.4'), 'outdated');
  assert.equal(compare('1.0.0-beta.1', '1.0.0'), 'outdated');
  assert.equal(compare('2.0.0', '1.0.0'), 'current');
  assert.equal(compare('?', '1.0.0'), 'ready');
});
test('WinGet parsing uses exact IDs and does not depend on English column titles', () => {
  const parsed = parseWinget('Tên                 Id                         Phiên bản   Có sẵn\nGit                 Git.Git                    2.56.0.2    2.56.0.4\nLazygit             JesseDuffield.lazygit       0.63.1      0.66.1\nGit clone tool      Git.GitExtra               100.0.0     200.0.0');
  assert.deepEqual(parsed.get('Git.Git'), { current: '2.56.0.2', latest: '2.56.0.4' });
  assert.equal(parsed.get('JesseDuffield.lazygit')?.latest, '0.66.1');
});
test('real discovery flow handles npm 12 single-element arrays and bundled Codex', async () => {
  const calls: string[][] = [];
  const run: Runner = async cmd => {
    calls.push(cmd);
    let stdout = '';
    if (cmd[0] === 'npm' && cmd[1] === 'list') stdout = JSON.stringify({ dependencies: { pm2: { version: '6.0.0' } } });
    else if (cmd[0] === 'npm' && cmd[1] === 'prefix') stdout = 'C:\\global';
    else if (cmd[0] === 'npm' && cmd[1] === 'view') stdout = '["7.1.1"]';
    else if (cmd[0] === 'codex') stdout = 'codex-cli 0.166.0';
    return { code: 0, stdout, stderr: '', cancelled: false, timedOut: false };
  };
  const tools = await discover({ config: defaults, run, signal: new AbortController().signal,
    find: cmd => cmd === 'npm' ? 'C:\\node\\npm.cmd' : cmd === 'codex' ? 'C:\\Users\\me\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe' : undefined,
    log: () => {}, progress: () => {},
  });
  assert.equal(tools.find(t => t.id === 'codex')?.status, 'managed');
  assert.equal(tools.find(t => t.id === 'codex')?.update, undefined);
  assert.equal(tools.find(t => t.id === 'npm:pm2')?.status, 'outdated');
  assert.equal(tools.find(t => t.id === 'npm:pm2')?.latest, '7.1.1');
  assert.ok(!calls.some(cmd => cmd.includes('install') || cmd.includes('upgrade') || cmd.includes('update')));
  assert.ok(tools.every(t => t.group === 'NPM' || t.path));
  assert.ok(!tools.some(t => t.status === 'missing'));
});
test('absent builtins and custom CLIs never appear, including incremental scan results', async () => {
  const snapshots: string[][] = [];
  const tools = await discover({ config: { ...defaults, customTools: [{ id: 'absent', name: 'Absent custom tool', command: 'absent', updateCommand: ['absent', 'update'] }] },
    find: () => undefined, run: async () => { throw new Error('Must not execute'); }, signal: new AbortController().signal,
    log: () => {}, progress: tools => snapshots.push(tools.map(t => t.id)),
  });
  assert.deepEqual(tools, []); assert.ok(snapshots.every(snapshot => snapshot.length === 0));
});
test('npm discovery skips updatehub before emitting rows or querying its registry, while keeping other global packages', async () => {
  const calls: string[][] = [], snapshots: string[][] = [];
  const tools = await discover({ config: { ...defaults, providers: [] }, signal: new AbortController().signal,
    find: name => name === 'npm' ? 'C:\\global\\npm.cmd' : undefined,
    run: async command => {
      calls.push(command);
      if (command[1] === 'view') assert.notEqual(command[2], 'cli-update-hub', 'Self registry must never be queried');
      const stdout = command[1] === 'list' ? JSON.stringify({ dependencies: { 'cli-update-hub': { version: '3.1.0' }, pm2: { version: '6.0.0' } } }) : command[1] === 'prefix' ? 'C:\\global' : '"7.1.1"';
      return { code: 0, stdout, stderr: '', cancelled: false, timedOut: false };
    }, log: () => {}, progress: rows => snapshots.push(rows.map(row => row.id)),
  });
  assert.deepEqual(tools.map(t => t.id), ['npm:pm2']); assert.equal(tools[0].status, 'outdated');
  assert.ok(snapshots.every(rows => !rows.includes('npm:cli-update-hub')));
  assert.ok(!calls.some(command => command[1] === 'view' && command[2] === 'cli-update-hub'));
});
test('Antigravity reads official metadata and respects background-only updater builds', async () => {
  const tools = await discover({ config: { ...defaults, includeNpm: false },
    run: async cmd => ({ code: 0, stdout: cmd.includes('--help') ? 'Usage: agy [options]\n  --version  Print version' : 'agy 1.3.0', stderr: '', timedOut: false, cancelled: false }),
    find: cmd => cmd === 'agy' ? 'C:\\agy\\agy.exe' : undefined,
    signal: new AbortController().signal, progress: () => {}, log: () => {}, agyLatest: async () => '1.4.12',
  });
  const agy = tools.find(t => t.id === 'agy')!;
  assert.equal(agy.latest, '1.4.12'); assert.equal(agy.manager, 'auto'); assert.equal(agy.status, 'managed');
  assert.equal(agy.update, undefined); assert.equal(agy.selected, false);
});
test('Antigravity uses a manual update command only if the installed CLI advertises one', async () => {
  const tools = await discover({ config: { ...defaults, includeNpm: false },
    run: async cmd => ({ code: 0, stdout: cmd.includes('--help') ? 'Commands:\n  update [options]  Update CLI\n' : 'agy 1.3.0', stderr: '', timedOut: false, cancelled: false }),
    find: cmd => cmd === 'agy' ? 'C:\\agy\\agy.exe' : undefined,
    signal: new AbortController().signal, progress: () => {}, log: () => {}, agyLatest: async () => '1.4.12',
  });
  const agy = tools.find(t => t.id === 'agy')!;
  assert.deepEqual(agy.update, ['agy', 'update']); assert.equal(agy.status, 'outdated'); assert.equal(agy.selected, true);
});
