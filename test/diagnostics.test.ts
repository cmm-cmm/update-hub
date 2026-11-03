import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, delimiter } from 'node:path';
import { diagnoseTool, explainFailure, pathCandidates, probeDirectory } from '../src/diagnostics.js';

test('diagnostics preserve PATH precedence, distinguish installations and clean up real write probes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-diag-')); const previous = process.env.PATH;
  try {
    const a = join(dir, 'one'), b = join(dir, 'two'); mkdirSync(a); mkdirSync(b);
    const file = process.platform === 'win32' ? 'sample.exe' : 'sample';
    writeFileSync(join(a, file), 'one'); writeFileSync(join(b, file), 'two');
    process.env.PATH = [a, b, a].join(delimiter);
    assert.equal(pathCandidates('sample').length, 2);
    const report = await diagnoseTool({ id: 'sample', command: 'sample', name: 'sample', group: 'CUSTOM', manager: 'custom', current: '1.0.0', latest: '2.0.0', detail: 'EPERM permission denied', status: 'error', selected: false },
      async command => ({ code: 0, stdout: command[0].includes('one') ? '1.0.0' : '2.0.0', stderr: '', timedOut: false, cancelled: false }), new AbortController().signal);
    assert.equal(report.activePath, join(a, file)); assert.equal(report.candidates[1].version, '2.0.0');
    assert.ok(report.findings.some(f => f.message.includes('2 bản'))); assert.ok(report.findings.some(f => f.message.includes('quyền')));
    assert.ok(report.permissions.every(p => p.writable)); assert.deepEqual(readdirSync(a), [file]);
    assert.equal((await probeDirectory(join(dir, 'missing'))).writable, null);
  } finally { process.env.PATH = previous; assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
test('failure explanations map network and busy-file errors to concrete remedies', () => {
  assert.ok(explainFailure('ECONNRESET HTTP 503').some(f => f.message.includes('mạng')));
  assert.ok(explainFailure('EBUSY file locked').some(f => f.remedy.includes('Đóng')));
  assert.ok(explainFailure('PATH vẫn chạy 1.0.0, bản mong đợi 2.0.0').some(f => f.message.includes('Phiên bản')));
});
