const sensitive = /(?:token|password|passwd|secret|api[_-]?key|authorization|credential)/i;
export function redact(input: string): string {
  let text = input;
  for (const [key, value] of Object.entries(process.env))
    if (sensitive.test(key) && value && value.length >= 6) text = text.split(value).join('[REDACTED]');
  return text
    .replace(/(https?:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, '$1[REDACTED]@')
    .replace(/(\bBearer\s+)[^\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/((?:[\w.-]*(?:token|password|passwd|secret|api[_-]?key|credential)[\w.-]*)["']?\s*(?:=|:)\s*)("[^"]*"|'[^']*'|[^\s&,;"'}]+)/gi, '$1[REDACTED]')
    .replace(/(--(?:token|password|passwd|secret|api[_-]?key)\s+)("[^"]*"|'[^']*'|\S+)/gi, '$1[REDACTED]')
    .replace(/\bnpm_[A-Za-z0-9]{20,}\b/g, '[REDACTED]');
}
export function sanitized<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map((item, i) => i > 0 && typeof value[i - 1] === 'string' && /^--(?:token|password|secret|api[_-]?key)$/i.test(value[i - 1]) ? '[REDACTED]' : sanitized(item)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sensitive.test(key) && item != null ? '[REDACTED]' : sanitized(item)])) as T;
  return value;
}
