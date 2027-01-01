// 一起蹲 + 祈愿加油：服务端完整链路（全员展示、状态机、隐身、冷却/限额、收件箱游标、退榜/注销清理）。
// 默认 SQLite 内存库；设置 DB_DRIVER=mysql 时可在隔离 MySQL 库上验证事务与行锁
process.env.DB_DRIVER = process.env.DB_DRIVER || 'sqlite';
if (process.env.DB_DRIVER === 'sqlite') {
  process.env.SQLITE_FILE = process.env.SQLITE_FILE || ':memory:';
}
process.env.ALLOW_DEBUG_AUTH = process.env.ALLOW_DEBUG_AUTH || '1';
process.env.NODE_ENV = 'test';
const TEST_PORT = Number(process.env.PORT || 3196);
process.env.PORT = String(TEST_PORT);
process.env.TOKEN_SECRET = process.env.TOKEN_SECRET || 'test-secret-not-for-prod';

const { server, db } = await import('../src/index.js');
const { memberId, cleanup: squatCleanup } = await import('../src/squat.js');

await new Promise((r) => server.listen(TEST_PORT, r));
const base = 'http://127.0.0.1:' + TEST_PORT;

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
async function j(method, path, body, openid = 'u_a') {
  const res = await fetch(base + path, {
    method,
    headers: H(openid),
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

const A = 'u_sq_a';
const B = 'u_sq_b';
const C = 'u_sq_c';
const D = 'u_sq_d';
const rid = (p) => `${p}_${Math.random().toString(36).slice(2, 10)}`;

console.log('一起蹲与祈愿');

// 1. 未加入者看不到任何成员
const st0 = await j('GET', '/api/pk/squat/state', null, A);
check('未加入返回 joined=false 且成员为空', st0.status === 200 && st0.data.joined === false && st0.data.members.length === 0, st0.data);
const startNo = await j('POST', '/api/pk/squat/start', { requestId: rid('s'), visibility: 'PUBLIC' }, A);
check('未加入不能开蹲（403 not_pk_member）', startNo.status === 403 && startNo.data.error.code === 'not_pk_member', startNo);

// 2. A/B/C 加入 PK 榜，全部成员都展示
for (const u of [A, B, C]) {
  await j('POST', '/api/pk/join', {}, u);
}
const board = await j('GET', '/api/pk/board', null, A);
check('榜单新增 memberId 且旧字段仍在', board.data.list.length === 3
  && board.data.list.every((u) => typeof u.memberId === 'string' && u.memberId.startsWith('m_') && typeof u.id === 'string')
  && board.data.me.memberId === board.data.list.find((u) => u.isMe).memberId, board.data);
const st1 = await j('GET', '/api/pk/squat/state', null, A);
check('全员展示：3 人都未开蹲也在列表里', st1.data.joined === true && st1.data.members.length === 3
  && st1.data.members.every((m) => m.state === 'IDLE') && st1.data.activeCount === 0, st1.data);
check('状态返回整合能力版本号 boardSquatVersion=1', st1.data.boardSquatVersion === 1, st1.data.boardSquatVersion);

// 3. 开蹲 + 幂等 + 重复开蹲冲突
const startReq = rid('start');
const s1 = await j('POST', '/api/pk/squat/start', { requestId: startReq, visibility: 'PUBLIC' }, A);
check('开蹲成功返回 ACTIVE 与 60 分钟上限', s1.status === 200 && s1.data.state === 'ACTIVE'
  && s1.data.expiresAt - s1.data.startedAt === 3600 * 1000 && s1.data.leaseUntil > s1.data.startedAt, s1.data);
const s1Again = await j('POST', '/api/pk/squat/start', { requestId: startReq, visibility: 'PUBLIC' }, A);
check('同一 requestId 重放返回同一场', s1Again.status === 200 && s1Again.data.sessionId === s1.data.sessionId, s1Again.data);
const s1Conflict = await j('POST', '/api/pk/squat/start', { requestId: rid('start'), visibility: 'PUBLIC' }, A);
check('已有有效场次再次开蹲返回 409 session_active', s1Conflict.status === 409 && s1Conflict.data.error.code === 'session_active', s1Conflict);
// 并发双开：只会成功一场
const B2 = 'u_sq_b2';
await j('POST', '/api/pk/join', {}, B2);
const [r1, r2] = await Promise.all([
  j('POST', '/api/pk/squat/start', { requestId: rid('race'), visibility: 'PUBLIC' }, B2),
  j('POST', '/api/pk/squat/start', { requestId: rid('race'), visibility: 'PUBLIC' }, B2),
]);
const codes = [r1.status, r2.status].sort();
check('并发开蹲只有一场成功’，另一场 409', codes[0] === 200 && codes[1] === 409, [r1.status, r2.status]);
const b2Session = (r1.status === 200 ? r1 : r2).data.sessionId;
await j('POST', '/api/pk/squat/end', { sessionId: b2Session, requestId: rid('e') }, B2);
await j('DELETE', '/api/account', null, B2);

const st2 = await j('GET', '/api/pk/squat/state', null, B);
const aRow = st2.data.members.find((m) => m.memberId === board.data.list.find((u) => u.id === A).memberId);
check('他人视角看到 A 正在蹲并带实时秒数', st2.data.activeCount === 1 && aRow.state === 'ACTIVE'
  && typeof aRow.elapsedSec === 'number' && aRow.publicValidForSec > 0, st2.data);
check('全员仍在列表：开蹲不减少其他成员', st2.data.members.length === 3, st2.data.members.length);
check('他人公开投影不含 sessionId', !Object.prototype.hasOwnProperty.call(aRow, 'sessionId'), aRow);

// 4. 隐身：他人变 IDLE，本人仍 HIDDEN；心跳不恢复公开
const sesA = s1.data.sessionId;
const hide = await j('POST', '/api/pk/squat/visibility', { sessionId: sesA, visibility: 'HIDDEN', expectedRevision: s1.data.revision }, A);
check('隐身成功 revision+1', hide.status === 200 && hide.data.state === 'HIDDEN' && hide.data.revision === s1.data.revision + 1, hide.data);
const stHide = await j('GET', '/api/pk/squat/state', null, B);
const aHide = stHide.data.members.find((m) => m.memberId === aRow.memberId);
check('隐身时他人视图与普通未开蹲一致', aHide.state === 'IDLE' && stHide.data.activeCount === 0, aHide);
const hbHide = await j('POST', '/api/pk/squat/heartbeat', { sessionId: sesA }, A);
check('隐身心跳不恢复公开、不续租约', hbHide.status === 200 && hbHide.data.hidden === true && hbHide.data.leaseUntil === 0, hbHide.data);
const meHide = await j('GET', '/api/pk/squat/state', null, A);
check('本人视图看到 HIDDEN', meHide.data.me.state === 'HIDDEN' && meHide.data.me.sessionId === sesA, meHide.data.me);
const hideAgain = await j('POST', '/api/pk/squat/visibility', { sessionId: sesA, visibility: 'HIDDEN', expectedRevision: 999 }, A);
check('同目标隐身幂等（不因旧 revision 失败）', hideAgain.status === 200 && hideAgain.data.revision === hide.data.revision, hideAgain);

// 5. 公开恢复 + 租约过期
const show = await j('POST', '/api/pk/squat/visibility', { sessionId: sesA, visibility: 'PUBLIC', expectedRevision: hide.data.revision }, A);
check('恢复公开成功并下发租约', show.status === 200 && show.data.state === 'ACTIVE' && show.data.revision === hide.data.revision + 1
  && show.data.leaseUntil > show.data.serverTime, show.data);
const showAgain = await j('POST', '/api/pk/squat/visibility', { sessionId: sesA, visibility: 'PUBLIC', expectedRevision: 1 }, A);
check('同目标重放也返回当前租约', showAgain.status === 200 && showAgain.data.leaseUntil === show.data.leaseUntil, showAgain.data);
await db.run('UPDATE pk_squat_sessions SET lease_until = ? WHERE id = ?', [Date.now() - 1000, sesA]);
const stStale = await j('GET', '/api/pk/squat/state', null, B);
check('租约过期后不再对外公开', stStale.data.members.find((m) => m.memberId === aRow.memberId).state === 'IDLE', stStale.data);
const hb = await j('POST', '/api/pk/squat/heartbeat', { sessionId: sesA }, A);
const stAfterHb = await j('GET', '/api/pk/squat/state', null, B);
check('心跳续租后恢复公开', hb.data.active === true && hb.data.leaseUntil > Date.now()
  && stAfterHb.data.members.find((m) => m.memberId === aRow.memberId).state === 'ACTIVE', { hb: hb.data, st: stAfterHb.data });
const hbConflict = await j('POST', '/api/pk/squat/heartbeat', { sessionId: sesA }, B);
check('非本人不能对他人场次心跳（403）', hbConflict.status === 403 && hbConflict.data.error.code === 'session_forbidden', hbConflict.data);

// 6. 祈愿：校验 / 发送 / 冷却 / 限额 / 幂等
const selfCheer = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('c'), targetMemberId: aRow.memberId, code: 'SMOOTH' }, A);
check('不能给自己祈愿（400 self_cheer）', selfCheer.status === 400 && selfCheer.data.error.code === 'self_cheer', selfCheer.data);
const badCode = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('c'), targetMemberId: aRow.memberId, code: 'CUSTOM' }, B);
check('非法祝福语被拒（400 invalid_cheer_code）', badCode.status === 400 && badCode.data.error.code === 'invalid_cheer_code', badCode.data);
const freeText = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('c'), targetMemberId: aRow.memberId, code: 'SMOOTH', text: '自定义' }, B);
check('自定义文案字段被拒（400）', freeText.status === 400, freeText.data);
const cheerReq = rid('cheer');
const cheer1 = await j('POST', '/api/pk/squat/cheers/send', { requestId: cheerReq, targetMemberId: aRow.memberId, code: 'SMOOTH' }, B);
check('给正在蹲的成员送祈愿成功', cheer1.status === 200 && cheer1.data.ok === true && cheer1.data.remainingToday === 2
  && cheer1.data.nextAllowedAt === cheer1.data.serverTime + 60000, cheer1.data);
