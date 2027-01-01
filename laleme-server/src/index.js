// 拉了么服务端 M1：账号 + 记录同步
// 运行在微信云托管：用户身份由平台注入的 X-WX-OPENID 头提供，不要自己解析登录态。

import http from 'node:http';
import fs from 'node:fs';
import npath from 'node:path';
import { openDb } from './db.js';
import { exchangeCode, openidFromRequest, signToken, verifyTokenInfo } from './auth.js';
import { isValidInviteCode, normalizeChannel, cleanInvitePage } from './invite.js';
import { normalizePkSignContent, normalizePkSignUpdatedAt } from './pk-sign.js';
import crypto from 'node:crypto';
import * as friends from './friends.js';
import * as pk from './pk.js';
import * as squat from './squat.js';
import * as pusher from './push.js';
import { startOfToday, summarize, todayKey } from './stats.js';

const PORT = Number(process.env.PORT || 80);
const ALLOW_DEBUG_AUTH = process.env.ALLOW_DEBUG_AUTH === '1';
const CRON_SECRET = process.env.CRON_SECRET || '';
const MAX_BODY = 1024 * 1024; // 1MB，一次最多 200 条记录足够

// 头像落盘目录。ProtectSystem=strict 下只有 /opt/laleme-server 可写。
const AVATAR_DIR = process.env.AVATAR_DIR || '/opt/laleme-server/avatars';
const AVATAR_MAX_BYTES = 400 * 1024;

// 备案号：审核通过后写进 /etc/laleme-server.env，重启即可生效，不用改代码
const ICP_NO = process.env.ICP_NO || '';
const POLICE_NO = process.env.POLICE_NO || '';
const PUBLIC_NAME = process.env.PUBLIC_NAME || '拉了么';

const MOODS = new Set(['good', 'normal', 'hard']);
const COLORS = new Set(['brown', 'dark', 'tan', 'green', 'black', 'red']);
const AMOUNTS = new Set(['little', 'normal', 'much', 'tons']);
const SMELLS = new Set(['none', 'mild', 'strong', 'toxic']);
const AUXS = new Set(['none', 'enema', 'wipe', 'other']);

let db;

// 极简限流：单实例内存计数，够用且不引入依赖。
// 多实例部署时需换成 Redis，否则各实例各算各的。
const RATE_WINDOW = 60 * 1000;

// 匿名访问上报限流（按连接 IP，每分钟 60 次）：避免公开接口被刷写 invite_visits
const visitBuckets = new Map();
function visitRateLimited(key) {
  const now = Date.now();
  if (visitBuckets.size > 5000) {
    visitBuckets.clear();
  }
  const b = visitBuckets.get(key);
  if (!b || now - b.at > RATE_WINDOW) {
    visitBuckets.set(key, { at: now, n: 1 });
    return false;
  }
  b.n += 1;
  return b.n > 60;
}
const RATE_LIMIT = 120;
const rateMap = new Map();

function rateLimited(key) {
  const now = Date.now();
  const rec = rateMap.get(key);
  if (!rec || now - rec.start > RATE_WINDOW) {
    rateMap.set(key, { start: now, n: 1 });
    return false;
  }
  rec.n += 1;
  if (rateMap.size > 5000) {
    for (const [k, v] of rateMap) {
      if (now - v.start > RATE_WINDOW) {
        rateMap.delete(k);
      }
    }
  }
  return rec.n > RATE_LIMIT;
}

/* ---------------------------- 工具 ---------------------------- */

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function fail(res, status, code, message, extra) {
  const error = { code, message };
  if (extra && typeof extra === 'object') {
    Object.assign(error, extra);
  }
  send(res, status, { error });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

// 身份只从签名令牌取；debug 头仅在 ALLOW_DEBUG_AUTH=1 时可用。
// 直接信任 X-WX-OPENID 这类头在自建服务器上是越权漏洞，已移除。
function openidOf(req) {
  return openidFromRequest(req, ALLOW_DEBUG_AUTH);
}

// 调试头鉴权不做账号世代校验（返回 null）；真实 Bearer 令牌返回 { gen } 用于账号生命周期校验
function tokenInfoOf(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    return null;
  }
  const info = verifyTokenInfo(auth.slice(7).trim());
  return info ? { gen: info.gen || '' } : { gen: '' };
}

