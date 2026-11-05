import type { RunResult, Tool } from './types.js';
import semver from 'semver';

export class UpdateUnavailable extends Error {}
export function missingRelease(error: unknown): boolean {
  return error instanceof UpdateUnavailable || /\b(?:E404|ETARGET|ENOVERSIONS)\b|HTTP\s+(?:404|410)\b|(?:404|410)\s+(?:Not Found|Gone)|no (?:matching version|versions|releases)\b/i.test(String(error));
}
export function unavailableMetadata(result: RunResult): boolean {
  return !result.cancelled && !result.timedOut && result.code !== 0 && missingRelease(`${result.stderr}\n${result.stdout}`);
}
export function checkFailure(tool: Tool, error: unknown, cancelled = false): void {
  cancelled ||= /AbortError|Đã hủy/i.test(String(error));
  const unavailable = missingRelease(error);
  tool.status = cancelled ? 'cancelled' : unavailable ? 'unavailable' : 'check-failed';
  tool.selected = false; tool.update = undefined; tool.unrestrictedUpdate = undefined; tool.target = undefined;
  tool.detail = cancelled ? 'Đã hủy kiểm tra.' : unavailable
    ? `Cập nhật không khả dụng: nguồn cài không cung cấp release phù hợp hoặc gói không được công bố. ${String(error)}`
    : `Chưa kiểm tra được cập nhật; quét lại khi nguồn cài hoạt động. ${String(error)}`;
}
export interface NpmInstallation { version?: string; resolved?: string; _resolved?: string; _from?: string; link?: boolean; private?: boolean }
export function localNpmSource(pkg: NpmInstallation): string | undefined {
  if (pkg.private) return 'Gói private do người dùng quản lý; không tự chuyển sang npm registry.';
  if (pkg.link) return 'Gói liên kết local; cập nhật từ mã nguồn của người dùng.';
  const value = pkg.resolved ?? pkg._resolved ?? pkg._from ?? pkg.version ?? '';
  const source = typeof value === 'string' ? value : '';
  if (/(?:^|@)(?:file:|link:|workspace:|git(?:\+|:)|github:|gitlab:|bitbucket:)/.test(source) || /^(?:\.{1,2}[\\/]|[A-Za-z]:[\\/]|[\\/])/.test(source)) return 'Gói cài từ file/link/git local; cập nhật từ nguồn cài ban đầu.';
}
export function parseNpmLatest(output: string): string {
  if (!output.trim()) throw new UpdateUnavailable('Registry không có dist-tags.latest.');
  const parsed: unknown = JSON.parse(output);
  const value = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
  if (value == null || value === '' || Array.isArray(value) && !value.length) throw new UpdateUnavailable('Registry không có dist-tags.latest.');
  if (typeof value !== 'string' || !semver.valid(value)) throw new Error('Registry trả phiên bản không hợp lệ.');
  return value.replace(/^v/, '');
}
