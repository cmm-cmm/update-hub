import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config, Runner } from './types.js';
import { run } from './process.js';

export interface SchedulerContext { project: string; configFile: string; dataDir: string; logDir: string; node?: string; cli?: string }
export interface ScheduleInfo { name: string; enabled: boolean; state?: string; nextRun?: string; lastRun?: string; lastResult?: number }
export function taskName(project: string): string { return `CLIUpdateHub-${createHash('sha256').update(resolve(project).toLowerCase()).digest('hex').slice(0, 10)}`; }
export function schedulePayload(context: SchedulerContext, schedule: Config['schedule']): object {
  return { name: taskName(context.project), project: resolve(context.project), node: context.node ?? process.execPath,
    cli: context.cli ?? fileURLToPath(new URL('./cli.js', import.meta.url)),
    runner: fileURLToPath(new URL('../scripts/scheduled-run.ps1', import.meta.url)),
    configFile: resolve(context.configFile), dataDir: resolve(context.dataDir), logDir: resolve(context.logDir), enabled: schedule.enabled, time: schedule.time, mode: schedule.mode };
}
export async function scheduleAction(action: 'install' | 'status' | 'remove', context: SchedulerContext, schedule: Config['schedule'], runner: Runner = run): Promise<ScheduleInfo> {
  if (process.platform !== 'win32') throw new Error('Task Scheduler chỉ được hỗ trợ trên Windows.');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) || !['check', 'update'].includes(schedule.mode)) throw new Error('Lịch chạy không hợp lệ.');
  const payload = Buffer.from(JSON.stringify(schedulePayload(context, schedule)), 'utf8').toString('base64');
  const script = fileURLToPath(new URL('../scripts/scheduler.ps1', import.meta.url));
  const result = await runner(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action, '-PayloadBase64', payload], { timeoutMs: 30_000 });
  if (result.code !== 0 || result.timedOut) throw new Error(`Task Scheduler: ${(result.stderr || result.stdout).trim()}`);
  return JSON.parse(result.stdout.replace(/^\uFEFF/, '').trim()) as ScheduleInfo;
}
