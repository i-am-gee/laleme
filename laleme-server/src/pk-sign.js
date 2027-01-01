// PK 签（个人签文）纯函数：内容归一化与版本时间校验。
// 冲突规则（LWW）：
// - 以客户端编辑时间 updatedAt（毫秒）为逻辑版本，较大者胜；
// - 相同 updatedAt 视为同一版本：内容相同幂等，内容不同保留服务端已存版本（返回 conflict）；
// - 客户端时间超前于服务器超过 5 分钟时钳到 now+5 分钟，避免错误时钟永久压制其他设备。
export const PK_SIGN_MAX_LEN = 40;
export const PK_SIGN_FUTURE_SKEW_MS = 5 * 60 * 1000;

export function normalizePkSignContent(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.replace(/\s+/g, ' ').trim().slice(0, PK_SIGN_MAX_LEN);
}

export function normalizePkSignUpdatedAt(raw, now = Date.now()) {
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isSafeInteger(Math.floor(n)) || Math.floor(n) <= 0) {
    return now;
  }
  const v = Math.floor(n);
  const max = now + PK_SIGN_FUTURE_SKEW_MS;
  return v > max ? max : v;
}
