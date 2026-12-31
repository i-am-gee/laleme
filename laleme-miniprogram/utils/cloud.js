// 云端连接层：唯一的网络出口。
// 生产：https 直连 api.laleme.ariel.today（自建 Node + nginx）。
// 另外保留 container 模式（微信云托管）与 http 模式（本地联调）作为备选。

const CFG_KEY = 'laleme_cloud';
const invite = require('./invite.js');

const DEFAULTS = {
    // 云备份默认开启：新用户与旧默认账号默认登录并同步；只有用户明确关闭才停止上传（记录仍先存本机）。
    // choice 是用户选择的唯一真源：'on' 已开启 / 'off' 已关闭 / 'suspended' 开启中断且有历史待确认 / 'enabling' 开启中。
    enabled: true,
    choice: 'on',
    mode: 'http',           // http（自建服务器）| container（微信云托管）
    env: '',                // 云托管环境 ID
    service: 'laleme-server',
    baseUrl: 'https://api.laleme.ariel.today',
    debugOpenid: '',        // http 模式下的假身份，仅开发用
    token: '',              // 服务端签发的登录令牌
    lastSync: 0,
    cursor: 0,
    seqCursor: 0,
    seqCursorId: '',
};

// 旧版曾用明文 http 地址直连联调（生产是 https），这些设备要迁到正式域名，
// 否则升级后仍然打旧地址，域名校验与证书都用不上。本机联调地址不迁移。
function isLegacyHttpBase(url) {
    if (typeof url !== 'string' || url.indexOf('http://') !== 0) {
        return false;
    }
    return url.indexOf('http://127.0.0.1') !== 0 && url.indexOf('http://localhost') !== 0;
}

// 从存储原始对象推导出生效选择（纯函数，便于测试）：
//   明确关闭（choice:'off'，或旧格式 enabled:false 且无 choice）始终尊重，不被 PK 默认启用覆盖（本机清空/用户关闭不会被旧 PK 标记拉回开启）。
//   已参与过 PK（pkJoined 为真）→ 默认 'on'：参与 PK 依赖云同步，即使无配置、旧同步历史或待确认也默认启用。
//   新格式 choice：'on' / 'suspended' 直接采信；'enabling'（上次开启中断）有同步历史 → 'suspended' 待确认，无历史 → 'off'。
//   其余（全新空库 / 旧默认 enabled:true / 旧同步历史 / 1.27–1.28 的未选择 ''）→ 'on'（云备份默认开启）。
function normalizeChoice(raw, pkJoined) {
    const r = raw && typeof raw === 'object' ? raw : {};
    if (r.choice === 'off') {
        return 'off';
    }
    if (!r.choice && r.enabled === false) {
        return 'off';
    }
    if (pkJoined) {
        return 'on';
    }
    if (r.choice === 'on' || r.choice === 'suspended') {
        return r.choice;
    }
    if (r.choice === 'enabling') {
        return (r.token || (Number(r.lastSync) || 0) > 0) ? 'suspended' : 'off';
    }
    return 'on';
}

function readConfig() {
    const raw = wx.getStorageSync(CFG_KEY);
    let pkJoined = false;
    try {
        pkJoined = Number(wx.getStorageSync('laleme_pk_joined')) === 1;
    } catch (e) {
        pkJoined = false;
    }
    const cfg = Object.assign({}, DEFAULTS, raw && typeof raw === 'object' ? raw : {});
    cfg.choice = normalizeChoice(raw, pkJoined);
    cfg.enabled = cfg.choice === 'on';
    if (cfg.baseUrl && isLegacyHttpBase(cfg.baseUrl)) {
        cfg.baseUrl = DEFAULTS.baseUrl;
        cfg.mode = DEFAULTS.mode;
        try {
            wx.setStorageSync(CFG_KEY, Object.assign({}, raw, { baseUrl: cfg.baseUrl, mode: cfg.mode }));
        } catch (e) {
            // 存储不可用时只影响本次，不阻断
        }
    }
    return cfg;
}

function writeConfig(patch) {
    const next = Object.assign(readConfig(), patch || {});
    wx.setStorageSync(CFG_KEY, next);
    return next;
}

// 统一资格判断：所有自动同步、静默登录、PK 依赖都以当前生效选择为「开启」（默认开启，明确关闭后为关闭）为前提
function isSyncOn(cfg) {
    const c = cfg || readConfig();
    return !!(c && c.enabled === true && c.choice === 'on');
}

// 开启流程中的内存态（尚未完成登录/首轮同步前不对外显示为已开启；崩溃后由 normalizeChoice 兜底为待确认或关闭）
let enablingNow = false;

function setEnabling(v) {
    enablingNow = !!v;
}

function isEnabling() {
    return enablingNow;
}

