import { lstatSync, realpathSync, readFileSync } from 'node:fs';
import { delimiter, join, resolve, sep } from 'node:path';
import semver from 'semver';
import type { Command, Config, Runner, Tool } from './types.js';
import { pool } from './pool.js';
import { discoverProviders, fetchJson, type JsonFetcher } from './providers.js';
import { discoverPhp } from './php.js';
import { isApplicationPackage } from './application.js';
import { UpdateUnavailable, checkFailure, localNpmSource, parseNpmLatest, type NpmInstallation } from './update-availability.js';

interface Builtin { id: string; name: string; npm?: string; winget?: string; native?: Command }
export const builtins: Builtin[] = [
  { id: 'claude', name: 'Claude Code', npm: '@anthropic-ai/claude-code', native: ['claude', 'update'] },
  { id: 'codex', name: 'Codex CLI', npm: '@openai/codex', winget: 'OpenAI.Codex' },
  { id: 'copilot', name: 'GitHub Copilot', npm: '@github/copilot', winget: 'GitHub.Copilot', native: ['copilot', 'update'] },
  { id: 'agy', name: 'Antigravity CLI' },
  { id: 'herdr', name: 'Herdr', native: ['herdr', 'update'] },
  { id: 'lazygit', name: 'Lazygit', winget: 'JesseDuffield.lazygit' },
  { id: 'git', name: 'Git', winget: 'Git.Git' },
];
export function findExecutable(command: string): string | undefined {
  const paths = command.includes('/') || command.includes('\\') ? [''] : (process.env.PATH ?? '').split(delimiter);
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const path of paths) for (const ext of exts) {
    const candidate = resolve(path.replace(/^"|"$/g, ''), command + ext);
    // Windows App Execution Aliases (including WinGet) may fail stat/exists but support lstat.
    try { if (!lstatSync(candidate).isDirectory()) return candidate; } catch {}
  }
}
export function version(text: string): string {
  return text.replace(/\.windows\./gi, '.').match(/\d+\.\d+(?:\.\d+)*(?:-[a-zA-Z0-9.-]+)?/)?.[0] ?? '';
}
export function compare(current: string, latest: string): 'outdated' | 'current' | 'ready' {
  // Loose semver keeps Windows Git's fourth component while comparing it explicitly.
  const a = current.replace(/^v/, ''), b = latest.replace(/^v/, '');
  if (!a || !b) return 'ready';
  if (/^\d+(\.\d+)+$/.test(a) && /^\d+(\.\d+)+$/.test(b)) {
    const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
      if ((aa[i] ?? 0) < (bb[i] ?? 0)) return 'outdated';
      if ((aa[i] ?? 0) > (bb[i] ?? 0)) return 'current';
    }
    return 'current';
  }
  if (semver.valid(a) && semver.valid(b)) return semver.lt(a, b) ? 'outdated' : 'current';
  return a === b ? 'current' : 'ready';
}
export function parseWinget(output: string): Map<string, { current: string; latest: string }> {
  const result = new Map<string, { current: string; latest: string }>();
  for (const b of builtins) {
    if (!b.winget) continue;
    const escaped = b.winget.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const line = output.split(/\r?\n/).find(line => new RegExp(`\\s${escaped}\\s`, 'i').test(line));
    if (!line) continue;
    const rest = line.split(new RegExp(`\\s${escaped}\\s+`, 'i'))[1]?.trim().split(/\s+/) ?? [];
    const current = version(rest[0] ?? '');
    const latest = version(rest[1] ?? '');
    if (current) result.set(b.winget, { current, latest: latest || current });
  }
  return result;
}
export interface DiscoveryContext {
  config: Config;
  run: Runner;
  signal: AbortSignal;
  log: (tool: string, message: string) => void;
  progress: (tools: Tool[]) => void;
  find?: (command: string) => string | undefined;
  agyLatest?: (signal: AbortSignal) => Promise<string>;
  json?: JsonFetcher;
}
export async function discover(ctx: DiscoveryContext): Promise<Tool[]> {
  const { config, signal, log } = ctx;
  const find = ctx.find ?? findExecutable;
  const tools: Tool[] = [];
  const emit = () => ctx.progress(tools.map(t => ({ ...t })));
  const exec = async (tool: string, command: Command) => {
    const r = await ctx.run(command, { signal, timeoutMs: config.scanTimeoutSeconds * 1000 });
    if (r.cancelled) throw new Error('Đã hủy quét.');
    if (r.timedOut) throw new Error(`${command[0]} hết thời gian chờ.`);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `Exit ${r.code}`).trim().slice(-600));
    log(tool, `${command.join(' ')} → hoàn tất`);
    return r.stdout;
  };
  const npmPackages: Record<string, NpmInstallation> = {};
  let npmPrefix = '';
  let winget = new Map<string, { current: string; latest: string }>();
  await Promise.all([
    (async () => {
      if (!find('npm')) return;
      try {
        const [inventory, prefix] = await Promise.allSettled([
          ctx.run(['npm', 'list', '-g', '--depth=0', '--json'], { signal, timeoutMs: config.scanTimeoutSeconds * 1000 }),
          exec('scan', ['npm', 'prefix', '-g']),
        ]);
        if (prefix.status === 'fulfilled') npmPrefix = prefix.value.trim();
        else log('scan', `Chưa đọc được npm prefix: ${prefix.reason}`);
        if (inventory.status === 'rejected') throw inventory.reason;
        const result = inventory.value;
        if (result.cancelled || signal.aborted) return;
        if (result.timedOut) throw new Error('npm inventory timeout.');
        const parsed = JSON.parse(result.stdout);
        if (!parsed.dependencies || typeof parsed.dependencies !== 'object' || Array.isArray(parsed.dependencies)) {
          if (result.code !== 0) throw new Error(result.stderr || 'Không đọc được npm inventory.');
        } else for (const [name, pkg] of Object.entries(parsed.dependencies)) {
          if (pkg && typeof pkg === 'object' && !Array.isArray(pkg)) npmPackages[name] = pkg as NpmInstallation;
        }
        if (result.code !== 0) log('scan', 'npm list có cảnh báo dependency; vẫn giữ những gói đọc được từ inventory.');
        if (npmPrefix) for (const [name, pkg] of Object.entries(npmPackages)) {
          if (!/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(name)) continue;
          try {
            const metadata = JSON.parse(readFileSync(join(npmPrefix, 'node_modules', name, 'package.json'), 'utf8')) as NpmInstallation;
            if (metadata.private) pkg.private = true;
          } catch { /* Inventory remains usable when package metadata cannot be read. */ }
        }
      } catch (e) { log('scan', `Không thể đọc npm global: ${String(e)}`); }
    })(),
    (async () => {
      if (!find('winget')) return;
      try { winget = parseWinget(await exec('scan', ['winget', 'list', '--source', 'winget', '--disable-interactivity', '--accept-source-agreements'])); }
      catch (e) { log('scan', `Không thể đọc WinGet: ${String(e)}`); }
    })(),
  ]);
  if (signal.aborted) return tools;
  const consumed = new Set<string>();
  const latestCache = new Map<string, Promise<string>>();
  const npmLatest = (name: string): Promise<string> => {
    if (!latestCache.has(name)) latestCache.set(name, exec(name, ['npm', 'view', name, 'dist-tags.latest', '--json']).then(parseNpmLatest));
    return latestCache.get(name)!;
  };
  const npmVersions = async (name: string, id: string): Promise<string[] | undefined> => {
    const policy = config.policies[id];
    if (!config.updateLevel && !config.sameMajor && !policy?.level && !policy?.range && !policy?.sameMinor && !policy?.sameMajor && !policy?.ignoredVersions?.length) return;
    const input = JSON.parse(await exec(id, ['npm', 'view', name, 'versions', '--json']));
    return (Array.isArray(input) ? input.flat(Infinity) : [input]).filter((v: unknown): v is string => typeof v === 'string');
  };
  const jobs: (() => Promise<void>)[] = [];
  for (const b of builtins) {
    if (config.disabledTools.includes(b.id) || config.customTools.some(t => t.id === b.id)) continue;
    const path = find(b.id);
    if (!path) continue;
    const t: Tool = { id: b.id, name: b.name, command: b.id, path, group: 'CLI', current: '—', latest: '—', manager: '—', status: 'checking', detail: 'Đang nhận diện nguồn cài…', selected: false, versionCommand: [b.id, '--version'] };
    tools.push(t);
    jobs.push(async () => {
      try {
        t.current = version(await exec(t.id, t.versionCommand!)) || '?';
        const normalized = path.toLowerCase().replaceAll('/', '\\');
        let real = path;
        try { real = realpathSync(path); } catch {}
        const ownsNpm = Boolean(b.npm && npmPackages[b.npm] && npmPrefix && [path, real].some(p => p.toLowerCase().startsWith((npmPrefix + sep).toLowerCase())));
        if (ownsNpm && b.npm) {
          consumed.add(b.npm); t.manager = 'npm'; t.resource = 'npm';
          const source = localNpmSource(npmPackages[b.npm]);
          if (source) { checkFailure(t, new UpdateUnavailable(source)); emit(); return; }
          if (config.ignoredNpm.includes(b.npm)) {
            t.status = 'managed'; t.detail = 'Gói nằm trong ignoredNpm.'; emit(); return;
          }
          t.update = ['npm', 'install', '-g', `${b.npm}@latest`];
          t.pinTemplate = ['npm', 'install', '-g', `${b.npm}@{version}`]; t.packageName = b.npm;
          t.latest = await npmLatest(b.npm);
          t.availableVersions = await npmVersions(b.npm, t.id);
          t.status = compare(t.current, t.latest); t.detail = b.npm;
        } else if (normalized.includes('\\openai\\codex\\bin\\') || normalized.includes('\\windowsapps\\openai.codex')) {
          t.manager = 'Codex app'; t.status = 'managed'; t.detail = 'CLI đi kèm ứng dụng Codex; cập nhật từ ứng dụng để giữ đúng bộ phiên bản.';
        } else if (b.id === 'copilot' && normalized.includes('\\copilot-shim\\')) {
          t.manager = 'native'; t.resource = 'native:copilot'; t.update = ['copilot', 'update']; t.status = 'ready';
          t.detail = 'Copilot qua VS Code shim; dùng updater của CLI đang chạy.';
        } else if (normalized.includes('\\scoop\\')) {
          t.manager = 'scoop'; t.resource = 'scoop'; t.update = ['scoop', 'update', b.id]; t.status = 'ready'; t.detail = 'Kiểm tra bản mới bằng Scoop khi cập nhật.';
        } else if (normalized.includes('\\chocolatey\\')) {
          t.manager = 'choco'; t.resource = 'choco'; t.update = ['choco', 'upgrade', b.id === 'git' ? 'git' : b.id, '-y', '--no-progress']; t.status = 'ready'; t.detail = 'Kiểm tra bản mới bằng Chocolatey khi cập nhật.';
        } else if (b.winget && winget.has(b.winget)) {
          const installed = winget.get(b.winget)!;
          t.manager = 'winget'; t.resource = 'winget'; t.latest = installed.latest;
          t.update = ['winget', 'upgrade', '--id', b.winget, '--exact', '--source', 'winget', '--silent', '--disable-interactivity', '--accept-source-agreements', '--accept-package-agreements'];
          t.pinTemplate = [...t.update, '--version', '{version}'];
          t.status = compare(installed.current, installed.latest);
          t.detail = `${b.winget} • phiên bản WinGet: ${installed.current}`;
        } else if (b.native) {
          t.manager = 'native'; t.update = b.native; t.resource = `native:${b.id}`; t.status = 'ready';
          t.detail = 'Updater chính thức sẽ kiểm tra và cài phiên bản theo kênh hiện tại.';
          // Do not compare a native install's stable/preview channel to npm's latest tag.
        } else if (b.id === 'agy') {
          const help = await exec(t.id, ['agy', '--help']);
          if (/^\s+update(?:\s|$)/m.test(help)) {
            t.manager = 'native'; t.resource = 'native:agy'; t.update = ['agy', 'update']; t.status = 'ready'; t.detail = 'Đã xác nhận lệnh update trong agy --help.';
          } else if (/^\s+--update(?:\s|$)/m.test(help)) {
            t.manager = 'native'; t.resource = 'native:agy'; t.update = ['agy', '--update']; t.status = 'ready'; t.detail = 'Đã xác nhận cờ --update trong agy --help.';
          } else { t.manager = 'auto'; t.status = 'managed'; t.detail = 'Antigravity tự cập nhật nền khi chạy agy. Bản này không công bố lệnh cập nhật riêng; xem tài liệu hoặc cấu hình customTools.'; }
          if (ctx.agyLatest || (process.platform === 'win32' && ['x64', 'arm64'].includes(process.arch))) {
            try {
              t.latest = await (ctx.agyLatest ?? (async signal => {
                const platform = process.arch === 'arm64' ? 'windows_arm64' : 'windows_amd64';
                const url = `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${platform}.json`;
                const timeout = AbortSignal.any([signal, AbortSignal.timeout(config.scanTimeoutSeconds * 1000)]);
                const manifest = (ctx.json ? await ctx.json(url, timeout) : await (async () => {
                  const response = await fetch(url, { signal: timeout }); if (!response.ok) throw new Error(`HTTP ${response.status}`); return response.json();
                })()) as { version?: unknown };
                if (typeof manifest.version !== 'string' || !version(manifest.version)) throw new Error('Manifest thiếu version.');
                log(t.id, `Đã đọc manifest chính thức: ${manifest.version}`);
                return version(manifest.version);
              }))(signal);
              if (t.update) t.status = compare(t.current, t.latest);
              else if (compare(t.current, t.latest) === 'current') t.status = 'current';
              else t.detail = `Có bản ${t.latest}; CLI tự cập nhật nền khi mở agy. Không có lệnh cập nhật riêng trong --help.`;
            } catch (e) { log(t.id, `Không đọc được manifest Antigravity: ${String(e)}`); }
          }
        } else { t.status = 'managed'; t.detail = 'Chưa xác định nguồn cài; có thể khai báo customTools.'; }
      } catch (e) { checkFailure(t, e, signal.aborted); log(t.id, t.detail); }
      t.selected = t.status === 'outdated' || t.status === 'ready'; emit();
    });
  }
  emit();
  await pool(jobs, config.workers, () => undefined, job => job(), signal);
  if (config.includeNpm && !signal.aborted) {
    for (const [name, installed] of Object.entries(npmPackages).sort(([a], [b]) => a.localeCompare(b))) {
      if (isApplicationPackage(name) || consumed.has(name) || config.ignoredNpm.includes(name) || config.disabledTools.includes(`npm:${name}`)) continue;
      // Avoid a second npm row for a disabled built-in installed via npm.
      if (builtins.some(b => b.npm === name && config.disabledTools.includes(b.id))) continue;
      const t: Tool = { id: `npm:${name}`, name, packageName: name, group: 'NPM', current: installed.version ?? '?', latest: '—', manager: 'npm', status: 'checking', detail: name, selected: false, update: ['npm', 'install', '-g', `${name}@latest`], pinTemplate: ['npm', 'install', '-g', `${name}@{version}`], resource: 'npm' };
      const source = localNpmSource(installed); if (source) checkFailure(t, new UpdateUnavailable(source));
      else if (!npmPrefix) checkFailure(t, new Error('Chưa xác định được npm global prefix để kiểm tra nguồn cài.'));
      tools.push(t);
    }
    emit();
    await pool(tools.filter(t => t.group === 'NPM' && t.status === 'checking'), config.workers, () => undefined, async t => {
      try { t.latest = await npmLatest(t.name); t.availableVersions = await npmVersions(t.name, t.id); t.status = compare(t.current, t.latest); t.selected = t.status === 'outdated'; }
      catch (e) { checkFailure(t, e, signal.aborted); log(t.id, t.detail); }
      emit();
    }, signal);
  }
  if (!signal.aborted) {
    const extra = await discoverProviders({ config, run: ctx.run, signal, find, log, json: ctx.json,
      progress: extras => ctx.progress([...tools, ...extras].map(t => ({ ...t }))) });
    tools.push(...extra);
  }
  for (const custom of config.customTools) {
    if (config.disabledTools.includes(custom.id)) continue;
    const path = find(custom.command);
    if (!path) continue;
    const t: Tool = { id: custom.id, name: custom.name, command: custom.command, path, group: 'CUSTOM', current: '—', latest: '—', manager: 'custom', status: 'checking', detail: '', selected: false, versionCommand: custom.versionCommand ?? [custom.command, '--version'], update: custom.updateCommand, pinTemplate: custom.pinCommand, rollbackTemplate: custom.rollbackCommand, resource: custom.resource ?? `custom:${custom.id}` };
    tools.push(t); emit();
    if (signal.aborted) break;
    try {
      t.current = version(await exec(t.id, t.versionCommand!)) || '?';
      if (custom.latestCommand) { t.latest = version(await exec(t.id, custom.latestCommand)) || '—'; if (t.latest === '—') throw new UpdateUnavailable('Lệnh kiểm tra không cung cấp bản cập nhật.'); t.status = compare(t.current, t.latest); }
      else t.status = 'ready';
      t.detail = 'Lệnh tùy chỉnh từ cấu hình.'; t.selected = t.status === 'ready' || t.status === 'outdated';
    } catch (e) { checkFailure(t, e, signal.aborted); }
    emit();
  }
  if (!signal.aborted && !config.disabledTools.includes('php')) {
    const php = await discoverPhp(config.php, ctx.run, signal, ctx.json ?? fetchJson);
    if (php) { tools.push(php); emit(); }
  }
  if (signal.aborted) for (const t of tools) if (t.status === 'checking') { t.status = 'cancelled'; t.detail = 'Đã hủy quét.'; }
  emit();
  return tools;
}