// 单条记录的字段校验：宁可拒收，也不要让脏数据进库
function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const clientId = String(raw.clientId || '').trim();
  const ts = Number(raw.ts);
  const durationMin = Number(raw.durationMin);
  // 版本时间只做合法性归一：非数字类型、非有限数、非正数按服务器时间落。
  // 不再把「未来时间」钳到 now —— 游标已改用服务端 seq，未来时间戳不会卡住同步；
  // 若钳到 now，同一条未来时间戳记录每次重推都会得到新版本，反复换 seq。
  let updatedAt = typeof raw.updatedAt === 'number' ? Math.floor(raw.updatedAt) : NaN;
  // 必须是安全整数：超出 2^53 的数值 +1 不变，墓碑无法保证严格大于原版本；也防超数据库整数范围
  if (!Number.isSafeInteger(updatedAt) || updatedAt <= 0) {
    updatedAt = Date.now();
  }
  if (!clientId || clientId.length > 64) {
    return null;
  }
  if (!Number.isFinite(ts) || ts <= 0) {
    return null;
  }
  if (!Number.isFinite(durationMin) || durationMin < 1 || durationMin > 720) {
    return null;
  }
  const bristol = raw.bristol === null || raw.bristol === undefined ? null : Number(raw.bristol);
  if (bristol !== null && !(bristol >= 1 && bristol <= 7)) {
    return null;
  }
  const mood = raw.mood ?? null;
  if (mood !== null && !MOODS.has(mood)) {
    return null;
  }
  const color = raw.color ?? null;
  // 颜色允许枚举值，也允许用户自己取色的 #RRGGBB
  const isHex = typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color);
  if (color !== null && !COLORS.has(color) && !isHex) {
    return null;
  }
  // 量与气味都是选填：老客户端不会带这两个字段，按 null 处理
  const amount = raw.amount ?? null;
  if (amount !== null && !AMOUNTS.has(amount)) {
    return null;
  }
  const smell = raw.smell ?? null;
  if (smell !== null && !SMELLS.has(smell)) {
    return null;
  }
  // 辅助工具同为选填，老客户端不带此字段
  const aux = raw.aux ?? null;
  if (aux !== null && !AUXS.has(aux)) {
    return null;
  }
  return {
    clientId,
    ts: Math.floor(ts),
    durationMin: Math.floor(durationMin),
    bristol,
    mood,
    color,
    amount,
    smell,
    aux,
    deleted: !!raw.deleted,
    updatedAt: Math.floor(updatedAt),
  };
}

/* ---------------------------- 站点首页 ---------------------------- */

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function homePage() {
  const icp = ICP_NO
    ? `<div><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener">${escapeHtml(ICP_NO)}</a></div>`
    : '';
  const police = POLICE_NO
    ? `<div><a href="https://beian.mps.gov.cn/" target="_blank" rel="noopener">${escapeHtml(POLICE_NO)}</a></div>`
    : '';
  const footer = icp || police
    ? icp + police
    : '<div>备案信息：办理中</div>';
  return HOME_PAGE
    .replace(/\{\{NAME\}\}/g, escapeHtml(PUBLIC_NAME))
    .replace('{{FOOTER}}', footer);
}

