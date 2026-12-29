// PK 首屏聚合接口（/api/pk/view）、轻量状态（/api/pk/cheers/status）与日聚合统计对拍测试
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3198';
process.env.TOKEN_SECRET = 'test-secret';
process.env.CRON_SECRET = 'cron-test';
process.env.PUSH_DRY_RUN = '1';
process.env.TPL_DAILY = 'tpl_daily';
process.env.TPL_FRIEND = 'tpl_friend';

const { summarize, summarizeDaily, dayIndex, dayKey } = await import('../src/stats.js');
const { profilesOf } = await import('../src/friends.js');
const { rankList } = await import('../src/stats.js');

let pass = 0;
let fail = 0;
const check = (name, cond, extra) => {
  if (cond) { pass += 1; console.log('  ✓', name); }
  else { fail += 1; console.log('  ✗', name, extra ?? ''); }
};

/* ---------- 1. 日聚合统计与旧 summarize() 逐项对拍 ---------- */
console.log('日聚合统计对拍');
const TZ = 8 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;
const dayStartTs = (offset, now = Date.now()) => Math.floor((now + TZ) / DAY - offset) * DAY - TZ + 3600 * 1000;

function toDaily(rows) {
  const map = new Map();
  rows.forEach((r) => {
    const d = dayIndex(r.ts);
    let a = map.get(d);
    if (!a) { a = { day: d, n: 0, durSum: 0, durCount: 0 }; map.set(d, a); }
    a.n += 1;
    if (Number(r.duration_min) > 0) { a.durSum += Number(r.duration_min); a.durCount += 1; }
  });
  return [...map.values()];
}

function makeRows(now) {
  const rows = [];
  // 近 10 天：部分天多条；今天、昨天、断签等
  const offsets = [0, 0, 1, 2, 2, 2, 4, 5, 6, 8, 9];
  offsets.forEach((off, i) => {
    rows.push({ ts: dayStartTs(off, now) + (i * 37) * 60000, duration_min: [6, 0, 20, 5, 5, 3, 12, 1, 720, 4, 7][i] });
  });
  // 恰好落在滚动窗口边界前 1ms / 边界上（对拍只确保 summarizeDaily 与 summarize 相同输入条件下一致）
  return rows;
}
// 显式按东八区构造测试时刻，避免测试结果随运行机时区变化（UTC 环境下也一致）
const cstTs = (y, mo, d, hh, mm, ss = 0) => Date.UTC(y, mo - 1, d, hh - 8, mm, ss);
for (const now of [Date.now(), cstTs(2026, 12, 27, 0, 0, 0), cstTs(2026, 12, 27, 23, 59, 59)]) {
  const rows = makeRows(now).filter((r) => r.ts <= now + 3600 * 1000);
  const a = summarize(rows, now);
  const b = summarizeDaily(toDaily(rows), now);
  check('summarize 与 summarizeDaily 一致 @' + new Date(now).toISOString(),
    JSON.stringify(a) === JSON.stringify(b), { a, b });
}
const zero = summarizeDaily([], Date.now());
check('空数据口径一致', zero.streak === 0 && zero.weekDays === 0 && zero.avgMin === 0 && zero.todayDone === false && zero.total === 0, zero);
// 东八区零点附近：23:59 与次日 00:01 属于不同自然日
const tzDayA = cstTs(2026, 12, 26, 23, 59, 0);
const tzDayB = cstTs(2026, 12, 27, 0, 1, 0);
check('东八区零点分日', dayKey(tzDayA) === '2026-12-26' && dayKey(tzDayB) === '2026-12-27' && dayIndex(tzDayB) - dayIndex(tzDayA) === 1);
const tzRows = [{ ts: tzDayA, duration_min: 5 }, { ts: tzDayB, duration_min: 9 }];
check('跨零点两天连续与均值', JSON.stringify(summarize(tzRows, tzDayB)) === JSON.stringify(summarizeDaily(toDaily(tzRows), tzDayB)));

/* ---------- 2. HTTP 接口 ---------- */
console.log('PK 接口契约与兼容');
const { server, db } = await import('../src/index.js');
await new Promise((r) => server.listen(3198, r));
const base = 'http://127.0.0.1:3198';

