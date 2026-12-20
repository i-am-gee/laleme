// PK 榜：加入制多人榜单。
// 只要用户主动加入，榜上所有人互相可见彼此的聚合数据（不含任何单条明细）。
// 与「好友」的区别：好友是点对点关系，PK 榜是同一份名单里全员互见。

import { getSettings, profilesOf } from './friends.js';
import { rankList, todayKey } from './stats.js';
import { memberId } from './squat.js';

// 上限存在的理由不是技术，而是阅读与社交压力：
// 一屏放不下 100 人的榜，且「被几十人看着」与本产品的低压力定位相悖。
export const MAX_MEMBERS = 100;

export async function join(db, openid) {
  const count = await db.pkCount();
  const already = await db.pkIsMember(openid);
  if (!already && count >= MAX_MEMBERS) {
    throw Object.assign(new Error(`PK 榜已满（上限 ${MAX_MEMBERS} 人），请稍后再试`), { status: 409 });
  }
  await db.pkJoin(openid);
  return { joined: true, count: await db.pkCount(), limit: MAX_MEMBERS };
}

export async function leave(db, openid) {
  await db.pkLeave(openid);
  return { joined: false };
}

// 榜单：未加入者只能拿到「未加入」状态，看不到任何人的数据
export async function board(db, openid) {
  const joined = await db.pkIsMember(openid);
  const count = await db.pkCount();
  // 自己的资料与是否入榜无关：加入前的昵称弹窗也要能预填，避免让用户重填一遍
  const selfProfile = (await profilesOf(db, [openid]))[0];
  const me = {
    memberId: memberId(openid),
    nick: selfProfile.nick,
    tierName: selfProfile.tierName,
    tierLevel: selfProfile.tierLevel,
    streak: selfProfile.streak,
    todayDone: selfProfile.todayDone,
  };
  if (!joined) {
    return { joined: false, count, limit: MAX_MEMBERS, list: [], myRank: 0, me };
  }
  const rows = await db.pkMembers(MAX_MEMBERS);
  const ids = rows.map((r) => r.openid);
  if (!ids.includes(openid)) {
    ids.push(openid);
  }
  const list = await profilesOf(db, ids);
  const ranked = rankList(list).map((u) => ({
    id: u.id,
    memberId: memberId(u.id),
    nick: u.nick,
    avatar: u.avatar,
    rank: u.rank,
    weekDays: u.weekDays,
    streak: u.streak,
    tierName: u.tierName,
    tierLevel: u.tierLevel,
    todayDone: u.todayDone,
    avgMin: u.avgMin,
    isMe: u.id === openid,
  }));
  return {
    joined: true,
    count,
    limit: MAX_MEMBERS,
    list: ranked,
    myRank: ranked.find((u) => u.isMe)?.rank || 0,
    me,
  };
}

// 有人打卡 → 通知榜上其他人：每人每天最多一条，触发者自己每天只触发一次
export async function notifyMembersOnRecord(db, pusher, openid, gen) {
  // 异步副作用发生在响应之后：先复核账号仍存在且世代未变（注销/重建后旧任务不再发提醒、不写推送日志）
  if (!(await db.userExists(openid))) {
    return { skipped: 'no_user' };
  }
  if (gen) {
    const curGen = await db.getAccountGen(openid);
    if (!curGen || curGen !== gen) {
      return { skipped: 'stale_session' };
    }
  }
  if (!(await db.pkIsMember(openid))) {
    return { skipped: 'not_member' };
  }
  const settings = await getSettings(db, openid);
  if (!settings.friendNotify) {
    return { skipped: 'off' };
  }
  const rows = await db.pkMembers(MAX_MEMBERS);
  const others = rows.map((r) => r.openid).filter((id) => id !== openid);
  if (!others.length) {
    return { skipped: 'no_members' };
  }

  const day = todayKey();
  // 日志占位校验与注销在同一账号行锁上串行：注销后不写日志
  const fired = await db.markPushedAccount(openid, 'pk_trigger', day, gen || null);
  if (fired !== 'ok') {
    return { skipped: fired === 'dup' ? 'already_triggered' : fired };
  }

  const me = (await profilesOf(db, [openid]))[0];
  let sent = 0;
  let senderGone = false;
  for (const fid of others) {
    // 发起者已被注销或重建：立即停止后续派发（已发出的外部请求不可撤回，但不再新增）
    if (senderGone) {
      break;
    }
    // 同时按字典序锁发起者与接收者：占位、实际发送（含等待 accessToken）与额度/日志结果更新都在锁内；
    // 发起者/接收者任一注销都会排队或先行清空，注销提交后不会再发出新提醒或写回日志/额度
    const delivered = await db.withUserLocks([openid, fid], async () => {
      if (!(await db.userExists(openid))) {
        senderGone = true;
        return false;
      }
      if (gen) {
        const g = await db.getAccountGen(openid);
        if (!g || g !== gen) {
          senderGone = true;
          return false;
        }
      }
      if (!(await db.userExists(fid))) {
        return false;
      }
      const fs = await getSettings(db, fid);
      if (!fs.friendNotify) {
        return false;
      }
      const quota = await db.quotaOf(fid, pusher.TPL.friend);
      if (quota <= 0) {
        return false;
      }
      // 接收者必须具备有效账号世代（旧账号重新登录后获得）；缺失则本次不派发
      const receiverGen = await db.getAccountGen(fid);
      if (!receiverGen) {
        return false;
      }
      const claimed = await db.markPushedAccount(fid, 'pk', day, receiverGen);
      if (claimed !== 'ok') {
        return false;
      }
      let res;
      try {
        res = await pusher.sendSubscribe({
          openid: fid,
          templateId: pusher.TPL.friend,
          data: pusher.friendData({ nick: me.nick, streak: me.streak }),
        });
      } catch (sendErr) {
        if (sendErr && sendErr.stage === 'token') {
          // 明确发生在调用微信发送接口之前（获取凭据失败）：释放当天占位
          await db.clearPushed(fid, 'pk', day);
          return false;
        }
        // 投递结果未知（发送请求超时/网络异常）：保留占位去重，避免同日重复打扰
        throw sendErr;
      }
      if (res && res.ok) {
        await db.consumeQuota(fid, pusher.TPL.friend);
        return true;
      }
      await db.clearPushed(fid, 'pk', day);
      return false;
    }).catch(() => false);
    if (delivered) {
      sent += 1;
    }
  }
  return { sent, members: others.length };
}
