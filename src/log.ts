import { mkdirSync, appendFileSync, writeFileSync, readdirSync, readFileSync, statSync, existsSync, unlinkSync, rmdirSync, renameSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Config, LogEntry, Tool } from './types.js';
import { clean } from './process.js';
import { redact, sanitized } from './secrets.js';
import { fileLock, LockBusy } from './locks.js';
const live = new Map<string, SessionLog>();
export function flushLogs(directory: string): void { live.get(resolve(directory))?.flush(); }
const defaults: Config['logs'] = { retentionDays: 14, maxTotalMB: 200, maxFileMB: 5, rotations: 3 };
export class SessionLog {
  readonly directory: string;
  readonly options: Config['logs'];
  private pending = new Map<string, string>();
  private pendingBytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  constructor(root: string, options = defaults) {
    this.options = { ...options };
    root = resolve(root); mkdirSync(root, { recursive: true });
    let release: (() => void) | undefined;
    try { release = fileLock(join(root, '.retention'), 'prune'); this.prune(root); }
    catch (error) { if (!(error instanceof LockBusy)) throw error; }
    finally { release?.(); }
    this.directory = join(root, `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 6)}`);
    mkdirSync(this.directory, { recursive: true });
    writeFileSync(join(this.directory, 'owner.json'), JSON.stringify({ pid: process.pid })); live.set(this.directory, this);
  }
  private prune(root: string): void {
    const sessions = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && /^\d{4}-\d\d-\d\dT[\w-]+-[\da-f]{6}$/.test(d.name)).map(d => {
      const directory = resolve(root, d.name); const files = readdirSync(directory, { withFileTypes: true });
      let active = live.has(directory) || Date.now() - statSync(directory).mtimeMs < 60000;
      try { const owner = JSON.parse(readFileSync(join(directory, 'owner.json'), 'utf8')); if (Number.isInteger(owner.pid) && owner.pid > 0) { process.kill(owner.pid, 0); active = true; } } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EPERM') active = true; }
      return { directory, files, active, time: statSync(directory).mtimeMs, size: files.filter(f => f.isFile()).reduce((n, f) => n + statSync(join(directory, f.name)).size, 0) };
    }).sort((a, b) => a.time - b.time);
    let total = sessions.reduce((n, s) => n + s.size, 0);
    for (const session of sessions) {
      if (session.active || (Date.now() - session.time < this.options.retentionDays * 86400000 && total <= this.options.maxTotalMB * 1024 ** 2)) continue;
      if (relative(root, session.directory).startsWith('..') || session.files.some(f => !f.isFile() || !/^(?:owner|summary)\.json$|^session(?:\.\d+)?\.jsonl$|^[\w-]+(?:\.\d+)?\.log$/.test(f.name))) continue;
      for (const file of session.files) unlinkSync(join(session.directory, file.name));
      rmdirSync(session.directory); total -= session.size;
    }
  }
  write(tool: string, level: LogEntry['level'], message: string, operation?: string): LogEntry {
    if (this.closed) throw new Error('Session log đã đóng.');
    const entry = { time: new Date().toISOString(), tool: redact(tool), level, message: redact(clean(message)), operation };
    this.enqueue('session.jsonl', JSON.stringify(entry) + '\n');
    this.enqueue(`${tool.replace(/[^a-zA-Z0-9_-]/g, '_')}.log`, `[${entry.time}] [${level}] ${entry.message}\n`);
    if (level === 'error' || this.pendingBytes > 64 * 1024) this.flush();
    else if (!this.timer) { this.timer = setTimeout(() => this.flush(), 100); this.timer.unref(); }
    return entry;
  }
  private enqueue(file: string, text: string): void { this.pending.set(file, (this.pending.get(file) ?? '') + text); this.pendingBytes += Buffer.byteLength(text); }
  flush(): void {
    clearTimeout(this.timer); this.timer = undefined;
    for (const [name, content] of this.pending) {
      const file = join(this.directory, name);
      if (existsSync(file) && statSync(file).size + Buffer.byteLength(content) > this.options.maxFileMB * 1024 ** 2) {
        const rotated = (i: number) => file.replace(/(\.[^.]+)$/, `.${i}$1`);
        if (existsSync(rotated(this.options.rotations))) unlinkSync(rotated(this.options.rotations));
        for (let i = this.options.rotations - 1; i >= 1; i--) if (existsSync(rotated(i))) renameSync(rotated(i), rotated(i + 1));
        renameSync(file, rotated(1));
      }
      appendFileSync(file, content, 'utf8');
    }
    this.pending.clear(); this.pendingBytes = 0;
  }
  summary(tools: Tool[], phase: string): void {
    this.flush(); writeFileSync(join(this.directory, 'summary.json'), JSON.stringify(sanitized({ time: new Date().toISOString(), phase, tools }), null, 2), 'utf8');
  }
  close(): void {
    if (this.closed) return;
    this.flush(); this.closed = true; live.delete(this.directory);
    try { unlinkSync(join(this.directory, 'owner.json')); } catch {}
  }
}