const cheerDup = await j('POST', '/api/pk/squat/cheers/send', { requestId: cheerReq, targetMemberId: aRow.memberId, code: 'SMOOTH' }, B);
check('同一 requestId 重放不重复扣次数', cheerDup.status === 200 && cheerDup.data.cheerId === cheer1.data.cheerId
  && cheerDup.data.remainingToday === 2, cheerDup.data);
const cheerCooldown = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'FLOW' }, B);
check('60 秒冷却返回 429 与 retryAfterSec', cheerCooldown.status === 429 && cheerCooldown.data.error.code === 'cheer_cooldown'
  && cheerCooldown.data.error.retryAfterSec > 0, cheerCooldown.data);

// 其他成员列表（B/C）可被祈愿：异步祝福 sessionId 为 null
const cRow = st2.data.members.find((m) => m.memberId === board.data.list.find((u) => u.id === C).memberId);
const bRow = st2.data.members.find((m) => m.memberId === board.data.list.find((u) => u.id === B).memberId);
const asyncCheer = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: cRow.memberId, code: 'WATER' }, B);
const inboxC = await j('GET', '/api/pk/squat/cheers/inbox', null, C);
check('未开蹲成员也能收到异步祈愿（sessionId=null）', asyncCheer.status === 200
  && inboxC.data.items.length === 1 && inboxC.data.items[0].sessionId === null && inboxC.data.items[0].code === 'WATER', inboxC.data);
