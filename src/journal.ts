import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicJson } from './config.js';
import { sanitized } from './secrets.js';
export type Step = 'preflight' | 'prepare' | 'download' | 'backup' | 'migrate' | 'validate' | 'activate' | 'verify' | 'rollback';
export interface Transaction {
  id: string; toolId: string; resource: string; adapter: 'command' | 'php'; current: string; target: string;
  status: 'running' | 'complete' | 'failed' | 'rolled-back' | 'recovered'; step: Step; startedAt: string; updatedAt: string;
  events: { time: string; step: Step; detail: string }[]; error?: string;
  php?: { directory: string; stage: string; backup: string; failed: string; executable: string; ini: string; activated?: boolean; files?: { path: string; sha256: string }[] };
}
export class Journal {
  constructor(readonly directory: string) {}
  list(): Transaction[] {
    if (!existsSync(this.directory)) return [];
    return readdirSync(this.directory).filter(f => /^[\w-]+\.json$/.test(f)).flatMap(file => {
      try { const t = JSON.parse(readFileSync(join(this.directory, file), 'utf8')) as Transaction;
        return t.id === file.slice(0, -5) && Array.isArray(t.events) ? [t] : []; } catch { return []; }
    }).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  begin(tool: { id: string; resource?: string; current: string; target?: string; latest: string }, adapter: Transaction['adapter']): Transaction {
    const now = new Date().toISOString();
    const tx: Transaction = { id: randomUUID(), toolId: tool.id, resource: tool.resource ?? tool.id, current: tool.current, target: tool.target ?? tool.latest,
      adapter, status: 'running', step: 'preflight', startedAt: now, updatedAt: now, events: [] };
    this.save(tx); return tx;
  }
  save(tx: Transaction): void {
    if (!/^[\w-]+$/.test(tx.id)) throw new Error('Transaction ID không hợp lệ.');
    tx.updatedAt = new Date().toISOString(); atomicJson(join(this.directory, `${tx.id}.json`), sanitized(tx), true);
  }
  step(tx: Transaction, step: Step, detail: string): void {
    tx.step = step; tx.events.push({ time: new Date().toISOString(), step, detail }); this.save(tx);
  }
  finish(tx: Transaction, status: Transaction['status'], error?: string): void { tx.status = status; tx.error = error; this.save(tx); }
}
