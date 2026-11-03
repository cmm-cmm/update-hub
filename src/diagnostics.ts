import { lstatSync, realpathSync, existsSync } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { basename, dirname, resolve, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { version } from './discovery.js';
import type { DiagnosticReport, Runner, Tool } from './types.js';
import { pool } from './pool.js';

export function pathCandidates(command: string, path = process.env.PATH ?? '', platform = process.platform): string[] {
  const absolute = command.includes('/') || command.includes('\\');
  const dirs = absolute ? [''] : path.split(platform === 'win32' ? ';' : ':');
  const extensions = platform === 'win32' && !/\.(exe|com|cmd|bat|ps1)$/i.test(command) ? ['.exe', '.com', '.cmd', '.bat', '.ps1', ''] : [''];
  const found: string[] = [], seen = new Set<string>();
  for (const dir of dirs) for (const ext of extensions) {
    const file = resolve(dir.replace(/^"|"$/g, ''), command + ext);
    const key = platform === 'win32' ? file.toLowerCase() : file;
    try { if (!seen.has(key) && !lstatSync(file).isDirectory()) { found.push(file); seen.add(key); } } catch {}
  }
  return found;
}
export async function probeDirectory(directory: string): Promise<DiagnosticReport['permissions'][number]> {
  const dir = resolve(directory);
  if (!existsSync(dir)) return { path: dir, writable: null, detail: 'Thư mục chưa tồn tại; chưa thể kiểm tra quyền ghi.' };
  const file = resolve(dir, `.cli-update-hub-write-${randomUUID()}.tmp`);
  if (dirname(file) !== dir) throw new Error('Write probe escaped its directory.');
  let created = false;
  try {
    const descriptor = await open(file, 'wx', 0o600); created = true; await descriptor.close();
    await unlink(file); created = false;
    return { path: dir, writable: true, detail: 'Tạo và xóa file thử thành công; quyền thay executable đang chạy vẫn phụ thuộc installer.' };
  } catch (e) {
    return { path: dir, writable: false, detail: `${(e as NodeJS.ErrnoException).code ?? 'error'}: ${(e as Error).message}` };
  } finally { if (created) { try { await unlink(file); } catch {} } }
}
export function explainFailure(message: string): DiagnosticReport['findings'] {
  const findings: DiagnosticReport['findings'] = [];
  if (/EACCES|EPERM|access denied|permission denied|thiếu quyền/i.test(message)) findings.push({ level: 'error', message: 'Updater bị từ chối quyền truy cập.', remedy: 'Kiểm tra quyền ghi thư mục nguồn cài; với bản system-wide, chạy terminal có quyền phù hợp hoặc chọn bản user-wide.' });
  if (/EBUSY|used by another process|being used|file.*locked|sharing violation/i.test(message)) findings.push({ level: 'error', message: 'File cài đặt đang bị tiến trình khác giữ.', remedy: 'Đóng CLI/ứng dụng đang dùng file được nêu trong log rồi thử lại công cụ này.' });
  if (/ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|HTTP (?:429|5\d\d)|network|TLS|certificate/i.test(message)) findings.push({ level: 'warning', message: 'Lỗi mạng hoặc kết nối đến registry.', remedy: 'Kiểm tra registry, proxy và chứng chỉ; dùng kiểm tra lại bỏ cache khi kết nối ổn định.' });
  if (/PATH|phiên bản.*không|không xác minh|bản mong đợi/i.test(message)) findings.push({ level: 'warning', message: 'Phiên bản sau cập nhật chưa khớp bản đích hoặc chưa xác minh được.', remedy: 'So sánh các bản trong PATH, mở terminal mới nếu PATH đã thay đổi, rồi quét lại.' });
  if (/404|not found|No matching version/i.test(message)) findings.push({ level: 'warning', message: 'Nguồn cài có thể không còn cung cấp phiên bản yêu cầu.', remedy: 'Kiểm tra phiên bản còn được phát hành trong đúng registry.' });
  return findings;
}
export async function diagnoseTool(tool: Tool, runner: Runner, signal: AbortSignal, workers = 2): Promise<DiagnosticReport> {
  const report: DiagnosticReport = { checkedAt: new Date().toISOString(), candidates: [], permissions: [], findings: explainFailure(tool.detail) };
  const command = tool.command ?? (tool.path ? basename(tool.path).replace(/\.(exe|com|cmd|bat|ps1)$/i, '') : /^[a-zA-Z0-9_.-]+$/.test(tool.packageName ?? tool.name) ? tool.packageName ?? tool.name : '');
  const files = command ? pathCandidates(command) : [];
  if (tool.path && !files.some(p => p.toLowerCase() === tool.path!.toLowerCase())) files.push(tool.path);
  report.activePath = files[0];
  const installations = new Set<string>();
  for (const [index, path] of files.entries()) {
    let realPath: string | undefined;
    try { realPath = realpathSync(path); } catch {}
    const canonical = (realPath ?? path).replace(/\.(exe|com|cmd|bat|ps1)$/i, '');
    installations.add(process.platform === 'win32' ? canonical.toLowerCase() : canonical);
    report.candidates.push({ path, realPath, active: index === 0 });
  }
  if (installations.size > 1) report.findings.push({ level: 'warning', message: `Có ${installations.size} bản CLI khác nhau trong PATH.`, remedy: 'Bản đầu tiên được gọi trước. Giữ một nguồn cài chính hoặc chỉnh thứ tự PATH trong Windows Settings.' });
  if (!files.length) report.findings.push({ level: 'info', message: 'Không tìm được executable cùng tên; package có thể cung cấp tên lệnh khác.', remedy: 'Dùng inventory của package manager để xác định lệnh thực thi.' });
  await pool(report.candidates, Math.max(1, Math.min(4, workers)), () => undefined, async candidate => {
    if (signal.aborted || /\.ps1$/i.test(candidate.path)) return;
    const args = !tool.inventory && tool.versionCommand && (tool.versionCommand[0] === tool.command || tool.versionCommand[0] === candidate.path) ? tool.versionCommand.slice(1) : ['--version'];
    const r = await runner([candidate.path, ...args], { signal, timeoutMs: 10_000 });
    if (r.code === 0 && !r.timedOut) candidate.version = version(r.stdout || r.stderr) || undefined;
    else candidate.error = r.cancelled ? 'Đã hủy.' : r.timedOut ? 'Hết thời gian chờ --version.' : (r.stderr || r.stdout || `Exit ${r.code}`).slice(-300);
  }, signal);
  const dirs = new Set(files.map(p => dirname(p)));
  if (tool.manager === 'npm' && !signal.aborted) {
    const prefix = await runner(['npm', 'prefix', '-g'], { signal, timeoutMs: 15_000 });
    if (prefix.code === 0 && prefix.stdout.trim()) {
      const root = resolve(prefix.stdout.trim()); dirs.add(root);
      for (const modules of [join(root, 'node_modules'), join(root, 'lib', 'node_modules')]) {
        if (existsSync(modules)) dirs.add(modules);
        const packageDir = resolve(modules, tool.packageName ?? tool.name);
        if (!relative(modules, packageDir).startsWith('..') && existsSync(packageDir)) dirs.add(packageDir);
      }
    }
  }
  for (const dir of dirs) if (!signal.aborted) report.permissions.push(await probeDirectory(dir));
  for (const permission of report.permissions) if (permission.writable === false) report.findings.push({ level: 'warning', message: `Không ghi được ${permission.path}`, remedy: 'Chọn nguồn cài user-wide hoặc chạy installer với quyền phù hợp. Tool không tự sửa ACL.' });
  if (!report.findings.length) report.findings.push({ level: 'info', message: 'Không phát hiện lỗi PATH/quyền ghi trong các kiểm tra đã thực hiện.', remedy: 'Nếu updater vẫn lỗi, xem log đầy đủ; kiểm tra này không thay thế xác minh sau cài đặt.' });
  return report;
}
