import { existsSync, realpathSync, lstatSync, readdirSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, renameSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import type { PhpBuild, PhpConfig, PhpRuntime, Runner, Tool } from './types.js';
import { Journal, type Transaction, type Step } from './journal.js';
import { atomicJson } from './config.js';
import { delay } from './retry.js';
import { loadedPhpIni } from './php-location.js';

export const phpMetadataUrl = 'https://downloads.php.net/~windows/releases/releases.json';
const releaseRoot = 'https://downloads.php.net/~windows/releases/';
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
function inside(root: string, path: string): string {
  const rel = relative(resolve(root), resolve(path));
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../')) throw new Error(`Đường dẫn nằm ngoài PHP đã cấu hình: ${path}`);
  return rel;
}
export function safeArchivePath(name: string): string {
  const parts = name.replaceAll('\\', '/').split('/');
  if (!name || name.startsWith('/') || parts.some(p => !p || p === '.' || p === '..' || /[:\x00-\x1f<>"|?*]/.test(p) || /[ .]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw new Error(`Archive có đường dẫn không an toàn: ${name}`);
  return parts.join('/');
}
function tree(root: string): { path: string; sha256: string }[] {
  const files: { path: string; sha256: string }[] = []; let size = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name); const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error(`PHP chứa link/reparse point; cần xử lý riêng: ${path}`);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) {
        size += stat.size;
        if (files.length > 20000 || size > 2 * 1024 ** 3) throw new Error('Thư mục PHP quá lớn để tạo checkpoint tự động.');
        files.push({ path: inside(root, path), sha256: hash(readFileSync(path)) });
      } else throw new Error(`File PHP không được hỗ trợ: ${path}`);
    }
  };
  if (lstatSync(root).isSymbolicLink() || !samePath(realpathSync(root), root)) throw new Error('PHP qua junction/symlink cần adapter của nguồn cài.');
  walk(root); return files.sort((a, b) => a.path.localeCompare(b.path));
}
export function parsePhpBuild(info: string): PhpBuild {
  const field = (name: string) => info.split(/\r?\n/).find(line => line.startsWith(`${name} => `))?.slice(name.length + 4).trim() ?? '';
  const build: PhpBuild = { version: field('PHP Version'), api: field('PHP API'), zendApi: field('Zend Extension'), extensionBuild: field('PHP Extension Build'), zendBuild: field('Zend Extension Build'), architecture: field('Architecture'), threadSafety: field('Thread Safety'), compiler: field('Compiler'), debug: field('Debug Build') };
  if (!/^\d+\.\d+\.\d+$/.test(build.version) || Object.values(build).some(v => !v)) throw new Error('Không nhận diện được đầy đủ PHP build/ABI.');
  return build;
}
export function compatibleBuild(a: PhpBuild, b: PhpBuild): boolean {
  return a.version.split('.').slice(0, 2).join('.') === b.version.split('.').slice(0, 2).join('.')
    && (['api', 'zendApi', 'extensionBuild', 'zendBuild', 'architecture', 'threadSafety', 'compiler', 'debug'] as const).every(k => a[k] === b[k]);
}
async function buildAt(executable: string, runner: Runner, signal: AbortSignal): Promise<PhpBuild> {
  const result = await runner([executable, '-n', '-i'], { signal, timeoutMs: 15000 });
  if (result.code !== 0 || result.cancelled || result.timedOut || result.stderr.trim()) throw new Error(`Không đọc được PHP build: ${result.stderr || result.stdout}`);
  return parsePhpBuild(result.stdout);
}
const probeCode = 'echo json_encode(["version"=>PHP_VERSION,"binary"=>PHP_BINARY,"ini"=>php_ini_loaded_file(),"scanned"=>php_ini_scanned_files(),"extdir"=>ini_get("extension_dir"),"modules"=>get_loaded_extensions(false),"zend"=>get_loaded_extensions(true)],JSON_THROW_ON_ERROR);';
export async function probePhp(executable: string, ini: string, runner: Runner, signal: AbortSignal, inheritScan = false): Promise<{ version: string; binary: string; ini: string; scanned: string | false; extdir: string; modules: string[]; zend: string[] }> {
  const result = await runner([executable, '-c', ini, '-r', probeCode], { signal, timeoutMs: 15000,
    env: { PHPRC: '', ...(!inheritScan ? { PHP_INI_SCAN_DIR: join(dirname(executable), '.updatehub-no-ini-scan') } : {}) }, cwd: dirname(executable) });
  if (result.code !== 0 || result.cancelled || result.timedOut || result.stderr.trim()) throw new Error(`PHP startup/extension lỗi: ${result.stderr || result.stdout}`);
  let data: Awaited<ReturnType<typeof probePhp>>;
  try { data = JSON.parse(result.stdout.trim()); } catch { throw new Error(`PHP startup warning hoặc kết quả probe không hợp lệ: ${result.stdout.slice(0, 700)}`); }
  if (!data || typeof data.version !== 'string' || !Array.isArray(data.modules) || !Array.isArray(data.zend) || !samePath(data.binary, executable) || !data.ini || !samePath(data.ini, ini) || data.scanned) throw new Error('PHP không nạp đúng executable/INI hoặc có INI bổ sung ngoài profile.');
  return data;
}
function assertPortable(profile: PhpConfig): { executable: string; directory: string; ini: string } {
  const executable = resolve(profile.executable), directory = dirname(executable), ini = resolve(profile.ini ?? join(directory, 'php.ini'));
  if (!profile.enabled || profile.source !== 'portable' || !samePath(realpathSync(executable), executable) || basename(executable).toLowerCase() !== 'php.exe') throw new Error('Chỉ cập nhật PHP portable tại đường dẫn tuyệt đối đã cấu hình.');
  if (dirname(directory) === directory || /(?:^|[\\/])(?:windows|program files(?: \(x86\))?|scoop|chocolatey|\.frankenphp|herd|laragon)(?:[\\/]|$)/i.test(directory)
    || ['frankenphp.exe', 'herd.exe', 'unins000.exe'].some(file => existsSync(join(directory, file)))) throw new Error('PHP thuộc bộ công cụ/installer khác; cần adapter nguồn cài, không cập nhật portable.');
  inside(directory, ini);
  if (!existsSync(ini) || lstatSync(ini).isSymbolicLink()) throw new Error('Cần php.ini thực bên trong PHP đã cấu hình.');
  return { executable, directory, ini };
}
export function selectPhpRelease(input: unknown, build: PhpBuild): { version: string; archive: NonNullable<PhpRuntime['archive']> } {
  const branch = build.version.split('.').slice(0, 2).join('.');
  const row = (input as Record<string, Record<string, unknown>>)?.[branch];
  const compiler = build.extensionBuild.match(/,(V[CS]\d+)$/i)?.[1]?.toLowerCase();
  const variant = `${build.threadSafety === 'enabled' ? 'ts' : 'nts'}-${compiler}-${build.architecture.toLowerCase()}`;
  const zip = (row?.[variant] as { zip?: { path: string; sha256: string } })?.zip;
  const packageVersion = String(row?.version ?? '');
  if (!new RegExp(`^${branch.replace('.', '\\.')}\\.\\d+(?:-\\d+)?$`).test(packageVersion) || !zip || !/^[a-f\d]{64}$/i.test(zip.sha256) || !/^php-[\w.-]+\.zip$/.test(zip.path) || !zip.path.startsWith(`php-${packageVersion}-`)) throw new Error(`Không có release chính thức cùng nhánh/build ${branch} / ${variant}.`);
  return { version: packageVersion.replace(/-\d+$/, ''), archive: { url: releaseRoot + zip.path, sha256: zip.sha256.toLowerCase(), packageVersion } };
}
export async function discoverPhp(profile: PhpConfig | undefined, runner: Runner, signal: AbortSignal, json: (url: string, signal: AbortSignal) => Promise<unknown>): Promise<Tool | undefined> {
  if (!profile?.enabled) return undefined;
  const tool: Tool = { id: 'php', name: 'PHP / configured environment', group: 'CLI', command: 'php', path: profile.executable,
    current: '—', latest: '—', manager: 'php-portable', resource: `php:${resolve(profile.executable).toLowerCase()}`, status: 'checking', detail: '', selected: false, versionCommand: [profile.executable, '-n', '-v'] };
  if (!existsSync(profile.executable)) { tool.status = 'missing'; tool.detail = 'Không tìm thấy PHP tại đường dẫn đã cấu hình; không tìm hoặc cập nhật PHP khác.'; return tool; }
  try {
    const build = await buildAt(profile.executable, runner, signal);
    tool.current = build.version;
    const ini = profile.ini ?? await loadedPhpIni(profile.executable, runner, signal);
    const paths = assertPortable({ ...profile, ini });
    const probe = await probePhp(paths.executable, paths.ini, runner, signal, true);
    const extensionDirectory = resolve(paths.directory, probe.extdir);
    inside(paths.directory, join(extensionDirectory, '_probe'));
    if (!samePath(extensionDirectory, join(paths.directory, 'ext'))) throw new Error('Adapter portable hiện yêu cầu extension_dir trỏ vào ext của runtime.');
    tool.current = build.version;
    const release = selectPhpRelease(await json(phpMetadataUrl, AbortSignal.any([signal, AbortSignal.timeout(20000)])), build);
    let receipt: { sha256?: string; executableHash?: string; packageVersion?: string } = {};
    try { receipt = JSON.parse(readFileSync(join(paths.directory, '.updatehub-php.json'), 'utf8')); } catch {}
    const receiptKnown = receipt.executableHash === hash(readFileSync(paths.executable)) && new RegExp(`^${build.version.replaceAll('.', '\\.')}(-\\d+)?$`).test(receipt.packageVersion ?? '');
    const installedRevision = Number(receipt.packageVersion?.match(/-(\d+)$/)?.[1] ?? 0), targetRevision = Number(release.archive.packageVersion.match(/-(\d+)$/)?.[1] ?? 0);
    const revisionUpdate = release.version === build.version && (!receiptKnown || installedRevision < targetRevision || installedRevision === targetRevision && receipt.sha256 !== release.archive.sha256);
    tool.php = { ...paths, build, modules: probe.modules, zendModules: probe.zend, scanned: [], extensionDirectory, archive: release.archive, revisionUpdate,
      extensions: [...probe.modules, ...probe.zend].map(name => ({ name, action: 'KEEP', detail: 'Bắt buộc giữ và xác minh sau cập nhật; DLL ngoài được kiểm tra ABI trước khi tái sử dụng.' })) };
    tool.latest = release.version; tool.target = release.version; tool.availableVersions = [release.version];
    tool.update = ['updatehub:php', paths.executable, release.version]; tool.pinTemplate = ['updatehub:php', paths.executable, '{version}']; tool.rollbackTemplate = ['updatehub:php-rollback', paths.executable, '{version}'];
    const compare = build.version.split('.').map(Number), target = release.version.split('.').map(Number);
    const newer = target.some((n, i) => n > compare[i] && target.slice(0, i).every((v, j) => v === compare[j]));
    tool.status = newer || revisionUpdate ? 'outdated' : 'current'; tool.selected = tool.status === 'outdated';
    tool.detail = `Chỉ ${paths.executable} • patch ${build.version.split('.').slice(0, 2).join('.')}.* • package ${release.archive.packageVersion}${revisionUpdate ? ' • chưa xác minh revision đang cài' : ''}`;
  } catch (error) { tool.status = signal.aborted ? 'cancelled' : 'held'; tool.detail = String(error); tool.update = undefined; }
  return tool;
}
export interface PhpDownloadOptions { retries?: number; retryDelaySeconds?: number; fetcher?: typeof fetch }
export async function downloadPhp(url: string, signal: AbortSignal, progress: (detail: string) => void, options: PhpDownloadOptions = {}): Promise<Uint8Array> {
  if (!url.startsWith(releaseRoot) || !/^php-[\w.-]+\.zip$/.test(url.slice(releaseRoot.length))) throw new Error('Nguồn tải PHP không được chấp nhận.');
  const limit = 128 * 1024 ** 2, chunks: Uint8Array[] = []; let size = 0, total = 0, lastProgress = 0;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const response = await (options.fetcher ?? fetch)(url, { signal, redirect: 'error', headers: size ? { Range: `bytes=${size}-` } : {} });
      if (!response.ok || !response.body) throw new Error(`Download PHP HTTP ${response.status}`);
      if (response.status === 206) {
        const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (!range || Number(range[1]) !== size || Number(range[2]) < size || (total && Number(range[3]) !== total)) throw new Error('PHP download Content-Range không khớp.');
        total = Number(range[3]);
      } else {
        if (size) { chunks.length = 0; size = 0; progress('Server không hỗ trợ resume; tải lại từ đầu.'); }
        total = Number(response.headers.get('content-length')) || 0;
      }
      if (total > limit) throw new Error('Archive PHP vượt giới hạn 128 MB.');
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length; if (size > limit) throw new Error('Archive PHP vượt giới hạn 128 MB.'); chunks.push(chunk);
        if (Date.now() - lastProgress >= 500 || size === total) {
          lastProgress = Date.now(); progress(`Download ${(size / 1024 ** 2).toFixed(1)} MB${total ? ` / ${(total / 1024 ** 2).toFixed(1)} MB (${Math.floor(size / total * 100)}%)` : ''}`);
        }
      }
      if (total && size !== total) throw new TypeError('PHP download terminated before Content-Length.');
      return Buffer.concat(chunks);
    } catch (error) {
      if (signal.aborted || attempt >= (options.retries ?? 2) || !/terminated|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|HTTP (?:429|5\d\d)/i.test(String(error))) throw error;
      const seconds = (options.retryDelaySeconds ?? 2) * 2 ** attempt;
      progress(`Download retry ${attempt + 2}: giữ ${(size / 1024 ** 2).toFixed(1)} MB, thử lại sau ${seconds}s.`); await delay(seconds * 1000, signal);
    }
  }
}
export function extractPhp(bytes: Uint8Array, directory: string): void {
  let size = 0, count = 0; const seen = new Set<string>();
  const files = unzipSync(bytes, { filter(file) {
    const name = file.name.replace(/\/$/, ''); safeArchivePath(name);
    const key = name.toLowerCase(); if (seen.has(key)) throw new Error('Archive có tên file trùng trên Windows.'); seen.add(key);
    size += file.originalSize; if (++count > 20000 || size > 512 * 1024 ** 2) throw new Error('Archive PHP giải nén vượt giới hạn.'); return !file.name.endsWith('/');
  } });
  for (const [name, data] of Object.entries(files)) { const path = join(directory, safeArchivePath(name)); inside(directory, path); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, data); }
  if (!existsSync(join(directory, 'php.exe')) || !existsSync(join(directory, 'ext'))) throw new Error('Archive không chứa PHP Windows runtime hợp lệ.');
}
function translateIni(text: string, from: string, to: string): string {
  // PHP accepts forward slashes on Windows. Replace both spellings of this runtime only.
  for (const form of [from, from.replaceAll('\\', '/'), from.replaceAll('\\', '\\\\')]) text = text.replace(new RegExp(form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), to.replaceAll('\\', '/'));
  return text;
}
function migrate(profile: PhpConfig, runtime: PhpRuntime, stage: string): string {
  const ini = join(stage, inside(runtime.directory, runtime.ini));
  let content = readFileSync(runtime.ini, 'utf8');
  const directives = [...content.matchAll(/^\s*(?:zend_)?extension\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\r\n]+))/gmi)].map(m => (m[1] ?? m[2] ?? m[3]).trim());
  for (const value of directives) {
    const candidates = /\.dll$/i.test(value) ? [value] : [value, `${value}.dll`, `php_${value}.dll`];
    const oldFile = candidates.map(filename => isAbsolute(filename) ? resolve(filename) : resolve(runtime.extensionDirectory, filename)).find(file => existsSync(file));
    if (!oldFile) throw new Error(`Extension bật nhưng không tìm thấy DLL: ${value}`);
    inside(runtime.extensionDirectory, oldFile);
    const target = join(stage, 'ext', relative(runtime.extensionDirectory, oldFile));
    if (!existsSync(target)) {
      if (!existsSync(oldFile) || lstatSync(oldFile).isSymbolicLink()) throw new Error(`Extension bật nhưng thiếu hoặc là link: ${value}`);
      mkdirSync(dirname(target), { recursive: true }); copyFileSync(oldFile, target);
      runtime.extensions.push({ name: value, action: 'REUSE', detail: 'Cùng ABI; yêu cầu nạp thử thành công.' });
    }
  }
  for (const file of profile.extraFiles ?? []) {
    const source = resolve(runtime.directory, file), dest = resolve(stage, file); inside(runtime.directory, source); inside(stage, dest);
    if (existsSync(dest)) throw new Error(`extraFiles không được ghi đè file gói mới: ${file}`);
    if (!lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) throw new Error(`extraFiles không phải file thực: ${file}`);
    mkdirSync(dirname(dest), { recursive: true }); copyFileSync(source, dest);
  }
  content = translateIni(content, runtime.directory, stage);
  // Make relative extension_dir independent of the launcher's working directory.
  content += `\n; updatehub: keep extensions inside this configured runtime\nextension_dir="${join(stage, 'ext').replaceAll('\\', '/')}"\n`;
  mkdirSync(dirname(ini), { recursive: true }); writeFileSync(ini, content, 'utf8'); return ini;
}
function verifyModules(probe: Awaited<ReturnType<typeof probePhp>>, runtime: PhpRuntime, profile: PhpConfig): void {
  const names = new Set([...probe.modules, ...probe.zend].map(s => s.toLowerCase()));
  const missing = [...runtime.modules, ...runtime.zendModules, ...(profile.requiredExtensions ?? [])].filter(s => !names.has(s.toLowerCase()));
  if (missing.length) throw new Error(`PHP thiếu extension bắt buộc: ${missing.join(', ')}`);
}
export interface PhpUpdateContext { journal: Journal; tx: Transaction; runner: Runner; signal: AbortSignal; profile: PhpConfig; timeoutMs?: number; retries?: number; retryDelaySeconds?: number; step: (step: Step, detail: string) => void; download?: typeof downloadPhp }
function validateTransaction(tx: Transaction, profile: PhpConfig): NonNullable<Transaction['php']> {
  const p = tx.php; if (!p || tx.adapter !== 'php' || !samePath(profile.executable, p.executable) || !samePath(dirname(p.executable), p.directory) || basename(p.executable).toLowerCase() !== 'php.exe') throw new Error('Checkpoint không thuộc PHP đang cấu hình.');
  inside(p.directory, p.ini);
  const parent = dirname(p.directory);
  if (p.directory === parent || !samePath(p.stage, join(parent, `.updatehub-php-${tx.id}`)) || !samePath(p.backup, join(parent, `.updatehub-backup-${tx.id}`)) || !samePath(p.failed, join(parent, `.updatehub-failed-${tx.id}`))) throw new Error('Đường dẫn checkpoint PHP không hợp lệ.');
  return p;
}
function validateBackup(p: NonNullable<Transaction['php']>): void {
  if (!p.files?.length || JSON.stringify(tree(p.backup)) !== JSON.stringify(p.files)) throw new Error('Backup PHP bị thiếu hoặc đã đổi checksum; giữ nguyên để kiểm tra thủ công.');
}
/** Restore at the original path; retain the rejected runtime for diagnostics. Never delete runtime directories. */
export async function restorePhp(tx: Transaction, profile: PhpConfig, journal: Journal, runner: Runner, recovery = false): Promise<void> {
  const p = validateTransaction(tx, profile);
  if (!existsSync(p.backup)) {
    if (!existsSync(p.directory)) throw new Error('Không tìm thấy PHP gốc hoặc backup.');
    if (p.files && JSON.stringify(tree(p.directory)) !== JSON.stringify(p.files)) throw new Error('Backup đã mất và PHP hiện tại không khớp checkpoint; cần kiểm tra thủ công.');
    const before = await probePhp(p.executable, p.ini, runner, new AbortController().signal);
    if (before.version !== tx.current) throw new Error('PHP gốc đã đổi; cần kiểm tra thủ công.');
    journal.finish(tx, 'recovered'); return;
  }
  validateBackup(p); tx.status = 'running'; journal.step(tx, 'rollback', 'Khôi phục checkpoint PHP tại đường dẫn gốc.');
  if (existsSync(p.directory)) {
    if (existsSync(p.failed)) throw new Error('Thư mục giữ runtime lỗi đã tồn tại; cần kiểm tra thủ công.');
    if (lstatSync(p.directory).isSymbolicLink() || !samePath(realpathSync(p.directory), p.directory)) throw new Error('Đường dẫn PHP gốc đã đổi thành link.');
    renameSync(p.directory, p.failed);
  }
  renameSync(p.backup, p.directory);
  const result = await probePhp(p.executable, p.ini, runner, new AbortController().signal);
  if (result.version !== tx.current) throw new Error('Đã phục hồi file nhưng PHP cũ chưa vượt kiểm tra.');
  journal.finish(tx, recovery ? 'recovered' : 'rolled-back');
}
export async function updatePhp(tool: Tool, ctx: PhpUpdateContext): Promise<void> {
  const { profile, tx, journal, runner, signal } = ctx;
  const runtime = tool.php; if (!runtime?.archive || !tool.target) throw new Error('Thiếu metadata PHP; quét lại.');
  const original = assertPortable({ ...profile, ini: profile.ini ?? runtime.ini });
  if (!samePath(original.executable, runtime.executable) || !samePath(original.ini, runtime.ini)) throw new Error('Profile PHP đã thay đổi; quét lại.');
  const expectedRelease = selectPhpRelease({ [runtime.build.version.split('.').slice(0, 2).join('.')]: {
    version: runtime.archive.packageVersion,
    [`${runtime.build.threadSafety === 'enabled' ? 'ts' : 'nts'}-${runtime.build.extensionBuild.match(/,(V[CS]\d+)$/i)?.[1]?.toLowerCase()}-${runtime.build.architecture.toLowerCase()}`]: { zip: { path: runtime.archive.url.slice(releaseRoot.length), sha256: runtime.archive.sha256 } },
  } }, runtime.build);
  if (expectedRelease.version !== tool.target || expectedRelease.archive.url !== runtime.archive.url) throw new Error('Đích PHP không thuộc patch profile hiện tại.');
  const check = (step: Step, detail: string) => { signal.throwIfAborted(); journal.step(tx, step, detail); ctx.step(step, detail); };
  const parent = dirname(original.directory);
  tx.php = { ...original, stage: join(parent, `.updatehub-php-${tx.id}`), backup: join(parent, `.updatehub-backup-${tx.id}`), failed: join(parent, `.updatehub-failed-${tx.id}`) };
  journal.save(tx); const p = validateTransaction(tx, profile);
  try {
    check('preflight', `PHP cố định: ${original.executable}`);
    const live = await probePhp(original.executable, original.ini, runner, signal, true);
    if (live.version !== tool.current || !compatibleBuild(runtime.build, await buildAt(original.executable, runner, signal))) throw new Error('PHP đã đổi từ lần quét; dừng để kiểm tra lại.');
    p.files = tree(original.directory); journal.save(tx);
    check('prepare', 'Chuẩn bị staging riêng cạnh runtime; không sửa bản đang chạy.'); mkdirSync(p.stage);
    check('download', `Tải ${runtime.archive.packageVersion}, xác minh SHA-256.`);
    const bytes = await (ctx.download ?? downloadPhp)(runtime.archive.url, AbortSignal.any([signal, AbortSignal.timeout(ctx.timeoutMs ?? 600000)]), detail => ctx.step('download', detail), { retries: ctx.retries, retryDelaySeconds: ctx.retryDelaySeconds });
    if (hash(bytes) !== runtime.archive.sha256) throw new Error('PHP archive SHA-256 không khớp.');
    extractPhp(bytes, p.stage);
    const stagedExecutable = join(p.stage, 'php.exe'); const stagedBuild = await buildAt(stagedExecutable, runner, signal);
    if (stagedBuild.version !== tool.target || !compatibleBuild(runtime.build, stagedBuild)) throw new Error('PHP đích khác nhánh hoặc ABI/TS/compiler/architecture/debug không tương thích.');
    check('migrate', 'Giữ INI và extension ngoài tương thích; không ghi đè DLL gói mới.');
    const stagedIni = migrate(profile, runtime, p.stage);
    check('validate', 'Nạp thử PHP staging và toàn bộ extension bắt buộc.');
    verifyModules(await probePhp(stagedExecutable, stagedIni, runner, signal), runtime, profile);
    if (JSON.stringify(tree(original.directory)) !== JSON.stringify(p.files)) throw new Error('PHP/config đã bị sửa trong khi staging; không kích hoạt.');
    // Write final paths before activation. The stage has already passed its isolated load test.
    writeFileSync(stagedIni, translateIni(readFileSync(stagedIni, 'utf8'), p.stage, p.directory), 'utf8');
    atomicJson(join(p.stage, '.updatehub-php.json'), { packageVersion: runtime.archive.packageVersion, sha256: runtime.archive.sha256, executableHash: hash(readFileSync(stagedExecutable)) }, true);
    check('backup', 'Checkpoint đầy đủ: chuyển nguyên runtime cũ sang backup, giữ manifest SHA-256.');
    renameSync(p.directory, p.backup);
    check('activate', 'Kích hoạt đúng thư mục PHP đã cấu hình.'); renameSync(p.stage, p.directory); p.activated = true; journal.save(tx);
    check('verify', 'Xác minh PHP tại đường dẫn cuối và extension sau kích hoạt.');
    const after = await probePhp(p.executable, p.ini, runner, signal); verifyModules(after, runtime, profile);
    if (after.version !== tool.target) throw new Error(`PHP sau cập nhật ${after.version}, cần ${tool.target}.`);
    tool.current = after.version; runtime.build = stagedBuild; runtime.revisionUpdate = false;
    journal.finish(tx, 'complete');
  } catch (error) {
    tx.error = String(error); journal.save(tx);
    if (existsSync(p.backup)) {
      ctx.step('rollback', 'Kiểm tra thất bại; tự khôi phục PHP cũ.');
      try { await restorePhp(tx, profile, journal, runner); } catch (restoreError) { tx.status = 'running'; tx.error = `${error}; recovery: ${restoreError}`; journal.save(tx); throw new Error(`${tx.error}. Dùng --recover ${tx.id}.`); }
    } else journal.finish(tx, 'failed', String(error));
    throw error;
  }
}
