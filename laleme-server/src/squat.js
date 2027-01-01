// 一起蹲（在线拉屎）+ 祈愿加油：业务逻辑与对外投影。
// 原则：公开接口只投影「成员 + 状态 + 计时 + 祝福」，不暴露健康明细、位置、隐身标记或场次 ID。

import { randomUUID, createHash } from 'node:crypto';
import { dayKey, startOfToday } from './stats.js';
import { profilesOf } from './friends.js';

const MAX_MEMBERS = 100;
const MAX_SESSION_MS = 60 * 60 * 1000;
const LEASE_MS = 60 * 1000;
const RECENT_MS = 30 * 60 * 1000;
const CHEER_COOLDOWN_MS = 60 * 1000;
const MAX_CHEERS_PER_DAY = 3;
const SESSION_RETAIN_MS = 7 * 24 * 3600 * 1000;
const CHEER_RETAIN_MS = 7 * 24 * 3600 * 1000;

export const CHEER_CODES = ['FLOW', 'SMOOTH', 'BREEZE', 'WATER', 'REST', 'RELIEF'];
export const CHEER_LABELS = {
  FLOW: '羊眉吐气',
  SMOOTH: '三羊开泰',
  BREEZE: '羊羊得意',
  WATER: '多晒羊光',
  REST: '喜气羊羊',
  RELIEF: '羊年吉祥如意',
};

// 公开成员标识：稳定哈希，不暴露 openid；未落库，避免老库迁移风险
export function memberId(openid) {
  return 'm_' + createHash('sha256').update('laleme-squat:' + String(openid)).digest('hex').slice(0, 16);
}

function httpError(status, code, message, extra) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (extra) err.extra = extra;
  return err;
}

function isUniqueError(err) {
  if (!err) return false;
  if (err.code === 'ER_DUP_ENTRY') return true;
  return /UNIQUE constraint failed|Duplicate entry/i.test(String(err.message || ''));
}

function validRequestId(v) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (!s || s.length > 64) {
    return '';
  }
  return s;
}

function parseSafeInt(v, def) {
  if (v === undefined || v === null || v === '') {
    return def;
  }
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw httpError(400, 'invalid_cursor', '游标参数不合法');
  }
  return n;
}

let lastCleanup = 0;

// 物理清理：场次按结束/到期后 7 天、过期配对额度行；由定时器与请求路径共同触发。
// 好运签历史不设过期（换机、退榜重入仍可查看），仅在注销账号时随账号一起清除。
export async function cleanup(db, now = Date.now()) {
  await db.run('DELETE FROM pk_squat_sessions WHERE COALESCE(ended_at, expires_at) < ?', [now - SESSION_RETAIN_MS]);
  // 只清理已经不可能影响今日限额或 60 秒冷却的配对额度行（退榜后当日再入榜也不会重置额度）
  await db.run('DELETE FROM pk_cheer_limits WHERE day <> ? AND last_sent_at < ?', [dayKey(now), now - CHEER_COOLDOWN_MS]);
  lastCleanup = now;
}

async function maybeCleanup(db, now) {
  if (now - lastCleanup < 3600 * 1000) {
    return;
  }
  try {
    await cleanup(db, now);
  } catch (err) {
    // 清理失败不影响主流程；留无身份信息的运行记录，下次调用重试
    console.warn('[squat:cleanup] retry later', err && err.code ? err.code : 'error');
  }
}

// 场次保留期：结束场次超过 7 天视为不可再读（与物理清理口径一致）
function sessionRetained(row, now) {
  if (!row) {
    return false;
  }
  const ended = row.ended_at !== null && row.ended_at !== undefined;
  const ref = ended ? Number(row.ended_at) : Number(row.expires_at);
  return ref >= now - SESSION_RETAIN_MS;
}

async function rowForUpdate(q, driver, sql, params) {
  return q.one(driver === 'mysql' ? `${sql} FOR UPDATE` : sql, params);
}

/* ------------------------------ 查询辅助 ------------------------------ */

// 未读数：全部历史中 receiver_seq 大于已读游标的好运签（不设过期窗口）
async function unreadCountQ(q, openid, now = Date.now()) {
  const cur = await q.one('SELECT acked_seq FROM pk_cheer_cursors WHERE openid = ?', [openid]);
  const acked = Number(cur?.acked_seq || 0);
  const row = await q.one(
    'SELECT COUNT(*) AS n FROM pk_cheers WHERE receiver_openid = ? AND receiver_seq > ?',
    [openid, acked]
  );
  return Number(row?.n || 0);
}

// 历史累计收到的好运签总数（不受已读游标影响）：用于榜单行尾「签」的数量角标；
// 换设备 / 退出 PK 后重新加入均保持不变（历史不删除，仅注销清理）。
async function receivedCountQ(q, openid, now = Date.now()) {
  const row = await q.one(
    'SELECT COUNT(*) AS n FROM pk_cheers WHERE receiver_openid = ?',
    [openid]
  );
  return Number(row?.n || 0);
}

async function cheerQuotaMap(db, senderOpenid, now) {
  const rows = await db.all(
    'SELECT target_openid, day, count, last_sent_at FROM pk_cheer_limits WHERE sender_openid = ?',
    [senderOpenid]
  );
  const today = dayKey(now);
  const map = new Map();
  rows.forEach((r) => {
    const used = r.day === today ? Number(r.count || 0) : 0;
    const last = Number(r.last_sent_at || 0);
    map.set(r.target_openid, {
      remaining: Math.max(0, MAX_CHEERS_PER_DAY - used),
      nextAt: last > 0 && now - last < CHEER_COOLDOWN_MS ? last + CHEER_COOLDOWN_MS : 0,
    });
  });
  return map;
}

