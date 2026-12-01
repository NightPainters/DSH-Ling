// A-06：真实扫描同一个源库两次，锁只保护标题。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MemoryStore } from '../lib/host/memory.js';
import { scanIntoMemory } from '../lib/host/scan-dsweb.js';

const dir = mkdtempSync(join(tmpdir(), 'ling-scan-'));
const path = join(dir, 'source.db');
const src = new DatabaseSync(path);
src.exec(`CREATE TABLE conversations(idx INTEGER, conv_id TEXT, title TEXT, inserted_at TEXT, updated_at TEXT, n_user INTEGER);
  CREATE TABLE messages(conv_id TEXT, role TEXT, text TEXT, seq INTEGER);
  INSERT INTO conversations VALUES(1, 'c1', '旧标题', NULL, NULL, 0)`);
const mem = new MemoryStore(join(dir, 'memory.db'));
assert.equal(scanIntoMemory(mem, path).added, 1);
mem.renameTitle('dsweb', 'c1', '手改标题');
src.exec("UPDATE conversations SET title='电路设计' WHERE conv_id='c1'");
src.close();
assert.equal(scanIntoMemory(mem, path).refreshed, 1);
const row = mem.db.prepare("SELECT * FROM conv_overview WHERE source='dsweb' AND conv_id='c1'").get();
assert.equal(row.title, '手改标题');
assert.equal(row.title_locked, 1);
assert.equal(row.title_by, 'user');
assert.deepEqual(JSON.parse(row.keywords), ['电路设计']);
console.log('网页库重扫保留手改标题、刷新关键词 ✓');
