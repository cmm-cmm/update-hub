import { existsSync, readFileSync, readdirSync, mkdirSync, openSync, closeSync, writeFileSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { atomicJson } from './config.js';
import type { Preferences, Tool } from './types.js';
import { fileLock } from './locks.js';
import { sanitized, redact } from './secrets.js';
import { flushLogs } from './log.js';
import { Journal } from './journal.js';

export const defaultPreferences: Preferences = { selected: {}, query: '', filter: 'all', group: 'all', sort: 'default', showMissing: false };
export interface HistoryEntry {
  id: string; startedAt: string; endedAt?: string; kind: 'scan' | 'update' | 'rollback';
  status: 'running' | 'complete' | 'cancelled' | 'error'; dryRun: boolean; demo: boolean;
  logDirectory: string; tools: Tool[];
}
export class Store {
  readonly directory: string;
  readonly journal: Journal;
  constructor(directory: string, readonly lockDirectory = join(directory, 'locks'), transactionDirectory = join(directory, 'transactions')) {
    this.directory = resolve(directory); mkdirSync(join(this.directory, 'history'), { recursive: true });
    this.journal = new Journal(transactionDirectory);
  }
  preferences(): Preferences {
    try {
      const input = JSON.parse(readFileSync(join(this.directory, 'preferences.json'), 'utf8')) as Partial<Preferences>;
      const merged = { ...defaultPreferences, ...input };
      if (!merged.selected || typeof merged.selected !== 'object' || Array.isArray(merged.selected)) merged.selected = {};
      if (!['all', 'updates', 'running', 'errors', 'selected'].includes(merged.filter)) merged.filter = 'all';
      if (!['default', 'name', 'status', 'source', 'priority'].includes(merged.sort)) merged.sort = 'default';
      if (typeof merged.query !== 'string') merged.query = '';
      if (typeof merged.group !== 'string') merged.group = 'all';
      if (typeof merged.showMissing !== 'boolean') merged.showMissing = false;
      if (!Number.isInteger(merged.workers) || merged.workers! < 1 || merged.workers! > 16) delete merged.workers;
      return merged;
    } catch { return structuredClone(defaultPreferences); }
  }
  savePreferences(preferences: Preferences): void { atomicJson(join(this.directory, 'preferences.json'), preferences); }
  saveRollbackPoint(tool: Tool): void {
    const file = join(this.directory, 'rollback', `${createHash('sha256').update(tool.id).digest('hex')}.json`);
    atomicJson(file, sanitized({ tool: structuredClone(tool), createdAt: new Date().toISOString() }), true);
  }
  rollbackPoint(id: string): { tool: Tool; createdAt: string } | undefined {
    try {
      const data = JSON.parse(readFileSync(join(this.directory, 'rollback', `${createHash('sha256').update(id).digest('hex')}.json`), 'utf8'));
      if (data.tool?.id === id && typeof data.createdAt === 'string') return data;
    } catch {}
  }
  acquireUpdateLock(): () => void {
    const file = join(this.directory, 'update.lock');
    const token = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const descriptor = openSync(file, 'wx');
        try { writeFileSync(descriptor, JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })); }
        finally { closeSync(descriptor); }
        return () => { try { if (JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file); } catch {} };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        let stale = false;
        try {
          const prior = readFileSync(file, 'utf8');
          const lock = JSON.parse(prior) as { pid: number };
          if (Number.isInteger(lock.pid) && lock.pid > 0) {
            try { process.kill(lock.pid, 0); }
            catch (error) { stale = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
          }
          if (stale && readFileSync(file, 'utf8') === prior) unlinkSync(file);
        } catch {}
        if (!stale) throw new Error(`Một phiên Update Hub khác đang cập nhật workspace này. Chờ phiên đó hoàn tất. Lock: ${file}`);
      }
    }
    throw new Error('Không lấy được khóa cập nhật; thử lại sau.');
  }
  acquireResourceLock(resource: string): () => void { return fileLock(this.lockDirectory, resource); }
  saveHistory(entry: HistoryEntry): void {
    if (!/^[a-zA-Z0-9_.-]+$/.test(entry.id)) throw new Error('History ID không hợp lệ.');
    atomicJson(join(this.directory, 'history', `${entry.id}.json`), sanitized(entry));
  }
  history(): HistoryEntry[] {
    const entries: HistoryEntry[] = [];
    for (const file of readdirSync(join(this.directory, 'history')).filter(f => f.endsWith('.json'))) {
      try {
        const entry = JSON.parse(readFileSync(join(this.directory, 'history', file), 'utf8')) as HistoryEntry;
        if (typeof entry.id === 'string' && Array.isArray(entry.tools) && ['scan', 'update', 'rollback'].includes(entry.kind)) entries.push(entry);
      } catch { /* An interrupted or externally corrupted file does not hide other sessions. */ }
    }
    return entries.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  unfinished(): HistoryEntry | undefined {
    const seen = new Set<string>();
    for (const entry of this.history().filter(h => h.kind !== 'scan' && !h.demo && !h.dryRun)) {
      const pending = entry.kind === 'update' ? entry.tools.filter(t => !seen.has(t.id) && ['queued', 'waiting', 'updating', 'cancelled', 'error'].includes(t.status)) : [];
      entry.tools.forEach(t => seen.add(t.id));
      if (pending.length) return { ...entry, tools: pending };
    }
  }
}
export function logFile(directory: string, toolId: string): string {
  return join(directory, `${toolId.replace(/[^a-zA-Z0-9_-]/g, '_')}.log`);
}
export function readToolLog(directory: string, toolId: string, operation?: string): string {
  flushLogs(directory);
  const journal = join(directory, 'session.jsonl');
  const journals = existsSync(directory) ? readdirSync(directory).filter(f => /^session(?:\.\d+)?\.jsonl$/.test(f)).sort((a, b) => (Number(b.match(/\.(\d+)\./)?.[1]) || 0) - (Number(a.match(/\.(\d+)\./)?.[1]) || 0)) : [];
  if (operation && journals.length) {
    const lines: string[] = [];
    for (const row of journals.flatMap(file => readFileSync(join(directory, file), 'utf8').split('\n'))) {
      try {
        const event = JSON.parse(row);
        if (event.tool === toolId && event.operation === operation) lines.push(`[${event.time}] [${event.level}] ${event.message}`);
      } catch {}
    }
    return redact(lines.join('\n')) || 'Phiên này chưa có log cho công cụ này.';
  }
  const file = logFile(directory, toolId);
  return existsSync(file) ? redact(readFileSync(file, 'utf8')) : 'Chưa có log cho công cụ này.';
}
