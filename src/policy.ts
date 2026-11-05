import semver from 'semver';
import type { Config, Tool, ToolPolicy } from './types.js';

const numericVersion = (v: string) => /^\d+(?:\.\d+){1,3}$/.test(v);
function compareVersion(a: string, b: string): number {
  if (numericVersion(a) && numericVersion(b)) {
    const aa = a.split('.').map(Number), bb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(aa.length, bb.length); i++) { const diff = (aa[i] ?? 0) - (bb[i] ?? 0); if (diff) return diff; }
    return 0;
  }
  return semver.compare(semver.valid(a) ?? semver.coerce(a)!, semver.valid(b) ?? semver.coerce(b)!);
}

export function matchGroup(tool: Tool, patterns: string[]): boolean {
  return patterns.some(p => p.endsWith('*') ? tool.id.startsWith(p.slice(0, -1)) : p === tool.id);
}
export function policyFor(config: Config, id: string): ToolPolicy { return { sameMajor: config.sameMajor, level: config.updateLevel, ...config.policies[id] }; }
export function updateLevel(policy: ToolPolicy, php = false): 'patch' | 'minor' | 'major' {
  return php || policy.sameMinor || policy.level === 'patch' ? 'patch' : policy.sameMajor || policy.level === 'minor' ? 'minor' : 'major';
}
export function applyPolicy(tool: Tool, policy: ToolPolicy): Tool {
  const t = { ...tool, unrestrictedUpdate: tool.unrestrictedUpdate ?? tool.update, sourceDetail: tool.sourceDetail ?? tool.detail, sourceStatus: tool.sourceStatus ?? tool.status };
  t.update = t.unrestrictedUpdate; t.detail = t.sourceDetail; t.priority = policy.priority ?? 0; t.status = t.sourceStatus;
  if (['unavailable', 'check-failed'].includes(t.status)) { t.update = undefined; t.selected = false; return t; }
  if (!t.update || ['checking', 'missing', 'managed'].includes(t.status)) return t;
  const ignored = policy.ignoredVersions ?? [];
  const versions = (t.availableVersions ?? [t.latest]).filter(v => semver.valid(v) || numericVersion(v));
  const current = semver.valid(t.current) ? new semver.SemVer(t.current) : semver.coerce(t.current);
  const prerelease = Boolean(semver.valid(t.current) && semver.prerelease(t.current) || semver.valid(t.latest) && semver.prerelease(t.latest));
  const latestKnown = Boolean(semver.valid(t.latest) || numericVersion(t.latest));
  const level = updateLevel(policy, Boolean(tool.php));
  const candidates = versions.filter(v => !ignored.includes(v) && (prerelease || !semver.valid(v) || !semver.prerelease(v))
    && (level === 'major' || current && Number(v.split('.')[0]) === current.major)
    && (level !== 'patch' || current && Number(v.split('.')[1]) === current.minor)
    && (!policy.range || semver.satisfies(semver.valid(v) ?? semver.coerce(v)!, policy.range))
    && (!latestKnown || compareVersion(v, t.latest) <= 0));
  const target = [...new Set(candidates)].sort((a, b) => compareVersion(b, a))[0];
  const hold = (reason: string) => { t.status = 'held'; t.selected = false; t.update = undefined; t.target = undefined; t.detail = reason; return t; };
  if (level === 'major' && !policy.range && !ignored.length) { t.target = t.latest === '—' ? undefined : t.latest; return t; }
  if (!target || !current) return hold('Policy: không có phiên bản phù hợp hoặc chưa đọc được phiên bản đích.');
  if (compareVersion(target, t.current) <= 0 && !(t.php?.revisionUpdate && target === t.current)) {
    if (t.status === 'current') return t;
    return hold(`Policy: chưa có bản cao hơn ${t.current} phù hợp với giới hạn.`);
  }
  if (!t.pinTemplate) return hold('Policy yêu cầu chọn phiên bản cụ thể; updater này chưa hỗ trợ pin version.');
  t.target = target;
  t.update = t.pinTemplate.map(arg => arg.replaceAll('{version}', target)) as [string, ...string[]];
  t.detail = `${t.sourceDetail} • đích ${target} • ${level}${policy.range ? ` • ${policy.range}` : ''}`;
  t.status = 'outdated';
  return t;
}
