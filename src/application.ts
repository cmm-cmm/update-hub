import { readFileSync } from 'node:fs';

const metadata = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string; version: string };
export const applicationPackage = metadata.name;
export const applicationVersion = metadata.version;
export const isApplicationPackage = (name: string): boolean => name === applicationPackage;
export function isApplicationTool(tool: { id: string; name: string; manager: string; packageName?: string }): boolean {
  return ['npm', 'pnpm'].includes(tool.manager)
    && (isApplicationPackage(tool.packageName ?? tool.name) || tool.id === `${tool.manager}:${applicationPackage}`);
}