// 云同步当前状态（供「我的」「数据」「PK 榜」等页面统一展示）
//   'enabling' 开启中 | 'on' 已开启（默认状态） | 'off' 已关闭 | 'closing' 关闭待确认（有持久清理任务） | 'suspended' 开启中断且有历史待用户确认
function syncState() {
    const cfg = readConfig();
    let pending = false;
    let kind = '';
    try {
        const squat = require('./squat.js');
        pending = !!squat.hasPendingCleanup();
        kind = pending && typeof squat.pendingCleanupKind === 'function' ? squat.pendingCleanupKind() : '';
    } catch (e) {
        pending = false;
        kind = '';
    }
    let state;
    if (enablingNow) {
        state = 'enabling';
    } else if (cfg.choice === 'on') {
        // 关闭云同步/删除云端数据尚未得到确认：仍在同步配置下，但对外按关闭待确认展示
        state = (pending && (kind === 'cloud_off' || kind === 'purge')) ? 'closing' : 'on';
    } else if (cfg.choice === 'suspended') {
        state = 'suspended';
    } else if (cfg.choice === 'off') {
        state = pending ? 'closing' : 'off';
    } else {
        state = 'unset';
    }
    return {
        state: state,
        enabled: state === 'on',
        pendingCleanup: pending,
        cleanupKind: kind,
        hasCloudData: !!(cfg.token || (Number(cfg.lastSync) || 0) > 0),
        lastSync: Number(cfg.lastSync) || 0,
    };
}

let inited = false;

function initCloud() {
    const cfg = readConfig();
    if (cfg.mode === 'container' && !inited && cfg.env && wx.cloud) {
        wx.cloud.init({ env: cfg.env, traceUser: false });
        inited = true;
    }
}

function authHeader(cfg) {
    const header = { 'content-type': 'application/json' };
    if (cfg.token) {
        header.Authorization = 'Bearer ' + cfg.token;
    }
    return header;
}

function requestHttp(path, method, data) {
    const cfg = readConfig();
    const header = authHeader(cfg);
    if (!cfg.token && cfg.debugOpenid) {
        header['x-debug-openid'] = cfg.debugOpenid;
    }
    return new Promise(function (resolve, reject) {
        wx.request({
            url: cfg.baseUrl + path,
            method: method,
            data: data,
            header: header,
            success: function (res) {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(res.data);
                } else {
                    // 服务端明确答复的错误（4xx/5xx）要原样透出，否则调用方只能
                    // 显示「网络异常」，把限流、参数错误这类问题误判成断网。
                    const body = res.data || {};
                    const msg = (body.error && body.error.message)
                        || (res.statusCode === 429 ? '操作太频繁，请稍后重试' : '请求失败')
                        || '请求失败';
                    const e = new Error(msg);
                    e.httpStatus = res.statusCode;
                    e.serverCode = (body.error && body.error.code) || '';
                    e.fromServer = true;
                    if (body.error && body.error.retryAfterSec !== undefined) {
                        e.retryAfterSec = Number(body.error.retryAfterSec) || 0;
                    }
                    if (body.error && body.error.resetAt !== undefined) {
                        e.resetAt = Number(body.error.resetAt) || 0;
                    }
                    reject(e);
                }
            },
            fail: function (err) {
                reject(new Error(err.errMsg || '网络异常'));
            },
        });
    });
}

function requestContainer(path, method, data) {
    initCloud();
    const cfg = readConfig();
    return new Promise(function (resolve, reject) {
        wx.cloud.callContainer({
            config: { env: cfg.env },
            path: path,
            method: method,
            header: Object.assign({ 'X-WX-SERVICE': cfg.service }, authHeader(cfg)),
            data: data || {},
            success: function (res) {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    resolve(res.data);
                } else {
                    // 服务端明确答复的错误（4xx/5xx）要原样透出，否则调用方只能
                    // 显示「网络异常」，把限流、参数错误这类问题误判成断网。
                    const body = res.data || {};
                    const msg = (body.error && body.error.message)
                        || (res.statusCode === 429 ? '操作太频繁，请稍后重试' : '请求失败')
                        || '请求失败';
                    const e = new Error(msg);
                    e.httpStatus = res.statusCode;
                    e.serverCode = (body.error && body.error.code) || '';
                    e.fromServer = true;
                    if (body.error && body.error.retryAfterSec !== undefined) {
                        e.retryAfterSec = Number(body.error.retryAfterSec) || 0;
                    }
                    if (body.error && body.error.resetAt !== undefined) {
                        e.resetAt = Number(body.error.resetAt) || 0;
                    }
                    reject(e);
                }
            },
            fail: function (err) {
                reject(new Error(err.errMsg || '云托管不可用'));
            },
        });
    });
}

// 令牌 90 天到期后，客户端不会主动重新登录。不兜这一手，
// 到期那天起所有同步都会静默失败，界面上只有一句「请求失败」。
// opts.isCancelled：可选的取消判定（如同步在清理任务开始后必须中止）。
// 取消判定会在自动登录之前、落盘新令牌之前、以及实际重发请求之前各检查一次。
let relogin = null;

function cancelledError() {
    const err = new Error('操作已取消');
    err.cancelled = true;
    return err;
}

