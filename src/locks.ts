import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export class LockBusy extends Error {}
export function fileLock(directory: string, resource: string): () => void {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, `${createHash('sha256').update(resource.toLowerCase()).digest('hex')}.lock`);
  const token = randomUUID();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = openSync(file, 'wx');
      try { writeFileSync(fd, JSON.stringify({ pid: process.pid, token, resource, startedAt: new Date().toISOString() })); }
      finally { closeSync(fd); }
      return () => { try { if (JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file); } catch {} };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const prior = readFileSync(file, 'utf8'); const data = JSON.parse(prior);
        if (Number.isInteger(data.pid) && data.pid > 0) {
          try { process.kill(data.pid, 0); }
          catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ESRCH' && readFileSync(file, 'utf8') === prior) { unlinkSync(file); continue; }
          }
        }
      } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue; }
      throw new LockBusy(`Tài nguyên ${resource} đang được phiên updatehub khác sử dụng. Lock: ${file}`);
    }
  }
  throw new LockBusy(`Không lấy được khóa ${resource}.`);
}
