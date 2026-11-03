import { existsSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';

export function applicationDirectory(env = process.env, platform = process.platform): string {
  return resolve(platform === 'win32' ? join(env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'updatehub')
    : join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'updatehub'));
}
/** Import legacy workspace data once, preserving every existing central file. Logs retain their original paths. */
export function migrateLegacy(directory: string, workspace: string): void {
  const copyMissing = (from: string, to: string) => {
    if (!existsSync(from) || existsSync(to)) return;
    mkdirSync(resolve(to, '..'), { recursive: true }); copyFileSync(from, to);
  };
  copyMissing(join(workspace, 'update-hub.config.json'), join(directory, 'update-hub.config.json'));
  copyMissing(join(workspace, '.update-hub', 'preferences.json'), join(directory, 'preferences.json'));
  for (const folder of ['history', 'rollback', 'cache']) {
    const source = join(workspace, '.update-hub', folder);
    if (existsSync(source)) for (const item of readdirSync(source, { withFileTypes: true }))
      if (item.isFile() && item.name.endsWith('.json')) copyMissing(join(source, item.name), join(directory, folder, item.name));
  }
}
