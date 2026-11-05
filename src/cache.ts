import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { atomicJson } from './config.js';
import type { CacheInfo } from './types.js';

interface Entry<T> { schema: 1; checkedAt: string; value: T }
export interface CacheOptions { ttlSeconds: number; fallback: boolean; force?: boolean; signal?: AbortSignal; validate?: (value: unknown) => boolean }
export class MetadataCache {
  constructor(readonly directory: string, readonly now: () => number = Date.now) { mkdirSync(directory, { recursive: true }); }
  private path(key: string): string { return join(this.directory, `${createHash('sha256').update(key).digest('hex')}.json`); }
  async query<T>(key: string, loader: () => Promise<T>, options: CacheOptions): Promise<{ value: T; info: CacheInfo }> {
    let entry: Entry<T> | undefined;
    try {
      const cached = JSON.parse(readFileSync(this.path(key), 'utf8')) as Entry<T>;
      if (cached.schema === 1 && Number.isFinite(Date.parse(cached.checkedAt)) && Date.parse(cached.checkedAt) <= this.now() && (!options.validate || options.validate(cached.value))) entry = cached;
    } catch {}
    const abort = () => { if (options.signal?.aborted) throw options.signal.reason ?? new Error('Đã hủy.'); };
    abort();
    if (entry && !options.force && this.now() - Date.parse(entry.checkedAt) < options.ttlSeconds * 1000)
      return { value: entry.value, info: { checkedAt: entry.checkedAt, source: 'cache' } };
    try {
      const value = await loader(); abort();
      if (options.validate && !options.validate(value)) throw new Error('Metadata trả về không hợp lệ.');
      const checkedAt = new Date(this.now()).toISOString();
      let reason: string | undefined;
      try { atomicJson(this.path(key), { schema: 1, checkedAt, value }); } catch (error) { reason = `Không ghi được cache: ${String(error)}`; }
      return { value, info: { checkedAt, source: 'live', reason } };
    } catch (error) {
      abort();
      if (entry && options.fallback && /ECONN|ETIMEDOUT|ENET|EAI_AGAIN|ENOTFOUND|network|fetch failed|timeout|HTTP (?:429|5\d\d)|connection|certificate|TLS/i.test(String(error)))
        return { value: entry.value, info: { checkedAt: entry.checkedAt, source: 'stale', reason: String(error) } };
      throw error;
    }
  }
}
/** Include registry config content hashes, never store credentials as cache keys. */
export function commandCacheKey(command: string[]): string {
  return commandCacheKeys()(command);
}
/** Capture registry configuration once per scan rather than rereading it for each package. */
export function commandCacheKeys(): (command: string[]) => string {
  const hash = createHash('sha256');
  for (const file of [join(process.cwd(), '.npmrc'), join(homedir(), '.npmrc'), join(process.cwd(), '.pnpmrc')]) {
    try { hash.update(file).update(readFileSync(file)); } catch {}
  }
  hash.update(process.env.npm_config_registry ?? '').update(process.env.NPM_CONFIG_REGISTRY ?? '').update(process.env.PATH ?? '');
  const cwd = process.cwd(), source = hash.digest('hex');
  return command => JSON.stringify({ command, cwd, source });
}
