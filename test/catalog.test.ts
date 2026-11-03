import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listSupported } from '../src/catalog.js';
import { freshConfig } from '../src/config.js';
import type { Tool } from '../src/types.js';
import { canUpdate } from '../src/types.js';
import { createPlan } from '../src/plan.js';

test('default list contains only installed tools, optional catalog adds missing supported tools without enabling installs', () => {
  const installed: Tool[] = [{ id: 'git', name: 'Git', group: 'CLI', manager: 'winget', current: '2.0.0', latest: '2.0.0', selected: false, status: 'current', detail: '' }];
  const config = freshConfig(); config.customTools.push({ id: 'my-cli', name: 'Mine', command: 'missing', updateCommand: ['missing', 'update'] });
  assert.deepEqual(listSupported(installed, config).map(t => t.id), ['git']);
  const all = listSupported(installed, config, true);
  assert.equal(all.filter(t => t.id === 'git').length, 1);
  assert.equal(all.find(t => t.id === 'my-cli')?.status, 'missing');
  assert.ok(all.filter(t => t.status === 'missing').every(t => !t.update && !t.selected));
  assert.deepEqual(listSupported(all, config).map(t => t.id), ['git']);
});
test('self is hidden even with all-supported enabled and cannot enter a stale update plan', () => {
  for (const manager of ['npm', 'pnpm']) {
    const self: Tool = { id: `${manager}:cli-update-hub`, name: 'cli-update-hub', packageName: 'cli-update-hub', group: 'NPM', manager, current: '3.1.0', latest: '3.2.0', status: 'error', selected: true, detail: 'Old registry error', update: [manager, 'install', '-g', 'cli-update-hub@latest'] };
    assert.equal(canUpdate(self), false); assert.deepEqual(createPlan([self]), []);
    assert.deepEqual(listSupported([self], freshConfig()), []);
    assert.ok(!listSupported([self], freshConfig(), true).some(t => t.id === self.id));
  }
});
