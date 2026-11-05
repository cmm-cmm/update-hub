import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoverProviders, parseInventory, parseRegistry, providerUpdate, verifyInventory } from '../src/providers.js';
import { freshConfig } from '../src/config.js';
import type { ProviderId } from '../src/types.js';

const inventory: Record<ProviderId, string> = {
  pnpm: JSON.stringify([{ dependencies: { 'test-cli': { version: '1.0.0' } } }]),
  pipx: JSON.stringify({ venvs: { black: { metadata: { main_package: { package: 'black', package_or_url: 'black', package_version: '1.0.0' } } } } }),
  uv: 'ruff v1.0.0\n- ruff\n',
  dotnet: 'Package Id    Version    Commands\n--------------------------------\ndotnet-test    1.0.0    dotnet-test\n',
  cargo: 'test-crate v1.0.0:\n    test-crate\n',
  brew: JSON.stringify({ formulae: [{ name: 'testbrew', full_name: 'testbrew', versions: { stable: '2.0.0' }, installed: [{ version: '1.0.0' }] }], casks: [] }),
};
test('all six provider inventories parse and verification finds the package version', () => {
  for (const provider of Object.keys(inventory) as ProviderId[]) {
    const packages = parseInventory(provider, inventory[provider]); assert.equal(packages.length, 1, provider);
    assert.equal(packages[0].version, '1.0.0', provider);
    assert.equal(verifyInventory({ id: '', name: packages[0].name, inventory: provider, group: 'CUSTOM', current: '', latest: '', manager: provider, status: 'checking', selected: false, detail: '' }, inventory[provider]), '1.0.0', provider);
    assert.equal(providerUpdate(provider, packages[0]).update[0], provider);
  }
});
test('provider discovery compares installed packages, keeps package-manager locks and skips missing managers', async () => {
  const config = freshConfig();
  const tools = await discoverProviders({ config, signal: new AbortController().signal, find: name => config.providers.includes(name as ProviderId) ? `/fake/${name}` : undefined,
    run: async cmd => ({ code: 0, stdout: cmd[0] === 'pnpm' && cmd[1] === 'view' ? '"2.0.0"' : inventory[cmd[0] as ProviderId], stderr: '', timedOut: false, cancelled: false }),
    json: async url => url.includes('pypi') ? { releases: { '1.0.0': [], '2.0.0': [] } } : url.includes('nuget') ? { versions: ['1.0.0', '2.0.0'] } : { versions: [{ num: '2.0.0', yanked: false }] },
    progress: () => {}, log: () => {},
  });
  assert.equal(tools.length, 6); assert.ok(tools.every(t => t.status === 'outdated' && t.selected && t.resource === t.manager));
  assert.ok(tools.every(t => t.latest === '2.0.0'));
});
test('git-based installs and pinned Homebrew formulae are managed, not migrated to public registries', () => {
  assert.ok(parseInventory('cargo', 'my-tool v1.0.0 (https://github.com/me/tool#abc):')[0].managed);
  assert.ok(parseInventory('pipx', JSON.stringify({ venvs: { app: { metadata: { main_package: { package: 'app', package_version: '1.0.0', package_or_url: 'git+https://example.test/app' } } } } }))[0].managed);
  assert.ok(parseInventory('brew', JSON.stringify({ formulae: [{ name: 'git', pinned: true, installed: [{ version: '1.0.0' }], versions: { stable: '2.0.0' } }] }))[0].managed);
});
test('registry metadata excludes yanked Cargo and prerelease NuGet releases', () => {
  assert.deepEqual(parseRegistry('cargo', { versions: [{ num: '2.0.0', yanked: true }, { num: '1.0.0', yanked: false }] }), ['1.0.0']);
  assert.deepEqual(parseRegistry('dotnet', { versions: ['2.0.0-beta.1', '1.1.0', '1.0.0'] }), ['1.1.0', '1.0.0']);
});
test('registry outages leave an installed tool visible as check-failed without an updater or update error', async () => {
  const config = freshConfig(); config.providers = ['uv'];
  const tools = await discoverProviders({ config, find: n => n === 'uv' ? '/uv' : undefined, signal: new AbortController().signal,
    run: async () => ({ code: 0, stdout: inventory.uv, stderr: '', cancelled: false, timedOut: false }), json: async () => { throw new Error('HTTP 503'); }, log: () => {}, progress: () => {} });
  assert.equal(tools[0].status, 'check-failed'); assert.equal(tools[0].selected, false); assert.equal(tools[0].update, undefined); assert.match(tools[0].detail, /503/);
});
test('pnpm discovery excludes updatehub before metadata queries and incremental results', async () => {
  const config = freshConfig(); config.providers = ['pnpm']; const snapshots: string[][] = [];
  const tools = await discoverProviders({ config, signal: new AbortController().signal, find: () => '/fake/pnpm',
    run: async command => {
      if (command[1] === 'view') assert.notEqual(command[2], 'cli-update-hub');
      return { code: 0, stdout: command[1] === 'list' ? JSON.stringify([{ dependencies: { 'cli-update-hub': { version: '3.1.0' }, 'test-cli': { version: '1.0.0' } } }]) : '"2.0.0"', stderr: '', cancelled: false, timedOut: false };
    }, log: () => {}, progress: rows => snapshots.push(rows.map(row => row.id)),
  });
  assert.deepEqual(tools.map(t => t.id), ['pnpm:test-cli']); assert.equal(tools[0].status, 'outdated');
  assert.ok(snapshots.every(rows => !rows.includes('pnpm:cli-update-hub')));
});
