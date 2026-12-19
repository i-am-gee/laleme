// 一起蹲（在线拉屎）+ 祈愿加油：客户端状态、请求封装与全局轮询。
// 在线状态/祈愿走独立实时接口，不混入记录同步；健康记录仍走本地 record-store + syncAfterWrite。

const cloud = require('./cloud.js');
const timer = require('./timer.js');
const haptics = require('./haptics.js');

const SESSION_KEY = 'laleme_squat';
const SUMMARY_KEY = 'laleme_squat_summary';
const ACK_KEY = 'laleme_squat_ack';
const CONSENT_KEY = 'laleme_squat_consent';
const JOINED_KEY = 'laleme_pk_joined';
const SAVED_PREFIX = 'laleme_squat_saved_';

const CHEER_OPTIONS = [
    { code: 'FLOW', label: '一泻千里', tag: '畅通上上签' },
    { code: 'SMOOTH', label: '顺顺利利', tag: '平安上上签' },
    { code: 'BREEZE', label: '通畅如风', tag: '轻盈上上签' },
    { code: 'WATER', label: '多喝热水', tag: '养生上上签' },
    { code: 'REST', label: '别蹲太久', tag: '护菊上上签' },
    { code: 'RELIEF', label: '早日脱离苦海', tag: '解脱上上签' },
];
const CHEER_LABEL = {};
CHEER_OPTIONS.forEach(function (o) { CHEER_LABEL[o.code] = o.label; });

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function genRequestId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function cheerLabel(code) {
    return CHEER_LABEL[code] || '顺顺利利';
}

function agoText(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s < 60) {
        return '刚刚';
    }
    if (s < 3600) {
        return Math.floor(s / 60) + ' 分钟前';
    }
    return Math.floor(s / 3600) + ' 小时前';
}

/* ---------------- 本地会话与小结 ---------------- */

function readSession() {
    const v = wx.getStorageSync(SESSION_KEY);
    return v && typeof v === 'object' && v.sessionId ? v : null;
}

function writeSession(s) {
    wx.setStorageSync(SESSION_KEY, s);
}

function clearSession() {
    wx.removeStorageSync(SESSION_KEY);
}

function hasLocalSession() {
    return !!readSession();
}

// 仍在本地会话有效期内（含隐身；隐身的本地会话也继续计时，只是不公开）
function activeLocal() {
    const s = readSession();
    return !!(s && !s.ending && Number(s.expiresAt || 0) > Date.now());
}

function elapsedSec(session) {
    const s = session || readSession();
    if (!s) {
        return 0;
    }
    const end = s.endedAt ? Number(s.endedAt) : Math.min(Date.now(), Number(s.expiresAt || Date.now()));
    return Math.max(0, Math.min(3600, Math.floor((end - Number(s.startedAt || Date.now())) / 1000)));
}

function elapsedText(session) {
    const sec = elapsedSec(session);
    return pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
}

function storeSummary(summary) {
    if (!summary || typeof summary !== 'object') {
        return;
    }
    wx.setStorageSync(SUMMARY_KEY, Object.assign({ savedAt: Date.now() }, summary));
}

function readPendingSummary() {
    const raw = wx.getStorageSync(SUMMARY_KEY);
    if (!raw || typeof raw !== 'object' || !raw.savedAt) {
        return null;
    }
    if (Date.now() - Number(raw.savedAt) > 24 * 3600 * 1000) {
        wx.removeStorageSync(SUMMARY_KEY);
        return null;
    }
    return raw;
}

function clearSummary() {
    wx.removeStorageSync(SUMMARY_KEY);
}

function markSummaryShown(summary) {
    if (summary && summary.sessionId) {
        wx.setStorageSync(SAVED_PREFIX + 'shown_' + summary.sessionId, 1);
    }
}

function markSaved(sessionId, recordId) {
    if (sessionId) {
        wx.setStorageSync(SAVED_PREFIX + sessionId, recordId || 1);
    }
}

function isSaved(sessionId) {
    return !!(sessionId && wx.getStorageSync(SAVED_PREFIX + sessionId));
}

function consumeConsent() {
    return !!wx.getStorageSync(CONSENT_KEY);
}

function markConsent() {
    wx.setStorageSync(CONSENT_KEY, 1);
}

function setJoined(joined) {
    wx.setStorageSync(JOINED_KEY, joined ? 1 : 0);
}

function isJoinedLocal() {
    return Number(wx.getStorageSync(JOINED_KEY)) === 1;
}

/* ---------------- 接口封装 ---------------- */

function getState() {
    return cloud.call('/api/pk/squat/state', 'GET');
}