check('收件箱条目带 senderMemberId 供回赠', inboxC.data.items[0] && inboxC.data.items[0].senderMemberId === bRow.memberId, inboxC.data.items[0]);
const stC = await j('GET', '/api/pk/squat/state', null, C);
check('state 与收件箱返回近 7 天收到好运签总数 receivedCount', stC.status === 200
  && stC.data.me.receivedCount === 1 && stC.data.me.unreadCount === 1
  && inboxC.data.receivedCount === 1, { me: stC.data.me, inbox: inboxC.data.receivedCount });
const aMidForCount = board.data.list.find((u) => u.id === A).memberId;
const bMidForCount = board.data.list.find((u) => u.id === B).memberId;
const aMemberInStC = stC.data.members.find((m) => m.memberId === aMidForCount);
const bMemberInStC = stC.data.members.find((m) => m.memberId === bMidForCount);
check('成员列表中每人带 receivedCount（送签后对方签上可见数量）', !!aMemberInStC && aMemberInStC.receivedCount === 1
  && !!bMemberInStC && bMemberInStC.receivedCount === 0,
  { a: aMemberInStC && aMemberInStC.receivedCount, b: bMemberInStC && bMemberInStC.receivedCount });

// 同请求编号并发发送：只插一条、只扣一份额度
const concReq = rid('conc');
const [cc1, cc2] = await Promise.all([
  j('POST', '/api/pk/squat/cheers/send', { requestId: concReq, targetMemberId: bRow.memberId, code: 'FLOW' }, C),
  j('POST', '/api/pk/squat/cheers/send', { requestId: concReq, targetMemberId: bRow.memberId, code: 'FLOW' }, C),
]);
const concRows = await db.all('SELECT * FROM pk_cheers WHERE request_id = ?', [concReq]);
check('并发同编号发送幂等：同一 cheerId 且仅一条记录', cc1.status === 200 && cc2.status === 200
  && cc1.data.cheerId === cc2.data.cheerId && concRows.length === 1, { cc1: cc1.data, cc2: cc2.data, n: concRows.length });
const concConflict = await j('POST', '/api/pk/squat/cheers/send', { requestId: concReq, targetMemberId: bRow.memberId, code: 'REST' }, C);
check('同编号换签面返回 409 idempotency_conflict', concConflict.status === 409
  && concConflict.data.error.code === 'idempotency_conflict', concConflict.data);

// A 的收件箱与祝福墙
const inboxA = await j('GET', '/api/pk/squat/cheers/inbox', null, A);
check('收件箱增量拉取到本场祈愿', inboxA.data.items.length === 1 && inboxA.data.items[0].sessionId === sesA
  && inboxA.data.items[0].code === 'SMOOTH' && inboxA.data.nextSeq === 1, inboxA.data);
const wallA = await j('GET', `/api/pk/squat/cheers/wall?sessionId=${sesA}`, null, A);
check('祝福墙统计本场 1 条', wallA.status === 200 && wallA.data.total === 1 && wallA.data.items.length === 1, wallA.data);
const stCheers = await j('GET', '/api/pk/squat/state', null, A);
check('状态包含今日已递出好运签数量', stCheers.status === 200 && stCheers.data.todayCheers >= 1, stCheers.data && stCheers.data.todayCheers);
const wallOther = await j('GET', `/api/pk/squat/cheers/wall?sessionId=${sesA}`, null, B);
check('他人不能读取本人祝福墙（403）', wallOther.status === 403 && wallOther.data.error.code === 'session_forbidden', wallOther.data);
const ack1 = await j('POST', '/api/pk/squat/cheers/ack', { throughSeq: 1 }, A);
const ackBack = await j('POST', '/api/pk/squat/cheers/ack', { throughSeq: 0 }, A);
check('已读游标只增不减', ack1.data.ackedSeq === 1 && ackBack.data.ackedSeq === 1, { ack1: ack1.data, ackBack: ackBack.data });
const inboxAfter = await j('GET', '/api/pk/squat/cheers/inbox?afterSeq=1', null, A);
check('游标之后无重复消息', inboxAfter.data.items.length === 0 && inboxAfter.data.unreadCount === 0
  && inboxAfter.data.receivedCount === 1, inboxAfter.data);
const stAfterAck = await j('GET', '/api/pk/squat/state', null, A);
check('标为已读后 unreadCount 归零但 receivedCount 保留', stAfterAck.data.me.unreadCount === 0
  && stAfterAck.data.me.receivedCount === 1, stAfterAck.data.me);
const ackClamp = await j('POST', '/api/pk/squat/cheers/ack', { throughSeq: 99999 }, A);
check('ACK 不能超过服务端已分配序号', ackClamp.data.ackedSeq === 1, ackClamp.data);
const ackBad = await j('POST', '/api/pk/squat/cheers/ack', { throughSeq: -1 }, A);
check('非法游标返回 400 invalid_cursor', ackBad.status === 400 && ackBad.data.error.code === 'invalid_cursor', ackBad.data);
// 超过 7 天的签仍保留（历史不设过期）：出现在历史收件箱、未读数与累计 receivedCount
await db.run(
  `INSERT INTO pk_cheers (id, sender_openid, receiver_openid, receiver_seq, session_id, code, request_id, created_at)
   VALUES ('c_old_test', ?, ?, 99, NULL, 'FLOW', 'old_req_test', ?)`,
  [B, A, Date.now() - 8 * 24 * 3600 * 1000]
);
const inboxOld = await j('GET', '/api/pk/squat/cheers/inbox?order=desc&limit=50', null, A);
const stOldCheer = await j('GET', '/api/pk/squat/state', null, A);
check('超过 7 天的签仍保留在历史收件箱、未读数与累计 receivedCount', inboxOld.data.items.some((it) => it.id === 'c_old_test')
  && inboxOld.data.items[0].id === 'c_old_test' && stOldCheer.data.me.unreadCount === 1 && stOldCheer.data.me.receivedCount === 2,
  { inbox: inboxOld.data.items.map((it) => it.id), me: stOldCheer.data.me });
await db.run("DELETE FROM pk_cheers WHERE id = 'c_old_test'");