async function senderProfiles(db, openids) {
  const unique = Array.from(new Set(openids));
  if (!unique.length) {
    return new Map();
  }
  const list = await profilesOf(db, unique);
  const map = new Map();
  list.forEach((p) => {
    map.set(p.id, { nick: p.nick, tierLevel: p.tierLevel });
  });
  return map;
}

function mapWall(rows, profMap) {
  return rows.map((r) => {
    const p = profMap.get(r.sender_openid) || {};
    return {
      id: r.id,
      nick: p.nick || '拉友',
      tierLevel: typeof p.tierLevel === 'number' ? p.tierLevel : -1,
      code: r.code,
      createdAt: Number(r.created_at),
    };
  });
}

async function wallOf(db, sessionId, receiverOpenid, now = Date.now()) {
  const since = now - CHEER_RETAIN_MS;
  const totalRow = await db.one(
    'SELECT COUNT(*) AS n FROM pk_cheers WHERE session_id = ? AND receiver_openid = ? AND created_at >= ?',
    [sessionId, receiverOpenid, since]
  );
  const rows = await db.all(
    `SELECT id, sender_openid, code, created_at FROM pk_cheers
     WHERE session_id = ? AND receiver_openid = ? AND created_at >= ?
     ORDER BY receiver_seq DESC LIMIT 20`,
    [sessionId, receiverOpenid, since]
  );
  const profMap = await senderProfiles(db, rows.map((r) => r.sender_openid));
  return { total: Number(totalRow?.n || 0), items: mapWall(rows, profMap) };
}

async function summaryOf(db, session, now) {
  const wall = await wallOf(db, session.id, session.openid, now);
  const rawSec = session.duration_sec !== null && session.duration_sec !== undefined
    ? Number(session.duration_sec)
    : Math.max(0, Math.floor((Number(session.ended_at || session.expires_at) - Number(session.started_at)) / 1000));
  const durationSec = Math.max(0, Math.min(3600, rawSec));
  const durationMin = Math.max(1, Math.min(60, Math.round(durationSec / 60)));
  return {
    sessionId: session.id,
    state: 'ENDED',
    endReason: session.end_reason === 'EXPIRED' ? 'EXPIRED' : (session.end_reason === 'LEFT' ? 'LEFT' : 'MANUAL'),
    endedAt: Number(session.ended_at || session.expires_at),
    durationSec,
    durationMin,
    cheerCount: wall.total,
    wall: wall.items,
    serverTime: now,
  };
}

async function endExpiredRow(q, row, now) {
  const started = Number(row.started_at);
  const expires = Number(row.expires_at);
  const durationSec = Math.max(0, Math.min(3600, Math.floor((expires - started) / 1000)));
  await q.run(
    "UPDATE pk_squat_sessions SET ended_at = ?, end_reason = 'EXPIRED', duration_sec = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND ended_at IS NULL",
    [expires, durationSec, now, row.id]
  );
  return Object.assign({}, row, { ended_at: expires, end_reason: 'EXPIRED', duration_sec: durationSec, revision: Number(row.revision) + 1 });
}

/* ------------------------------ 状态投影 ------------------------------ */

