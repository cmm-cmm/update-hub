import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/process.js';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, delimiter } from 'node:path';

test('streams UTF-8 stdout/stderr, partial lines and nonzero exits', async () => {
  const lines: string[] = [];
  const result = await run([process.execPath, '-e', 'process.stdout.write("Cập nhật ✓\\npartial"); process.stderr.write("problem\\n"); process.exitCode=7'], { onLine: line => lines.push(line) });
  assert.equal(result.code, 7); assert.ok(lines.includes('Cập nhật ✓')); assert.ok(lines.includes('partial')); assert.ok(lines.includes('problem'));
});
test('timeout terminates a real child process', async () => {
  const result = await run([process.execPath, '-e', 'setInterval(()=>{},1000)'], { timeoutMs: 180 });
  assert.equal(result.timedOut, true); assert.notEqual(result.code, 0);
});
test('abort terminates a real child process', async () => {
  const controller = new AbortController();
  const task = run([process.execPath, '-e', 'setInterval(()=>{},1000)'], { signal: controller.signal });
  setTimeout(() => controller.abort(), 180);
  assert.equal((await task).cancelled, true);
});
test('arguments retain spaces, quotes and shell metacharacters', async () => {
  const input = 'path with spaces & percent% "quotes" $(never-run)';
  const result = await run([process.execPath, '-e', 'console.log(process.argv[1])', input]);
  assert.equal(result.stdout.trim(), input); assert.equal(result.code, 0);
});
test('pnpm self-update executes outside the project and cleans its isolated directory (fake pnpm)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-fake-pnpm-'));
  const stub = join(dir, 'stub.cjs'); const previousPath = process.env.PATH;
  writeFileSync(stub, 'console.log(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}))');
  if (process.platform === 'win32') writeFileSync(join(dir, 'pnpm.cmd'), `@"${process.execPath}" "${stub}" %*\r\n`);
  else writeFileSync(join(dir, 'pnpm'), `#!${process.execPath}\n${'console.log(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}))'}\n`, { mode: 0o755 });
  process.env.PATH = dir + delimiter + previousPath;
  try {
    const self = await run(['pnpm', 'self-update', '2.0.0']); assert.equal(self.code, 0, self.stderr);
    const result = JSON.parse(self.stdout); assert.notEqual(result.cwd, process.cwd());
    assert.match(result.cwd, /update-hub-pnpm-/); assert.equal(existsSync(result.cwd), false);
    assert.deepEqual(result.args, ['self-update', '2.0.0']);
    const normal = await run(['pnpm', '--version']); assert.equal(JSON.parse(normal.stdout).cwd, process.cwd());
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true });
  }
});
