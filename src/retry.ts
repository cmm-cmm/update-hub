import type { RunResult } from './types.js';
export function transient(result: RunResult): boolean {
  if (result.cancelled || result.code === 0) return false;
  const output = `${result.stderr}\n${result.stdout}`;
  if (/EACCES|EPERM|permission denied|access denied|unauthorized|forbidden|401\b|403\b|not found|404\b|invalid (?:argument|option)|unsupported|checksum|integrity/i.test(output)) return false;
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|ENOTFOUND|network|socket hang up|connection (?:reset|timed out|closed)|HTTP\s*(?:429|50[234])|\b(?:429|502|503|504)\b|temporarily unavailable|TLS handshake timeout/i.test(output);
}
export function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