export async function state(db, openid, now = Date.now()) {
  const joined = await db.pkIsMember(openid);
  if (!joined) {
    return { joined: false, memberCount: 0, activeCount: 0, members: [], me: null, serverTime: now };
  }
  await maybeCleanup(db, now);
  // 以实际有效成员行为准（不受榜单前 100 快照限制），前 100 与榜单快照顺序一致
  const rows = await db.pkActiveMembers();
  const ids = rows.map((r) => r.openid);
  if (!ids.includes(openid)) {
    ids.push(openid);
  }
  // 超出榜单快照的有效成员由 state 补齐昵称与段位，无需修改老榜接口
  const extraIds = ids.slice(MAX_MEMBERS);
  const extraProfiles = extraIds.length ? await senderProfiles(db, extraIds) : new Map();
  const extraToday = new Set();
  if (extraIds.length) {
    const todayRecs = await db.recordsSince(extraIds, startOfToday(now));
    todayRecs.forEach((r) => extraToday.add(r.openid));
  }
  const marks = ids.map(() => '?').join(',');
  const sessions = await db.all(
    `SELECT * FROM pk_squat_sessions
     WHERE openid IN (${marks}) AND (ended_at IS NULL OR ended_at >= ?)
     ORDER BY started_at ASC, id ASC`,
    [...ids, now - RECENT_MS]
  );
  const activeByOwner = new Map();
  const recentByOwner = new Map();
  sessions.forEach((s) => {
    const ended = s.ended_at !== null && s.ended_at !== undefined;
    if (!ended && Number(s.expires_at) > now) {
      activeByOwner.set(s.openid, s);
    } else if (ended && Number(s.ended_at) >= now - RECENT_MS) {
      // 刚结束余波：仅有效租约内主动公开收工才展示；隐身/超时/退榜/失租不展示
      if (s.visibility === 'PUBLIC' && s.end_reason === 'MANUAL' && Number(s.ended_at) < Number(s.lease_until || 0)) {
        recentByOwner.set(s.openid, s);
      }
    }
  });

  const quotas = await cheerQuotaMap(db, openid, now);
  const cheerToday = await db.one(
    `SELECT COUNT(*) AS n FROM pk_cheers WHERE receiver_openid IN (${marks}) AND created_at >= ?`,
    [...ids, startOfToday(now)]
  );
  // 每位成员历史累计收到的好运签总数：榜单行尾「签」的数量角标（明细仍只有本人可读）
  const receivedRows = await db.all(
    `SELECT receiver_openid, COUNT(*) AS n FROM pk_cheers
     WHERE receiver_openid IN (${marks})
     GROUP BY receiver_openid`,
    [...ids]
  );
  const receivedMap = new Map();
  receivedRows.forEach((r) => {
    receivedMap.set(String(r.receiver_openid), Number(r.n || 0));
  });
  const members = ids.map((id) => {
    const q = quotas.get(id) || { remaining: MAX_CHEERS_PER_DAY, nextAt: 0 };
    const base = {
      memberId: memberId(id),
      state: 'IDLE',
      cheersRemaining: q.remaining,
      nextCheerAt: q.nextAt,
      receivedCount: receivedMap.get(id) || 0,
    };
    const extra = extraProfiles.get(id);
    if (extra) {
      base.nick = extra.nick;
      base.tierLevel = typeof extra.tierLevel === 'number' ? extra.tierLevel : -1;
      base.todayDone = extraToday.has(id);
    }
    const act = activeByOwner.get(id);
    if (act && act.visibility === 'PUBLIC' && Number(act.lease_until) > now) {
      const validUntil = Math.min(Number(act.lease_until), Number(act.expires_at));
      return Object.assign(base, {
        state: 'ACTIVE',
        elapsedSec: Math.max(0, Math.min(3600, Math.floor((now - Number(act.started_at)) / 1000))),
        remainingSec: Math.max(0, Math.ceil((Number(act.expires_at) - now) / 1000)),
        publicValidForSec: Math.max(0, Math.ceil((validUntil - now) / 1000)),
      });
    }
    // 公开余波与私有场次独立投影：隐身/失租的当前场次不遮蔽上一场仍有效的公开余波
    const rec = recentByOwner.get(id);
    if (rec) {
      return Object.assign(base, {
        state: 'RECENT',
        endedAgoSec: Math.max(0, Math.floor((now - Number(rec.ended_at)) / 1000)),
      });
    }
    return base;
  });

  // 本人私有视图
  const own = await db.one(
    'SELECT * FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
    [openid]
  );
  let ownRow = own;
  if (ownRow && Number(ownRow.expires_at) <= now) {
    // 超时惰性收尾；不自动创建健康记录
    const expires = Number(ownRow.expires_at);
    const durationSec = Math.max(0, Math.min(3600, Math.floor((expires - Number(ownRow.started_at)) / 1000)));
    await db.run(
      "UPDATE pk_squat_sessions SET ended_at = ?, end_reason = 'EXPIRED', duration_sec = ?, revision = revision + 1, updated_at = ? WHERE id = ? AND ended_at IS NULL",
      [expires, durationSec, now, ownRow.id]
    );
    ownRow = null;
  }
  const unread = await unreadCountQ(db, openid, now);
  const received = await receivedCountQ(db, openid, now);
  let latestEndedSessionId = null;
  if (!ownRow) {
    const lastEnded = await db.one(
      "SELECT id FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NOT NULL AND end_reason IN ('MANUAL','EXPIRED') AND ended_at >= ? ORDER BY ended_at DESC LIMIT 1",
      [openid, now - 24 * 3600 * 1000]
    );
    latestEndedSessionId = lastEnded ? lastEnded.id : null;
  }
  let me;
  if (ownRow) {
    const cnt = await db.one(
      'SELECT COUNT(*) AS n FROM pk_cheers WHERE session_id = ? AND receiver_openid = ? AND created_at >= ?',
      [ownRow.id, openid, now - CHEER_RETAIN_MS]
    );
    me = {
      memberId: memberId(openid),
      state: ownRow.visibility === 'HIDDEN' ? 'HIDDEN' : 'ACTIVE',
      sessionId: ownRow.id,
      startedAt: Number(ownRow.started_at),
      expiresAt: Number(ownRow.expires_at),
      leaseUntil: Number(ownRow.lease_until || 0),
      visibility: ownRow.visibility,
      revision: Number(ownRow.revision),
      cheerCount: Number(cnt?.n || 0),
      unreadCount: unread,
      receivedCount: received,
    };
  } else {
    me = {
      memberId: memberId(openid),
      state: 'IDLE',
      unreadCount: unread,
      receivedCount: received,
      latestEndedSessionId,
    };
  }
  return {
    joined: true,
    boardSquatVersion: 1,
    memberCount: ids.length,
    activeCount: members.filter((m) => m.state === 'ACTIVE').length,
    todayCheers: Number(cheerToday?.n || 0),
    me,
    members,
    serverTime: now,
  };
}

