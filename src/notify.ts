import { fileURLToPath } from 'node:url';
import { run } from './process.js';
import type { Runner } from './types.js';
export async function notifyDesktop(title: string, message: string, runner: Runner = run): Promise<void> {
  if (process.platform !== 'win32') { process.stderr.write(`${title}: ${message}\n`); return; }
  const payload = Buffer.from(JSON.stringify({ title, message }), 'utf8').toString('base64');
  const script = fileURLToPath(new URL('../scripts/notify.ps1', import.meta.url));
  const result = await runner(['powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script, '-PayloadBase64', payload], { timeoutMs: 15_000 });
  if (result.code !== 0 || result.timedOut) throw new Error((result.stderr || result.stdout || 'Desktop notification failed').trim());
}