function reloginThen(path, method, data, send, aborted, usedToken) {
    if (aborted && aborted()) {
        return Promise.reject(cancelledError());
    }
    if (!relogin) {
        if (readConfig().token === usedToken) {
            writeConfig({ token: '' });
        }
        relogin = new Promise(function (resolve, reject) {
            login({}, aborted).then(function () {
                relogin = null;
                resolve();
            }).catch(function (e) {
                relogin = null;
                // 自动重登失败（wx.login 失败/登录接口失败）保留认证失效语义，页面据此清空旧数据并提示重试，
                // 不能只抛普通 Error 让轮询/静默刷新继续显示旧榜
                if (e && typeof e === 'object') {
                    e.authFail = true;
                    if (!e.httpStatus) {
                        e.httpStatus = 401;
                    }
                }
                reject(e);
            });
        });
    }
    // 并发的多个请求共用同一次登录，避免同时打多个 /api/login
    return relogin.then(function () {
        if (aborted && aborted()) {
            throw cancelledError();
        }
        return send(path, method, data);
    });
}

function call(path, method, data, opts) {
    const guard = opts && typeof opts.isCancelled === 'function' ? opts.isCancelled : null;
    const aborted = guard ? function () { return !!guard(); } : null;
    if (aborted && aborted()) {
        return Promise.reject(cancelledError());
    }
    const usedToken = readConfig().token;
    const send = readConfig().mode === 'http' ? requestHttp : requestContainer;
    return send(path, method, data).catch(function (err) {
        if (!err || err.httpStatus !== 401 || path === '/api/login') {
            throw err;
        }
        // 请求已被取消（清理代次变化）：迟到的响应不得清掉/改写令牌，也不再自动重登重发
        if (aborted && aborted()) {
            throw cancelledError();
        }
        // 账号注销重建后的旧会话令牌：不得自动登录/重发；仅当本地令牌仍是本次请求所用令牌时才清空
        if (err.serverCode === 'session_stale') {
            if (readConfig().token === usedToken) {
                writeConfig({ token: '' });
            }
            throw err;
        }
        return reloginThen(path, method, data, send, aborted, usedToken);
    });
}

// 登录：wx.login 拿 code → 服务端换 openid 并下发令牌（guard 取消时不再落盘令牌）
function login(profile, guard) {
    const aborted = typeof guard === 'function' ? guard : null;
    return new Promise(function (resolve, reject) {
        if (aborted && aborted()) {
            reject(cancelledError());
            return;
        }
        wx.login({
            success(res) {
                if (aborted && aborted()) {
                    reject(cancelledError());
                    return;
                }
                if (!res.code) {
                    reject(new Error('微信登录失败，请重试'));
                    return;
                }
                const loginReq = Object.assign({ code: res.code }, profile || {});
                // 邀请来源：把首次打开分享链时暂存的 ref/ch 随登录送给服务端。
                // 服务端只在首次建档时写入归属，老账号重复登录不会改写；成功后清除暂存，失败则保留待重试。
                const pendRef = invite.pending();
                if (pendRef && !loginReq.ref) {
                    loginReq.ref = pendRef.ref;
                    loginReq.ch = pendRef.ch;
                }
                const sent = aborted
                    ? call('/api/login', 'POST', loginReq, { isCancelled: aborted })
                    : call('/api/login', 'POST', loginReq);
                sent
                    .then(function (data) {
                        if (aborted && aborted()) {
                            reject(cancelledError());
                            return;
                        }
                        writeConfig({ token: data.token });
                        if (data && data.inviteCode) {
                            invite.setCode(data.inviteCode);
                        }
                        if (pendRef) {
                            invite.clearPending();
                        }
                        resolve(data);
                    })
                    .catch(reject);
            },
            fail() {
                reject(new Error('微信登录失败，请重试'));
            },
        });
    });
}

// 静默登录：只换 openid 拿令牌，不上传任何记录（提醒功能只需要它）
function ensureToken(guard) {
    const cfg = readConfig();
    if (cfg.token) {
        return Promise.resolve(cfg.token);
    }
    // guard：页面发起时的清理代次取消判定，登录落盘前校验
    return login({}, guard).then(function (res) {
        return res.token;
    });
}

// 服务端返回的是相对路径（/api/avatar/xxx），<image> 需要绝对地址
function absoluteUrl(p) {
    if (!p) {
        return '';
    }
    if (p.indexOf('http://') === 0 || p.indexOf('https://') === 0) {
        return p;
    }
    return (readConfig().baseUrl || '') + p;
}

function updateProfile(patch) {
    return call('/api/profile', 'POST', patch || {});
}

module.exports = {
    normalizeChoice: normalizeChoice,
    isSyncOn: isSyncOn,
    syncState: syncState,
    setEnabling: setEnabling,
    isEnabling: isEnabling,
    absoluteUrl: absoluteUrl,
    updateProfile: updateProfile,
    login: login,
    ensureToken: ensureToken,
    CFG_KEY: CFG_KEY,
    readConfig: readConfig,
    writeConfig: writeConfig,
    call: call,
    initCloud: initCloud,
};