// 轻量好运签状态（PK 榜首屏与轮询专用）：只返回角标、剩余额度、冷却与本人未读，
// 不查一起蹲场次/公开余波/当日发送总数；冷却、日额度、7 天保留期、未读游标与 state() 共用规则。
export async function cheersStatus(db, openid, ids, now = Date.now()) {
  const boardIds = Array.from(new Set(ids || []));
  const countIds = boardIds.includes(openid) ? boardIds : boardIds.concat(openid);
  const marks = countIds.map(() => '?').join(',');
  const [quotas, receivedRows, unread] = await Promise.all([
    cheerQuotaMap(db, openid, now),
    db.all(
      `SELECT receiver_openid, COUNT(*) AS n FROM pk_cheers
       WHERE receiver_openid IN (${marks})
       GROUP BY receiver_openid`,
      [...countIds]
    ),
    unreadCountQ(db, openid, now),
  ]);
  const receivedMap = new Map();
  receivedRows.forEach((r) => receivedMap.set(String(r.receiver_openid), Number(r.n || 0)));
  const members = boardIds.map((id) => {
    const q = quotas.get(id) || { remaining: MAX_CHEERS_PER_DAY, nextAt: 0 };
    return {
      memberId: memberId(id),
      receivedCount: receivedMap.get(id) || 0,
      cheersRemaining: q.remaining,
      nextCheerAt: q.nextAt,
    };
  });
  return {
    members,
    me: {
      memberId: memberId(openid),
      receivedCount: receivedMap.get(openid) || 0,
      unreadCount: unread,
    },
  };
}

/* ------------------------------ 开蹲 / 隐身 / 心跳 / 结束 ------------------------------ */

function startResult(row, unread, now) {
  const ended = row.ended_at !== null && row.ended_at !== undefined;
  const expired = !ended && Number(row.expires_at) <= now;
  const st = ended || expired ? 'ENDED' : (row.visibility === 'HIDDEN' ? 'HIDDEN' : 'ACTIVE');
  return {
    sessionId: row.id,
    state: st,
    visibility: row.visibility,
    startedAt: Number(row.started_at),
    expiresAt: Number(row.expires_at),
    leaseUntil: Number(row.lease_until || 0),
    maxDurationSec: 3600,
    revision: Number(row.revision),
    serverTime: now,
    unreadCount: unread,
  };
}

