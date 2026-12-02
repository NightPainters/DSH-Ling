import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsFile } from '../lib/host/settings-file.js';

const dir = await mkdtemp(join(tmpdir(), 'ling-settings-'));
try {
  const inject = { inject: { away: true } };
  const mode = { mode: { lastMode: 'work' } };
  const expected = { ...inject, ...mode };
  for (let i = 0; i < 10; i++) {
    const s = new SettingsFile(join(dir, String(i)));
    const disk = async () => JSON.parse(await readFile(s.file, 'utf8')).user;
    const results = await Promise.allSettled([s.update(inject), s.update(mode)]);
    const actual = {
      results: results.map(r => r.status),
      memory: { inject: { away: s.get().inject.away }, mode: { lastMode: s.get().mode.lastMode } },
      disk: await disk(),
    };
    assert.deepEqual(actual, { results: ['fulfilled', 'fulfilled'], memory: expected, disk: expected });
    await Promise.all([s.reset(), s.update(mode)]);
    assert.deepEqual(s.user, mode);
    assert.deepEqual(await disk(), mode);
    await Promise.all([s.update(inject), s.reset()]);
    assert.deepEqual(s.user, {});
    assert.deepEqual(await disk(), {});
  }
  console.log('PASS: 10 rounds of concurrent update/update, reset/update and update/reset');
} finally {
  await rm(dir, { recursive: true, force: true });
}
