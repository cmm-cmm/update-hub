import { readFileSync, existsSync, mkdirSync, renameSync, writeFileSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import semver from 'semver';
import { normalizePhpPath } from './php-location.js';
import { randomUUID } from 'node:crypto';
import type { Config } from './types.js';

export const defaults: Config = {
  workers: 4, timeoutSeconds: 600, scanTimeoutSeconds: 45,
  includeNpm: true, ignoredNpm: [], disabledTools: [], customTools: [],
  providers: ['pnpm', 'pipx', 'uv', 'dotnet', 'cargo', 'brew'],
  retries: 2, retryDelaySeconds: 2, notify: false, sameMajor: false, policies: {},
  groups: { 'AI CLI': ['claude', 'codex', 'copilot', 'agy', 'herdr', 'npm:opencode-ai'], 'Git tools': ['git', 'lazygit', 'gh'], 'npm': ['npm:*', 'pnpm:*'] },
  schedule: { enabled: false, time: '09:00', mode: 'check' },
  cacheTtlSeconds: 900, cacheFallback: true,
  logs: { retentionDays: 14, maxTotalMB: 200, maxFileMB: 5, rotations: 3 },
};
export function freshConfig(): Config { return structuredClone(defaults); }
export function atomicJson(file: string, value: unknown, durable = false): void {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  const fd = openSync(temp, 'w');
  try { writeFileSync(fd, JSON.stringify(value, null, 2) + '\n', 'utf8'); if (durable) fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temp, file);
  if (durable && process.platform !== 'win32') try { const parent = openSync(dirname(file), 'r'); try { fsyncSync(parent); } finally { closeSync(parent); } } catch { /* Some filesystems do not support directory fsync. */ }
}
export function saveConfig(file: string, config: Config): void { validateConfig(config); atomicJson(file, config, true); }
export function loadConfig(file: string, required = false): Config {
  if (!existsSync(file)) {
    if (required) throw new Error(`Không tìm thấy cấu hình: ${file}`);
    return freshConfig();
  }
  const input: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Cấu hình phải là JSON object.');
  const c = { ...freshConfig(), ...input } as Config;
  c.logs = { ...defaults.logs, ...c.logs };
  if (c.php && typeof c.php.executable === 'string') {
    c.php = { ...c.php, executable: normalizePhpPath(c.php.executable), ...(typeof c.php.ini === 'string' ? { ini: normalizePhpPath(c.php.ini, process.env, 'php.ini') } : {}) };
  }
  return validateConfig(c);
}
export function validateConfig(c: Config): Config {
  if (!Number.isInteger(c.workers) || c.workers < 1 || c.workers > 16) throw new Error('workers phải từ 1 đến 16.');
  for (const key of ['timeoutSeconds', 'scanTimeoutSeconds'] as const)
    if (!Number.isFinite(c[key]) || c[key] < 1) throw new Error(`${key} phải là số dương.`);
  for (const key of ['ignoredNpm', 'disabledTools'] as const)
    if (!Array.isArray(c[key]) || c[key].some(x => typeof x !== 'string')) throw new Error(`${key} phải là mảng chuỗi.`);
  if (typeof c.includeNpm !== 'boolean' || !Array.isArray(c.customTools)) throw new Error('includeNpm/customTools không hợp lệ.');
  if (!Array.isArray(c.providers) || c.providers.some(p => !defaults.providers.includes(p)) || new Set(c.providers).size !== c.providers.length) throw new Error('providers không hợp lệ hoặc bị trùng.');
  if (!Number.isInteger(c.retries) || c.retries < 0 || c.retries > 5) throw new Error('retries phải từ 0 đến 5.');
  if (!Number.isFinite(c.retryDelaySeconds) || c.retryDelaySeconds < 0 || c.retryDelaySeconds > 60) throw new Error('retryDelaySeconds phải từ 0 đến 60.');
  if (typeof c.notify !== 'boolean' || typeof c.sameMajor !== 'boolean') throw new Error('notify/sameMajor phải là boolean.');
  if (c.updateLevel !== undefined && !['patch', 'minor', 'major'].includes(c.updateLevel)) throw new Error('updateLevel cần patch/minor/major.');
  if (!c.logs || !Number.isFinite(c.logs.retentionDays) || c.logs.retentionDays < 1 || !Number.isFinite(c.logs.maxTotalMB) || c.logs.maxTotalMB < 1 || !Number.isFinite(c.logs.maxFileMB) || c.logs.maxFileMB < 0.001 || !Number.isInteger(c.logs.rotations) || c.logs.rotations < 1 || c.logs.rotations > 20) throw new Error('logs cần retentionDays/maxTotalMB dương, maxFileMB >= 0.001, rotations 1–20.');
  if (c.php !== undefined) {
    const p = c.php;
    if (!p || typeof p.enabled !== 'boolean' || p.source !== 'portable' || typeof p.executable !== 'string' || !isAbsolute(p.executable) || /[\r\n\0]/.test(p.executable) || !/php\.exe$/i.test(p.executable)) throw new Error('php cần enabled, source portable và đường dẫn tuyệt đối tới php.exe.');
    if (p.ini !== undefined && (typeof p.ini !== 'string' || !isAbsolute(p.ini) || /[\r\n\0]/.test(p.ini))) throw new Error('php.ini cần đường dẫn tuyệt đối.');
    for (const key of ['extraFiles', 'requiredExtensions'] as const) if (p[key] !== undefined && (!Array.isArray(p[key]) || p[key]!.some(v => typeof v !== 'string' || !v || /[\r\n\0]/.test(v)))) throw new Error(`php.${key} cần mảng chuỗi hợp lệ.`);
    if (p.extraFiles?.some(v => isAbsolute(v) || v.split(/[\\/]/).some(s => s === '..' || s.includes(':')))) throw new Error('php.extraFiles chỉ nhận đường dẫn tương đối bên trong runtime.');
  }
  if (!Number.isFinite(c.cacheTtlSeconds) || c.cacheTtlSeconds < 0 || c.cacheTtlSeconds > 604800 || typeof c.cacheFallback !== 'boolean') throw new Error('Cache TTL phải từ 0–604800 giây; cacheFallback phải là boolean.');
  if (!c.groups || typeof c.groups !== 'object' || Array.isArray(c.groups) || Object.values(c.groups).some(v => !Array.isArray(v) || v.some(id => typeof id !== 'string'))) throw new Error('groups phải ánh xạ tên nhóm → mảng ID.');
  if (!c.policies || typeof c.policies !== 'object' || Array.isArray(c.policies)) throw new Error('policies không hợp lệ.');
  for (const p of Object.values(c.policies)) {
    if (!p || typeof p !== 'object' || (p.sameMajor !== undefined && typeof p.sameMajor !== 'boolean') || (p.sameMinor !== undefined && typeof p.sameMinor !== 'boolean') || (p.level !== undefined && !['patch', 'minor', 'major'].includes(p.level)) || (p.range !== undefined && (typeof p.range !== 'string' || !semver.validRange(p.range))) || (p.priority !== undefined && (!Number.isInteger(p.priority) || p.priority < 0 || p.priority > 9)) || (p.ignoredVersions !== undefined && (!Array.isArray(p.ignoredVersions) || p.ignoredVersions.some(v => typeof v !== 'string')))) throw new Error('Policy cần level patch/minor/major, range SemVer, sameMajor/sameMinor, ignoredVersions, priority 0–9 hợp lệ.');
  }
  if (!c.schedule || typeof c.schedule.enabled !== 'boolean' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(c.schedule.time) || !['check', 'update'].includes(c.schedule.mode)) throw new Error('schedule cần enabled, time HH:mm và mode check/update.');
  const ids = new Set<string>();
  for (const t of c.customTools) {
    if (!t || !/^[a-zA-Z0-9_-]+$/.test(t.id) || ids.has(t.id) || !t.name || typeof t.command !== 'string' || !t.command)
      throw new Error('Custom tool cần id duy nhất, name và command.');
    ids.add(t.id);
    if (t.id === 'php' && c.php?.enabled) throw new Error('ID php dành cho profile PHP đã cấu hình; bỏ custom tool trùng ID.');
    for (const key of ['updateCommand', 'versionCommand', 'latestCommand', 'pinCommand', 'rollbackCommand'] as const) {
      const value = t[key];
      if ((key === 'updateCommand' || value !== undefined) && (!Array.isArray(value) || !value.length || value.some(x => typeof x !== 'string' || /[\r\n\0]/.test(x)) || !value[0]))
        throw new Error(`${t.id}.${key} phải là mảng executable + arguments.`);
    }
    if (t.pinCommand && !t.pinCommand.some(arg => arg.includes('{version}'))) throw new Error(`${t.id}.pinCommand cần placeholder {version}.`);
    if (t.rollbackCommand && !t.rollbackCommand.some(arg => arg.includes('{version}'))) throw new Error(`${t.id}.rollbackCommand cần placeholder {version}.`);
    if (t.resource !== undefined && (typeof t.resource !== 'string' || !t.resource)) throw new Error(`${t.id}.resource phải là chuỗi.`);
  }
  return c;
}
