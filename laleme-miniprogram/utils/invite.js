// 邀请来源追踪（客户端）：邀请码缓存、分享链接携带 ref/ch、落地捕获与待上报暂存。
//
// 约定：
// - 邀请码由服务端下发（i_ + 24 位十六进制），客户端只负责缓存与透传，不能自造；
//   没有可用邀请码时分享链接照常可用，只是不带 ref（不伪造、不填占位符）。
// - 被邀请人第一次打开带 ref 的分享链时，暂存 { ref, ch, page, ts }（首次归属优先，后续链接不覆盖）；
//   之后登录（cloud.login）时随请求带给服务端：服务端只在「首次建档」写入 users.invited_by，
//   老账号再次登录带来的 ref 一律忽略，避免来源被随意改写。
// - 暂存直到下一次登录成功才清除，网络失败/延迟登录都不会丢失来源。
const CODE_KEY = 'laleme_invite_code';
const REF_KEY = 'laleme_invite_ref';
const CODE_RE = /^i_[a-f0-9]{24}$/;
// 与 laleme-server/src/invite.js 的 INVITE_CHANNELS 保持一致
const CHANNELS = {
    home: true,
    rank: true,
    stats: true,
    me: true,
    pk: true,
    home_timeline: true,
    pk_timeline: true,
    other: true,
};

function isValidCode(code) {
    return typeof code === 'string' && CODE_RE.test(code);
}

function normalizeChannel(ch) {
    const s = typeof ch === 'string' ? ch.trim().toLowerCase() : '';
    return CHANNELS[s] ? s : 'other';
}

function sanitizePage(page) {
    const s = typeof page === 'string' ? page.trim() : '';
    return /^[a-z0-9_\/-]{1,32}$/i.test(s) ? s : '';
}

function readRef() {
    try {
        const raw = wx.getStorageSync(REF_KEY);
        if (raw && typeof raw === 'object' && isValidCode(raw.ref)) {
            return {
                ref: raw.ref,
                ch: normalizeChannel(raw.ch),
                page: sanitizePage(raw.page),
                ts: Number(raw.ts) || 0,
                reported: !!raw.reported,
            };
        }
    } catch (e) {
        // 忽略
    }
    return null;
}

function pending() {
    return readRef();
}

function clearPending() {
    try {
        wx.removeStorageSync(REF_KEY);
    } catch (e) {
        // 忽略
    }
}

function myCode() {
    try {
        const code = wx.getStorageSync(CODE_KEY);
        if (isValidCode(code)) {
            return code;
        }
    } catch (e) {
        // 忽略
    }
    return '';
}

function setCode(code) {
    if (!isValidCode(code)) {
        return '';
    }
    try {
        wx.setStorageSync(CODE_KEY, code);
    } catch (e) {
        // 忽略
    }
    return code;
}

function canNetwork() {
    try {
        if (!wx.getStorageSync('laleme_privacy_agreed')) {
            return false;
        }
        const cloud = require('./cloud.js');
        return cloud.isSyncOn(cloud.readConfig());
    } catch (e) {
        return false;
    }
}

let prefetching = null;

// 取自己的邀请码（异步）：已有缓存直接返回；云同步开启且已同意隐私时静默登录/拉取一次
function prefetch() {
    if (myCode()) {
        return Promise.resolve(myCode());
    }
    if (prefetching) {
        return prefetching;
    }
    if (!canNetwork()) {
        return Promise.resolve('');
    }
    let cloud;
    try {
        cloud = require('./cloud.js');
    } catch (e) {
        return Promise.resolve('');
    }
    let cfg;
    try {
        cfg = cloud.readConfig();
    } catch (e) {
        return Promise.resolve('');
    }
    if (!cfg || !cloud.isSyncOn(cfg) || !cfg.token) {
        // 还没有登录令牌时交给后台同步/登录流程：登录响应里自带 inviteCode 会直接缓存，
        // 这里不再额外发起 wx.login，避免和 syncInBackground 并发登录。
        return Promise.resolve('');
    }
    prefetching = cloud.call('/api/invite/me', 'GET').then(function (res) {
        if (res && res.code) {
            setCode(res.code);
        }
        return myCode();
    }).catch(function () {
        return '';
    }).then(function (code) {
        prefetching = null;
        return code;
    });
    return prefetching;
}

// 访问上报（尽力而为）：成功后标记 reported，避免每次回到前台重复上报
function reportVisit() {
    const rec = readRef();
    if (!rec || rec.reported || !canNetwork()) {
        return Promise.resolve(false);
    }
    let cloud;
    try {
        cloud = require('./cloud.js');
    } catch (e) {
        return Promise.resolve(false);
    }
    return cloud.call('/api/invite/visit', 'POST', { ref: rec.ref, ch: rec.ch, page: rec.page })
        .then(function () {
            try {
                const cur = readRef();
                if (cur && cur.ref === rec.ref && cur.ts === rec.ts) {
                    wx.setStorageSync(REF_KEY, Object.assign({}, cur, { reported: true }));
                }
            } catch (e) {
                // 忽略
            }
            return true;
        })
        .catch(function () {
            return false;
        });
}

// 捕获落地页 query 中的 ref / ch。首次归属优先：已有待归属记录时不覆盖（防止来源被后打开的链接改写）。
function capture(query, page) {
    try {
        if (!query || typeof query !== 'object') {
            return readRef();
        }
        const ref = typeof query.ref === 'string' ? query.ref.trim() : '';
        if (!isValidCode(ref)) {
            return readRef();
        }
        const existing = readRef();
        if (existing) {
            return existing;
        }
        const rec = {
            ref: ref,
            ch: normalizeChannel(query.ch),
            page: sanitizePage(page),
            ts: Date.now(),
            reported: false,
        };
        wx.setStorageSync(REF_KEY, rec);
        reportVisit();
        return rec;
    } catch (e) {
        return null;
    }
}

// 给分享路径追加 ref / ch（保留原有 query 参数）；没有邀请码时只带 ch
function withRef(path, channel) {
    const base = typeof path === 'string' ? path : '';
    const code = myCode();
    const ch = normalizeChannel(channel);
    const pairs = [];
    if (code) {
        pairs.push('ref=' + code);
    }
    pairs.push('ch=' + ch);
    const sep = base.indexOf('?') >= 0 ? '&' : '?';
    return base + sep + pairs.join('&');
}

// onShareTimeline 的 query 字段（不带前导 ?）
function timelineQuery(channel) {
    const joined = withRef('', channel);
    return joined.charAt(0) === '?' ? joined.slice(1) : joined;
}

// 回到前台/启动时恢复：补上报访问 + 补拉自己的邀请码（均为尽力而为，不阻塞页面）
function resume() {
    prefetch();
    reportVisit();
}

module.exports = {
    CODE_KEY: CODE_KEY,
    REF_KEY: REF_KEY,
    isValidCode: isValidCode,
    normalizeChannel: normalizeChannel,
    sanitizePage: sanitizePage,
    pending: pending,
    clearPending: clearPending,
    myCode: myCode,
    setCode: setCode,
    prefetch: prefetch,
    reportVisit: reportVisit,
    capture: capture,
    withRef: withRef,
    timelineQuery: timelineQuery,
    resume: resume,
};
