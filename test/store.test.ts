import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, readToolLog, type HistoryEntry } from '../src/store.js';
import { SessionLog } from '../src/log.js';
import type { Tool } from '../src/types.js';

const tool = (status: Tool['status']): Tool => ({ id: 'a', name: 'a', group: 'CUSTOM', current: '1.0.0', latest: '2.0.0', manager: 'custom', detail: '', status, selected: true });
test('preferences and history survive reopening, corrupt records are isolated, and resolved work is not resumed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-store-'));
  try {
    const store = new Store(dir);
    store.savePreferences({ workers: 6, selected: { a: false }, query: 'git', filter: 'updates', group: 'all', sort: 'priority' });
    assert.equal(new Store(dir).preferences().workers, 6); assert.equal(new Store(dir).preferences().selected.a, false);
    const entry: HistoryEntry = { id: 'one', startedAt: '2026-01-01T00:00:00Z', endedAt: '2026-01-01T00:00:01Z', kind: 'update', status: 'error', demo: false, dryRun: false, logDirectory: dir, tools: [tool('error')] };
    store.saveHistory(entry); assert.equal(store.unfinished()?.id, 'one');
    store.saveHistory({ ...entry, id: 'two', startedAt: '2026-01-02T00:00:00Z', status: 'complete', tools: [tool('updated')] });
    writeFileSync(join(dir, 'history', 'broken.json'), '{');
    assert.equal(store.history().length, 2); assert.equal(store.unfinished(), undefined);
    assert.throws(() => store.saveHistory({ ...entry, id: '../escape' }));
  } finally { const target = resolve(dir); assert.ok(!relative(tmpdir(), target).startsWith('..')); rmSync(target, { recursive: true, force: true }); }
});
test('historical detail reads only log entries belonging to its operation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-log-'));
  try {
    const log = new SessionLog(dir);
    log.write('a', 'stdout', 'old output', 'old'); log.write('a', 'stdout', 'new output', 'new');
    assert.match(readToolLog(log.directory, 'a', 'old'), /old output/);
    assert.doesNotMatch(readToolLog(log.directory, 'a', 'old'), /new output/);
    assert.match(readToolLog(log.directory, 'a'), /new output/);
  } finally { const target = resolve(dir); assert.ok(!relative(tmpdir(), target).startsWith('..')); rmSync(target, { recursive: true, force: true }); }
});
test('a workspace update lock blocks overlapping instances and can be acquired again after release', () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-lock-'));
  try {
    const first = new Store(dir), second = new Store(dir);
    const release = first.acquireUpdateLock();
    assert.throws(() => second.acquireUpdateLock(), /phiên Update Hub khác/);
    release(); const releaseAgain = second.acquireUpdateLock(); releaseAgain();
  } finally { assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
