import { builtins } from './discovery.js';
import type { Config, Tool } from './types.js';
import { isApplicationTool } from './application.js';
export function listSupported(installed: Tool[], config: Config, includeMissing = false): Tool[] {
  const found = installed.filter(t => t.status !== 'missing' && !isApplicationTool(t));
  if (!includeMissing) return found;
  const result = [...found];
  const supported = [...builtins.filter(b => !config.customTools.some(c => c.id === b.id)).map(b => ({ id: b.id, name: b.name, command: b.id, group: 'CLI' as const })),
    ...(config.php?.enabled ? [{ id: 'php', name: 'PHP / configured environment', command: config.php.executable, group: 'CLI' as const }] : []),
    ...config.customTools.map(t => ({ id: t.id, name: t.name, command: t.command, group: 'CUSTOM' as const }))];
  for (const item of supported) if (!config.disabledTools.includes(item.id) && !result.some(t => t.id === item.id)) result.push({ ...item,
    current: '—', latest: '—', manager: '—', status: 'missing', selected: false,
    detail: 'Công cụ được hỗ trợ nhưng chưa được tìm thấy trong lần quét này. Không tự cài phần mềm chưa có.',
  });
  return result;
}