// 每日 3 次上限（同一对象）：把冷却时间拨回过去
await db.run('UPDATE pk_cheer_limits SET last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?', [Date.now() - 61000, B, A]);
const cheer2 = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'FLOW' }, B);
await db.run('UPDATE pk_cheer_limits SET last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?', [Date.now() - 61000, B, A]);
const cheer3 = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'REST' }, B);
await db.run('UPDATE pk_cheer_limits SET last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?', [Date.now() - 61000, B, A]);
const cheer4 = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'WATER' }, B);
check('同一对象每日第 4 次返回 429 cheer_daily_limit', cheer2.status === 200 && cheer3.status === 200
  && cheer4.status === 429 && cheer4.data.error.code === 'cheer_daily_limit', { cheer2: cheer2.data, cheer3: cheer3.data, cheer4: cheer4.data });
check('每日用尽错误带 resetAt（北京时间次日零点）', typeof cheer4.data.error.resetAt === 'number'
  && cheer4.data.error.resetAt > Date.now() && cheer4.data.error.resetAt - Date.now() <= 24 * 3600 * 1000, cheer4.data.error);
// 不同对象额度独立：重置 B→C 的冷却后再发，B→A 已满不影响 B→C
await db.run('UPDATE pk_cheer_limits SET last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?', [Date.now() - 61000, B, C]);
const cheerToC = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: cRow.memberId, code: 'RELIEF' }, B);
check('对不同成员的每日额度独立', cheerToC.status === 200 && cheerToC.data.remainingToday === 1, cheerToC.data);
// 跨日重置次数但冷却继续
await db.run('UPDATE pk_cheer_limits SET day = ? WHERE sender_openid = ? AND target_openid = ?', ['2000-01-01', B, A]);
await db.run('UPDATE pk_cheer_limits SET last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?', [Date.now() - 1000, B, A]);
const crossCool = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'BREEZE' }, B);
check('跨日次数重置但未完成冷却仍受限', crossCool.status === 429 && crossCool.data.error.code === 'cheer_cooldown', crossCool.data);

// 7. 结束与小结（不创建健康记录）
const beforeRecs = await db.countRecords(A);
const ended = await j('POST', '/api/pk/squat/end', { sessionId: sesA, requestId: rid('end'), elapsedSec: 999999 }, A);
check('结束返回小结与祝福统计', ended.status === 200 && ended.data.state === 'ENDED'
  && ended.data.endReason === 'MANUAL'
  && ended.data.durationMin >= 1 && ended.data.durationMin <= 60 && ended.data.cheerCount >= 1
  && ended.data.wall.length >= 1 && ended.data.wall.some((w) => w.code === 'SMOOTH'), ended.data);
const endedAgain = await j('POST', '/api/pk/squat/end', { sessionId: sesA, requestId: rid('end') }, A);
check('重复结束幂等返回同一小结', endedAgain.status === 200 && endedAgain.data.endedAt === ended.data.endedAt
  && endedAgain.data.durationSec === ended.data.durationSec, endedAgain.data);
const afterRecs = await db.countRecords(A);
check('结束开蹲不自动创建健康记录', afterRecs === beforeRecs, { beforeRecs, afterRecs });
const stRecent = await j('GET', '/api/pk/squat/state', null, B);
const aRecent = stRecent.data.members.find((m) => m.memberId === aRow.memberId);
check('公开结束后他人短暂看到 RECENT', aRecent.state === 'RECENT' && aRecent.endedAgoSec >= 0, aRecent);
// 公开结束后隐身开蹲：不能遮挡上一场仍有效的公开余波，也不暴露隐身场次
const hideAfterEnd = await j('POST', '/api/pk/squat/start', { requestId: rid('ahide2'), visibility: 'HIDDEN' }, A);
const stHiddenOverRecent = await j('GET', '/api/pk/squat/state', null, B);
check('公开结束后隐身开蹲，他人仍看到 RECENT 且 activeCount=0', hideAfterEnd.status === 200
  && stHiddenOverRecent.data.members.find((m) => m.memberId === aRow.memberId).state === 'RECENT'
  && stHiddenOverRecent.data.activeCount === 0, { hide: hideAfterEnd.data, view: stHiddenOverRecent.data.members.find((m) => m.memberId === aRow.memberId) });
await j('POST', '/api/pk/squat/end', { sessionId: hideAfterEnd.data.sessionId, requestId: rid('ahend2') }, A);
const stAfterHiddenEnd = await j('GET', '/api/pk/squat/state', null, B);
check('隐身场次结束后他人仍只看到公开余波', stAfterHiddenEnd.data.members.find((m) => m.memberId === aRow.memberId).state === 'RECENT', stAfterHiddenEnd.data);
await db.run('UPDATE pk_squat_sessions SET ended_at = ? WHERE id = ?', [Date.now() - 31 * 60 * 1000, sesA]);
await db.run("UPDATE pk_squat_sessions SET ended_at = ? WHERE openid = ? AND ended_at IS NOT NULL AND id <> ?", [Date.now() - 31 * 60 * 1000, A, sesA]);
const stOld = await j('GET', '/api/pk/squat/state', null, B);
check('超过 30 分钟后恢复 IDLE', stOld.data.members.find((m) => m.memberId === aRow.memberId).state === 'IDLE', stOld.data);

// 隐身结束不显示 RECENT
const cStartReq = rid('cstart');
const cStart = await j('POST', '/api/pk/squat/start', { requestId: cStartReq, visibility: 'HIDDEN' }, C);
await j('POST', '/api/pk/squat/end', { sessionId: cStart.data.sessionId, requestId: rid('cend') }, C);
const stHiddenEnd = await j('GET', '/api/pk/squat/state', null, B);
check('隐身结束他人只看到 IDLE', stHiddenEnd.data.members.find((m) => m.memberId === cRow.memberId).state === 'IDLE', stHiddenEnd.data);

