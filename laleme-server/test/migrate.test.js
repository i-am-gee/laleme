// 旧结构 SQLite 库启动迁移：老表没有 amount/smell/aux/seq 列时，启动不能失败，数据要保留、新写入可用。
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'laleme-mig-'));
const file = join(dir, 'old.sqlite');

// 1) 先造一个「旧版本」库：records 表没有 amount/smell/aux/seq
{
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE records (
      id TEXT PRIMARY KEY,
      openid TEXT NOT NULL,
      client_id TEXT NOT NULL,
      ts INTEGER NOT NULL,
      duration_min INTEGER NOT NULL,
      bristol INTEGER,
      mood TEXT,
      color TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      UNIQUE (openid, client_id)
    );
    INSERT INTO records (id, openid, client_id, ts, duration_min, bristol, mood, color, deleted, updated_at)
    VALUES ('old-id', 'u_old', 'legacy-1', 1797000000000, 6, 4, 'good', 'brown', 0, 1797000000000);
    CREATE TABLE users (
      openid TEXT PRIMARY KEY,
      nick TEXT,
      avatar TEXT,
      settings TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO users (openid, nick, settings, created_at, updated_at)
    VALUES ('u_legacy', '老用户', '{}', 1797000000000, 1797000000000);
  `);
  old.close();
}

process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = file;
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3196';
process.env.TOKEN_SECRET = 'test-secret-not-for-prod';

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n, x === undefined ? '' : JSON.stringify(x)); } };

try {
  const { server, db } = await import('../src/index.js');
  await db.upsertUser('u_old', {});
  await new Promise((r) => server.listen(3196, r));
  const base = 'http://127.0.0.1:3196';
  const H = { 'content-type': 'application/json', 'x-debug-openid': 'u_old' };
  const j = async (m, p, b) => {
    const res = await fetch(base + p, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined });
    return res.json();
  };

  check('旧库启动迁移成功（未抛错）', true);

  const pull = await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50');
  const legacy = (pull.records || []).find((r) => r.clientId === 'legacy-1');
  check('旧记录保留且可被 seq 增量拉到', !!legacy && legacy.durationMin === 6, pull);

  const t1 = Date.now();
  const push = await j('POST', '/api/sync/push', { deviceId: 'dev-old', records: [
    { clientId: 'new-1', ts: t1, durationMin: 5, bristol: 4, aux: 'wipe', updatedAt: t1 },
  ] });
  check('迁移后可写入带 aux 的新记录', (push.accepted || []).includes('new-1'), push);

  // 老 users 表缺邀请来源字段：启动补列 + 唯一索引，老用户可补发邀请码且不被追溯归属
  const userCols = (await db.all('PRAGMA table_info(users)')).map((c) => c.name);
  check('users 表自动补上邀请字段', ['invite_code', 'invited_by', 'invited_at', 'invite_channel'].every((c) => userCols.includes(c)), userCols);
  const j2 = async (m, p, o, b) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', 'x-debug-openid': o }, body: b ? JSON.stringify(b) : undefined });
    return res;
  };
  const legacyMe = await j2('GET', '/api/invite/me', 'u_legacy');
  const legacyMeBody = await legacyMe.json();
  check('老库迁移后可给老用户补发邀请码', legacyMe.status === 200 && /^i_[a-f0-9]{24}$/.test(legacyMeBody.code || ''), legacyMeBody);
  const legacyAttr = await db.inviteAttributionOf('u_legacy');
  check('老用户不被追溯归属（invited_by 为空）', legacyAttr && legacyAttr.invited_by === null && legacyAttr.invited_at === null, legacyAttr);

  const before = (await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50')).records.find((r) => r.clientId === 'new-1').seq;
  // 相同 updatedAt 重复推送：不应换 seq、不覆盖内容
  const same = await j('POST', '/api/sync/push', { deviceId: 'dev-old', records: [
    { clientId: 'new-1', ts: t1, durationMin: 9, bristol: 4, aux: 'wipe', updatedAt: t1 },
  ] });
  const row2 = (await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50')).records.find((r) => r.clientId === 'new-1');
  check('相同 updatedAt 重复推送不改 seq 也不改内容', row2.seq === before && row2.durationMin === 5 && (same.rejected || []).length === 0, { before, after: row2.seq, dur: row2.durationMin });

  server.close();
} catch (e) {
  check('旧库启动迁移成功（未抛错）', false, String(e));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
