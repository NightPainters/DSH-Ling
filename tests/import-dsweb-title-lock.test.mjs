import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../lib/host/memory.js';

const cli = fileURLToPath(new URL('../tools/import-dsweb.mjs', import.meta.url));

test('dsweb reimport refreshes unlocked titles and preserves locked titles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ling-dsweb-lock-'));
  const ds = join(dir, 'source.db');
  const target = join(dir, 'memory.db');
  const src = new DatabaseSync(ds);
  const mem = new MemoryStore(target);
  try {
    src.exec(`CREATE TABLE conversations (idx, conv_id, title, inserted_at, updated_at, n_user);
      CREATE TABLE messages (conv_id, role, text, seq);
      INSERT INTO conversations VALUES (1,'locked','original',NULL,NULL,0), (2,'unlocked','original',NULL,NULL,0)`);
    const runImport = () => execFileSync(process.execPath, [cli, '--ds', ds, '--target', target]);
    runImport();
    mem.db.exec(`UPDATE conv_overview SET title='manual', title_locked=1 WHERE source='dsweb' AND conv_id='locked'`);
    src.exec(`UPDATE conversations SET title='reimported', updated_at='2026-01-01'`);
    runImport();
    const row = mem.db.prepare(`SELECT title, title_locked, updated_at FROM conv_overview WHERE source='dsweb' AND conv_id=?`);
    assert.deepEqual({ ...row.get('unlocked') }, { title: 'reimported', title_locked: 0, updated_at: '2026-01-01' });
    assert.deepEqual({ ...row.get('locked') }, { title: 'manual', title_locked: 1, updated_at: '2026-01-01' });
  } finally {
    mem.close();
    src.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
