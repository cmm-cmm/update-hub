import spawn from 'cross-spawn';
import { StringDecoder } from 'node:string_decoder';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command, RunOptions, RunResult } from './types.js';
import { redact, sanitized } from './secrets.js';

export function clean(value: string): string {
  return value.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}
export function displayCommand(command: Command): string {
  return redact(sanitized(command).map(arg => /[\s"'&|<>]/.test(arg) ? JSON.stringify(arg) : arg).join(' '));
}
export async function run(command: Command, options: RunOptions = {}): Promise<RunResult> {
  if (options.signal?.aborted) return { code: -1, stdout: '', stderr: '', cancelled: true, timedOut: false };
  return new Promise(resolve => {
    // self-update also edits a project's packageManager pin when run inside it.
    // Use a new empty directory to limit this operation to the global CLI.
    const isolated = /^(?:pnpm|pnpm\.cmd|pnpm\.exe)$/i.test(command[0]) && command[1] === 'self-update'
      ? mkdtempSync(join(tmpdir(), 'update-hub-pnpm-')) : undefined;
    let finished = false, timedOut = false, cancelled = false;
    const output = { stdout: '', stderr: '' };
    const buffers = { stdout: '', stderr: '' };
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const child = spawn(command[0], command.slice(1), {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      cwd: isolated ?? options.cwd,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', CI: '1', npm_config_progress: 'false', ...options.env },
    });
    const feed = (stream: 'stdout' | 'stderr', chunk: string) => {
      const value = clean(chunk);
      output[stream] = (output[stream] + value).slice(-2_000_000);
      buffers[stream] += value;
      const lines = buffers[stream].split(/\r\n|\n|\r/);
      buffers[stream] = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) options.onLine?.(line, stream);
      if (buffers[stream].length > 16_000) {
        options.onLine?.(buffers[stream], stream); buffers[stream] = '';
      }
    };
    for (const stream of ['stdout', 'stderr'] as const) child[stream]?.on('data', (chunk: Buffer) => feed(stream, decoders[stream].write(chunk)));
    let killer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (!child.pid || finished) return;
      if (process.platform === 'win32') {
        const kill = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        kill.on('error', () => child.kill());
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
        killer = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch {} }, 1500);
        killer.unref();
      }
    };
    const abort = () => { cancelled = true; stop(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs ?? 45_000);
    options.signal?.addEventListener('abort', abort, { once: true });
    const complete = (code: number) => {
      if (finished) return;
      finished = true; clearTimeout(timer); if (killer) clearTimeout(killer);
      options.signal?.removeEventListener('abort', abort);
      for (const stream of ['stdout', 'stderr'] as const) {
        feed(stream, decoders[stream].end());
        if (buffers[stream].trim()) options.onLine?.(buffers[stream], stream);
      }
      if (isolated) { try { rmdirSync(isolated); } catch {} }
      resolve({ code, ...output, cancelled, timedOut });
    };
    child.on('error', error => { output.stderr += error.message; options.onLine?.(error.message, 'stderr'); complete(-1); });
    child.on('close', code => complete(code ?? -1));
    if (options.signal?.aborted) abort();
  });
}
