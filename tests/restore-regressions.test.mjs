import assert from 'node:assert/strict';
import { MemoryStore } from '../lib/host/memory.js';

async function fixture(name, run) {
  const m = new MemoryStore(':memory:');
  try { await run(m); console.log(`PASS ${name}`); }
  catch (e) { console.error(`FAIL ${name}: ${e.message}`); process.exitCode = 1; }
  finally { m.close(); }
}

await fixture('R-12', m => {
  m.upsertOverview({ source: 'import', conv_id: 's', summary: 'old' });
  const r = m.restoreEntry({ source: 'import', convId: 's', turns: [{ seq: 1, text: 'raw' }], overview: { summary: 'restored' } });
  assert.equal(r.ok, true);
  assert.equal(m.rawTurnCount('import:s'), 1);
  const rows = m.db.prepare("SELECT conv_id,summary FROM conv_overview WHERE source='import' ORDER BY conv_id").all();
  assert.equal(JSON.stringify(rows), JSON.stringify([{ conv_id: 's', summary: 'restored' }]));
});

await fixture('R-13', m => {
  for (const seq of [9, 2]) m.appendRawTurn('s', { seq, text: `turn ${seq}` });
  assert.equal(m.rawTurnCount('s'), 2);
  assert.equal(m.db.prepare("SELECT raw_seq FROM session_meta WHERE session_id='s'").get().raw_seq, 9);
});

await fixture('R-14', m => {
  for (const bad of [[{ text: 'a' }, { text: 'b' }], [{ seq: 2 }, { seq: 2 }]]) {
    const r = m.restoreEntry({ source: 'dsh', convId: 's', turns: [{ seq: 1 }, ...bad] });
    assert.deepEqual([r.ok, r.turns, m.rawTurnCount('s')], [false, 0, 0]);
  }
});