// 过期：60 分钟自动收尾，summary 可恢复
const bStart = await j('POST', '/api/pk/squat/start', { requestId: rid('bstart'), visibility: 'PUBLIC' }, B);
const bSid = bStart.data.sessionId;
const expiredStart = Date.now() - 3600001;
await db.run('UPDATE pk_squat_sessions SET started_at = ?, expires_at = ? WHERE id = ?', [expiredStart, expiredStart + 3600000, bSid]);
const hbExpired = await j('POST', '/api/pk/squat/heartbeat', { sessionId: bSid }, B);
check('过期后心跳返回 active=false expired', hbExpired.status === 200 && hbExpired.data.active === false && hbExpired.data.expired === true, hbExpired.data);
const sumExpired = await j('GET', `/api/pk/squat/summary?sessionId=${bSid}`, null, B);
check('超时小结可恢复，时长 60 分钟且 endReason=EXPIRED', sumExpired.status === 200 && sumExpired.data.durationMin === 60
  && sumExpired.data.state === 'ENDED' && sumExpired.data.endReason === 'EXPIRED', sumExpired.data);
const stExpiredView = await j('GET', '/api/pk/squat/state', null, A);
const bAfterExpired = stExpiredView.data.members.find((m) => m.memberId === memberId(B));
check('60 分钟超时收尾不产生公开「刚结束」余波', bAfterExpired && bAfterExpired.state === 'IDLE', bAfterExpired);
const stSelfAfterExpired = await j('GET', '/api/pk/squat/state', null, B);
check('本人视图带 latestEndedSessionId 供崩溃恢复', stSelfAfterExpired.data.me.state === 'IDLE'
  && stSelfAfterExpired.data.me.latestEndedSessionId === bSid, stSelfAfterExpired.data.me);
const sumOther = await j('GET', `/api/pk/squat/summary?sessionId=${bSid}`, null, A);
check('他人不能读取本人小结（403）', sumOther.status === 403 && sumOther.data.error.code === 'session_forbidden', sumOther.data);

// 8. 退榜联动（旧客户端只调 /api/pk/leave）
await j('POST', '/api/pk/join', {}, D);
const dStart = await j('POST', '/api/pk/squat/start', { requestId: rid('d'), visibility: 'PUBLIC' }, D);
const dB = await j('GET', '/api/pk/board', null, A);
const dMember = dB.data.list.find((u) => u.id === D).memberId;
const cheerD = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: dMember, code: 'SMOOTH' }, A);
check('给 D 祈愿成功', cheerD.status === 200, cheerD.data);
const dAck = await j('POST', '/api/pk/squat/cheers/ack', { throughSeq: 1 }, D);
check('D 标为已读', dAck.data.ackedSeq === 1, dAck.data);
await j('POST', '/api/pk/leave', {}, D);
const stAfterLeave = await j('GET', '/api/pk/squat/state', null, A);
check('退榜后不再出现在一起蹲名单', !stAfterLeave.data.members.some((m) => m.memberId === dMember), stAfterLeave.data);
const dSessions = await db.all('SELECT * FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL', [D]);
const dCheers = await db.all('SELECT * FROM pk_cheers WHERE sender_openid = ? OR receiver_openid = ?', [D, D]);
check('退榜事务撤销在线场次但保留历史好运签', dSessions.length === 0 && dCheers.length === 1, { dSessions, dCheers });
const dCursor = await db.one('SELECT acked_seq FROM pk_cheer_cursors WHERE openid = ?', [D]);
check('退榜保留已读游标', dCursor && Number(dCursor.acked_seq) === 1, dCursor);
const sendLeft = await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: dMember, code: 'SMOOTH' }, A);
check('向已退榜成员祈愿返回 404 target_unavailable', sendLeft.status === 404 && sendLeft.data.error.code === 'target_unavailable', sendLeft.data);
// 重新加入 PK 榜：历史收到的签与已读状态恢复，数量/未读保持
await j('POST', '/api/pk/join', {}, D);
const dHistory = await j('GET', '/api/pk/squat/cheers/inbox?order=desc&limit=50', null, D);
check('退榜后重新加入：历史签与已读状态恢复', dHistory.status === 200 && dHistory.data.items.length === 1
  && dHistory.data.items[0].code === 'SMOOTH' && dHistory.data.items[0].unread === false
  && dHistory.data.receivedCount === 1 && dHistory.data.unreadCount === 0, dHistory.data);
const dView = await j('GET', '/api/pk/view', null, D);
check('退榜重入后榜单上的签数量仍为历史累计', dView.status === 200 && dView.data.cheers && dView.data.cheers.me
  && dView.data.cheers.me.receivedCount === 1 && dView.data.cheers.me.unreadCount === 0, dView.data.cheers);

// 失租后主动收工不产生公开「刚结束」
const cLeaseReq = rid('cleases');
const cLease = await j('POST', '/api/pk/squat/start', { requestId: cLeaseReq, visibility: 'PUBLIC' }, C);
await db.run('UPDATE pk_squat_sessions SET lease_until = ? WHERE id = ?', [Date.now() - 1000, cLease.data.sessionId]);
await j('POST', '/api/pk/squat/end', { sessionId: cLease.data.sessionId, requestId: rid('cleaseend') }, C);
const stLeaseEnd = await j('GET', '/api/pk/squat/state', null, B);
check('有效租约外收工不展示 RECENT', stLeaseEnd.data.members.find((m) => m.memberId === memberId(C)).state === 'IDLE', stLeaseEnd.data);

// 发送与退榜并发：结束后无残留
await j('POST', '/api/pk/join', {}, D).catch(() => {});
const [, raceCheer] = await Promise.all([
  j('POST', '/api/pk/leave', {}, D),
  j('POST', '/api/pk/squat/cheers/send', { requestId: rid('racehelp'), targetMemberId: memberId(D), code: 'SMOOTH' }, C),
]);
const dLeftCheers = await db.all('SELECT * FROM pk_cheers WHERE sender_openid = ? OR receiver_openid = ?', [D, D]);
const dLeftSessions = await db.all('SELECT * FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL', [D]);
check('发送与退榜并发后会撤销在线场次且历史签不会被删除', dLeftCheers.length >= 1 && dLeftSessions.length === 0,
  { status: raceCheer.status, dLeftCheers: dLeftCheers.length, dLeftSessions: dLeftSessions.length });