export async function start(db, openid, body = {}, now = Date.now()) {
  const requestId = validRequestId(body.requestId);
  if (!requestId) {
    throw httpError(400, 'invalid_request', '缺少 requestId');
  }
  const visibility = body.visibility === undefined ? 'PUBLIC' : String(body.visibility);
  if (visibility !== 'PUBLIC' && visibility !== 'HIDDEN') {
    throw httpError(400, 'invalid_request', 'visibility 只能为 PUBLIC 或 HIDDEN');
  }
  if (!(await db.pkIsMember(openid))) {
    throw httpError(403, 'not_pk_member', '加入 PK 榜后才能一起蹲');
  }
  try {
    const out = await db.tx(async (q) => {
      const member = await rowForUpdate(q, db.driver, 'SELECT active FROM pk_members WHERE openid = ?', [openid]);
      if (!member || Number(member.active) !== 1) {
        throw httpError(403, 'not_pk_member', '加入 PK 榜后才能一起蹲');
      }
      const existingReq = await q.one(
        'SELECT * FROM pk_squat_sessions WHERE openid = ? AND start_request_id = ?',
        [openid, requestId]
      );
      if (existingReq) {
        if (!sessionRetained(existingReq, now)) {
          // 超过保留期的旧请求编号不能重放旧场次元数据
          throw httpError(410, 'session_expired', '开蹲请求已过期，请重新开蹲');
        }
        return startResult(existingReq, await unreadCountQ(q, openid, now), now);
      }
      const active = await rowForUpdate(
        q, db.driver,
        'SELECT * FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
        [openid]
      );
      if (active) {
        if (Number(active.expires_at) > now) {
          throw httpError(409, 'session_active', '你已经在开蹲了');
        }
        await endExpiredRow(q, active, now);
      }
      const id = 'sq_' + randomUUID();
      const expiresAt = now + MAX_SESSION_MS;
      const leaseUntil = visibility === 'PUBLIC' ? Math.min(now + LEASE_MS, expiresAt) : 0;
      await q.run(
        `INSERT INTO pk_squat_sessions
         (id, openid, started_at, expires_at, visibility, lease_until, revision, start_request_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [id, openid, now, expiresAt, visibility, leaseUntil, requestId, now, now]
      );
      const row = await q.one('SELECT * FROM pk_squat_sessions WHERE id = ?', [id]);
      return startResult(row, await unreadCountQ(q, openid, now), now);
    });
    return out;
  } catch (err) {
    if (err && (err.status || err.code === 'session_active')) {
      throw err;
    }
    const existingReq = await db.one(
      'SELECT * FROM pk_squat_sessions WHERE openid = ? AND start_request_id = ?',
      [openid, requestId]
    );
    if (existingReq) {
      if (!sessionRetained(existingReq, now)) {
        throw httpError(410, 'session_expired', '开蹲请求已过期，请重新开蹲');
      }
      return startResult(existingReq, await unreadCountQ(db, openid, now), now);
    }
    const active = await db.one(
      'SELECT * FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1',
      [openid]
    );
    if (active && Number(active.expires_at) > now) {
      throw httpError(409, 'session_active', '你已经在开蹲了');
    }
    throw err;
  }
}

export async function setVisibility(db, openid, body = {}, now = Date.now()) {
  const sessionId = String(body.sessionId || '').trim();
  const visibility = String(body.visibility || '');
  if (!sessionId || (visibility !== 'PUBLIC' && visibility !== 'HIDDEN')) {
    throw httpError(400, 'invalid_request', '参数不合法');
  }
  const expected = body.expectedRevision === undefined || body.expectedRevision === null
    ? null
    : Number(body.expectedRevision);
  return db.tx(async (q) => {
    const row = await rowForUpdate(q, db.driver, 'SELECT * FROM pk_squat_sessions WHERE id = ?', [sessionId]);
    if (!row) {
      throw httpError(404, 'session_not_found', '本次开蹲不存在');
    }
    if (row.openid !== openid) {
      throw httpError(403, 'session_forbidden', '无权操作这场开蹲');
    }
    if (row.ended_at !== null && row.ended_at !== undefined) {
      throw httpError(410, 'session_expired', '本次开蹲已结束');
    }
    if (Number(row.expires_at) <= now) {
      await endExpiredRow(q, row, now);
      throw httpError(410, 'session_expired', '本次开蹲已超时');
    }
    // 目标状态幂等：重复提交同一 visibility 直接返回当前状态，不因 expectedRevision 过期而失败
    if (row.visibility === visibility) {
      return {
        sessionId,
        state: visibility === 'HIDDEN' ? 'HIDDEN' : 'ACTIVE',
        visibility,
        leaseUntil: Number(row.lease_until || 0),
        revision: Number(row.revision),
        serverTime: now,
      };
    }
    if (expected !== null && (!Number.isFinite(expected) || expected !== Number(row.revision))) {
      throw httpError(409, 'session_conflict', '状态已变化，请刷新后重试');
    }
    const revision = Number(row.revision) + 1;
    const lease = visibility === 'PUBLIC'
      ? Math.min(now + LEASE_MS, Number(row.expires_at))
      : 0;
    await q.run(
      'UPDATE pk_squat_sessions SET visibility = ?, lease_until = ?, revision = ?, updated_at = ? WHERE id = ?',
      [visibility, lease, revision, now, sessionId]
    );
    return {
      sessionId,
      state: visibility === 'HIDDEN' ? 'HIDDEN' : 'ACTIVE',
      visibility,
      leaseUntil: lease,
      revision,
      serverTime: now,
    };
  });
}

export async function heartbeat(db, openid, body = {}, now = Date.now()) {
  const sessionId = String(body.sessionId || '').trim();
  if (!sessionId) {
    throw httpError(400, 'invalid_request', '缺少 sessionId');
  }
  return db.tx(async (q) => {
    const row = await rowForUpdate(q, db.driver, 'SELECT * FROM pk_squat_sessions WHERE id = ?', [sessionId]);
    if (!row) {
      throw httpError(404, 'session_not_found', '本次开蹲不存在');
    }
    if (row.openid !== openid) {
      throw httpError(403, 'session_forbidden', '无权操作这场开蹲');
    }
    if (row.ended_at !== null && row.ended_at !== undefined) {
      return { active: false, ended: true, serverTime: now };
    }
    if (Number(row.expires_at) <= now) {
      await endExpiredRow(q, row, now);
      return { active: false, expired: true, serverTime: now };
    }
    // 隐身不续租约，也不能被旧心跳自动恢复公开
    if (row.visibility !== 'PUBLIC') {
      return {
        active: true,
        hidden: true,
        leaseUntil: 0,
        expiresAt: Number(row.expires_at),
        serverTime: now,
      };
    }
    const lease = Math.min(now + LEASE_MS, Number(row.expires_at));
    await q.run(
      "UPDATE pk_squat_sessions SET lease_until = ?, updated_at = ? WHERE id = ? AND visibility = 'PUBLIC' AND ended_at IS NULL",
      [lease, now, sessionId]
    );
    return {
      active: true,
      leaseUntil: lease,
      expiresAt: Number(row.expires_at),
      serverTime: now,
    };
  });
}

export async function end(db, openid, body = {}, now = Date.now()) {
  const sessionId = String(body.sessionId || '').trim();
  if (!sessionId) {
    throw httpError(400, 'invalid_request', '缺少 sessionId');
  }
  const row = await db.tx(async (q) => {
    const cur = await rowForUpdate(q, db.driver, 'SELECT * FROM pk_squat_sessions WHERE id = ?', [sessionId]);
    if (!cur) {
      throw httpError(404, 'session_not_found', '本次开蹲不存在');
    }
    if (cur.openid !== openid) {
      throw httpError(403, 'session_forbidden', '无权操作这场开蹲');
    }
    if (cur.ended_at !== null && cur.ended_at !== undefined) {
      return cur;
    }
    const expires = Number(cur.expires_at);
    const expired = now >= expires;
    const endedAt = Math.min(now, expires);
    const durationSec = Math.max(0, Math.min(3600, Math.floor((endedAt - Number(cur.started_at)) / 1000)));
    const reason = expired ? 'EXPIRED' : 'MANUAL';
    await q.run(
      `UPDATE pk_squat_sessions
       SET ended_at = ?, end_reason = ?, duration_sec = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND ended_at IS NULL`,
      [endedAt, reason, durationSec, now, sessionId]
    );
    return q.one('SELECT * FROM pk_squat_sessions WHERE id = ?', [sessionId]);
  });
  if (!sessionRetained(row, now)) {
    throw httpError(404, 'session_not_found', '本次开蹲记录已过期');
  }
  return summaryOf(db, row, now);
}

export async function summary(db, openid, sessionId, now = Date.now()) {
  const sid = String(sessionId || '').trim();
  if (!sid) {
    throw httpError(400, 'invalid_request', '缺少 sessionId');
  }
  let row = await db.one('SELECT * FROM pk_squat_sessions WHERE id = ?', [sid]);
  if (!row) {
    throw httpError(404, 'session_not_found', '本次开蹲不存在');
  }
  if (row.openid !== openid) {
    throw httpError(403, 'session_forbidden', '无权查看这场开蹲');
  }
  if ((row.ended_at === null || row.ended_at === undefined) && Number(row.expires_at) <= now) {
    row = await db.tx(async (q) => {
      const cur = await rowForUpdate(q, db.driver, 'SELECT * FROM pk_squat_sessions WHERE id = ?', [sid]);
      if (!cur) {
        throw httpError(404, 'session_not_found', '本次开蹲不存在');
      }
      if (cur.ended_at === null || cur.ended_at === undefined) {
        return endExpiredRow(q, cur, now);
      }
      return cur;
    });
  }
  if ((row.ended_at === null || row.ended_at === undefined) && Number(row.expires_at) > now) {
    throw httpError(409, 'session_active', '本次开蹲还在进行中');
  }
  if (!sessionRetained(row, now)) {
    throw httpError(404, 'session_not_found', '本次开蹲记录已过期');
  }
  await maybeCleanup(db, now);
  return summaryOf(db, row, now);
}

/* ------------------------------ 祈愿 ------------------------------ */

async function resolveMember(db, targetMemberId) {
  const rows = await db.pkActiveMembers();
  for (const r of rows) {
    if (memberId(r.openid) === targetMemberId) {
      return r.openid;
    }
  }
  return null;
}

async function quotaOf(db, sender, target, now) {
  const row = await db.one(
    'SELECT day, count, last_sent_at FROM pk_cheer_limits WHERE sender_openid = ? AND target_openid = ?',
    [sender, target]
  );
  const used = row && row.day === dayKey(now) ? Number(row.count || 0) : 0;
  const last = Number(row?.last_sent_at || 0);
  return {
    used,
    remaining: Math.max(0, MAX_CHEERS_PER_DAY - used),
    nextAllowedAt: last > 0 && now - last < CHEER_COOLDOWN_MS ? last + CHEER_COOLDOWN_MS : 0,
  };
}

async function idempotentCheer(db, row, sender, target, now) {
  const q = await quotaOf(db, sender, target, now);
  return {
    ok: true,
    cheerId: row.id,
    remainingToday: q.remaining,
    nextAllowedAt: q.nextAllowedAt,
    serverTime: now,
    duplicate: true,
  };
}

export async function sendCheer(db, openid, body = {}, now = Date.now()) {
  const requestId = validRequestId(body.requestId);
  if (!requestId) {
    throw httpError(400, 'invalid_request', '缺少 requestId');
  }
  if (body.text !== undefined || body.content !== undefined || body.message !== undefined
    || body.sender !== undefined || body.receiver !== undefined || body.receiverOpenid !== undefined) {
    throw httpError(400, 'invalid_request', '只支持预设祝福语');
  }
  const targetMemberId = String(body.targetMemberId || '').trim();
  const code = String(body.code || '').trim();
  if (!targetMemberId) {
    throw httpError(400, 'invalid_request', '缺少 targetMemberId');
  }
  if (!CHEER_CODES.includes(code)) {
    throw httpError(400, 'invalid_cheer_code', '祝福语不在可选范围内');
  }
  if (!(await db.pkIsMember(openid))) {
    throw httpError(403, 'not_pk_member', '加入 PK 榜后才能祈愿');
  }
  const target = await resolveMember(db, targetMemberId);
  if (!target || !(await db.pkIsMember(target))) {
    throw httpError(404, 'target_unavailable', 'TA 已退出 PK 榜');
  }
  if (target === openid) {
    throw httpError(400, 'self_cheer', '不能给自己送祈愿');
  }
  const pre = await db.one(
    'SELECT * FROM pk_cheers WHERE sender_openid = ? AND request_id = ?',
    [openid, requestId]
  );
  if (pre) {
    if (pre.receiver_openid === target && pre.code === code) {
      return idempotentCheer(db, pre, openid, target, now);
    }
    throw httpError(409, 'idempotency_conflict', '同一请求编号不能用于不同祝福');
  }
  try {
    const out = await db.tx(async (q) => {
      // 锁顺序固定：先成员（按账号字典序），后额度/会话；与退榜、注销取得同一成员锁
      const pair = openid < target ? [openid, target] : [target, openid];
      const activeMap = {};
      for (const id of pair) {
        const row = await rowForUpdate(q, db.driver, 'SELECT active FROM pk_members WHERE openid = ?', [id]);
        activeMap[id] = !!row && Number(row.active) === 1;
      }
      if (!activeMap[openid]) {
        throw httpError(403, 'not_pk_member', '加入 PK 榜后才能祈愿');
      }
      if (!activeMap[target]) {
        throw httpError(404, 'target_unavailable', 'TA 已退出 PK 榜');
      }
      // 先保证额度行存在，再按方言加锁读取
      if (db.driver === 'mysql') {
        await q.run(
          "INSERT IGNORE INTO pk_cheer_limits (sender_openid, target_openid, day, count, last_sent_at) VALUES (?, ?, '', 0, 0)",
          [openid, target]
        );
      } else {
        await q.run(
          "INSERT OR IGNORE INTO pk_cheer_limits (sender_openid, target_openid, day, count, last_sent_at) VALUES (?, ?, '', 0, 0)",
          [openid, target]
        );
      }
      const lim = await rowForUpdate(
        q, db.driver,
        'SELECT day, count, last_sent_at FROM pk_cheer_limits WHERE sender_openid = ? AND target_openid = ?',
        [openid, target]
      );
      const day = dayKey(now);
      const used = lim && lim.day === day ? Number(lim.count || 0) : 0;
      const last = Number(lim?.last_sent_at || 0);
      const dup = await q.one(
        'SELECT * FROM pk_cheers WHERE sender_openid = ? AND request_id = ?',
        [openid, requestId]
      );
      if (dup) {
        if (dup.receiver_openid === target && dup.code === code) {
          // 重复请求返回原签与「当前」额度及冷却
          return {
            ok: true,
            cheerId: dup.id,
            remainingToday: Math.max(0, MAX_CHEERS_PER_DAY - used),
            nextAllowedAt: last > 0 && now - last < CHEER_COOLDOWN_MS ? last + CHEER_COOLDOWN_MS : 0,
            serverTime: now,
            duplicate: true,
          };
        }
        throw httpError(409, 'idempotency_conflict', '同一请求编号不能用于不同祝福');
      }
      if (last > 0 && now - last < CHEER_COOLDOWN_MS) {
        const sec = Math.max(1, Math.ceil((CHEER_COOLDOWN_MS - (now - last)) / 1000));
        throw httpError(429, 'cheer_cooldown', `稍等一下，${sec} 秒后可以再次送出好运签`, { retryAfterSec: sec });
      }
      if (used >= MAX_CHEERS_PER_DAY) {
        throw httpError(429, 'cheer_daily_limit', '今天已经给 TA 送过 3 张好运签啦', {
          resetAt: startOfToday(now) + 24 * 3600 * 1000,
        });
      }
      // 接收方正在蹲（含隐身）则归入本场，否则进入异步收件箱；发送响应不暴露归属
      // 锁定场次行：与 end 的「锁场次→写结束时间」串行，避免收工后才插入关联签导致小结漏签
      const targetSession = await rowForUpdate(
        q, db.driver,
        'SELECT id FROM pk_squat_sessions WHERE openid = ? AND ended_at IS NULL AND expires_at > ? ORDER BY started_at DESC LIMIT 1',
        [target, now]
      );
      if (db.driver === 'mysql') {
        await q.run(
          'INSERT INTO pk_cheer_counters (openid, val) VALUES (?, 1) ON DUPLICATE KEY UPDATE val = val + 1',
          [target]
        );
      } else {
        await q.run(
          'INSERT INTO pk_cheer_counters (openid, val) VALUES (?, 1) ON CONFLICT (openid) DO UPDATE SET val = val + 1',
          [target]
        );
      }
      const ctr = await q.one('SELECT val FROM pk_cheer_counters WHERE openid = ?', [target]);
      const seq = Number(ctr?.val || 1);
      const cheerId = 'c_' + randomUUID();
      await q.run(
        `INSERT INTO pk_cheers
         (id, sender_openid, receiver_openid, receiver_seq, session_id, code, request_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [cheerId, openid, target, seq, targetSession ? targetSession.id : null, code, requestId, now]
      );
      await q.run(
        'UPDATE pk_cheer_limits SET day = ?, count = ?, last_sent_at = ? WHERE sender_openid = ? AND target_openid = ?',
        [day, used + 1, now, openid, target]
      );
      return {
        ok: true,
        cheerId,
        remainingToday: MAX_CHEERS_PER_DAY - (used + 1),
        nextAllowedAt: now + CHEER_COOLDOWN_MS,
        serverTime: now,
      };
    });
    return out;
  } catch (err) {
    if (err && err.status) {
      throw err;
    }
    if (isUniqueError(err)) {
      const dup = await db.one(
        'SELECT * FROM pk_cheers WHERE sender_openid = ? AND request_id = ?',
        [openid, requestId]
      );
      if (dup) {
        if (dup.receiver_openid === target && dup.code === code) {
          return idempotentCheer(db, dup, openid, target, now);
        }
        throw httpError(409, 'idempotency_conflict', '同一请求编号不能用于不同祝福');
      }
    }
    throw err;
  }
}

async function mapInboxRows(db, rows, acked) {
  const profMap = await senderProfiles(db, rows.map((r) => r.sender_openid));
  return rows.map((r) => {
    const p = profMap.get(r.sender_openid) || {};
    const seq = Number(r.receiver_seq);
    return {
      id: r.id,
      seq,
      sessionId: r.session_id || null,
      senderMemberId: memberId(r.sender_openid),
      nick: p.nick || '拉友',
      tierLevel: typeof p.tierLevel === 'number' ? p.tierLevel : -1,
      code: r.code,
      createdAt: Number(r.created_at),
      unread: seq > acked,
    };
  });
}

// 收件箱读取：
// - 新客户端（order=desc 或带 beforeSeq）：返回全部历史（含已读），按时间从近到远（receiver_seq DESC），
//   beforeSeq 为翻页游标（取更早一页：receiver_seq < beforeSeq）；不受 7 天窗口与退榜影响。
// - 旧客户端（无 order/beforeSeq）：保持旧语义——afterSeq 之后、按 seq 升序；用于版本过渡兼容。
export async function inbox(db, openid, query = {}, now = Date.now()) {
  if (!(await db.pkIsMember(openid))) {
    throw httpError(403, 'not_pk_member', '加入 PK 榜后才能接收祈愿');
  }
  const cur = await db.one('SELECT acked_seq FROM pk_cheer_cursors WHERE openid = ?', [openid]);
  const acked = Number(cur?.acked_seq || 0);
  let limit = Number(query.limit === undefined || query.limit === '' ? 20 : query.limit);
  if (!Number.isFinite(limit)) {
    limit = 20;
  }
  limit = Math.max(1, Math.min(50, Math.floor(limit)));
  const hasBefore = query.beforeSeq !== undefined && query.beforeSeq !== null && query.beforeSeq !== '';
  if (query.order === 'desc' || hasBefore) {
    let beforeSeq = null;
    if (hasBefore) {
      beforeSeq = parseSafeInt(query.beforeSeq, null);
      if (beforeSeq === null) {
        throw httpError(400, 'invalid_cursor', '游标参数不合法');
      }
    }
    const rows = beforeSeq === null
      ? await db.all(
        `SELECT id, sender_openid, receiver_seq, session_id, code, created_at
         FROM pk_cheers WHERE receiver_openid = ?
         ORDER BY receiver_seq DESC LIMIT ?`,
        [openid, limit + 1]
      )
      : await db.all(
        `SELECT id, sender_openid, receiver_seq, session_id, code, created_at
         FROM pk_cheers WHERE receiver_openid = ? AND receiver_seq < ?
         ORDER BY receiver_seq DESC LIMIT ?`,
        [openid, beforeSeq, limit + 1]
      );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const items = await mapInboxRows(db, page, acked);
    const unread = await unreadCountQ(db, openid, now);
    const received = await receivedCountQ(db, openid, now);
    return {
      serverTime: now,
      order: 'desc',
      ackedSeq: acked,
      unreadCount: unread,
      receivedCount: received,
      items,
      hasMore,
      nextBeforeSeq: items.length ? items[items.length - 1].seq : (beforeSeq === null ? 0 : beforeSeq),
    };
  }

  // 旧客户端兼容路径
  const afterSeq = query.afterSeq === undefined || query.afterSeq === null || query.afterSeq === ''
    ? acked
    : parseSafeInt(query.afterSeq, acked);
  const rows = await db.all(
    `SELECT id, sender_openid, receiver_seq, session_id, code, created_at
     FROM pk_cheers
     WHERE receiver_openid = ? AND receiver_seq > ?
     ORDER BY receiver_seq ASC LIMIT ?`,
    [openid, afterSeq, limit]
  );
  const items = await mapInboxRows(db, rows, acked);
  const unread = await unreadCountQ(db, openid, now);
  const received = await receivedCountQ(db, openid, now);
  return {
    serverTime: now,
    ackedSeq: acked,
    unreadCount: unread,
    receivedCount: received,
    items,
    nextSeq: items.length ? items[items.length - 1].seq : afterSeq,
    hasMore: rows.length === limit,
  };
}

export async function ack(db, openid, body = {}) {
  const throughSeq = parseSafeInt(body.throughSeq, null);
  if (throughSeq === null) {
    throw httpError(400, 'invalid_cursor', '缺少 throughSeq');
  }
  return db.tx(async (q) => {
    const member = await rowForUpdate(q, db.driver, 'SELECT active FROM pk_members WHERE openid = ?', [openid]);
    if (!member || Number(member.active) !== 1) {
      throw httpError(403, 'not_pk_member', '加入 PK 榜后才能接收祈愿');
    }
    const ctr = await q.one('SELECT val FROM pk_cheer_counters WHERE openid = ?', [openid]);
    const maxSeq = Number(ctr?.val || 0);
    const target = Math.min(throughSeq, maxSeq);
    if (db.driver === 'mysql') {
      await q.run(
        'INSERT INTO pk_cheer_cursors (openid, acked_seq) VALUES (?, ?) ON DUPLICATE KEY UPDATE acked_seq = GREATEST(acked_seq, VALUES(acked_seq))',
        [openid, target]
      );
    } else {
      await q.run(
        'INSERT INTO pk_cheer_cursors (openid, acked_seq) VALUES (?, ?) ON CONFLICT (openid) DO UPDATE SET acked_seq = MAX(acked_seq, excluded.acked_seq)',
        [openid, target]
      );
    }
    const row = await q.one('SELECT acked_seq FROM pk_cheer_cursors WHERE openid = ?', [openid]);
    return { ok: true, ackedSeq: Number(row?.acked_seq || 0) };
  });
}

export async function wall(db, openid, sessionId, now = Date.now()) {
  const sid = String(sessionId || '').trim();
  if (!sid) {
    throw httpError(400, 'invalid_request', '缺少 sessionId');
  }
  const row = await db.one('SELECT * FROM pk_squat_sessions WHERE id = ?', [sid]);
  if (!row) {
    throw httpError(404, 'session_not_found', '本次开蹲不存在');
  }
  if (row.openid !== openid) {
    throw httpError(403, 'session_forbidden', '无权查看这场开蹲');
  }
  if (!sessionRetained(row, now)) {
    throw httpError(404, 'session_not_found', '本次开蹲记录已过期');
  }
  const w = await wallOf(db, sid, openid, now);
  return {
    sessionId: sid,
    total: w.total,
    displayLimit: 20,
    items: w.items,
    serverTime: now,
  };
}
