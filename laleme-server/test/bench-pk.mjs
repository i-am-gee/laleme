// PK 榜性能基准（SQLite 内存，合成数据，无真实用户数据）：node test/bench-pk.mjs 100
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
const N = Number(process.argv[2] || 100);
const { openDb } = await import('../src/db.js');
const pk = await import('../src/pk.js');
const squat = await import('../src/squat.js');
const { summarize, rankList } = await import('../src/stats.js');
const db = await openDb();
const DAY = 24 * 3600 * 1000, TZ = 8 * 3600 * 1000;
const nowMs = Date.now();
const day0 = Math.floor((nowMs + TZ) / DAY) * DAY - TZ + 3600 * 1000;
await db.tx(async (q) => {
  for (let u = 0; u < N; u++) {
    const id = 'b' + String(u).padStart(3, '0');
    const nick = ['小明同学', '爱喝奶茶的猫', '今天也要加油', '小林Lin', '阿吉吉吉'][u % 5] + u;
    const avatar = `/api/avatar/${(u + 'a'.repeat(32)).slice(0, 32)}.jpg?v=${1798379000000 + u}`;
    await q.run('INSERT INTO users (openid,nick,avatar,settings,created_at,updated_at) VALUES (?,?,?,?,?,?)', [id, nick, avatar, '{}', nowMs, nowMs]);
    await q.run('INSERT INTO pk_members (openid,joined_at,active) VALUES (?,?,1)', [id, nowMs - u * 1000]);
    for (let d = 0; d < 90; d++) {
      const cnt = (u + d) % 3 === 0 ? 2 : 1;
      for (let k = 0; k < cnt; k++) {
        const ts = day0 - d * DAY + k * 5 * 3600 * 1000 + (u % 17) * 60000;
        if (ts > nowMs) continue;
        const dur = 3 + ((u + d + k) % 9);
        await q.run('INSERT INTO records (id,openid,client_id,ts,duration_min,bristol,mood,color,amount,smell,aux,seq,deleted,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          ['r' + u + '_' + d + '_' + k, id, 'c' + u + '_' + d + '_' + k, ts, dur, 4, 'good', 'brown', null, null, null, d * 2 + k + 1, 0, nowMs]);
      }
    }
    await q.run('INSERT INTO records (id,openid,client_id,ts,duration_min,bristol,mood,color,amount,smell,aux,seq,deleted,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ['del' + u, id, 'cdel' + u, day0, 5, 4, 'good', 'brown', null, null, null, 999, 1, nowMs]);
    await q.run('INSERT INTO records (id,openid,client_id,ts,duration_min,bristol,mood,color,amount,smell,aux,seq,deleted,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ['old' + u, id, 'cold' + u, day0 - 120 * DAY, 5, 4, 'good', 'brown', null, null, null, 1000, 0, nowMs]);
  }
});
let counts = { all: 0, one: 0, run: 0 };
for (const m of ['all', 'one', 'run']) {
  const orig = db[m];
  db[m] = async function (...args) { counts[m] += 1; return orig.apply(db, args); };
}
const reset = () => { counts = { all: 0, one: 0, run: 0 }; };
const total = () => counts.all + counts.one + counts.run;
async function timeIt(fn, iters) {
  const times = [];
  for (let i = 0; i < iters; i++) {
    const t0 = process.hrtime.bigint(); await fn();
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  return { p50: +times[Math.floor(iters * 0.5)].toFixed(2), p95: +times[Math.floor(iters * 0.95)].toFixed(2) };
}
// 17e5604 基线复刻：旧 board 用明细 recordsSince + JS summarize（拉回 90 天全部明细），
// 旧 state 原样读取一起蹲场次。用于对比「优化前 → 优化后」的真实差距；
// 下方 oldBoard/oldState 则是当前兼容路由（已被新实现加速），仅作回归口径。
const WINDOW_DAYS = 90;
async function legacyProfiles(ids, now) {
  const users = await db.usersByIds(ids);
  const byId = new Map(users.map((u) => [u.openid, u]));
  const rows = await db.recordsSince(ids, now - WINDOW_DAYS * DAY);
  const grouped = new Map(ids.map((id) => [id, []]));
  rows.forEach((r) => { if (grouped.has(r.openid)) grouped.get(r.openid).push(r); });
  return ids.map((id) => {
    const s = summarize(grouped.get(id) || [], now);
    const u = byId.get(id);
    return {
      id,
      nick: (u && u.nick) || ('拉友' + id.slice(-4)),
      avatar: (u && u.avatar) || '',
      todayDone: s.todayDone,
      streak: s.streak,
      tierName: s.tier.name,
      tierLevel: s.tier.level,
      weekDays: s.weekDays,
      avgMin: s.avgMin,
      lastActiveAt: Number((u && u.updated_at) || 0),
    };
  });
}
async function legacyBoard(openid, now) {
  const joined = await db.pkIsMember(openid);
  const count = await db.pkCount();
  const self = (await legacyProfiles([openid], now))[0];
  const me = {
    memberId: squat.memberId(self.id), nick: self.nick, tierName: self.tierName, tierLevel: self.tierLevel,
    streak: self.streak, todayDone: self.todayDone,
  };
  if (!joined) return { joined: false, count, limit: 100, list: [], myRank: 0, me };
  const rows = await db.pkMembers(100);
  const ids = rows.map((r) => r.openid);
  if (!ids.includes(openid)) ids.push(openid);
  const list = rankList(await legacyProfiles(ids, now)).map((u) => ({
    id: u.id, memberId: squat.memberId(u.id), nick: u.nick, avatar: u.avatar, rank: u.rank,
    weekDays: u.weekDays, streak: u.streak, tierName: u.tierName, tierLevel: u.tierLevel,
    todayDone: u.todayDone, avgMin: u.avgMin, isMe: u.id === openid,
  }));
  return { joined: true, count, limit: 100, list, myRank: list.find((u) => u.isMe)?.rank || 0, me };
}
// 预热一次旧 state：其内部每小时一次的清理任务只在首次触发，避免把一次性维护查询算进稳态预算
await squat.state(db, 'b000');
reset(); const baseBoard = await legacyBoard('b000', nowMs); const baseSqlBoard = total(); reset();
const baseState = await squat.state(db, 'b000'); const baseSqlState = total(); reset();
const newView = await pk.view(db, 'b000'); const sqlView = total(); reset();
const newStatus = await pk.cheersState(db, 'b000'); const sqlStatus = total(); reset();
reset(); const oldBoard = await pk.board(db, 'b000'); const sqlBoard = total(); reset();
const oldState = await squat.state(db, 'b000'); const sqlState = total(); reset();
const baseBytesBoard = Buffer.byteLength(JSON.stringify(baseBoard));
const baseBytesState = Buffer.byteLength(JSON.stringify(baseState));
const baseTotal = baseBytesBoard + baseBytesState;
const oldBytes = Buffer.byteLength(JSON.stringify(oldBoard)) + Buffer.byteLength(JSON.stringify(oldState));
const newBytes = Buffer.byteLength(JSON.stringify(newView));
const statusBytes = Buffer.byteLength(JSON.stringify(newStatus));
const common = ['memberId','nick','rank','weekDays','tierName','tierLevel','todayDone','isMe'];
const parityOf = (board) => board.list.every((o, i) => { const n = newView.board.list[i]; return n && common.every((k) => o[k] === n[k]); });
const same = parityOf(oldBoard);
const baselineParity = parityOf(baseBoard);
console.log(JSON.stringify({
  users: N,
  // 17e5604 真实基线：旧明细统计 board + 旧 state
  baseline: {
    sql: { board: baseSqlBoard, state: baseSqlState, total: baseSqlBoard + baseSqlState },
    bytes: { board: baseBytesBoard, state: baseBytesState, total: baseTotal },
    reductionPct: +((1 - newBytes / baseTotal) * 100).toFixed(1),
    parity: baselineParity,
    timing: await timeIt(async () => {
      const b = await legacyBoard('b000', Date.now());
      const st = await squat.state(db, 'b000');
      return b && st;
    }, 40),
  },
  sql: { oldBoard: sqlBoard, oldState: sqlState, view: sqlView, status: sqlStatus },
  bytes: { oldBoard: Buffer.byteLength(JSON.stringify(oldBoard)), oldState: Buffer.byteLength(JSON.stringify(oldState)), oldTotal: oldBytes, view: newBytes, status: statusBytes, reductionPct: +((1 - newBytes / oldBytes) * 100).toFixed(1) },
  parity: same, rows: { old: oldBoard.list.length, view: newView.board.list.length },
  timing: {
    oldBoardState: await timeIt(async () => { await pk.board(db, 'b000'); await squat.state(db, 'b000'); }, 40),
    view: await timeIt(async () => { await pk.view(db, 'b000'); }, 40),
    status: await timeIt(async () => { await pk.cheersState(db, 'b000'); }, 40),
    oldStateOnly: await timeIt(async () => { await squat.state(db, 'b000'); }, 40),
  },
}, null, 1));
await db.close();