// 有效成员超过榜单快照 100 人：必须仍可见、可被送签
const bulkIds = [];
for (let i = 0; i < 105; i += 1) {
  const id = `u_bulk_${i}`;
  bulkIds.push(id);
  await db.run('INSERT INTO pk_members (openid, joined_at, active) VALUES (?, ?, 1)', [id, Date.now() + i]);
}
const stWide = await j('GET', '/api/pk/squat/state', null, B);
const lastBulk = stWide.data.members.find((m) => m.memberId === memberId('u_bulk_104'));
check('超过榜单快照 100 人的有效成员也进入顺气池名单并补齐资料', stWide.data.members.length >= 105
  && lastBulk && typeof lastBulk.nick === 'string' && typeof lastBulk.tierLevel === 'number', { len: stWide.data.members.length, lastBulk });
const wideCheer = await j('POST', '/api/pk/squat/cheers/send', {
  requestId: rid('wide'), targetMemberId: memberId('u_bulk_104'), code: 'SMOOTH',
}, C);
check('可向榜单快照之外的有效成员送签', wideCheer.status === 200 && wideCheer.data.ok === true, wideCheer.data);
await db.run("DELETE FROM pk_cheer_limits WHERE sender_openid LIKE 'u_bulk_%' OR target_openid LIKE 'u_bulk_%'");
await db.run("DELETE FROM pk_cheers WHERE sender_openid LIKE 'u_bulk_%' OR receiver_openid LIKE 'u_bulk_%'");
await db.run("DELETE FROM pk_cheer_counters WHERE openid LIKE 'u_bulk_%'");
await db.run("DELETE FROM pk_members WHERE openid LIKE 'u_bulk_%'");

// 公开收工后退榜再入榜：旧余波不可恢复
const F = 'u_sq_f';
await j('POST', '/api/pk/join', {}, F);
const fStart = await j('POST', '/api/pk/squat/start', { requestId: rid('fstart'), visibility: 'PUBLIC' }, F);
await j('POST', '/api/pk/squat/end', { sessionId: fStart.data.sessionId, requestId: rid('fend') }, F);
const stFRecent = await j('GET', '/api/pk/squat/state', null, B);
check('F 公开收工后可见 RECENT', stFRecent.data.members.find((m) => m.memberId === memberId(F)).state === 'RECENT', stFRecent.data.members.find((m) => m.memberId === memberId(F)));
await j('POST', '/api/pk/leave', {}, F);
await j('POST', '/api/pk/join', {}, F);
const stFRejoin = await j('GET', '/api/pk/squat/state', null, B);
check('退榜再入榜后旧公开余波已被撤销', stFRejoin.data.members.find((m) => m.memberId === memberId(F)).state === 'IDLE', stFRejoin.data.members.find((m) => m.memberId === memberId(F)));

// 7 天保留边界：旧场次不可再读；物理清理独立执行
const oldSid = 'sq_old_test';
const oldTs = Date.now() - 8 * 24 * 3600 * 1000;
await db.run(
  `INSERT INTO pk_squat_sessions (id, openid, started_at, expires_at, ended_at, end_reason, visibility, lease_until, revision, start_request_id, duration_sec, created_at, updated_at)
   VALUES (?, ?, ?, ?, ?, 'MANUAL', 'PUBLIC', ?, 1, 'old_start_req', 60, ?, ?)`,
  [oldSid, A, oldTs - 60000, oldTs, oldTs, oldTs, oldTs - 60000, oldTs]
);
const oldSum = await j('GET', `/api/pk/squat/summary?sessionId=${oldSid}`, null, A);
const oldEnd = await j('POST', '/api/pk/squat/end', { sessionId: oldSid, requestId: rid('oldend') }, A);
const oldWall = await j('GET', `/api/pk/squat/cheers/wall?sessionId=${oldSid}`, null, A);
check('超过 7 天的场次 summary/end/wall 均 404', oldSum.status === 404 && oldEnd.status === 404 && oldWall.status === 404
  && oldEnd.data.error.code === 'session_not_found' && oldWall.data.error.code === 'session_not_found',
  { sum: oldSum.status, end: oldEnd.status, wall: oldWall.status });
const oldReplay = await j('POST', '/api/pk/squat/start', { requestId: 'old_start_req', visibility: 'PUBLIC' }, A);
check('重放超过 7 天的开蹲编号不泄露旧场次元数据（410）', oldReplay.status === 410
  && oldReplay.data.error.code === 'session_expired' && !oldReplay.data.sessionId, oldReplay.data);

// 退榜遇到早已过期却未收尾的旧场次：按原到期时间结算，不变成「刚结束」
const G = 'u_sq_g';
await j('POST', '/api/pk/join', {}, G);
const staleOld = Date.now() - 9 * 24 * 3600 * 1000;
const staleExp = staleOld + 3600 * 1000;
await db.run(
  `INSERT INTO pk_squat_sessions (id, openid, started_at, expires_at, visibility, lease_until, revision, start_request_id, created_at, updated_at)
   VALUES ('sq_stale_old', ?, ?, ?, 'PUBLIC', ?, 1, 'stale_req', ?, ?)`,
  [G, staleOld, staleExp, staleOld + 60000, staleOld, staleOld]
);
await j('POST', '/api/pk/leave', {}, G);
const staleRow = await db.one("SELECT * FROM pk_squat_sessions WHERE id = 'sq_stale_old'");
check('退榜把过期未收尾场次按原到期时间记为 EXPIRED', staleRow && Number(staleRow.ended_at) === staleExp
  && staleRow.end_reason === 'EXPIRED' && Number(staleRow.lease_until) === 0, staleRow);
