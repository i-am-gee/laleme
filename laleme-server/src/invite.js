// 邀请来源标识与归属：纯函数（校验 / 生成 / 频道白名单），服务端与测试共用。
// 设计约束：
// - 邀请码只由服务端生成（96 位随机），客户端无法伪造或自选；写库前必须在 users.invite_code 里能查到。
// - 频道只接受分享入口白名单；页面路径只保留安全字符，避免任意字符串进统计字段。
import crypto from 'node:crypto';

// 分享入口白名单：与小程序端 utils/invite.js 的 CHANNELS 保持一致
export const INVITE_CHANNELS = new Set([
  'home',          // 首页分享（普通海报分享）
  'rank',          // 首页晋级战报分享
  'stats',         // 段位页分享
  'me',            // 我的页分享
  'pk',            // PK 榜页分享
  'home_timeline', // 首页朋友圈（onShareTimeline）
  'pk_timeline',   // PK 榜朋友圈（onShareTimeline）
  'other',         // 未知/旧版入口兜底
]);

// 邀请码格式：i_ + 24 位十六进制（96 bit）。格式不符一律视为无效来源，不信任、不落库。
export const INVITE_CODE_RE = /^i_[a-f0-9]{24}$/;

export function isValidInviteCode(code) {
  return typeof code === 'string' && INVITE_CODE_RE.test(code);
}

export function makeInviteCode() {
  return 'i_' + crypto.randomBytes(12).toString('hex');
}

export function normalizeChannel(ch) {
  const s = typeof ch === 'string' ? ch.trim().toLowerCase() : '';
  return INVITE_CHANNELS.has(s) ? s : 'other';
}

// 访问来源页面名（首页 /friends /index 等），仅保留安全字符并截断
export function cleanInvitePage(page) {
  const s = typeof page === 'string' ? page.trim() : '';
  if (!/^[a-z0-9_\/-]{1,32}$/i.test(s)) {
    return '';
  }
  return s;
}
