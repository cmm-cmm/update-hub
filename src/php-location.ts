import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { PhpConfig, Runner } from './types.js';

export function normalizePhpPath(input: string, env = process.env, directoryFile = 'php.exe'): string {
  let value = input.trim().replace(/^(["'])(.*)\1$/, '$2');
  value = value.replace(/%([^%]+)%/g, (_all, key: string) => {
    const name = Object.keys(env).find(name => name.toLowerCase() === key.toLowerCase());
    if (!name || !env[name]) throw new Error(`Biến môi trường ${key} chưa được khai báo.`);
    return env[name]!;
  });
  if (/^~(?:[\\/]|$)/.test(value)) value = homedir() + value.slice(1);
  if (!value || /[\r\n\0]/.test(value)) throw new Error('Đường dẫn PHP không hợp lệ.');
  let path = resolve(value);
  if (existsSync(path) && lstatSync(path).isDirectory()) path = join(path, directoryFile);
  return path;
}

/** Resolve exactly one selected CLI. Never enumerate or fall back to a second PHP. */
export async function locatePhp(input: string, runner: Runner, signal: AbortSignal, find: (name: string) => string | undefined, iniOverride?: string): Promise<PhpConfig> {
  const active = /^(?:auto|php|php\.exe)$/i.test(input.trim());
  const selected = active ? find('php') : normalizePhpPath(input);
  if (!selected || !existsSync(selected)) throw new Error('Không tìm thấy PHP đã chọn. Kiểm tra PATH hoặc nhập đường dẫn tới php.exe.');
  const result = await runner([selected, '-n', '-r', 'echo json_encode(["binary"=>PHP_BINARY],JSON_THROW_ON_ERROR);'], { signal, timeoutMs: 15000 });
  if (signal.aborted || result.cancelled) throw new Error('Đã hủy nhận diện PHP.');
  let binary: unknown;
  try { binary = (JSON.parse(result.stdout.trim()) as { binary?: unknown }).binary; } catch {}
  // A direct portable executable remains identifiable even if its JSON probe fails.
  const executable = realpathSync(typeof binary === 'string' && existsSync(binary) ? binary : selected);
  if (basename(executable).toLowerCase() !== 'php.exe' || result.code !== 0 || result.timedOut) throw new Error('Không phân giải được PHP_BINARY từ CLI đã chọn; nhập đường dẫn php.exe thực thay cho shim/wrapper.');
  const profile: PhpConfig = { enabled: true, source: 'portable', executable };
  if (iniOverride?.trim()) profile.ini = normalizePhpPath(iniOverride, process.env, 'php.ini');
  else profile.ini = await loadedPhpIni(executable, runner, signal);
  return profile;
}

export async function loadedPhpIni(executable: string, runner: Runner, signal: AbortSignal): Promise<string | undefined> {
  const info = await runner([executable, '--ini'], { signal, timeoutMs: 15000 });
  if (signal.aborted || info.cancelled) throw new Error('Đã hủy nhận diện INI.');
  if (info.code !== 0 || info.timedOut) throw new Error('Không đọc được cấu hình từ php --ini.');
  const loaded = info.stdout.match(/^\s*Loaded Configuration File:\s*([^\r\n]+)$/mi)?.[1]?.trim();
  return loaded && loaded !== '(none)' ? normalizePhpPath(loaded, process.env, 'php.ini') : undefined;
}
