import type { Command, Config, ProviderId, Runner, Tool, RunOptions } from './types.js';
import { pool } from './pool.js';
import semver from 'semver';
import { isApplicationPackage, applicationVersion } from './application.js';
import { UpdateUnavailable, checkFailure, localNpmSource, parseNpmLatest, type NpmInstallation } from './update-availability.js';

export interface InstalledPackage { name: string; version: string; command?: string; managed?: string; unavailable?: string; kind?: 'formula' | 'cask'; versions?: string[] }
export const inventoryCommands: Record<ProviderId, Command> = {
  pnpm: ['pnpm', 'list', '-g', '--depth=0', '--json'], pipx: ['pipx', 'list', '--json'],
  uv: ['uv', 'tool', 'list'], dotnet: ['dotnet', 'tool', 'list', '--global'],
  cargo: ['cargo', 'install', '--list'], brew: ['brew', 'info', '--json=v2', '--installed'],
};
export function parseInventory(provider: ProviderId, output: string): InstalledPackage[] {
  if (!output.trim()) return [];
  if (provider === 'pnpm') {
    const input = JSON.parse(output);
    const roots = Array.isArray(input) ? input : [input];
    return roots.flatMap(root => Object.entries(root.dependencies ?? {}).flatMap(([name, v]) => {
      if (!v || typeof v !== 'object') return [];
      const value = v as NpmInstallation;
      return typeof value.version === 'string' ? [{ name, version: value.version, unavailable: localNpmSource(value) }] : [];
    }));
  }
  if (provider === 'pipx') {
    const input = JSON.parse(output);
    return Object.entries(input.venvs ?? {}).flatMap(([name, v]) => {
      const main = (v as { metadata?: { main_package?: Record<string, unknown> } }).metadata?.main_package;
      if (!main || typeof main.package_version !== 'string') return [];
      const pkg = typeof main.package === 'string' ? main.package : name;
      const source = typeof main.package_or_url === 'string' ? main.package_or_url : pkg;
      return [{ name, version: main.package_version, command: pkg,
        managed: /git\+|https?:|file:|^\.|[\\/]/.test(source) || /[=<>~!]/.test(source) ? 'pipx source có URL/constraint; dùng custom adapter để giữ đúng nguồn.' : undefined }];
    });
  }
  if (provider === 'brew') {
    const input = JSON.parse(output);
    return [...(input.formulae ?? []).flatMap((p: { name: string; full_name?: string; installed?: { version: string }[]; versions?: { stable: string }; pinned?: boolean }) =>
      p.installed?.length ? [{ name: p.full_name || p.name, version: p.installed.at(-1)!.version, kind: 'formula' as const, versions: [p.versions?.stable ?? ''], managed: p.pinned ? 'Formula đã được brew pin.' : undefined }] : []),
    ...(input.casks ?? []).flatMap((p: { token: string; installed?: string; version?: string }) => p.installed ? [{ name: p.token, version: p.installed, kind: 'cask' as const, versions: [p.version ?? ''] }] : [])];
  }
  const result: InstalledPackage[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (provider === 'dotnet') {
      const match = line.match(/^([a-zA-Z0-9_.-]+)\s+(\d+\.\S+)\s+(\S+)/);
      if (match) result.push({ name: match[1], version: match[2], command: match[3].split(',')[0] });
    } else {
      const match = line.match(/^([a-zA-Z0-9_.-]+)\s+v(\d[^\s:]*)(.*)$/);
      if (match) result.push({ name: match[1], version: match[2], managed: /git\+|https?:|file:/.test(match[3]) ? 'Bản cài từ git/URL; cần updater tùy chỉnh để giữ nguồn.' : undefined });
    }
  }
  return result;
}
export function providerUpdate(provider: ProviderId, pkg: InstalledPackage): { update: Command; pinTemplate?: Command } {
  const name = pkg.name;
  if (provider === 'pnpm' && isPnpmSelf(name)) return { update: ['pnpm', 'self-update', 'latest'], pinTemplate: ['pnpm', 'self-update', '{version}'] };
  switch (provider) {
    case 'pnpm': return { update: ['pnpm', 'add', '-g', `${name}@latest`], pinTemplate: ['pnpm', 'add', '-g', `${name}@{version}`] };
    case 'pipx': return { update: ['pipx', 'upgrade', name] };
    case 'uv': return { update: ['uv', 'tool', 'upgrade', name], pinTemplate: ['uv', 'tool', 'upgrade', name, '--upgrade-package', `${name}=={version}`] };
    case 'dotnet': return { update: ['dotnet', 'tool', 'update', '--global', name], pinTemplate: ['dotnet', 'tool', 'update', '--global', name, '--version', '{version}'] };
    case 'cargo': return { update: ['cargo', 'install', name, '--locked'], pinTemplate: ['cargo', 'install', name, '--locked', '--version', '{version}'] };
    case 'brew': return { update: ['brew', 'upgrade', `--${pkg.kind ?? 'formula'}`, name] };
  }
}
export const isPnpmSelf = (name: string) => name === 'pnpm' || name === '@pnpm/exe';
export type JsonFetcher = (url: string, signal: AbortSignal) => Promise<unknown>;
export const fetchJson: JsonFetcher = async (url, signal) => {
  const response = await fetch(url, { signal, headers: { 'User-Agent': `CLI-Update-Hub/${applicationVersion} (local CLI updater)`, Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response.json();
};
export function registryUrl(provider: ProviderId, name: string): string | undefined {
  if (provider === 'pipx' || provider === 'uv') return `https://pypi.org/pypi/${encodeURIComponent(name)}/json`;
  if (provider === 'dotnet') return `https://api.nuget.org/v3-flatcontainer/${encodeURIComponent(name.toLowerCase())}/index.json`;
  if (provider === 'cargo') return `https://crates.io/api/v1/crates/${encodeURIComponent(name)}/versions`;
}
export function parseRegistry(provider: ProviderId, input: unknown): string[] {
  const data = input as { releases?: Record<string, unknown>; versions?: (string | { num: string; yanked?: boolean })[] };
  const versions = provider === 'pipx' || provider === 'uv' ? Object.keys(data.releases ?? {}) : (data.versions ?? []).flatMap(v => typeof v === 'string' ? [v] : v.yanked ? [] : [v.num]);
  return semver.rsort(versions.filter(v => semver.valid(v) && !semver.prerelease(v)));
}
export interface ProviderContext {
  config: Config; run: Runner; signal: AbortSignal; find: (name: string) => string | undefined;
  log: (tool: string, message: string) => void; progress: (tools: Tool[]) => void; json?: JsonFetcher;
}
export async function discoverProviders(ctx: ProviderContext): Promise<Tool[]> {
  const tools: Tool[] = [];
  const emit = () => ctx.progress(tools.map(t => ({ ...t })));
  const execute = async (command: Command): Promise<string> => {
    const r = await ctx.run(command, { signal: ctx.signal, timeoutMs: ctx.config.scanTimeoutSeconds * 1000 });
    if (r.cancelled) throw new Error('Đã hủy quét.');
    if (r.code !== 0 || r.timedOut) throw new Error((r.stderr || r.stdout || `Exit ${r.code}`).slice(-500));
    return r.stdout || r.stderr;
  };
  await pool(ctx.config.providers.filter(p => ctx.find(p)), ctx.config.workers, () => undefined, async provider => {
    try {
      const packages = parseInventory(provider, await execute(inventoryCommands[provider]));
      const jobs: Tool[] = [];
      for (const pkg of packages) {
        if (provider === 'pnpm' && isApplicationPackage(pkg.name)) continue;
        // Old standalone installs can leave @pnpm/exe in inventory after self-update.
        if (provider === 'pnpm' && pkg.name === '@pnpm/exe' && packages.some(p => p.name === 'pnpm')) continue;
        const id = `${provider}:${pkg.name}`;
        if (ctx.config.disabledTools.includes(id)) continue;
        const commands = providerUpdate(provider, pkg);
        const tool: Tool = { id, name: pkg.name, packageName: pkg.name, inventory: provider,
          group: provider === 'pnpm' ? 'PNPM' : provider === 'pipx' || provider === 'uv' ? 'PYTHON' : provider === 'dotnet' ? 'DOTNET' : provider === 'cargo' ? 'CARGO' : 'BREW',
          current: pkg.version, latest: pkg.versions?.[0] ?? '—', availableVersions: pkg.versions,
          manager: provider, resource: provider, status: pkg.managed ? 'managed' : 'checking', selected: false,
          path: pkg.command ? ctx.find(pkg.command) : ctx.find(pkg.name),
          detail: pkg.managed ?? `${provider} / ${pkg.name}`, ...(!pkg.managed ? commands : {}),
          versionCommand: inventoryCommands[provider],
        };
        if (provider === 'pnpm' && isPnpmSelf(pkg.name)) {
          tool.inventory = undefined; tool.command = 'pnpm'; tool.path = ctx.find('pnpm'); tool.versionCommand = ['pnpm', '--version'];
        }
        if (pkg.unavailable) checkFailure(tool, new UpdateUnavailable(pkg.unavailable));
        tools.push(tool); if (!pkg.managed && !pkg.unavailable) jobs.push(tool);
      }
      emit();
      // Registry reads within a provider are bounded too; update writes use resource locks.
      await pool(jobs, ctx.config.workers, () => undefined, async tool => {
        try {
          if (provider === 'pnpm') {
            if (isPnpmSelf(tool.name)) {
              const actual = semver.valid((await execute(['pnpm', '--version'])).trim());
              if (!actual) throw new Error('Không xác định được phiên bản pnpm đang chạy.');
              tool.current = actual;
            }
            const packageName = isPnpmSelf(tool.name) ? 'pnpm' : tool.name;
            tool.latest = parseNpmLatest(await execute(['pnpm', 'view', packageName, 'dist-tags.latest', '--json']));
            const policy = ctx.config.policies[tool.id];
            if (ctx.config.updateLevel || ctx.config.sameMajor || policy?.level || policy?.range || policy?.sameMinor || policy?.sameMajor || policy?.ignoredVersions?.length) {
              const all = JSON.parse(await execute(['pnpm', 'view', packageName, 'versions', '--json']));
              tool.availableVersions = Array.isArray(all) ? all : [all];
            }
          } else {
            const url = registryUrl(provider, tool.name);
            if (url) {
              const getJson = ctx.json ?? ((url: string, signal: AbortSignal) => fetchJson(url, AbortSignal.any([signal, AbortSignal.timeout(ctx.config.scanTimeoutSeconds * 1000)])));
              const versions = parseRegistry(provider, await getJson(url, ctx.signal));
              if (!versions.length) throw new UpdateUnavailable('Nguồn cài không có release được hỗ trợ.');
              tool.latest = versions[0];
              const policy = ctx.config.policies[tool.id];
                tool.availableVersions = ctx.config.updateLevel || ctx.config.sameMajor || policy?.level || policy?.range || policy?.sameMinor || policy?.sameMajor || policy?.ignoredVersions?.length ? versions : versions.slice(0, 1);
            }
          }
          tool.status = !semver.valid(tool.current) || !semver.valid(tool.latest) ? 'ready' : semver.lt(tool.current, tool.latest) ? 'outdated' : 'current';
          tool.selected = tool.status === 'outdated' || tool.status === 'ready';
        } catch (e) { checkFailure(tool, e, ctx.signal.aborted); ctx.log(tool.id, tool.detail); }
        emit();
      }, ctx.signal);
    } catch (e) { ctx.log(provider, `Không thể đọc ${provider}: ${String(e)}`); }
  }, ctx.signal);
  return tools;
}
export function verifyInventory(tool: Tool, output: string): string {
  return tool.inventory ? parseInventory(tool.inventory, output).find(p => p.name === (tool.packageName ?? tool.name))?.version ?? '' : '';
}
