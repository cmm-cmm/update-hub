import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const destination = fileURLToPath(new URL('../release/', import.meta.url));
if (!process.env.npm_execpath) throw new Error('Chạy bằng npm run package.');
mkdirSync(destination, { recursive: true });
const result = spawnSync(process.execPath, [process.env.npm_execpath, 'pack', '--pack-destination', destination], {
  cwd: root, stdio: 'inherit', windowsHide: true,
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
