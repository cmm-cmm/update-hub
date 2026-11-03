import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { MetadataCache } from '../src/cache.js';

test('metadata cache honors TTL, forced refresh and stale network fallback without hiding 404 or cancellation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-cache-')); let now = Date.parse('2026-01-01T00:00:00Z'), calls = 0;
  const cache = new MetadataCache(dir, () => now);
  const options = { ttlSeconds: 60, fallback: true };
  try {
    const load = async () => { calls++; return '1.0.0'; };
    const first = await cache.query('test', load, options); assert.equal(first.info.source, 'live');
    const hit = await cache.query('test', load, options); assert.equal(hit.info.source, 'cache'); assert.equal(calls, 1);
    await cache.query('test', load, { ...options, force: true }); assert.equal(calls, 2);
    now += 61_000;
    const offline = await cache.query('test', async () => { throw new Error('fetch failed ECONNRESET'); }, options);
    assert.equal(offline.info.source, 'stale'); assert.equal(offline.info.checkedAt, first.info.checkedAt);
    await assert.rejects(cache.query('test', async () => { throw new Error('HTTP 404'); }, options), /404/);
    await assert.rejects(cache.query('test', async () => { throw new Error('HTTP 503'); }, { ...options, fallback: false }), /503/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(cache.query('test', load, { ...options, signal: controller.signal }));
  } finally { assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
test('invalid cache entries are refreshed and a cancelled load never creates a cache hit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'update-hub-cache-'));
  try {
    const cache = new MetadataCache(dir); const options = { ttlSeconds: 60, fallback: true, validate: (v: unknown) => typeof v === 'string' };
    await cache.query('key', async () => 'good', options);
    writeFileSync(join(dir, readdirSync(dir)[0]), '{"schema":1,"checkedAt":"bad","value":9}');
    assert.equal((await cache.query('key', async () => 'fresh', options)).value, 'fresh');
    const controller = new AbortController();
    await assert.rejects(cache.query('cancel', async () => { controller.abort(); return 'bad'; }, { ...options, signal: controller.signal }));
    assert.equal(readdirSync(dir).length, 1);
  } finally { assert.ok(!relative(tmpdir(), dir).startsWith('..')); rmSync(dir, { recursive: true, force: true }); }
});