function adoptFromResponse(res) {
    const visibility = res.visibility || (res.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
    const session = {
        sessionId: res.sessionId,
        startedAt: Number(res.startedAt),
        expiresAt: Number(res.expiresAt),
        visibility: visibility,
        revision: Number(res.revision || 1),
    };
    writeSession(session);
    timer.adopt(session.startedAt);
    startWatchers();
    return res;
}

function adoptFromMe(me) {
    if (!me || !me.sessionId) {
        return null;
    }
    const visibility = me.visibility || (me.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
    const session = {
        sessionId: me.sessionId,
        startedAt: Number(me.startedAt),
        expiresAt: Number(me.expiresAt),
        visibility: visibility,
        revision: Number(me.revision || 1),
    };
    writeSession(session);
    timer.adopt(session.startedAt);
    startWatchers();
    return {
        sessionId: session.sessionId,
        state: me.state,
        visibility: visibility,
        startedAt: session.startedAt,
        expiresAt: session.expiresAt,
        revision: session.revision,
        unreadCount: me.unreadCount || 0,
    };
}

// 开蹲：网络失败重试若服务端其实已建场（session_active），自动接管已有场次而不是报错
function start(visibility) {
    return cloud.call('/api/pk/squat/start', 'POST', {
        requestId: genRequestId(),
        visibility: visibility === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC',
    }).then(function (res) {
        if (res && res.state === 'ENDED') {
            return res;
        }
        return adoptFromResponse(res);
    }).catch(function (err) {
        if (err && err.serverCode === 'session_active') {
            return getState().then(function (st) {
                const me = st && st.me;
                if (st && st.joined && me && me.sessionId && me.state !== 'IDLE') {
                    const adopted = adoptFromMe(me);
                    if (adopted) {
                        return adopted;
                    }
                }
                throw err;
            });
        }
        throw err;
    });
}

function setVisibility(visibility) {
    const s = readSession();
    if (!s) {
        return Promise.reject(new Error('当前没有在蹲'));
    }
    return cloud.call('/api/pk/squat/visibility', 'POST', {
        sessionId: s.sessionId,
        visibility: visibility === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC',
        expectedRevision: s.revision,
        requestId: genRequestId(),
    }).then(function (res) {
        s.visibility = res.visibility;
        s.revision = Number(res.revision || s.revision);
        writeSession(s);
        if (s.visibility === 'PUBLIC') {
            startWatchers();
        }
        return res;
    });
}

function localFallbackSummary(s, durationSec) {
    const sec = Math.max(0, Math.min(3600, Number(durationSec) || 0));
    return {
        sessionId: s.sessionId,
        state: 'ENDED',
        endedAt: Number(s.endedAt || Date.now()),
        durationSec: sec,
        durationMin: Math.max(1, Math.min(60, Math.round(sec / 60))),
        cheerCount: Number(s.cheerCount || 0),
        wall: [],
        pendingEnd: true,
    };
}

// 结束：先在本机冻结时长（不随等待/断网继续增加），成功拿到服务端小结；失败存待确认小结等联网重试
function endCurrent() {
    const s = readSession();
    if (!s) {
        return Promise.reject(new Error('当前没有在蹲'));
    }
    const now = Date.now();
    const expires = Number(s.expiresAt) || now;
    const endedAt = Math.min(now, expires);
    const durationSec = Math.max(0, Math.min(3600, Math.floor((endedAt - Number(s.startedAt || now)) / 1000)));
    const requestId = genRequestId();
    s.ending = true;
    s.endedAt = endedAt;
    s.durationSec = durationSec;
    writeSession(s);
    timer.stop();
    return cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: s.sessionId,
        requestId: requestId,
        reason: 'MANUAL',
        elapsedSec: durationSec,
    }).then(function (sum) {
        clearSession();
        stopHeartbeat();
        storeSummary(sum);
        return sum;
    }).catch(function (err) {
        const local = localFallbackSummary(s, durationSec);
        local.retryRequestId = requestId;
        storeSummary(local);
        clearSession();
        stopHeartbeat();
        err.pendingSummary = local;
        throw err;
    });
}

function handleExpired() {
    if (handlingExpired) {
        return handlingExpired;
    }
    const s = readSession();
    if (!s) {
        return Promise.resolve(null);
    }
    const now = Date.now();
    const endedAt = Math.min(now, Number(s.expiresAt) || now);
    const durationSec = Math.max(0, Math.min(3600, Math.floor((endedAt - Number(s.startedAt || now)) / 1000)));
    const requestId = genRequestId();
    timer.stop();
    handlingExpired = cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: s.sessionId,
        requestId: requestId,
        reason: 'EXPIRED',
        elapsedSec: durationSec,
    }).then(function (sum) {
        clearSession();
        stopHeartbeat();
        storeSummary(sum);
        handlingExpired = null;
        return sum;
    }).catch(function () {
        const local = localFallbackSummary(Object.assign({}, s, { endedAt: endedAt }), durationSec);
        local.retryRequestId = requestId;
        storeSummary(local);
        clearSession();
        stopHeartbeat();
        handlingExpired = null;
        return local;
    });
    return handlingExpired;
}

