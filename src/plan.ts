import semver from 'semver';
import { canUpdate, type Command, type PlanItem, type Tool } from './types.js';

export function rollbackCommand(tool: Tool, target: string): Command | undefined {
  if (!/^[0-9]+(?:\.[0-9]+){1,3}(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(target)) return;
  let template = tool.rollbackTemplate;
  if (!template && ['npm', 'pnpm'].includes(tool.manager)) template = tool.pinTemplate;
  if (!template && tool.manager === 'cargo' && tool.pinTemplate) template = [...tool.pinTemplate, '--force'];
  if (!template && tool.manager === 'dotnet' && tool.pinTemplate) template = [...tool.pinTemplate, '--allow-downgrade'];
  return template?.map(arg => arg.replaceAll('{version}', target)) as Command | undefined;
}
export function rollbackSupport(tool: Tool): string {
  return rollbackCommand(tool, tool.current) ? 'Có: cài lại phiên bản cụ thể qua nguồn cài; cần phiên bản còn được cung cấp.' : 'Không có adapter rollback cho nguồn này.';
}
export function versionChange(current: string, target: string): PlanItem['change'] {
  const a = semver.valid(current) ? new semver.SemVer(current) : semver.coerce(current);
  const b = semver.valid(target) ? new semver.SemVer(target) : semver.coerce(target);
  if (!a || !b) return 'unknown';
  if (semver.lt(b, a)) return 'downgrade';
  if (a.major !== b.major) return 'major';
  if (a.minor !== b.minor) return 'minor';
  if (a.patch !== b.patch || current !== target) return 'patch';
  return 'same';
}
export function createPlan(tools: Tool[]): PlanItem[] {
  return tools.filter(t => t.selected && canUpdate(t)).map(tool => {
    const target = tool.target ?? tool.latest;
    const command = tool.action !== 'rollback' && tool.pinTemplate && /^\d+(?:\.\d+){1,3}(?:-[\w.-]+)?$/.test(target)
      ? tool.pinTemplate.map(arg => arg.replaceAll('{version}', target)) as Command : tool.update ? [...tool.update] as Command : undefined;
    return { tool: structuredClone(tool), signature: planSignature(tool), selected: true,
      change: versionChange(tool.current, target), command, rollback: rollbackSupport(tool) };
  });
}
export function planSignature(tool: Tool): string { return JSON.stringify([tool.id, tool.current, tool.manager, tool.path, tool.update, tool.target, tool.priority,
  tool.php ? [tool.php.archive, tool.php.ini, tool.php.build, tool.php.modules, tool.php.zendModules] : undefined]); }
