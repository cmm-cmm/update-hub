import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPolicy, matchGroup } from '../src/policy.js';
import type { Tool } from '../src/types.js';
const base = (): Tool => ({ id: 'npm:test', name: 'test', group: 'NPM', manager: 'npm', current: '1.0.0', latest: '3.0.0', availableVersions: ['1.0.0', '1.5.0', '1.9.0', '2.0.0', '3.0.0'], status: 'outdated', selected: true, detail: 'npm/test', update: ['npm', 'install', '-g', 'test@latest'], pinTemplate: ['npm', 'install', '-g', 'test@{version}'] });
test('same-major chooses the highest allowed release and pins the actual updater command', () => {
  const result = applyPolicy(base(), { sameMajor: true });
  assert.equal(result.target, '1.9.0'); assert.equal(result.latest, '3.0.0');
  assert.deepEqual(result.update, ['npm', 'install', '-g', 'test@1.9.0']); assert.equal(result.status, 'outdated');
});
test('ignored releases are skipped and preview releases do not escape a stable channel', () => {
  const t = base(); t.availableVersions!.push('1.99.0-beta.1', '4.0.0');
  const result = applyPolicy(t, { sameMajor: true, ignoredVersions: ['1.9.0'] });
  assert.equal(result.target, '1.5.0');
  const lower = applyPolicy(t, { ignoredVersions: ['3.0.0'] }); assert.equal(lower.target, '2.0.0');
});
test('unknown or unpinnable updaters are held rather than violating a policy', () => {
  const t = base(); delete t.pinTemplate;
  assert.equal(applyPolicy(t, { sameMajor: true }).status, 'held');
  assert.equal(applyPolicy(t, { sameMajor: true }).update, undefined);
  t.latest = '—'; assert.equal(applyPolicy(t, { sameMajor: true }).selected, false);
});
test('removing restrictions restores the original updater without changing discovery data', () => {
  const t = base(); const restricted = applyPolicy(t, { sameMajor: true });
  assert.deepEqual(applyPolicy(restricted, {}).update, t.update);
  assert.equal(t.target, undefined);
});
test('Windows four-component Git versions remain in the same major', () => {
  const t = base(); t.current = '2.56.0.2'; t.latest = '2.56.0.4'; t.availableVersions = undefined;
  const result = applyPolicy(t, { sameMajor: true }); assert.equal(result.target, '2.56.0.4'); assert.equal(result.status, 'outdated');
});
test('prerelease installs may upgrade to a stable release in the same major', () => {
  const t = base(); t.current = '1.0.0-beta.1'; t.latest = '1.0.0'; t.availableVersions = ['1.0.0'];
  assert.equal(applyPolicy(t, { sameMajor: true }).target, '1.0.0');
});
test('group membership supports exact IDs and prefix wildcards', () => {
  assert.equal(matchGroup(base(), ['npm:*']), true); assert.equal(matchGroup(base(), ['npm:testing']), false);
});
