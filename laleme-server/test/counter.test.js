// 计数器初始化回归：老库已有 seq=100（上一版 MAX(seq)+1 留下的）且没有 seq_counters 行，
// 升级后新写入必须从 101 继续，不能从 1 重来（否则旧游标 100 永远拉不到新记录）。
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'laleme-cnt-'));
const file = join(dir, 'old-with-seq.sqlite');

{
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE records (
      id TEXT PRIMARY KEY, openid TEXT NOT NULL, client_id TEXT NOT NULL,
      ts INTEGER NOT NULL, duration_min INTEGER NOT NULL, bristol INTEGER,
      mood TEXT, color TEXT, amount TEXT, smell TEXT, aux TEXT,
      seq INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL,
      UNIQUE (openid, client_id)
    );
    INSERT INTO records (id, openid, client_id, ts, duration_min, bristol, mood, color, seq, deleted, updated_at)
    VALUES ('r100', 'u_cnt', 'c-100', 1797000000000, 5, 4, 'good', 'brown', 100, 0, 1797000000000);
  `);
  old.close();
}

process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = file;
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3195';
process.env.TOKEN_SECRET = 'test-secret-not-for-prod';

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n, x === undefined ? '' : JSON.stringify(x)); } };

try {
  const { server, db } = await import('../src/index.js');
  await db.upsertUser('u_cnt', {});
  await new Promise((r) => server.listen(3195, r));
  const base = 'http://127.0.0.1:3195';
  const H = { 'content-type': 'application/json', 'x-debug-openid': 'u_cnt' };
  const j = async (m, p, b) => {
    const res = await fetch(base + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined });
    return res.json();
  };

  const push = await j('POST', '/api/sync/push', { deviceId: 'd1', records: [
    { clientId: 'c-new', ts: Date.now(), durationMin: 5, bristol: 4, updatedAt: Date.now() },
  ] });
  check('新记录被接受', (push.accepted || []).includes('c-new'), push);

  const all = await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50');
  const row = (all.records || []).find((r) => r.clientId === 'c-new');
  check('新记录 seq 从已有最大 100 继续 → 101', !!row && row.seq === 101, row && { seq: row.seq });

  // 模拟「持有旧游标 100」的旧设备：sinceSeq=100 应该能拉到新记录
  const inc = await j('GET', '/api/sync/pull?sinceSeq=100&sinceSeqId=c-100&limit=50');
  check('持旧游标(100)的设备能增量拉到新记录', (inc.records || []).some((r) => r.clientId === 'c-new'), inc.records);

  server.close();
} catch (e) {
  check('计数器初始化回归', false, String(e));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