// 关闭云同步 / 退出前强制收尾：停止心跳并尽量撤销服务端公开状态
function shutdownForCloudOff() {
    const s = readSession();
    stopWatchers();
    if (!s) {
        return Promise.resolve(null);
    }
    const now = Date.now();
    const endedAt = Math.min(now, Number(s.expiresAt) || now);
    const durationSec = Math.max(0, Math.min(3600, Math.floor((endedAt - Number(s.startedAt || now)) / 1000)));
    timer.stop();
    clearSession();
    return cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: s.sessionId,
        requestId: genRequestId(),
        reason: 'MANUAL',
        elapsedSec: durationSec,
    }).then(function (sum) {
        storeSummary(sum);
        return sum;
    }).catch(function () {
        const local = localFallbackSummary(Object.assign({}, s, { endedAt: endedAt }), durationSec);
        storeSummary(local);
        return local;
    });
}

function sendCheer(targetMemberId, code) {
    return cloud.call('/api/pk/squat/cheers/send', 'POST', {
        requestId: genRequestId(),
        targetMemberId: targetMemberId,
        code: code,
    });
}

/* ---------------- 全局轮询：心跳 + 收件箱 + 待确认结束重试 ---------------- */

let hbTimer = null;
let inboxTimer = null;
let inboxBusy = false;
let inboxFail = 0;
let handlingExpired = null;
let watchersOn = false;
let summaryListener = null;
let cheerListener = null;
let appVisible = true;

function setSummaryListener(fn) {
    summaryListener = fn || null;
}

function setCheerListener(fn) {
    cheerListener = fn || null;
}

function canPoll() {
    if (!appVisible || !watchersOn) {
        return false;
    }
    const cfg = cloud.readConfig();
    if (!cfg.enabled || !cfg.token) {
        return false;
    }
    return !!wx.getStorageSync('laleme_privacy_agreed');
}

function scheduleHeartbeat(delay) {
    if (hbTimer) {
        clearTimeout(hbTimer);
    }
    if (!watchersOn) {
        return;
    }
    hbTimer = setTimeout(function () {
        hbTimer = null;
        const s = readSession();
        if (!s || s.visibility !== 'PUBLIC' || !canPoll()) {
            scheduleHeartbeat(20000);
            return;
        }
        cloud.call('/api/pk/squat/heartbeat', 'POST', {
            sessionId: s.sessionId,
            revision: s.revision,
        }).then(function (res) {
            if (res && res.active === false) {
                return handleExpired();
            }
            return null;
        }).catch(function () {}).then(function () {
            scheduleHeartbeat(20000);
        });
    }, delay === undefined ? 20000 : delay);
}

function effectiveDelay(base, err) {
    if (err && err.httpStatus === 429 && err.retryAfterSec) {
        return Math.max(base, Number(err.retryAfterSec) * 1000 + 500);
    }
    if (!err) {
        return base;
    }
    const pow = Math.pow(2, Math.min(4, inboxFail));
    return Math.min(60000, base * pow);
}

function showCheerToast(items) {
    if (!items || !items.length) {
        return;
    }
    let text;
    if (items.length === 1) {
        const it = items[0];
        text = (it.nick || '拉友') + ' 递来好运签：' + cheerLabel(it.code);
    } else {
        text = '叮！收到 ' + items.length + ' 张好运签';
    }
    haptics.light();
    wx.showToast({ title: text, icon: 'none', duration: 2300 });
    if (cheerListener) {
        try {
            cheerListener(items);
        } catch (e) { /* ignore */ }
    }
}

function scheduleInbox(delay) {
    if (inboxTimer) {
        clearTimeout(inboxTimer);
    }
    if (!watchersOn) {
        return;
    }
    const base = activeLocal() ? 3500 : 20000;
    inboxTimer = setTimeout(function () {
        inboxTimer = null;
        if (!canPoll()) {
            scheduleInbox(base);
            return;
        }
        if (!activeLocal() && !isJoinedLocal()) {
            scheduleInbox(base);
            return;
        }
        if (inboxBusy) {
            scheduleInbox(base);
            return;
        }
        inboxBusy = true;
        const after = Number(wx.getStorageSync(ACK_KEY) || 0);
        cloud.call('/api/pk/squat/cheers/inbox?afterSeq=' + after + '&limit=20', 'GET')
            .then(function (res) {
                inboxFail = 0;
                const items = (res && res.items) || [];
                if (items.length) {
                    const lastSeq = Number(res.nextSeq || items[items.length - 1].seq || after);
                    showCheerToast(items);
                    return cloud.call('/api/pk/squat/cheers/ack', 'POST', { throughSeq: lastSeq })
                        .then(function (ar) {
                            if (ar && typeof ar.ackedSeq === 'number') {
                                wx.setStorageSync(ACK_KEY, ar.ackedSeq);
                            }
                        }).catch(function () {});
                }
                if (res && res.unreadCount === 0 && typeof res.ackedSeq === 'number') {
                    wx.setStorageSync(ACK_KEY, Math.max(after, res.ackedSeq));
                }
                return null;
            })
            .catch(function (err) {
                inboxFail += 1;
                if (err && err.httpStatus === 403) {
                    wx.setStorageSync(JOINED_KEY, 0);
                }
                scheduleInbox(effectiveDelay(base, err));
                return Promise.reject(err);
            })
            .then(function () {
                inboxBusy = false;
                if (inboxTimer === null) {
                    scheduleInbox(activeLocal() ? 3500 : 20000);
                }
            }, function () {
                inboxBusy = false;
            });
    }, delay === undefined ? base : delay);
}

