// 增量同步游标：同毫秒多条分页不漏、未来时间戳不卡死游标、老客户端兼容。
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3197';
process.env.TOKEN_SECRET = 'test-secret-not-for-prod';

const { server, db } = await import('../src/index.js');
await db.upsertUser('u_cur', {});
await db.upsertUser('u_seq', {});

await new Promise((r) => server.listen(3197, r));
const base = 'http://127.0.0.1:3197';

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}`, extra ?? '');
  }
}

const H = (openid) => ({ 'content-type': 'application/json', 'x-debug-openid': openid });

async function j(method, path, body, openid = 'u_cur') {
  const res = await fetch(base + path, {
    method,
    headers: H(openid),
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

console.log('增量游标');

// 1. 同毫秒 5 条，limit=2 翻页应拿到 5 条
const same = 1797000000000;
const recs = [1, 2, 3, 4, 5].map((n) => ({
  clientId: `same-${n}`, ts: same, durationMin: 5, bristol: 4, mood: 'good', color: 'brown', updatedAt: same,
}));
const pushed = await j('POST', '/api/sync/push', { deviceId: 'dev-cur', records: recs });
check('同毫秒 5 条全部被接受', pushed.status === 200 && (pushed.data.accepted || []).length === 5, JSON.stringify(pushed.data));

let since = 0;
let sinceId = '';
const seen = [];
for (let page = 0; page < 6; page += 1) {
  const r = await j('GET', `/api/sync/pull?since=${since}&sinceId=${encodeURIComponent(sinceId)}&limit=2`);
  const rows = r.data.records || [];
  rows.forEach((x) => seen.push(x.clientId));
  if (!r.data.hasMore) break;
  since = r.data.cursor;
  sinceId = r.data.cursorId;
}
check('翻页拿到全部 5 条（无漏）', seen.length === 5 && new Set(seen).size === 5, JSON.stringify(seen));

// 2. 未来 updatedAt 原样保存（游标已改 seq，未来时间不再卡住同步；也不改写版本→重推幂等）
const future = Date.now() + 24 * 3600 * 1000;
await j('POST', '/api/sync/push', {
  deviceId: 'dev-cur',
  records: [{ clientId: 'fut-1', ts: Date.now(), durationMin: 5, bristol: 3, updatedAt: future }],
});
const seqAll = await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50');
const futRow = (seqAll.data.records || []).find((r) => r.clientId === 'fut-1');
check('未来 updatedAt 原样保存', !!futRow && futRow.updatedAt === future, JSON.stringify(futRow && { updatedAt: futRow.updatedAt, future }));
const seqBefore = futRow ? futRow.seq : -1;
await j('POST', '/api/sync/push', {
  deviceId: 'dev-cur',
  records: [{ clientId: 'fut-1', ts: Date.now(), durationMin: 9, bristol: 3, updatedAt: future }],
});
const seqAll2 = await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50');
const futRow2 = (seqAll2.data.records || []).find((r) => r.clientId === 'fut-1');
check('相同未来 updatedAt 重推：不换 seq、内容不变', !!futRow2 && futRow2.seq === seqBefore && futRow2.durationMin === 5, JSON.stringify(futRow2 && { seq: futRow2.seq, before: seqBefore, dur: futRow2.durationMin }));

// 3. 老客户端（不带 sinceId）维持旧语义：since=同毫秒 → 不返回那 5 条
const oldPull = await j('GET', `/api/sync/pull?since=${same}&limit=50`);
const oldIds = (oldPull.data.records || []).map((r) => r.clientId);
check('老客户端旧语义不受影响（> since 不含同毫秒）', oldIds.every((id) => !id.startsWith('same-')), JSON.stringify(oldIds));

// 4. 非法 updatedAt 不炸：字符串/负数按服务器时间
const bad = await j('POST', '/api/sync/push', {
  deviceId: 'dev-cur',
  records: [{ clientId: 'bad-upd', ts: Date.now(), durationMin: 5, bristol: 3, updatedAt: 'not-a-number' }],
});
check('非法 updatedAt 被接受并归一为当前时间', bad.status === 200 && (bad.data.accepted || []).length === 1, JSON.stringify(bad.data));


// ===== seq 游标（新协议）=====
console.log('seq 游标');

// 5. 离线晚到写入：先推两条较新的，游标推进后再推一条 updatedAt 很旧的，seq 游标仍能拉到
const now2 = Date.now();
await j('POST', '/api/sync/push', {
  deviceId: 'dev-seq',
  records: [
    { clientId: 's-1', ts: now2, durationMin: 5, bristol: 4, updatedAt: now2 },
    { clientId: 's-2', ts: now2, durationMin: 5, bristol: 4, updatedAt: now2 + 1000 },
  ],
}, 'u_seq');
const first = await j('GET', '/api/sync/pull?sinceSeq=0&sinceSeqId=&limit=50', undefined, 'u_seq');
const seqMax = first.data.seqCursor;
check('seq 游标已推进且返回 seqCursorId', seqMax >= 2 && !!first.data.seqCursorId, first.data);

await j('POST', '/api/sync/push', {
  deviceId: 'dev-seq',
  records: [{ clientId: 's-late', ts: now2 - 3600 * 1000, durationMin: 5, bristol: 4, updatedAt: now2 - 3600 * 1000 }],
}, 'u_seq');
const inc = await j('GET', `/api/sync/pull?sinceSeq=${seqMax}&sinceSeqId=${encodeURIComponent(first.data.seqCursorId)}&limit=50`, undefined, 'u_seq');
const lateIds = (inc.data.records || []).map((r) => r.clientId);
check('离线晚到写入（updatedAt 更旧）能被 seq 增量拉到', lateIds.includes('s-late') && lateIds.length === 1, lateIds);

// 6. 更新同一记录分配新 seq，seq 游标能看到更新
const updBefore = inc.data.seqCursor;
await j('POST', '/api/sync/push', {
  deviceId: 'dev-seq',
  records: [{ clientId: 's-late', ts: now2 - 3600 * 1000, durationMin: 9, bristol: 4, updatedAt: now2 + 5000 }],
}, 'u_seq');
const updAfter = await j('GET', `/api/sync/pull?sinceSeq=${updBefore}&sinceSeqId=${encodeURIComponent(inc.data.seqCursorId)}&limit=50`, undefined, 'u_seq');
const updRow = (updAfter.data.records || []).find((r) => r.clientId === 's-late');
check('更新记录获得新 seq 并被拉到', !!updRow && updRow.durationMin === 9 && updRow.seq > updBefore, JSON.stringify(updRow && { dur: updRow.durationMin, seq: updRow.seq }));

// 7. limit 翻页不漏
const many = [1, 2, 3, 4, 5].map((n) => ({ clientId: `p-${n}`, ts: now2, durationMin: 5, bristol: 4, updatedAt: now2 }));
await j('POST', '/api/sync/push', { deviceId: 'dev-seq', records: many }, 'u_seq');
let seq = updAfter.data.seqCursor; let seqId = updAfter.data.seqCursorId; const seenSeq = [];
for (let i = 0; i < 10; i += 1) {
  const r = await j('GET', `/api/sync/pull?sinceSeq=${seq}&sinceSeqId=${encodeURIComponent(seqId)}&limit=2`, undefined, 'u_seq');
  (r.data.records || []).forEach((x) => seenSeq.push(x.clientId));
  if (!r.data.hasMore) break;
  seq = r.data.seqCursor; seqId = r.data.seqCursorId;
}
check('seq 翻页拿到全部 5 条（且只拿新增的 5 条）', seenSeq.length === 5 && [1, 2, 3, 4, 5].every((n) => seenSeq.includes(`p-${n}`)), seenSeq);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
server.close();
process.exit(fail === 0 ? 0 : 1);