const HOME_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{{NAME}} · 服务说明</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    padding: 32px 20px; font: 16px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", sans-serif; color: #2b2723; background: #f2f1ee;
  }
  .card { width: 100%; max-width: 560px; background: #fff; border-radius: 20px; padding: 36px 28px; }
  .logo { font-size: 40px; line-height: 1; }
  h1 { margin: 16px 0 6px; font-size: 24px; letter-spacing: -0.4px; }
  .sub { margin: 0 0 22px; color: #8a857e; font-size: 14px; }
  h2 { margin: 26px 0 8px; font-size: 15px; color: #6b655e; font-weight: 600; }
  p { margin: 0 0 10px; font-size: 15px; color: #4a453f; }
  ul { margin: 0; padding-left: 18px; font-size: 15px; color: #4a453f; }
  li { margin-bottom: 6px; }
  footer {
    margin-top: 30px; padding-top: 16px; border-top: 1px solid #eeece8;
    font-size: 12px; color: #9a958e; line-height: 1.9;
  }
  footer a { color: inherit; text-decoration: none; }
</style>
</head>
<body>
  <main class="card">
    <div class="logo">💩</div>
    <h1>{{NAME}}</h1>
    <p class="sub">肠道健康记录小程序 · 服务说明页</p>

    <h2>这是什么</h2>
    <p>「拉了么」是一款运行在微信内的小程序，用于记录个人排便时间、时长与性状，并据此生成本人的打卡统计与连续记录。本页是该小程序所使用后端服务的公开说明页。</p>

    <h2>本站提供什么</h2>
    <ul>
      <li>为「拉了么」小程序提供数据同步接口</li>
      <li>为自愿加入的用户提供打卡排名（PK 榜）</li>
      <li>发送用户主动授权的提醒消息</li>
    </ul>

    <h2>关于数据</h2>
    <p>本服务不面向公众提供内容浏览，不接受网页注册。所有数据仅属于使用小程序的本人，可在小程序「我的 - 数据备份与恢复」中随时导出或删除。</p>

    <h2>关于健康</h2>
    <p>本服务与「拉了么」小程序均不提供医疗诊断或治疗建议。性状分类参照国际通用的布里斯托大便分类法（Bristol Stool Scale），仅作记录用途。如持续异常，请咨询消化科医生。</p>

    <footer>
      {{FOOTER}}
      <div>本站为「{{NAME}}」小程序的后端服务页面，不提供网页端功能。</div>
    </footer>
  </main>
</body>
</html>`;

/* ---------------------------- 头像 ---------------------------- */

function avatarKey(openid) {
  return crypto.createHash('sha256').update(openid).digest('hex').slice(0, 32);
}

// 只接受 JPEG / PNG 的魔数，避免把任意文件写进磁盘再当图片发出去
function sniffImage(buf) {
  if (buf.length > 8 && buf[0] === 0xff && buf[1] === 0xd8) {
    return 'jpg';
  }
  if (buf.length > 8 && buf.toString('hex', 0, 8) === '89504e470d0a1a0a') {
    return 'png';
  }
  return null;
}

async function readAvatarFile(name) {
  const file = npath.join(AVATAR_DIR, name);
  return fs.promises.readFile(file);
}

/* ---------------------------- 路由 ---------------------------- */

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';

  // 站点首页：公安备案与 ICP 备案要求网站可访问、并在页面底部展示备案信息。
  // 纯 API 域名返回 401 JSON 会被审核视为「网站不可用」。
  if ((path === '/' || path === '/index.html') && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(homePage());
    return;
  }

  if (path === '/api/health') {
    send(res, 200, { ok: true, driver: db.driver, now: Date.now() });
    return;
  }

  // 登录：code 换 openid → 建档 → 发令牌。这是唯一不需要令牌的写接口。
  // 定时任务入口：每天 20:00 由 systemd timer 触发，用独立密钥鉴权
  if (path === '/api/cron/daily' && req.method === 'POST') {
    const secret = req.headers['x-cron-secret'] || '';
    if (!CRON_SECRET || secret !== CRON_SECRET) {
      fail(res, 403, 'forbidden', '无权调用');
      return;
    }
    const stat = await runDailyReminder();
    send(res, 200, stat);
    return;
  }

  // 模板 ID 不是机密，且订阅弹窗必须在点击栈里同步发起，
  // 客户端要在点击前就拿到 ID —— 所以这个接口不要求登录。
  if (path === '/api/push/templates' && req.method === 'GET') {
    send(res, 200, { daily: pusher.TPL.daily, friend: pusher.TPL.friend });
    return;
  }

  if (path === '/api/login' && req.method === 'POST') {
    const body = await readBody(req);
    const code = String(body.code || '').trim();
    if (!code) {
      fail(res, 400, 'missing_code', '缺少登录 code');
      return;
    }
    // 本地联调允许 debug:<openid> 跳过微信换码，生产环境该开关默认关闭
    const openid = ALLOW_DEBUG_AUTH && code.startsWith('debug:')
      ? code.slice(6)
      : await exchangeCode(code);
    // 建档/更新资料与账号世代在同一事务内完成（注销交错不会留下孤立世代；只使用已持久化的世代签发令牌）
    // 邀请来源：ref / ch 仅在「首次建档」生效（服务端事务内校验并只写一次），老账号再次登录不会改写归属
    const account = await db.loginAccount(openid, {
      nick: body.nick,
      avatar: body.avatar,
      settings: body.settings,
      inviteRef: body.ref,
      inviteChannel: body.ch,
    });
    const count = await db.countRecords(openid);
    send(res, 200, {
      token: signToken(openid, account.gen),
      profile: account.profile,
      recordCount: count,
      inviteCode: account.inviteCode || '',
    });
    return;
  }

  // 邀请链接访问上报（无需登录）：只记录有效邀请码的访问，供「访问 → 注册」漏斗统计。
  // 访客身份仅从签名令牌（或测试环境 debug 头）解析，不信任请求体里自报的身份。
  if (path === '/api/invite/visit' && req.method === 'POST') {
    const ipKey = String((req.socket && req.socket.remoteAddress) || 'unknown');
    if (visitRateLimited(ipKey)) {
      send(res, 200, { ok: false });
      return;
    }
    let body = {};
    try {
      body = await readBody(req);
    } catch {
      body = {};
    }
    const ref = typeof body.ref === 'string' ? body.ref.trim() : '';
    if (!isValidInviteCode(ref)) {
      send(res, 200, { ok: false });
      return;
    }
    const inviter = await db.inviteOwner(ref);
    if (!inviter) {
      send(res, 200, { ok: false });
      return;
    }
    const auth = req.headers.authorization || '';
    let visitor = '';
    if (auth.startsWith('Bearer ')) {
      const info = verifyTokenInfo(auth.slice(7).trim());
      if (info) {
        visitor = info.openid || '';
      }
    } else if (ALLOW_DEBUG_AUTH && req.headers['x-debug-openid']) {
      visitor = String(req.headers['x-debug-openid']);
    }
    await db.logInviteVisit({
      ref,
      inviterOpenid: inviter,
      visitorOpenid: visitor || null,
      channel: normalizeChannel(body.ch),
      page: cleanInvitePage(body.page),
    });
    send(res, 200, { ok: true });
    return;
  }

  // 头像：公开读取（PK 榜需要展示），文件名是 openid 的哈希，不可反推
  if (path.startsWith('/api/avatar/') && req.method === 'GET') {
    const name = path.slice('/api/avatar/'.length);
    if (!/^[a-f0-9]{32}\.(jpg|png)$/.test(name)) {
      fail(res, 404, 'not_found', '头像不存在');
      return;
    }
    try {
      const buf = await readAvatarFile(name);
      res.writeHead(200, {
        'content-type': name.endsWith('.png') ? 'image/png' : 'image/jpeg',
        'content-length': buf.length,
        'cache-control': 'public, max-age=31536000, immutable',
      });
      res.end(buf);
    } catch {
      fail(res, 404, 'not_found', '头像不存在');
    }
    return;
  }

  // 以下接口都要令牌
  const openid = openidOf(req);
  if (!openid) {
    fail(res, 401, 'unauthorized', '登录已失效，请重新进入小程序');
    return;
  }
  // 账号世代全局校验：旧会话令牌（注销重建前签发 / 无世代旧令牌）不得操作重建后的账号或任何受保护接口
  const authInfo = tokenInfoOf(req);
  if (authInfo) {
    if (!authInfo.gen) {
      fail(res, 401, 'reauth_required', '登录已升级，请重新进入');
      return;
    }
    const curGen = await db.getAccountGen(openid);
    const isIdempotentDelete = path === '/api/account' && req.method === 'DELETE' && curGen === null;
    if (!isIdempotentDelete && (!curGen || curGen !== authInfo.gen)) {
      fail(res, 401, 'session_stale', '登录会话已失效，请重新进入');
      return;
    }
  }

  if (rateLimited(openid)) {
    fail(res, 429, 'too_many_requests', '操作太频繁，请稍后再试');
    return;
  }

  // 自己的邀请码（分享链接携带的 ref）：没有则补发一次并返回，客户端缓存后用于所有分享入口
  if (path === '/api/invite/me' && req.method === 'GET') {
    const code = await db.ensureInviteCode(openid);
    if (!code) {
      fail(res, 404, 'user_not_found', '账号不存在，请重新进入小程序');
      return;
    }
    send(res, 200, { code });
    return;
  }

  // 修改昵称与头像（头像为 base64，客户端已压缩到 200px 左右）
  if (path === '/api/profile' && req.method === 'POST') {
    const body = await readBody(req);
    const patch = {};
    if (typeof body.nick === 'string') {
      const nick = body.nick.trim().slice(0, 20);
      if (!nick) {
        fail(res, 400, 'empty_nick', '昵称不能为空');
        return;
      }
      patch.nick = nick;
    }
    if (typeof body.avatar === 'string' && body.avatar) {
      const raw = body.avatar.replace(/^data:image\/(jpeg|png);base64,/, '');
      let buf;
      try {
        buf = Buffer.from(raw, 'base64');
      } catch {
        fail(res, 400, 'bad_avatar', '头像数据不合法');
        return;
      }
      if (buf.length > AVATAR_MAX_BYTES) {
        fail(res, 413, 'avatar_too_large', '头像过大，请重新选择');
        return;
      }
      const ext = sniffImage(buf);
      if (!ext) {
        fail(res, 400, 'bad_avatar', '只支持 JPG / PNG 头像');
        return;
      }
      await fs.promises.mkdir(AVATAR_DIR, { recursive: true });
      const name = `${avatarKey(openid)}.${ext}`;
      await fs.promises.writeFile(npath.join(AVATAR_DIR, name), buf);
      patch.avatar = `/api/avatar/${name}?v=${Date.now()}`;
    }
    if (!Object.keys(patch).length) {
      fail(res, 400, 'empty_patch', '没有要修改的内容');
      return;
    }
    send(res, 200, { profile: await db.upsertUser(openid, patch) });
    return;
  }

  // 注销：删除该用户的全部云端数据（隐私指引里承诺过的能力）；认证令牌携带账号世代，事务内再核一次
  if (path === '/api/account' && req.method === 'DELETE') {
    await db.purgeUser(openid, authInfo && authInfo.gen ? authInfo.gen : null);
    console.log('[account:purge]', openid);
    send(res, 200, { ok: true });
    return;
  }

  /* ---------------- 一起蹲 + 祈愿加油 ---------------- */
  if (path === '/api/pk/squat/state' && req.method === 'GET') {
    send(res, 200, await squat.state(db, openid));
    return;
  }
  if (path === '/api/pk/squat/start' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.start(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/visibility' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.setVisibility(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/heartbeat' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.heartbeat(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/end' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.end(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/summary' && req.method === 'GET') {
    send(res, 200, await squat.summary(db, openid, url.searchParams.get('sessionId')));
    return;
  }
  if (path === '/api/pk/squat/cheers/send' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.sendCheer(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/cheers/inbox' && req.method === 'GET') {
    send(res, 200, await squat.inbox(db, openid, {
      afterSeq: url.searchParams.has('afterSeq') ? url.searchParams.get('afterSeq') : undefined,
      limit: url.searchParams.has('limit') ? url.searchParams.get('limit') : undefined,
    }));
    return;
  }
  if (path === '/api/pk/squat/cheers/ack' && req.method === 'POST') {
    const body = await readBody(req);
    send(res, 200, await squat.ack(db, openid, body));
    return;
  }
  if (path === '/api/pk/squat/cheers/wall' && req.method === 'GET') {
    send(res, 200, await squat.wall(db, openid, url.searchParams.get('sessionId')));
    return;
  }

  if (path === '/api/sync/push' && req.method === 'POST') {
    const body = await readBody(req);
    const list = Array.isArray(body.records) ? body.records : [];
    if (list.length > 200) {
      fail(res, 400, 'too_many', '单次最多 200 条');
      return;
    }
    const rejected = [];
    const recs = [];
    for (const raw of list) {
      const rec = normalizeRecord(raw);
      if (!rec) {
        rejected.push(raw?.clientId || null);
        continue;
      }
      recs.push(rec);
    }
    const clientId = body.clientId ? String(body.clientId).slice(0, 64) : '';
    const tokenInfo = tokenInfoOf(req);
    // 整批（含设备记录）同一事务：先按账号世代校验令牌，再写入；空批次同样校验，注销后不再写任何附属表
    try {
      await db.syncPushBatch(openid, recs, clientId, tokenInfo ? tokenInfo.gen : null);
    } catch (err) {
      if (err && err.code === 'account_deleted') {
        fail(res, 403, 'account_deleted', err.message);
        return;
      }
      throw err;
    }
    const accepted = recs.map((rec) => rec.clientId);
    send(res, 200, { accepted, rejected, serverTime: Date.now() });

    // 好友提醒是副作用：不阻塞响应，失败也不影响同步结果
    // 按东八区自然日判断，而不是滚动 24 小时：
    // 否则昨晚 23:00 的记录在今天早上同步时仍算「今天」，会给好友发一条错误通知。
    const dayStart = startOfToday();
    const hasToday = list.some((r) => r && !r.deleted && Number(r.ts) >= dayStart);
    if (hasToday && accepted.length) {
      pk.notifyMembersOnRecord(db, pusher, openid, tokenInfo ? tokenInfo.gen : null).catch((err) => {
        console.error('[notify]', err.message);
      });
    }
    return;
  }

  if (path === '/api/sync/pull' && req.method === 'GET') {
    const rawLimit = Number(url.searchParams.get('limit') || 200);
    const limit = Math.max(1, Math.min(500, Number.isFinite(rawLimit) ? rawLimit : 200));

    // 新客户端：按服务端单调序号 seq 增量拉取，和客户端时钟无关
    if (url.searchParams.has('sinceSeq')) {
      const sinceSeq = Number(url.searchParams.get('sinceSeq') || 0);
      const sinceSeqId = String(url.searchParams.get('sinceSeqId') || '');
      const rows = await db.pullRecordsSeq(openid, Number.isFinite(sinceSeq) ? sinceSeq : 0, sinceSeqId, limit);
      const records = rows.map((r) => ({
        clientId: r.client_id,
        seq: Number(r.seq),
        ts: Number(r.ts),
        durationMin: Number(r.duration_min),
        bristol: r.bristol === null ? null : Number(r.bristol),
        mood: r.mood,
        color: r.color,
        amount: r.amount ?? null,
        smell: r.smell ?? null,
        aux: r.aux ?? null,
        deleted: !!r.deleted,
        updatedAt: Number(r.updated_at),
      }));
      const last = records[records.length - 1];
      send(res, 200, {
        records,
        seqCursor: last ? last.seq : sinceSeq,
        seqCursorId: last ? last.clientId : sinceSeqId,
        hasMore: records.length === limit,
      });
      return;
    }

    const since = Number(url.searchParams.get('since') || 0);
    // 带 sinceId 的新客户端走 (updated_at, client_id) 复合游标；不带参数的老客户端维持旧语义
    const sinceId = url.searchParams.has('sinceId') ? String(url.searchParams.get('sinceId') || '') : null;
    const rows = await db.pullRecords(openid, since, sinceId, limit);
    const records = rows.map((r) => ({
      clientId: r.client_id,
      ts: Number(r.ts),
      durationMin: Number(r.duration_min),
      bristol: r.bristol === null ? null : Number(r.bristol),
      mood: r.mood,
      color: r.color,
      amount: r.amount ?? null,
      smell: r.smell ?? null,
      aux: r.aux ?? null,
      deleted: !!r.deleted,
      updatedAt: Number(r.updated_at),
    }));
    const last = records[records.length - 1];
    send(res, 200, {
      records,
      cursor: last ? last.updatedAt : since,
      cursorId: last ? last.clientId : (sinceId || ''),
      hasMore: records.length === limit,
    });
    return;
  }

  /* ---------------- PK 榜 ---------------- */

  if (path === '/api/pk/board' && req.method === 'GET') {
    send(res, 200, await pk.board(db, openid));
    return;
  }

  // 新首屏聚合：成员资格 + 榜单 + 好运签状态一次返回（旧客户端继续走 /api/pk/board + /api/pk/squat/state）
  if (path === '/api/pk/view' && req.method === 'GET') {
    send(res, 200, await pk.view(db, openid));
    return;
  }

  // 轻量轮询：只返回好运签状态与当前榜单成员集合，不查一起蹲场次
  if (path === '/api/pk/cheers/status' && req.method === 'GET') {
    send(res, 200, await pk.cheersState(db, openid));
    return;
  }

  // PK 签（个人签文）：GET 取自己账号保存的签文（不限是否在榜，退出后重入也能恢复）；
  // PUT 需在榜成员，LWW 版本更新，冲突时返回服务端版本（conflict:true）由客户端合并。
  if (path === '/api/pk/sign' && req.method === 'GET') {
    send(res, 200, { version: 1, serverTime: Date.now(), sign: await db.pkSignOf(openid) });
    return;
  }

  if (path === '/api/pk/sign' && req.method === 'PUT') {
    if (!(await db.pkIsMember(openid))) {
      fail(res, 403, 'not_pk_member', '加入 PK 榜后才能保存 PK 签');
      return;
    }
    const body = await readBody(req);
    const now = Date.now();
    const content = normalizePkSignContent(body.content);
    const updatedAt = normalizePkSignUpdatedAt(body.updatedAt, now);
    const out = await db.pkSignPut(openid, content, updatedAt);
    send(res, 200, {
      version: 1,
      serverTime: now,
      sign: out.sign,
      conflict: !!out.conflict,
    });
    return;
  }

  if (path === '/api/pk/join' && req.method === 'POST') {
    send(res, 200, await pk.join(db, openid));
    return;
  }

  if (path === '/api/pk/leave' && req.method === 'POST') {
    send(res, 200, await pk.leave(db, openid));
    return;
  }

  /* ---------------- 好友 ---------------- */

  if (path === '/api/friends' && req.method === 'GET') {
    const data = await friends.listWithMe(db, openid);
    const settings = await friends.getSettings(db, openid);
    const quota = {
      daily: await db.quotaOf(openid, pusher.TPL.daily),
      friend: await db.quotaOf(openid, pusher.TPL.friend),
    };
    send(res, 200, { ...data, settings, quota });
    return;
  }

  if (path === '/api/friends/invite' && req.method === 'POST') {
    const token = crypto.randomBytes(12).toString('hex');
    const expireAt = Date.now() + 48 * 3600 * 1000;
    await db.createInvite(openid, token, expireAt);
    send(res, 200, { token, expireAt });
    return;
  }

  if (path === '/api/friends/accept' && req.method === 'POST') {
    const body = await readBody(req);
    const token = String(body.token || '').trim();
    if (!token) {
      fail(res, 400, 'missing_token', '缺少邀请码');
      return;
    }
    const invite = await db.takeInvite(token);
    if (!invite) {
      fail(res, 410, 'invite_invalid', '邀请已失效，请让对方重新分享');
      return;
    }
    if (invite.from_id === openid) {
      fail(res, 400, 'self_invite', '不能添加自己');
      return;
    }
    await db.addFriend(openid, invite.from_id);
    send(res, 200, { ok: true, friendId: invite.from_id });
    return;
  }

  if (path === '/api/friends/remove' && req.method === 'POST') {
    const body = await readBody(req);
    const target = String(body.friendId || '').trim();
    if (!target) {
      fail(res, 400, 'missing_target', '缺少好友标识');
      return;
    }
    await db.removeFriend(openid, target);
    send(res, 200, { ok: true });
    return;
  }

  // 订阅某个好友：他拉了要通知我
  if (path === '/api/friends/subscribe' && req.method === 'POST') {
    const body = await readBody(req);
    const target = String(body.friendId || '').trim();
    if (!target) {
      fail(res, 400, 'missing_target', '缺少好友标识');
      return;
    }
    if (target === openid) {
      fail(res, 400, 'self_subscribe', '不能订阅自己');
      return;
    }
    const ids = await db.friendIds(openid);
    if (!ids.includes(target)) {
      fail(res, 403, 'not_friend', '只能订阅好友');
      return;
    }
    await db.setSub(openid, target, !!body.on);
    send(res, 200, { ok: true, friendId: target, on: !!body.on, subsCount: (await db.subsOf(openid)).length });
    return;
  }

  if (path === '/api/friends/rank' && req.method === 'GET') {
    send(res, 200, await friends.ranking(db, openid));
    return;
  }

  /* ---------------- 订阅与设置 ---------------- */

  if (path === '/api/push/quota' && req.method === 'POST') {
    const body = await readBody(req);
    const kind = body.kind === 'friend' ? 'friend' : 'daily';
    const templateId = kind === 'friend' ? pusher.TPL.friend : pusher.TPL.daily;
    if (!templateId) {
      fail(res, 503, 'template_missing', '服务端尚未配置订阅消息模板');
      return;
    }
    const n = Math.max(0, Math.min(20, Number(body.count || 1)));
    if (n > 0) {
      await db.addQuota(openid, templateId, n);
    }
    send(res, 200, { kind, quota: await db.quotaOf(openid, templateId) });
    return;
  }

  if (path === '/api/push/status' && req.method === 'GET') {
    send(res, 200, {
      settings: await friends.getSettings(db, openid),
      quota: {
        daily: await db.quotaOf(openid, pusher.TPL.daily),
        friend: await db.quotaOf(openid, pusher.TPL.friend),
      },
      templatesConfigured: !!(pusher.TPL.daily || pusher.TPL.friend),
      // 模板 ID 不是机密，客户端要用它拉起订阅弹窗
      templates: { daily: pusher.TPL.daily, friend: pusher.TPL.friend },
    });
    return;
  }

  if (path === '/api/push/settings' && req.method === 'POST') {
    const body = await readBody(req);
    const patch = {};
    if (typeof body.dailyRemind === 'boolean') patch.dailyRemind = body.dailyRemind;
    if (typeof body.friendNotify === 'boolean') patch.friendNotify = body.friendNotify;
    send(res, 200, { settings: await friends.saveSettings(db, openid, patch) });
    return;
  }

  fail(res, 404, 'not_found', '接口不存在');
}

// 每日提醒：当天没有记录 + 有额度 + 未关闭开关 → 发一条
async function runDailyReminder() {
  const today = todayKey();
  const todayStart = startOfToday();
  const users = await db.all('SELECT openid, settings FROM users', []);
  let sent = 0;
  let skippedQuota = 0;
  let skippedDone = 0;

  for (const u of users) {
    const s = await friends.getSettings(db, u.openid);
    if (!s.dailyRemind) {
      continue;
    }
    const rows = await db.all(
      'SELECT ts FROM records WHERE openid = ? AND deleted = 0 AND ts >= ? LIMIT 1',
      [u.openid, todayStart]
    );
    if (rows.length) {
      skippedDone += 1;
      continue;
    }
    const quota = await db.quotaOf(u.openid, pusher.TPL.daily);
    if (quota <= 0) {
      skippedQuota += 1;
      continue;
    }
    const claimed = await db.markPushed(u.openid, 'daily', today);
    if (!claimed) {
      continue;
    }
    // 连续天数：今天没记，从昨天往前数
    const hist = await db.all(
      'SELECT ts FROM records WHERE openid = ? AND deleted = 0 AND ts >= ?',
      [u.openid, Date.now() - 120 * 24 * 3600 * 1000]
    );
    const streak = summarize(hist).streak;
    const res = await pusher.sendSubscribe({
      openid: u.openid,
      templateId: pusher.TPL.daily,
      data: pusher.dailyData({ streak }),
    });
    if (res.ok) {
      await db.consumeQuota(u.openid, pusher.TPL.daily);
      sent += 1;
    } else {
      // 发不出去（未授权 / 额度问题）就把占位撤掉，别占着今天的名额
      await db.clearPushed(u.openid, 'daily', today);
    }
  }
  console.log('[cron:daily]', { users: users.length, sent, skippedQuota, skippedDone });
  return { users: users.length, sent, skippedQuota, skippedDone };
}

/* ---------------------------- 启动 ---------------------------- */

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const status = err.status || 500;
    if (status >= 500) {
      console.error('[error]', req.method, req.url, err);
    }
    // 业务错误保留显式 code；底层 SQL/系统错误统一归类
    const raw = err.code && typeof err.code === 'string' ? err.code : '';
    const bizCode = raw && !/^(ERR_|SQLITE|ECONN|ER_|PROTOCOL)/.test(raw) ? raw : '';
    const code = bizCode || (status >= 500 ? 'internal' : 'bad_request');
    fail(res, status, code, err.message || '服务异常', err.extra);
  });
});

db = await openDb();

// 顺气池过期数据物理清理：不依赖用户请求流量，定时执行（unref 不阻止进程退出）
const squatCleanupTimer = setInterval(() => {
  squat.cleanup(db).catch((err) => {
    console.warn('[squat:cleanup] periodic failed', err && err.code ? err.code : 'error');
  });
}, 30 * 60 * 1000);
if (squatCleanupTimer.unref) {
  squatCleanupTimer.unref();
}

if (process.env.NODE_ENV !== 'test') {
  // 默认只监听回环：生产由 nginx 反代，Node 不应该直接暴露在公网
  const HOST = process.env.HOST || '127.0.0.1';
  server.listen(PORT, HOST, () => {
    console.log(`[laleme-server] listening on ${HOST}:${PORT}, driver=${db.driver}`);
  });
}

export { server, db };
