import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';

test('rejects invalid custom commands, duplicate IDs and unsafe worker counts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'update-hub-config-'));
  const file = join(directory, 'config.json');
  try {
    for (const config of [{ workers: 0 }, { workers: 17 }, { customTools: [{ id: 'x', name: 'X', command: 'x', updateCommand: 'x update' }] }, { customTools: [{ id: 'x', name: 'X', command: 'x', updateCommand: ['x', 'update'] }, { id: 'x', name: 'Y', command: 'y', updateCommand: ['y'] }] }]) {
      writeFileSync(file, JSON.stringify(config)); assert.throws(() => loadConfig(file));
    }
    writeFileSync(file, '\uFEFF' + JSON.stringify({ workers: 6, customTools: [{ id: 'gh', name: 'GitHub', command: 'gh', updateCommand: ['winget', 'upgrade', '--id', 'GitHub.cli'], resource: 'winget' }] }));
    assert.equal(loadConfig(file).workers, 6);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