await db.run(
  `INSERT INTO pk_cheers (id, sender_openid, receiver_openid, receiver_seq, session_id, code, request_id, created_at)
   VALUES ('c_old_gc', ?, ?, 500, ?, 'FLOW', 'old_gc_req', ?)`,
  [B, A, oldSid, oldTs]
);
await db.run(
  "INSERT INTO pk_cheer_limits (sender_openid, target_openid, day, count, last_sent_at) VALUES ('u_gc_old', 'u_gc_old2', '2000-01-01', 5, ?)",
  [oldTs]
);
await squatCleanup(db, Date.now());
const oldSessionLeft = await db.one('SELECT id FROM pk_squat_sessions WHERE id = ?', [oldSid]);
const oldCheerLeft = await db.one("SELECT id FROM pk_cheers WHERE id = 'c_old_gc'");
const oldLimitLeft = await db.one("SELECT sender_openid FROM pk_cheer_limits WHERE sender_openid = 'u_gc_old'");
const staleLeft = await db.one("SELECT id FROM pk_squat_sessions WHERE id = 'sq_stale_old'");
check('物理清理删除过期场次与配对额度行，但保留历史签', !oldSessionLeft && !!oldCheerLeft && !oldLimitLeft && !staleLeft,
  { oldSessionLeft, oldCheerLeft, oldLimitLeft, staleLeft });

// 注销后旧客户端的同步批次不能再写回云端
const SYNC_U = 'u_sq_h';
await j('POST', '/api/profile', { nick: '同步测试' }, SYNC_U);
const hPush1 = await j('POST', '/api/sync/push', { records: [{
  clientId: 'h-rec-1', ts: Date.now() - 1000, durationMin: 5, bristol: 4, mood: 'good', color: 'brown', updatedAt: Date.now() - 500, deleted: false,
}] }, SYNC_U);
const hCount1 = await db.countRecords(SYNC_U);
await j('DELETE', '/api/account', null, SYNC_U);
const hPush2 = await j('POST', '/api/sync/push', { records: [{
  clientId: 'h-rec-2', ts: Date.now() + 1000, durationMin: 6, bristol: 4, mood: 'good', color: 'brown', updatedAt: Date.now() + 500, deleted: false,
}] }, SYNC_U);
const hCount2 = await db.countRecords(SYNC_U);
check('注销后旧客户端同步推送被拒绝（403 account_deleted）且不写回', hPush1.status === 200 && hCount1 === 1
  && hPush2.status === 403 && hPush2.data.error.code === 'account_deleted' && hCount2 === 0,
  { push1: hPush1.status, count1: hCount1, push2: hPush2.status, err: hPush2.data && hPush2.data.error, count2: hCount2 });
const hPushEmpty = await j('POST', '/api/sync/push', { records: [], clientId: 'dev-h' }, SYNC_U);
const hDev = await db.one('SELECT * FROM devices WHERE openid = ?', [SYNC_U]);
check('注销后空批次带设备号同样被拒且不写设备表', hPushEmpty.status === 403
  && hPushEmpty.data.error.code === 'account_deleted' && !hDev, { status: hPushEmpty.status, hDev });

// 账号世代端到端：注销重建后旧 Bearer 令牌不再可写；无世代旧令牌要求重新登录
async function bearer(method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}
const recBody = (id) => ({ records: [{
  clientId: id, ts: Date.now(), durationMin: 5, bristol: 4, mood: 'good', color: 'brown', updatedAt: Date.now(), deleted: false,
}] });
const TOK_U = 'u_sq_tok';
const login1 = await j('POST', '/api/login', { code: 'debug:' + TOK_U }, TOK_U);
const token1 = login1.data.token;
const tokPush1 = await bearer('POST', '/api/sync/push', token1, recBody('tok-1'));
await bearer('DELETE', '/api/account', token1);
const login2 = await j('POST', '/api/login', { code: 'debug:' + TOK_U }, TOK_U);
const token2 = login2.data.token;
const tokPushOld = await bearer('POST', '/api/sync/push', token1, recBody('tok-old'));
const tokPushNew = await bearer('POST', '/api/sync/push', token2, recBody('tok-new'));
const tokCount = await db.countRecords(TOK_U);
check('注销重建后的旧 Bearer 令牌写入被 401 session_stale 拒绝，新令牌正常',
  tokPush1.status === 200 && token1 !== token2 && tokPushOld.status === 401
  && tokPushOld.data.error.code === 'session_stale' && tokPushNew.status === 200 && tokCount === 1,
  { p1: tokPush1.status, same: token1 === token2, old: tokPushOld.status, oldCode: tokPushOld.data && tokPushOld.data.error && tokPushOld.data.error.code, fresh: tokPushNew.status, count: tokCount });

const crypto = await import('node:crypto');
const legacyPayload = Buffer.from(JSON.stringify({ openid: TOK_U, exp: Math.floor(Date.now() / 1000) + 3600 }))
  .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const legacySig = crypto.createHmac('sha256', process.env.TOKEN_SECRET).update(legacyPayload).digest('base64')
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokPushLegacy = await bearer('POST', '/api/sync/push', legacyPayload + '.' + legacySig, recBody('tok-legacy'));
check('无账号世代的旧版令牌写入返回 401 reauth_required',
  tokPushLegacy.status === 401 && tokPushLegacy.data.error.code === 'reauth_required', tokPushLegacy.data);

// 普通设置更新不得破坏账号世代：保存提醒开关后原令牌仍可同步
const TOK2 = 'u_sq_tok2';
const lgTok2 = await j('POST', '/api/login', { code: 'debug:' + TOK2 }, TOK2);
const tok2 = lgTok2.data.token;
const settingsRes = await bearer('POST', '/api/push/settings', tok2, { friendNotify: true });
const pushAfterSettings = await bearer('POST', '/api/sync/push', tok2, recBody('tok2-1'));
check('保存提醒设置不清掉账号世代，原令牌仍可同步', settingsRes.status === 200 && pushAfterSettings.status === 200,
  { settings: settingsRes.status, push: pushAfterSettings.status, err: pushAfterSettings.data && pushAfterSettings.data.error });

