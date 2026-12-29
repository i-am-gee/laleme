// 好友与排名：只对外暴露聚合值，任何单条记录明细都不出现在这里。

import { rankList, summarize, summarizeDaily, todayKey } from './stats.js';

// 必须覆盖最高段位（最强王者 60 天）所需的连续天数，
// 否则连续天数会被窗口截断在 30，段位永远到不了顶，且与客户端本地统计对不上。
const WINDOW_DAYS = 90;
const DAY = 24 * 3600 * 1000;

function displayNick(user, openid) {
  if (user && user.nick) {
    return user.nick;
  }
  // 没有昵称时给一个稳定的占位名，不要暴露 openid
  return '拉友' + openid.slice(-4);
}

export async function profilesOf(db, ids, now = Date.now()) {
  // 两路读取互不依赖：资料与日聚合统计并行发出，减少一次串行等待（MySQL 可用多连接）
  const [users, aggRows] = await Promise.all([
    db.usersByIds(ids),
    ids.length ? db.recordsDailyAgg(ids, now - WINDOW_DAYS * DAY) : Promise.resolve([]),
  ]);
  const byId = new Map(users.map((u) => [u.openid, u]));
  // 统计用记录按「日」聚合返回（DB 端 GROUP BY 日序号），避免把近 90 天明细全部拉进 Node；
  // 排名口径与 summarize() 保持一致（见 stats.summarizeDaily 对拍测试）。
  const grouped = new Map(ids.map((id) => [id, []]));
  aggRows.forEach((r) => {
    const id = String(r.openid);
    if (grouped.has(id)) {
      grouped.get(id).push({
        day: Number(r.day_idx),
        n: Number(r.n || 0),
        durSum: Number(r.dur_sum || 0),
        durCount: Number(r.dur_count || 0),
      });
    }
  });
  return ids.map((id) => {
    const s = summarizeDaily(grouped.get(id) || [], now);
    return {
      id,
      nick: displayNick(byId.get(id), id),
      avatar: byId.get(id)?.avatar || '',
      todayDone: s.todayDone,
      streak: s.streak,
      tierName: s.tier.name,
      tierLevel: s.tier.level,
      weekDays: s.weekDays,
      avgMin: s.avgMin,
      lastActiveAt: Number(byId.get(id)?.updated_at || 0),
    };
  });
}

// 我的资料 + 好友列表（含自己，便于页面直接渲染"我"那一行）
// 加订阅标记：谁拉了要通知我（榜单上的小铃铛）
function markSubs(list, subs) {
  const set = new Set(subs);
  return list.map((u) => ({ ...u, subscribed: set.has(u.id) }));
}

export async function listWithMe(db, openid) {
  const ids = [openid, ...(await db.friendIds(openid))];
  const list = await profilesOf(db, ids);
  const subs = await db.subsOf(openid);
  const me = list.find((u) => u.id === openid);
  const friends = markSubs(list.filter((u) => u.id !== openid), subs);
  return { me, friends, subsCount: subs.length };
}

export async function ranking(db, openid) {
  const ids = [openid, ...(await db.friendIds(openid))];
  const list = await profilesOf(db, ids);
  const subs = new Set(await db.subsOf(openid));
  const ranked = rankList(list).map((u) => ({
    id: u.id,
    nick: u.nick,
    avatar: u.avatar,
    rank: u.rank,
    weekDays: u.weekDays,
    streak: u.streak,
    tierName: u.tierName,
    avgMin: u.avgMin,
    isMe: u.id === openid,
    subscribed: subs.has(u.id),
  }));
  return { list: ranked, myRank: ranked.find((u) => u.isMe)?.rank || 0 };
}

// 好友打卡后通知其余好友：每个接收者每天最多一条，触发者每天只触发一次
export async function notifyFriendsOnRecord(db, pusher, openid) {
  const settings = await getSettings(db, openid);
  if (!settings.friendNotify) {
    return { skipped: 'off' };
  }
  const ids = await db.friendIds(openid);
  if (!ids.length) {
    return { skipped: 'no_friends' };
  }
  // 触发者当天只触发一次
  const day = todayKey();
  const fired = await db.markPushed(openid, 'friend_trigger', day);
  if (!fired) {
    return { skipped: 'already_triggered' };
  }

  const profiles = await profilesOf(db, [openid]);
  const me = profiles[0];
  let sent = 0;
  for (const fid of ids) {
    const fs = await getSettings(db, fid);
    if (!fs.friendNotify) {
      continue;
    }
    // 订阅了具体好友的人，只收被订阅者动态；没订阅过任何人的，按总开关收全部
    const mySubs = await db.subsOf(fid);
    if (mySubs.length && !mySubs.includes(openid)) {
      continue;
    }
    const quota = await db.quotaOf(fid, pusher.TPL.friend);
    if (quota <= 0) {
      continue;
    }
    const okToSend = await db.markPushed(fid, 'friend', day);
    if (!okToSend) {
      continue;
    }
    const res = await pusher.sendSubscribe({
      openid: fid,
      templateId: pusher.TPL.friend,
      data: pusher.friendData({ nick: me.nick, streak: me.streak }),
    });
    if (res.ok) {
      await db.consumeQuota(fid, pusher.TPL.friend);
      sent += 1;
    } else {
      await db.clearPushed(fid, 'friend', day);
    }
  }
  return { sent };
}

export async function getSettings(db, openid) {
  const user = await db.one('SELECT settings FROM users WHERE openid = ?', [openid]);
  let s = {};
  try {
    s = typeof user?.settings === 'string' ? JSON.parse(user.settings) : user?.settings || {};
  } catch {
    s = {};
  }
  return {
    dailyRemind: s.dailyRemind !== false,
    friendNotify: s.friendNotify !== false,
  };
}

export async function saveSettings(db, openid, patch) {
  const cur = await getSettings(db, openid);
  const next = { ...cur, ...patch };
  await db.upsertUser(openid, { settings: next });
  return next;
}
