import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scheduleAction, schedulePayload, taskName } from '../src/scheduler.js';
import { notifyDesktop } from '../src/notify.js';

test('schedule payload keeps paths with spaces literal and task names are scoped to a workspace', async () => {
  const context = { project: 'D:\\Project With Spaces', configFile: 'config.json', dataDir: '.update-hub', logDir: 'logs' };
  const config = { enabled: true, time: '09:30', mode: 'check' as const };
  const payload = schedulePayload(context, config) as { project: string; mode: string; name: string; runner: string };
  assert.match(payload.name, /^CLIUpdateHub-[a-f0-9]{10}$/); assert.notEqual(taskName(context.project), taskName(context.project + 'different'));
  assert.equal(payload.mode, 'check'); assert.match(payload.runner, /scheduled-run\.ps1$/);
  if (process.platform === 'win32') {
    const info = await scheduleAction('install', context, config, async cmd => {
      assert.ok(cmd.includes('-NoProfile')); assert.ok(cmd.includes('-NonInteractive'));
      const encoded = cmd[cmd.indexOf('-PayloadBase64') + 1];
      assert.deepEqual(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')), payload);
      return { code: 0, stdout: JSON.stringify({ name: payload.name, enabled: true }), stderr: '', timedOut: false, cancelled: false };
    });
    assert.equal(info.enabled, true);
  }
});
test('desktop notification text is passed as base64 data and never interpolated into shell code', { skip: process.platform !== 'win32' }, async () => {
  const message = 'literal $(do-not-run) & "quotes"';
  await notifyDesktop('Title', message, async cmd => {
    assert.ok(cmd.includes('-WindowStyle')); assert.ok(cmd.includes('Hidden'));
    const payload = JSON.parse(Buffer.from(cmd[cmd.indexOf('-PayloadBase64') + 1], 'base64').toString('utf8'));
    assert.equal(payload.message, message);
    return { code: 0, stdout: '', stderr: '', timedOut: false, cancelled: false };
  });
});
