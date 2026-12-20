// 辅助工具字段（aux）端到端：推送 → 落库 → 拉回，且非法值被拒。
// 独立内存库，不影响其他测试。
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3198';
process.env.TOKEN_SECRET = 'test-secret-not-for-prod';

const { server, db } = await import('../src/index.js');
await db.upsertUser('u_aux', {});

await new Promise((r) => server.listen(3198, r));
const base = 'http://127.0.0.1:3198';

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

async function j(method, path, body, openid = 'u_aux') {
  const res = await fetch(base + path, {
    method,
    headers: H(openid),
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

console.log('辅助工具字段链路');

const now = Date.now();
const push = await j('POST', '/api/sync/push', {
  deviceId: 'dev-aux',
  records: [
    {
      clientId: 'aux-1', ts: now, durationMin: 6, bristol: 4, mood: 'good', color: 'brown',
      amount: 'much', smell: 'mild', aux: 'enema', updatedAt: now,
    },
    {
      clientId: 'aux-2', ts: now - 1000, durationMin: 8, bristol: 3, mood: 'normal', color: 'tan',
      aux: 'wipe', updatedAt: now,
    },
  ],
});
check('带 aux 的记录被接受', push.status === 200 && (push.data.accepted || []).length === 2, JSON.stringify(push.data));

const pull = await j('GET', '/api/sync/pull?since=0&limit=50');
const rows = (pull.data.records || []);
const one = rows.find((r) => r.clientId === 'aux-1');
const two = rows.find((r) => r.clientId === 'aux-2');
check('拉回保留 aux=enema', one && one.aux === 'enema', JSON.stringify(one));
check('拉回保留 aux=wipe 且其它字段齐全', two && two.aux === 'wipe' && two.bristol === 3 && two.smell === null, JSON.stringify(two));

const bad = await j('POST', '/api/sync/push', {
  deviceId: 'dev-aux',
  records: [{ clientId: 'aux-bad', ts: now, durationMin: 5, aux: 'not-a-real-tool', updatedAt: now }],
});
check('非法 aux 被拒收', bad.status === 200 && (bad.data.rejected || []).length === 1, JSON.stringify(bad.data));

const noAux = await j('POST', '/api/sync/push', {
  deviceId: 'dev-aux',
  records: [{ clientId: 'aux-none', ts: now - 2000, durationMin: 4, bristol: 5, updatedAt: now }],
});
const pull2 = await j('GET', '/api/sync/pull?since=0&limit=50');
const three = (pull2.data.records || []).find((r) => r.clientId === 'aux-none');
check('老客户端不带 aux 时按 null 处理', noAux.status === 200 && three && three.aux === null, JSON.stringify(three));

console.log(`\n结果：${pass} 通过，${fail} 失败`);
server.close();
process.exit(fail === 0 ? 0 : 1);