// 并发首次登录：两个请求共享同一账号世代，两枚令牌都可写入
const TOK3 = 'u_sq_tok3';
const [lgA, lgB] = await Promise.all([
  j('POST', '/api/login', { code: 'debug:' + TOK3 }, TOK3),
  j('POST', '/api/login', { code: 'debug:' + TOK3 }, TOK3),
]);
const pushA = await bearer('POST', '/api/sync/push', lgA.data.token, recBody('tok3-a'));
const pushB = await bearer('POST', '/api/sync/push', lgB.data.token, recBody('tok3-b'));
const tok3Rows = await db.all('SELECT * FROM user_auth WHERE openid = ?', [TOK3]);
check('并发首次登录共享同一账号世代，两令牌均可写入', Boolean(lgA.data.token) && Boolean(lgB.data.token)
  && pushA.status === 200 && pushB.status === 200 && tok3Rows.length === 1,
  { a: pushA.status, b: pushB.status, authRows: tok3Rows.length });
await db.purgeUser(TOK2);
await db.purgeUser(TOK3);
const authGone = await db.one('SELECT gen FROM user_auth WHERE openid = ?', [TOK3]);
check('注销后账号世代行一并清除', !authGone, authGone);

// 全局世代校验：旧令牌不能操作重建后的账号；重复注销幂等
const TOK4 = 'u_sq_tok4';
const lg4a = await j('POST', '/api/login', { code: 'debug:' + TOK4 }, TOK4);
const t4old = lg4a.data.token;
const del4a = await bearer('DELETE', '/api/account', t4old);
const del4again = await bearer('DELETE', '/api/account', t4old);
const lg4b = await j('POST', '/api/login', { code: 'debug:' + TOK4 }, TOK4);
const t4new = lg4b.data.token;
const del4old = await bearer('DELETE', '/api/account', t4old);
const prof4old = await bearer('POST', '/api/profile', t4old, { nick: '旧会话改名' });
const push4new = await bearer('POST', '/api/sync/push', t4new, recBody('tok4-new'));
const prof4 = await db.one('SELECT nick FROM users WHERE openid = ?', [TOK4]);
check('重复注销幂等，但旧令牌不能注销或修改重建后的新账号',
  del4a.status === 200 && del4again.status === 200 && del4old.status === 401
  && del4old.data.error.code === 'session_stale' && prof4old.status === 401 && push4new.status === 200
  && prof4 && prof4.nick !== '旧会话改名',
  { d1: del4a.status, d2: del4again.status, oldDel: del4old.status, oldProf: prof4old.status, newPush: push4new.status, nick: prof4 && prof4.nick });
await db.purgeUser(TOK4);

// 发送前获取 access_token 失败：释放当天提醒占位；投递结果未知则保留占位
const { notifyMembersOnRecord } = await import('../src/pk.js');
const { todayKey } = await import('../src/stats.js');
const N1 = 'u_sq_n1';
const N2 = 'u_sq_n2';
await db.loginAccount(N1, { nick: '发起者', settings: { friendNotify: true } });
await db.loginAccount(N2, { nick: '接收者', settings: { friendNotify: true } });
await db.pkJoin(N1);
await db.pkJoin(N2);
await db.addQuota(N2, 'tpl-test-friend', 1);
const genN1 = await db.getAccountGen(N1);
const tokFailPusher = {
  TPL: { friend: 'tpl-test-friend' },
  friendData: () => ({}),
  sendSubscribe: async () => {
    const e = new Error('获取 access_token 失败');
    e.stage = 'token';
    throw e;
  },
};
await notifyMembersOnRecord(db, tokFailPusher, N1, genN1);
const dayN = todayKey();
const claimedAfterTokenFail = await db.pushedToday(N2, 'pk', dayN);
check('获取 access_token 失败时释放当天提醒占位', claimedAfterTokenFail === false, claimedAfterTokenFail);
// 结果未知（发送阶段抛错）保留占位
await db.run('DELETE FROM push_logs WHERE openid = ? AND type = ? AND day = ?', [N1, 'pk_trigger', dayN]);
const unknownPusher = {
  TPL: { friend: 'tpl-test-friend' },
  friendData: () => ({}),
  sendSubscribe: async () => {
    throw new Error('socket hang up');
  },
};
await notifyMembersOnRecord(db, unknownPusher, N1, genN1);
const claimedAfterUnknown = await db.pushedToday(N2, 'pk', dayN);
check('发送阶段结果未知时保留占位避免同日重复打扰', claimedAfterUnknown === true, claimedAfterUnknown);
await db.purgeUser(N1);
await db.purgeUser(N2);

const markBefore = await db.markPushedAccount(TOK_U, 'test-log', '2026-01-01', null);
await db.purgeUser(TOK_U);
const markAfter = await db.markPushedAccount(TOK_U, 'test-log', '2026-01-02', null);
check('推送日志占位在注销后返回 no_user（不写回日志）', markBefore === 'ok' && markAfter === 'no_user', { markBefore, markAfter });

// 9. 注销清理新增数据
await j('POST', '/api/pk/squat/cheers/send', { requestId: rid('cheer'), targetMemberId: aRow.memberId, code: 'FLOW' }, C).catch(() => {});
await j('DELETE', '/api/account', null, A);
const aRows = {
  sessions: await db.all('SELECT * FROM pk_squat_sessions WHERE openid = ?', [A]),
  cheers: await db.all('SELECT * FROM pk_cheers WHERE sender_openid = ? OR receiver_openid = ?', [A, A]),
  counters: await db.all('SELECT * FROM pk_cheer_counters WHERE openid = ?', [A]),
  cursors: await db.all('SELECT * FROM pk_cheer_cursors WHERE openid = ?', [A]),
  limits: await db.all('SELECT * FROM pk_cheer_limits WHERE sender_openid = ? OR target_openid = ?', [A, A]),
};
check('注销后场次/祈愿/游标/额度全部清理',
  Object.values(aRows).every((arr) => arr.length === 0), aRows);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
server.close();
process.exit(fail ? 1 : 0);