async function call(method, path, openid, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-debug-openid': openid },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}
async function pushRecords(openid, list) {
  return call('POST', '/api/sync/push', openid, { records: list });
}
const keysOf = (o) => Object.keys(o || {}).sort().join(',');

for (const [id, nick] of [['u1', '甲'], ['u2', '乙'], ['u3', '丙']]) {
  await call('POST', '/api/login', id, { code: 'debug:' + id, nick });
}
await pushRecords('u1', [0, 1, 2].map((d) => ({
  clientId: 'a' + d, ts: dayStartTs(d), durationMin: 6, bristol: 4, mood: 'good', color: 'brown', updatedAt: Date.now() - d * 1000,
})));
await pushRecords('u2', [{ clientId: 'b0', ts: dayStartTs(0), durationMin: 20, bristol: 4, mood: 'normal', color: 'tan', updatedAt: Date.now() }]);

// 未加入
const v0 = await call('GET', '/api/pk/view', 'u3');
check('未加入 view：joined=false, list 为空, cheers=null', v0.status === 200 && v0.data.version === 1 && v0.data.joined === false
  && Array.isArray(v0.data.board.list) && v0.data.board.list.length === 0 && v0.data.cheers === null, v0.data);
check('未加入 view：仍返回本人昵称与人数', v0.data.board.me && v0.data.board.me.nick === '丙' && typeof v0.data.count === 'number', v0.data.board);
const old0 = await call('GET', '/api/pk/board', 'u3');
check('旧 board 未加入兼容', old0.status === 200 && old0.data.joined === false && old0.data.list.length === 0 && old0.data.me.nick === '丙');

// 加入
await call('POST', '/api/pk/join', 'u1', {});
await call('POST', '/api/pk/join', 'u2', {});
const jAgain = await call('POST', '/api/pk/join', 'u2', {});
check('重复加入幂等', jAgain.status === 200 && jAgain.data.joined === true && jAgain.data.count === 2, jAgain.data);

const v1 = await call('GET', '/api/pk/view', 'u1');
const d1 = v1.data;
check('view 基本结构', v1.status === 200 && d1.version === 1 && d1.joined === true && d1.count === 2
  && d1.board.list.length === 2 && typeof d1.board.myRank === 'number' && d1.board.myRank >= 1, d1);
check('view 行字段白名单', d1.board.list.every((r) => keysOf(r) === 'isMe,memberId,nick,rank,tierLevel,tierName,todayDone,weekDays'), keysOf(d1.board.list[0]));
check('view 行不含隐私字段', d1.board.list.every((r) => !('id' in r) && !('avatar' in r) && !('avgMin' in r) && !('ts' in r)));
check('view 排名口径：甲第 1、乙第 2', d1.board.list[0].nick === '甲' && d1.board.list[0].isMe === true && d1.board.list[0].rank === 1
  && d1.board.list[1].nick === '乙' && d1.board.list[1].rank === 2, d1.board.list);
check('view me 字段', d1.board.me.nick === '甲' && d1.board.me.streak === 3 && d1.board.me.todayDone === true && d1.board.me.memberId === d1.board.list[0].memberId, d1.board.me);
check('view 好运签初始状态', d1.cheers && d1.cheers.members.length === 2 && d1.cheers.members.every((m) =>
  keysOf(m) === 'cheersRemaining,memberId,nextCheerAt,receivedCount' && m.receivedCount === 0 && m.cheersRemaining === 3 && m.nextCheerAt === 0)
  && keysOf(d1.cheers.me) === 'memberId,receivedCount,unreadCount' && d1.cheers.me.unreadCount === 0, d1.cheers);

// 与旧 board 对拍
const old1 = await call('GET', '/api/pk/board', 'u1');
const oldMap = new Map(old1.data.list.map((u) => [u.memberId, u]));
const sameBoard = d1.board.list.every((r) => {
  const o = oldMap.get(r.memberId);
  return o && o.rank === r.rank && o.nick === r.nick && o.weekDays === r.weekDays && o.tierName === r.tierName
    && o.tierLevel === r.tierLevel && o.todayDone === r.todayDone && o.isMe === r.isMe;
});
check('view 与旧 board 排名/字段口径一致', sameBoard && old1.data.myRank === d1.board.myRank && old1.data.list.length === d1.board.list.length);
check('旧 board 仍保留原完整字段', old1.data.list.every((u) => 'id' in u && 'avatar' in u && 'avgMin' in u && 'streak' in u));

// 轻量状态与 view.cheers 一致
const s1 = await call('GET', '/api/pk/cheers/status', 'u1');
check('cheers/status 与 view.cheers 一致', s1.status === 200 && s1.data.version === 1 && s1.data.joined === true
  && JSON.stringify(s1.data.cheers) === JSON.stringify(d1.cheers), { s: s1.data.cheers, v: d1.cheers });
const v3 = await call('GET', '/api/pk/cheers/status', 'u3');
check('未加入 cheers/status 返回 joined=false, cheers=null', v3.status === 200 && v3.data.joined === false && v3.data.cheers === null, v3.data);

// 乙给甲送一张好运签
const targetA = d1.board.list.find((u) => u.nick === '甲').memberId;
const sent = await call('POST', '/api/pk/squat/cheers/send', 'u2', { requestId: 'req-view-1', targetMemberId: targetA, code: 'SMOOTH' });
check('送签成功', sent.status === 200 && sent.data.ok === true, sent.data);
const s1b = await call('GET', '/api/pk/cheers/status', 'u1');
check('甲状态：收到 1 张、未读 1', s1b.data.cheers.me.receivedCount === 1 && s1b.data.cheers.me.unreadCount === 1, s1b.data.cheers.me);
const s2b = await call('GET', '/api/pk/cheers/status', 'u2');
const aInS2 = s2b.data.cheers.members.find((m) => m.memberId === targetA);
check('乙状态：甲角标 1，乙对甲剩余额度 2 且进入冷却', aInS2 && aInS2.receivedCount === 1
  && aInS2.cheersRemaining === 2 && aInS2.nextCheerAt > s2b.data.serverTime, aInS2);
const v2b = await call('GET', '/api/pk/view', 'u2');
check('view 好运签与 status 同源', JSON.stringify(v2b.data.cheers) === JSON.stringify(s2b.data.cheers));

// 乙退榜
await call('POST', '/api/pk/leave', 'u2', {});
const v1c = await call('GET', '/api/pk/view', 'u1');
check('退榜后榜单只余甲', v1c.data.count === 1 && v1c.data.board.list.length === 1 && v1c.data.board.list[0].isMe === true
  && v1c.data.cheers.members.length === 1, v1c.data);
const s1c = await call('GET', '/api/pk/cheers/status', 'u1');
check('退榜后轻量状态成员集合同步变化', s1c.data.cheers.members.length === 1 && s1c.data.cheers.members[0].memberId === v1c.data.board.list[0].memberId);
const v2c = await call('GET', '/api/pk/view', 'u2');
check('退榜者 view 立即不可见他人', v2c.data.joined === false && v2c.data.board.list.length === 0 && v2c.data.cheers === null);
const oldState = await call('GET', '/api/pk/squat/state', 'u1');
check('旧一起蹲 state 仍可用', oldState.status === 200 && oldState.data.joined === true && oldState.data.boardSquatVersion === 1 && Array.isArray(oldState.data.members));
const nf = await call('GET', '/api/pk/not-exist', 'u1');
check('未知路由 404 not_found（供客户端降级探测）', nf.status === 404 && nf.data.error.code === 'not_found', nf.data);

/* ---------- 3. 固定东八区时间的 SQL 分桶 / profilesOf 与旧明细口径对拍 ---------- */
console.log('固定时间边界与 SQL 日聚合对拍');
const FIX_NOW = Date.UTC(2026, 11, 26, 16, 30, 0, 0); // 东八区 2026-12-27 00:30:00
const TZ8 = 28800000;
const DAY8 = 86400000;
const tzLate = Date.UTC(2026, 11, 26, 15, 59, 59, 999); // 东八区 2026-12-26 23:59:59.999
const tzMid = Date.UTC(2026, 11, 26, 16, 0, 0, 0);     // 东八区 2026-12-27 00:00:00.000
const sinceFix = FIX_NOW - 90 * DAY8;
const fixRows = [
  ['fix1', tzLate, 6, 0],
  ['fix2', tzLate - 3600000, 4, 0],
  ['fix3', tzMid, 9, 0],
  ['fix4', tzMid + 1, 11, 0],
  ['fixdel', tzMid + 2, 20, 1],
  ['fixedge', sinceFix, 7, 0],
  ['fixold', sinceFix - 1, 8, 0],
];
let fixSeq = 1;
for (const [cid, ts, dur, del] of fixRows) {
  await db.run(
    'INSERT INTO records (id, openid, client_id, ts, duration_min, bristol, mood, color, amount, smell, aux, seq, deleted, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    ['rid_' + cid, 'u_fix', cid, ts, dur, 4, 'good', 'brown', null, null, null, fixSeq++, del, FIX_NOW]
  );
}
const aggFix = await db.recordsDailyAgg(['u_fix'], sinceFix);
const dayIdxSet = aggFix.map((r) => Number(r.day_idx)).sort((a, b) => a - b);
const edgeRow = aggFix.find((r) => Number(r.day_idx) === dayIndex(sinceFix));
// sinceFix 为 00:30（非自然日零点），边界记录 fixedge(ts=sinceFix) 落在该日；
// 同日窗口外的 fixold(ts=sinceFix-1) 必须被 ts >= sinceFix 排除，故该日仅 1 条。
check('SQL 分桶：跨东八区零点分属两日，窗口边界含等号（排除更早同自然日记录）',
  dayIdxSet.includes(dayIndex(tzLate)) && dayIdxSet.includes(dayIndex(tzMid))
  && Number(edgeRow && edgeRow.n) === 1, { dayIdxSet, edgeRow });
const aggTotal = aggFix.reduce((acc, r) => acc + Number(r.n), 0);
check('SQL 分桶：排除墓碑与窗口外记录', aggTotal === 5, aggTotal);
const oldDetail = await db.recordsSince(['u_fix'], sinceFix);
const expFix = summarize(oldDetail, FIX_NOW);
const gotFix = (await profilesOf(db, ['u_fix'], FIX_NOW))[0];
check('profilesOf（SQL 日聚合）与旧 recordsSince+summarize 完全一致',
  gotFix.streak === expFix.streak && gotFix.weekDays === expFix.weekDays && gotFix.avgMin === expFix.avgMin
  && gotFix.todayDone === expFix.todayDone && gotFix.tierName === expFix.tier.name && gotFix.tierLevel === expFix.tier.level,
  { gotFix, expFix });
check('边界数据：今日有记录、连续 2 天、均值含边界记录', gotFix.todayDone === true && gotFix.streak === 2 && gotFix.avgMin === Math.round((6 + 4 + 9 + 11 + 7) / 5), gotFix);
// 并列排名：相同统计的用户名次相同
const ties = rankList([
  { id: 't1', weekDays: 2, streak: 2, avgMin: 6 },
  { id: 't2', weekDays: 2, streak: 2, avgMin: 6 },
  { id: 't3', weekDays: 1, streak: 1, avgMin: 6 },
]);
check('并列名次口径不变（1,1,3）', ties[0].rank === 1 && ties[1].rank === 1 && ties[2].rank === 3, ties.map((t) => t.rank));

/* ---------- 4. 查询次数验证（业务 SQL，不含鉴权世代校验） ---------- */
const pkmod = await import('../src/pk.js');
const squatmod = await import('../src/squat.js');
let sqlCount = 0;
for (const m of ['all', 'one', 'run']) {
  const orig = db[m];
  db[m] = async function (...args) { sqlCount += 1; return orig.apply(db, args); };
}
sqlCount = 0; await pkmod.board(db, 'u1'); const sqlOldBoard = sqlCount;
sqlCount = 0; await squatmod.state(db, 'u1'); const sqlOldState = sqlCount;
sqlCount = 0; await pkmod.view(db, 'u1'); const sqlView = sqlCount;
sqlCount = 0; await pkmod.cheersState(db, 'u1'); const sqlStatus = sqlCount;
check('业务 SQL 次数预算：旧 board ≤5 / 旧 state 仅记录 / 新 view ≤9 / status ≤6',
  sqlOldBoard <= 5 && sqlView <= 9 && sqlStatus <= 6, { sqlOldBoard, sqlOldState, sqlView, sqlStatus });

/* ---------- 5. 容量并发（SQLite 单连接串行事务；MySQL 命名锁路径需实库验证） ---------- */
const nowCap = Date.now();
for (let i = 0; i < 98; i++) {
  await db.run('INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1)', ['cap_' + i, nowCap + i]);
}
const race = await Promise.allSettled([pkmod.join(db, 'cap_a'), pkmod.join(db, 'cap_b')]);
const okN = race.filter((r) => r.status === 'fulfilled').length;
const fullN = race.filter((r) => r.status === 'rejected' && r.reason && r.reason.status === 409).length;
const capCount = Number(await db.pkCount());
check('容量并发：第 100 席只放行一人，总人数恰好 100', okN === 1 && fullN === 1 && capCount === 100, { okN, fullN, capCount });

console.log(`\n结果：${pass} 通过，${fail} 失败`);
await new Promise((r) => server.close(r));
if (fail > 0) process.exit(1);