function retryPendingEnd() {
    const sum = readPendingSummary();
    if (!sum || !sum.pendingEnd || !sum.sessionId) {
        return Promise.resolve(null);
    }
    if (!canPoll()) {
        return Promise.resolve(null);
    }
    return cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: sum.sessionId,
        requestId: sum.retryRequestId || genRequestId(),
        reason: 'MANUAL',
        elapsedSec: sum.durationSec || 0,
    }).then(function (serverSum) {
        storeSummary(serverSum);
        if (summaryListener) {
            try { summaryListener(serverSum); } catch (e) { /* ignore */ }
        }
        return serverSum;
    }).catch(function () {
        return null;
    });
}

function stopHeartbeat() {
    if (hbTimer) {
        clearTimeout(hbTimer);
        hbTimer = null;
    }
}

function clearLocalSession() {
    clearSession();
    timer.stop();
    stopHeartbeat();
}

// 退出 PK 榜后服务端已结束场次并清掉祈愿，本机同步清掉在线会话
function dropSessionOnLeave() {
    clearLocalSession();
    stopWatchers();
}

function startWatchers() {
    if (watchersOn) {
        return;
    }
    watchersOn = true;
    appVisible = true;
    scheduleHeartbeat(20000);
    scheduleInbox(activeLocal() ? 3500 : 20000);
}

function stopWatchers() {
    watchersOn = false;
    stopHeartbeat();
    if (inboxTimer) {
        clearTimeout(inboxTimer);
        inboxTimer = null;
    }
}

// App 回到前台：立刻心跳一次，恢复轮询，并补交断网时的待确认下线
function onAppShow() {
    appVisible = true;
    if (!wx.getStorageSync('laleme_privacy_agreed')) {
        return;
    }
    const cfg = cloud.readConfig();
    if (cfg.enabled && cfg.token) {
        startWatchers();
        const s = readSession();
        if (s && s.visibility === 'PUBLIC') {
            cloud.call('/api/pk/squat/heartbeat', 'POST', {
                sessionId: s.sessionId,
                revision: s.revision,
            }).then(function (res) {
                if (res && res.active === false) {
                    return handleExpired();
                }
                return null;
            }).catch(function () {});
        }
        retryPendingEnd();
    }
}

// App 进入后台：暂停轮询（心跳停，公开租约自然在 60 秒内过期，不长期暴露在线）
function onAppHide() {
    appVisible = false;
    stopWatchers();
}

module.exports = {
    CHEER_OPTIONS: CHEER_OPTIONS,
    cheerLabel: cheerLabel,
    agoText: agoText,
    genRequestId: genRequestId,
    readSession: readSession,
    hasLocalSession: hasLocalSession,
    activeLocal: activeLocal,
    elapsedSec: elapsedSec,
    elapsedText: elapsedText,
    readPendingSummary: readPendingSummary,
    clearSummary: clearSummary,
    markSummaryShown: markSummaryShown,
    markSaved: markSaved,
    isSaved: isSaved,
    consumeConsent: consumeConsent,
    markConsent: markConsent,
    setJoined: setJoined,
    isJoinedLocal: isJoinedLocal,
    getState: getState,
    start: start,
    setVisibility: setVisibility,
    endCurrent: endCurrent,
    handleExpired: handleExpired,
    shutdownForCloudOff: shutdownForCloudOff,
    dropSessionOnLeave: dropSessionOnLeave,
    sendCheer: sendCheer,
    adoptFromMe: adoptFromMe,
    retryPendingEnd: retryPendingEnd,
    startWatchers: startWatchers,
    stopWatchers: stopWatchers,
    onAppShow: onAppShow,
    onAppHide: onAppHide,
    setSummaryListener: setSummaryListener,
    setCheerListener: setCheerListener,
};
