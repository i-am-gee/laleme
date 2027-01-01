// 一起蹲（顺气池）+ 好运签：客户端状态、请求封装与全局心跳。
// 在线状态/好运签走独立实时接口，不混入记录同步；健康记录仍走本地 record-store + syncAfterWrite。
// 设计约定：
//   - 一起蹲不计入普通 timer.js 计时，只用本人会话时间戳；
//   - 收件箱不自动标读，只有用户明确点「本页标为已读」才提交 ack；
//   - 退榜 / 关闭云同步 / 注销都先走服务端清理，再清本机状态，弱网留可重试任务。

const cloud = require('./cloud.js');
const haptics = require('./haptics.js');

const SESSION_KEY = 'laleme_squat';
const SUMMARY_KEY = 'laleme_squat_summary';
const ACK_KEY = 'laleme_squat_ack';
const CONSENT_KEY = 'laleme_squat_consent';
const JOINED_KEY = 'laleme_pk_joined';
const SAVED_PREFIX = 'laleme_squat_saved_';
const REC_PREFIX = 'laleme_squat_rec_';
const TASK_KEY = 'laleme_squat_pending_task'; // { kind: 'leave'|'cloud_off'|'purge', stage: 'server'|'local' }
let epoch = 0; // 清理代次：清理开始后，之前发出的请求回包一律丢弃
const PENDING_START_KEY = 'laleme_squat_pending_start';
const PENDING_CHEER_KEY = 'laleme_squat_pending_cheer';

const CHEER_OPTIONS = [
    { code: 'FLOW', label: '羊眉吐气', tag: '顺气上上签' },
    { code: 'SMOOTH', label: '三羊开泰', tag: '开泰上上签' },
    { code: 'BREEZE', label: '羊羊得意', tag: '得意上上签' },
    { code: 'WATER', label: '多晒羊光', tag: '暖羊上上签' },
    { code: 'REST', label: '喜气羊羊', tag: '喜乐上上签' },
    { code: 'RELIEF', label: '羊年吉祥如意', tag: '吉祥上上签' },
];
const CHEER_LABEL = {};
CHEER_OPTIONS.forEach(function (o) { CHEER_LABEL[o.code] = o.label; });

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function genRequestId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function genRecordId() {
    return 'q' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function cheerLabel(code) {
    return CHEER_LABEL[code] || '三羊开泰';
}

function agoText(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s < 60) {
        return '刚刚';
    }
    if (s < 3600) {
        return Math.floor(s / 60) + ' 分钟前';
    }
    if (s < 86400) {
        return Math.floor(s / 3600) + ' 小时前';
    }
    if (s < 30 * 86400) {
        return Math.floor(s / 86400) + ' 天前';
    }
    const d = new Date(Date.now() - s * 1000);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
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

function isSummaryShown(sessionId) {
    return !!(sessionId && wx.getStorageSync(SAVED_PREFIX + 'shown_' + sessionId));
}

function markSummaryClosed(sessionId) {
    if (sessionId) {
        wx.setStorageSync(SAVED_PREFIX + 'closed_' + sessionId, 1);
        wx.setStorageSync(SAVED_PREFIX + 'shown_' + sessionId, 1);
    }
}

function isSummaryClosed(sessionId) {
    // 仅「明确关闭」才算关闭；已展示（shown）但未关闭/未保存仍保留待看入口
    return !!(sessionId && wx.getStorageSync(SAVED_PREFIX + 'closed_' + sessionId));
}

// 求当前公开会话立即续一次租约（失租后的「恢复公开」）
function heartbeatNow() {
    const s = readSession();
    if (!s || s.visibility !== 'PUBLIC' || s.ending) {
        return Promise.resolve(null);
    }
    const myEpoch = epoch;
    return cloud.call('/api/pk/squat/heartbeat', 'POST', {
        sessionId: s.sessionId,
        revision: s.revision,
    }).then(function (res) {
        if (stale(myEpoch) || hasPendingCleanup()) {
            return res;
        }
        if (res && res.active === false) {
            return handleExpired();
        }
        const cur = readSession();
        if (res && cur && cur.sessionId === s.sessionId && cur.visibility === 'PUBLIC') {
            cur.leaseUntil = Number(res.leaseUntil || cur.leaseUntil || 0);
            cur.leaseRemainMs = leaseRemain(cur.leaseUntil, res.serverTime);
            cur.leaseSeenAt = Date.now();
            writeSession(cur);
        }
        return res;
    });
}

function stale(e) {
    return e !== epoch;
}

function cleanupEpoch() {
    return epoch;
}

function abortedError() {
    const err = new Error('操作已取消');
    err.aborted = true;
    return err;
}

function markSaved(sessionId, recordId) {
    if (sessionId) {
        wx.setStorageSync(SAVED_PREFIX + sessionId, recordId || 1);
    }
}

function isSaved(sessionId) {
    return !!(sessionId && wx.getStorageSync(SAVED_PREFIX + sessionId));
}

// 为一起蹲小结预留独立的随机记录 ID（不把场次 ID 写进记录或云同步载荷）
function recordIdForSession(sessionId) {
    if (!sessionId) {
        return '';
    }
    const key = REC_PREFIX + sessionId;
    const cur = wx.getStorageSync(key);
    if (cur && typeof cur === 'string') {
        return cur;
    }
    const id = genRecordId();
    wx.setStorageSync(key, id);
    return id;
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

function getState(opts) {
    return cloud.call('/api/pk/squat/state', 'GET', undefined, opts);
}

function leaseRemain(leaseUntil, serverTime) {
    const end = Number(leaseUntil || 0);
    if (!end) {
        return 0;
    }
    const st = Number(serverTime || 0) || Date.now();
    return Math.max(0, end - st);
}

function adoptFromResponse(res) {
    if (hasPendingCleanup()) {
        // 清理任务期间不落地本地会话
        return res;
    }
    const visibility = res.visibility || (res.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
    const now = Date.now();
    const session = {
        sessionId: res.sessionId,
        startedAt: Number(res.startedAt),
        expiresAt: Number(res.expiresAt),
        visibility: visibility,
        revision: Number(res.revision || 1),
        leaseUntil: visibility === 'PUBLIC' ? Number(res.leaseUntil || 0) : 0,
        leaseRemainMs: visibility === 'PUBLIC' ? leaseRemain(res.leaseUntil, res.serverTime) : 0,
        leaseSeenAt: now,
    };
    writeSession(session);
    startWatchers();
    return res;
}

function adoptFromMe(me, serverTime, expectedEpoch) {
    if (!me || !me.sessionId || hasPendingCleanup()) {
        return null;
    }
    if (expectedEpoch !== undefined && expectedEpoch !== epoch) {
        return null;
    }
    const visibility = me.visibility || (me.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
    const now = Date.now();
    const session = {
        sessionId: me.sessionId,
        startedAt: Number(me.startedAt),
        expiresAt: Number(me.expiresAt),
        visibility: visibility,
        revision: Number(me.revision || 1),
        leaseUntil: visibility === 'PUBLIC' ? Number(me.leaseUntil || 0) : 0,
        leaseRemainMs: visibility === 'PUBLIC' ? leaseRemain(me.leaseUntil, serverTime) : 0,
        leaseSeenAt: now,
    };
    writeSession(session);
    startWatchers();
    return {
        sessionId: session.sessionId,
        state: me.state,
        visibility: visibility,
        startedAt: session.startedAt,
        expiresAt: session.expiresAt,
        leaseUntil: session.leaseUntil,
        revision: session.revision,
        unreadCount: me.unreadCount || 0,
    };
}

// 公开图形剩余有效期的本地时间戳（0 表示无租约）；用服务端下发的租约剩余时长 + 本机经过时间
function leaseEndsAt(session) {
    if (!session || session.visibility !== 'PUBLIC') {
        return 0;
    }
    if (typeof session.leaseRemainMs === 'number' && session.leaseSeenAt) {
        return Number(session.leaseSeenAt) + Number(session.leaseRemainMs);
    }
    return Number(session.leaseUntil || 0);
}

// 开蹲：弱网重试复用原 requestId；若服务端已有有效场次（session_active）自动接管
function start(visibility) {
    if (hasPendingCleanup()) {
        return Promise.reject(new Error('正在处理退出确认，请稍后再试'));
    }
    const vis = visibility === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC';
    let pending = wx.getStorageSync(PENDING_START_KEY);
    if (!pending || typeof pending !== 'object' || pending.visibility !== vis || !pending.requestId) {
        pending = { requestId: genRequestId(), visibility: vis, at: Date.now() };
        wx.setStorageSync(PENDING_START_KEY, pending);
    }
    const requestId = pending.requestId;
    const myEpoch = epoch;
    const aborted = function () {
        return stale(myEpoch) || hasPendingCleanup();
    };
    return cloud.call('/api/pk/squat/start', 'POST', {
        requestId: requestId,
        visibility: vis,
    }, { isCancelled: aborted }).then(function (res) {
        if (aborted()) {
            throw abortedError();
        }
        clearPendingStart(requestId);
        if (res && res.state === 'ENDED') {
            return res;
        }
        return adoptFromResponse(res);
    }).catch(function (err) {
        if (err && (err.aborted || err.cancelled)) {
            throw abortedError();
        }
        if (err && err.serverCode === 'session_active') {
            if (!aborted()) {
                clearPendingStart(requestId);
            }
            return getState({ isCancelled: aborted }).then(function (st) {
                if (aborted()) {
                    throw abortedError();
                }
                const me = st && st.me;
                if (st && st.joined && me && me.sessionId && me.state !== 'IDLE') {
                    const adopted = adoptFromMe(me, st.serverTime, myEpoch);
                    if (adopted) {
                        return adopted;
                    }
                }
                throw err;
            });
        }
        // 只有服务端明确拒绝（4xx）才清除未决编号；网络失败与 5xx 保留原编号重试
        if (!aborted() && err && err.fromServer && Number(err.httpStatus) < 500) {
            clearPendingStart(requestId);
        }
        throw err;
    }).catch(function (err) {
        if (err && err.cancelled) {
            throw abortedError();
        }
        throw err;
    });
}

// 只清除仍属于本次请求的未决编号，避免旧回包删掉后来新操作写入的编号
function clearPendingStart(requestId) {
    const cur = wx.getStorageSync(PENDING_START_KEY);
    if (cur && cur.requestId === requestId) {
        wx.removeStorageSync(PENDING_START_KEY);
    }
}

function clearPendingCheer(requestId) {
    const cur = wx.getStorageSync(PENDING_CHEER_KEY);
    if (cur && cur.requestId === requestId) {
        wx.removeStorageSync(PENDING_CHEER_KEY);
    }
}

function setVisibility(visibility) {
    const s = readSession();
    if (!s) {
        return Promise.reject(new Error('当前没有在蹲'));
    }
    const target = visibility === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC';
    const myEpoch = epoch;
    const aborted = function () {
        return stale(myEpoch) || hasPendingCleanup();
    };
    // 切隐身前先停止续租意图，等待服务端确认
    return cloud.call('/api/pk/squat/visibility', 'POST', {
        sessionId: s.sessionId,
        visibility: target,
        expectedRevision: s.revision,
        requestId: genRequestId(),
    }, { isCancelled: aborted }).then(function (res) {
        if (aborted()) {
            throw abortedError();
        }
        s.visibility = res.visibility;
        s.revision = Number(res.revision || s.revision);
        s.leaseUntil = res.visibility === 'PUBLIC' ? Number(res.leaseUntil || 0) : 0;
        s.leaseRemainMs = res.visibility === 'PUBLIC' ? leaseRemain(res.leaseUntil, res.serverTime) : 0;
        s.leaseSeenAt = Date.now();
        writeSession(s);
        if (s.visibility === 'PUBLIC') {
            startWatchers();
            scheduleHeartbeat(200);
        } else {
            scheduleHeartbeat(20000);
        }
        return res;
    }).catch(function (err) {
        if (err && err.cancelled) {
            throw abortedError();
        }
        throw err;
    });
}

function localFallbackSummary(s, durationSec, endReason) {
    const sec = Math.max(0, Math.min(3600, Number(durationSec) || 0));
    return {
        sessionId: s.sessionId,
        state: 'ENDED',
        endReason: endReason || 'MANUAL',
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
    const myEpoch = epoch;
    s.ending = true;
    s.endedAt = endedAt;
    s.durationSec = durationSec;
    writeSession(s);
    stopHeartbeat();
    return cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: s.sessionId,
        requestId: requestId,
        reason: 'MANUAL',
        elapsedSec: durationSec,
    }).then(function (sum) {
        if (stale(myEpoch) || hasPendingCleanup()) {
            return sum;
        }
        clearSession();
        storeSummary(sum);
        return sum;
    }).catch(function (err) {
        if (stale(myEpoch) || hasPendingCleanup()) {
            throw err;
        }
        const local = localFallbackSummary(s, durationSec, 'MANUAL');
        local.retryRequestId = requestId;
        storeSummary(local);
        clearSession();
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
    const myEpoch = epoch;
    stopHeartbeat();
    handlingExpired = cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: s.sessionId,
        requestId: requestId,
        reason: 'EXPIRED',
        elapsedSec: durationSec,
    }).then(function (sum) {
        if (handlingExpired === promiseRef) {
            handlingExpired = null;
        }
        if (stale(myEpoch) || hasPendingCleanup()) {
            return sum;
        }
        clearSession();
        storeSummary(sum);
        return sum;
    }).catch(function () {
        if (handlingExpired === promiseRef) {
            handlingExpired = null;
        }
        if (stale(myEpoch) || hasPendingCleanup()) {
            return null;
        }
        const local = localFallbackSummary(Object.assign({}, s, { endedAt: endedAt }), durationSec, 'EXPIRED');
        local.retryRequestId = requestId;
        storeSummary(local);
        clearSession();
        return local;
    });
    const promiseRef = handlingExpired;
    return handlingExpired;
}

// 好运签：网络超时保留原编号，同对象同签重试复用；换对象或换签生成新编号
function sendCheer(targetMemberId, code) {
    if (hasPendingCleanup()) {
        return Promise.reject(new Error('正在处理退出确认，请稍后再试'));
    }
    let pending = wx.getStorageSync(PENDING_CHEER_KEY);
    let requestId;
    if (pending && typeof pending === 'object' && pending.targetMemberId === targetMemberId
        && pending.code === code && pending.requestId) {
        // 同一未决意图（同对象同签面）一直复用原编号，直到结果明确
        requestId = pending.requestId;
    } else {
        requestId = genRequestId();
        wx.setStorageSync(PENDING_CHEER_KEY, {
            requestId: requestId,
            targetMemberId: targetMemberId,
            code: code,
            at: Date.now(),
        });
    }
    const myEpoch = epoch;
    const aborted = function () {
        return stale(myEpoch) || hasPendingCleanup();
    };
    return cloud.call('/api/pk/squat/cheers/send', 'POST', {
        requestId: requestId,
        targetMemberId: targetMemberId,
        code: code,
    }, { isCancelled: aborted }).then(function (res) {
        if (aborted()) {
            throw abortedError();
        }
        clearPendingCheer(requestId);
        return res;
    }).catch(function (err) {
        if (err && (err.aborted || err.cancelled)) {
            throw abortedError();
        }
        // 仅服务端明确拒绝（4xx）清除编号；网络失败与 5xx 可能已提交，保留原编号避免重复扣额度
        if (!aborted() && err && err.fromServer && Number(err.httpStatus) < 500) {
            clearPendingCheer(requestId);
        }
        throw err;
    });
}

function fetchInbox(afterSeq, limit, opts) {
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    let qs = '?limit=' + lim;
    if (afterSeq !== undefined && afterSeq !== null && afterSeq !== '') {
        qs = '?afterSeq=' + (Number(afterSeq) || 0) + '&limit=' + lim;
    }
    return cloud.call('/api/pk/squat/cheers/inbox' + qs, 'GET', undefined, opts);
}

// 收件箱历史（新）：全部已读/未读签，按时间从近到远（seq 倒序），beforeSeq 翻更早一页
function fetchInboxHistory(beforeSeq, limit, opts) {
    const lim = Math.max(1, Math.min(50, Number(limit) || 20));
    let qs = '?order=desc&limit=' + lim;
    if (beforeSeq !== undefined && beforeSeq !== null && beforeSeq !== '') {
        qs += '&beforeSeq=' + (Number(beforeSeq) || 0);
    }
    return cloud.call('/api/pk/squat/cheers/inbox' + qs, 'GET', undefined, opts);
}

// 用户明确确认「本页标为已读」才提交
function ackInbox(throughSeq) {
    const seq = Number(throughSeq) || 0;
    if (seq <= 0) {
        return Promise.resolve(null);
    }
    if (hasPendingCleanup()) {
        return Promise.reject(abortedError());
    }
    const myEpoch = epoch;
    const aborted = function () {
        return stale(myEpoch) || hasPendingCleanup();
    };
    return cloud.call('/api/pk/squat/cheers/ack', 'POST', { throughSeq: seq }, { isCancelled: aborted })
        .then(function (ar) {
            // 清理开始/完成后不得再把已读游标写回本机
            if (aborted()) {
                throw abortedError();
            }
            if (ar && typeof ar.ackedSeq === 'number') {
                const prev = Number(wx.getStorageSync(ACK_KEY) || 0);
                wx.setStorageSync(ACK_KEY, Math.max(prev, ar.ackedSeq));
            }
            return ar;
        })
        .catch(function (err) {
            if (err && err.cancelled) {
                throw abortedError();
            }
            throw err;
        });
}

function readAck() {
    return Number(wx.getStorageSync(ACK_KEY) || 0);
}

/* ---------------- 退榜 / 关闭云同步 / 待确认清理 ---------------- */

let cleanupListener = null;
const cleanupSubs = [];
let notifyCleanupListener = null;

function setCleanupListener(fn) {
    cleanupListener = fn || null;
}

// 追加式监听（可多个页面/模块各自订阅清理完成），返回解绑函数；与 setCleanupListener 并存不冲突
function addCleanupListener(fn) {
    if (typeof fn !== 'function') {
        return function () {};
    }
    cleanupSubs.push(fn);
    return function () {
        const i = cleanupSubs.indexOf(fn);
        if (i >= 0) {
            cleanupSubs.splice(i, 1);
        }
    };
}

function notifyCleanupListenerImpl(kind) {
    if (cleanupListener) {
        try { cleanupListener(kind); } catch (e) { /* ignore */ }
    }
    cleanupSubs.slice().forEach(function (fn) {
        try { fn(kind); } catch (e) { /* ignore */ }
    });
}
notifyCleanupListener = notifyCleanupListenerImpl;

function listSquatKeys() {
    // 枚举失败必须抛错：不能把「读不到键」当成「没有键」而误报清理完成
    const info = wx.getStorageInfoSync();
    const keys = (info && info.keys) || [];
    return keys.filter(function (k) {
        if (k === TASK_KEY) {
            return false; // 待确认任务由收尾流程显式清除
        }
        return k.indexOf('laleme_squat') === 0 || k === JOINED_KEY || k === 'laleme_squat_pending_leave';
    });
}

const TASK_RANK = { leave: 1, cloud_off: 2, purge: 3 };

function readTask() {
    const t = wx.getStorageSync(TASK_KEY);
    if (t && typeof t === 'object' && t.kind) {
        return t;
    }
    // 兼容上一版只存字符串的待确认任务键
    const legacy = wx.getStorageSync('laleme_squat_pending_leave');
    if (legacy) {
        const kind = legacy === 'cloud_off' ? 'cloud_off' : 'leave';
        const migrated = { id: 'legacy-' + kind, kind: kind, stage: 'server' };
        try {
            wx.setStorageSync(TASK_KEY, migrated);
            wx.removeStorageSync('laleme_squat_pending_leave');
        } catch (e) {
            // 写入迁移失败时仍按内存对象处理
        }
        return migrated;
    }
    return null;
}

function writeTask(task) {
    wx.setStorageSync(TASK_KEY, task);
}

function sameTask(a, b) {
    return !!(a && b && a.id === b.id && a.kind === b.kind);
}

function hasPendingCleanup() {
    return !!readTask();
}

// 待确认清理任务的类型：'leave' 退出 PK 榜 | 'cloud_off' 关闭云同步 | 'purge' 删除云端数据 | '' 无
function pendingCleanupKind() {
    const t = readTask();
    return t && typeof t.kind === 'string' ? t.kind : '';
}

// 服务端清理确认后调用：只清本机一起蹲相关缓存，不动健康记录与云端记录副本
function purgeLocalSquat() {
    clearPendingMarkersOnly();
    const keys = listSquatKeys();
    let failed = false;
    keys.forEach(function (k) {
        try {
            wx.removeStorageSync(k);
        } catch (e) {
            failed = true;
        }
    });
    try {
        setJoined(false);
    } catch (e) {
        failed = true;
    }
    stopWatchers();
    if (handlingExpired) {
        handlingExpired = null;
    }
    if (failed) {
        throw new Error('本机缓存未清理干净');
    }
}

function clearPendingMarkersOnly() {
    wx.removeStorageSync(PENDING_START_KEY);
    wx.removeStorageSync(PENDING_CHEER_KEY);
}

function syncDisable() {
    const sync = require('./sync.js');
    return Promise.resolve(sync.disable());
}

// 本机收尾阶段：清本机顺气池缓存 →（关云/注销）写云配置；全部成功后才移除持久任务
function finishLocal(task) {
    purgeLocalSquat();
    if (task.kind === 'purge') {
        cloud.writeConfig({ token: '', cursor: 0, cursorId: '', seqCursor: 0, seqCursorId: '', lastSync: 0 });
        return syncDisable();
    }
    if (task.kind === 'cloud_off') {
        return syncDisable();
    }
    return Promise.resolve();
}

function runServerStep(task) {
    if (task.kind === 'purge') {
        return cloud.call('/api/account', 'DELETE');
    }
    return cloud.call('/api/pk/leave', 'POST', {});
}

let advancing = null;
let rerunRequested = false;

// 持久清理任务推进：同一时间只推进一个；推进期间收到的新请求（任务升级/网络恢复/重复触发）
// 会被记下，在当前一轮结束后重新读取最新任务继续推进，避免新任务停在 server 阶段。
function advanceTask() {
    if (advancing) {
        rerunRequested = true;
        return advancing;
    }
    // 按任务身份推进：同级重复触发时若任务已完成并移除，直接保留本轮成功结果，不再空跑一轮；
    // 更高优先级任务替换（cur 存在且为新任务）则在本轮内继续推进新任务；释放 advancing 与检查
    // rerunRequested 在同一个同步片段内完成，不留窗口。
    const step = function (task) {
        return advanceTaskInner().then(function (v) {
            const cur = readTask();
            if (rerunRequested) {
                rerunRequested = false;
                if (!cur) {
                    // 任务已被本轮完成移除：同级重复触发不再空跑，返回本轮结果（有任务且已清空=成功）
                    advancing = null;
                    return !!task;
                }
                // 出现了新任务/更高优先级任务：继续推进它，结果以新任务为准
                return step(cur);
            }
            const ok = !cur ? !!task : !!v;
            advancing = null;
            return ok;
        }, function () {
            const cur = readTask();
            if (rerunRequested && cur) {
                rerunRequested = false;
                return step(cur);
            }
            rerunRequested = false;
            advancing = null;
            return false;
        });
    };
    advancing = step(readTask());
    return advancing;
}

function advanceTaskInner() {
    const task = readTask();
    if (!task) {
        return Promise.resolve(false);
    }
    if (task.stage === 'server') {
        return Promise.resolve().then(function () {
            return runServerStep(task);
        }).then(function () {
            const cur = readTask();
            if (!sameTask(cur, task)) {
                return false; // 期间任务被替换：不覆盖新任务
            }
            const next = { id: task.id, kind: task.kind, stage: 'local' };
            writeTask(next);
            return localStep(next);
        }).catch(function () {
            return false; // 服务端未确认：保留 server 阶段
        });
    }
    return localStep(task);
}

function localStep(task) {
    return Promise.resolve().then(function () {
        return finishLocal(task);
    }).then(function () {
        const cur = readTask();
        if (!sameTask(cur, task)) {
            return false; // 任务身份已变：保留新任务
        }
        wx.removeStorageSync(TASK_KEY);
        notifyCleanupListener(task.kind);
        return true;
    }).catch(function () {
        // 本机收尾任一步失败：任务保持在 local 阶段，不报告成功
        return false;
    });
}

// 开启清理任务：递增代次作废旧回包，冻结监听与心跳，落盘持久任务。
// 已有同级或更强任务时不覆盖（purge > cloud_off > leave）。
function beginCleanup(kind) {
    epoch += 1;
    stopWatchers();
    stopHeartbeat();
    handlingExpired = null;
    const cur = readTask();
    if (cur && (TASK_RANK[cur.kind] || 0) >= (TASK_RANK[kind] || 0)) {
        return cur;
    }
    const task = { id: genRequestId(), kind: kind, stage: 'server' };
    writeTask(task);
    return task;
}

// 退出 PK 榜（服务端确认后清本机状态；弱网留下待确认清理任务）
function leavePk() {
    try {
        beginCleanup('leave');
    } catch (e) {
        return Promise.reject(e);
    }
    return advanceTask().then(function (ok) {
        if (!ok) {
            throw new Error('退出正在确认中，请稍后重试');
        }
        return true;
    });
}

// 关闭云同步：先走退榜清理（服务端确认），再关闭本机云同步
function leaveForCloudOff() {
    try {
        beginCleanup('cloud_off');
    } catch (e) {
        return Promise.reject(e);
    }
    return advanceTask().then(function (ok) {
        if (!ok) {
            throw new Error('关闭正在确认中，请稍后重试');
        }
        return true;
    });
}

// 注销（删除云端数据）：服务端删除全部数据 → 清本机顺气池缓存与云端令牌/同步开关
function purgeAccount() {
    try {
        beginCleanup('purge');
    } catch (e) {
        return Promise.reject(e);
    }
    return advanceTask().then(function (ok) {
        if (!ok) {
            throw new Error('删除正在确认中，请稍后重试');
        }
        return true;
    });
}

function retryPendingCleanup() {
    return advanceTask();
}

/* ---------------- 网络恢复自动重试待确认清理 ---------------- */

let networkBound = false;

function initNetworkRetry() {
    if (networkBound || typeof wx === 'undefined' || typeof wx.onNetworkStatusChange !== 'function') {
        return;
    }
    networkBound = true;
    wx.onNetworkStatusChange(function (res) {
        if (res && res.isConnected && hasPendingCleanup()) {
            retryPendingCleanup();
        }
    });
}

/* ---------------- 全局心跳：只为本人公开会话续租 + 待确认结束重试 ---------------- */

let hbTimer = null;
let handlingExpired = null;
let watchersOn = false;
let summaryListener = null;
let appVisible = true;

function setSummaryListener(fn) {
    summaryListener = fn || null;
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
        hbTimer = null;
    }
    if (!watchersOn) {
        return;
    }
    hbTimer = setTimeout(function () {
        hbTimer = null;
        const s = readSession();
        if (!s || s.ending || s.visibility !== 'PUBLIC' || !canPoll() || hasPendingCleanup()) {
            scheduleHeartbeat(20000);
            return;
        }
        const myEpoch = epoch;
        cloud.call('/api/pk/squat/heartbeat', 'POST', {
            sessionId: s.sessionId,
            revision: s.revision,
        }).then(function (res) {
            if (stale(myEpoch) || hasPendingCleanup()) {
                return null;
            }
            if (res && res.active === false) {
                return handleExpired();
            }
            if (res && res.active === true && !res.hidden) {
                const cur = readSession();
                if (cur && cur.sessionId === s.sessionId && cur.visibility === 'PUBLIC') {
                    cur.leaseUntil = Number(res.leaseUntil || cur.leaseUntil || 0);
                    cur.leaseRemainMs = leaseRemain(cur.leaseUntil, res.serverTime);
                    cur.leaseSeenAt = Date.now();
                    writeSession(cur);
                }
            }
            return null;
        }).catch(function () {}).then(function () {
            scheduleHeartbeat(20000);
        });
    }, delay === undefined ? 20000 : delay);
}

function stopHeartbeat() {
    if (hbTimer) {
        clearTimeout(hbTimer);
        hbTimer = null;
    }
}

function retryPendingEnd() {
    const sum = readPendingSummary();
    if (!sum || !sum.pendingEnd || !sum.sessionId) {
        return Promise.resolve(null);
    }
    if (!canPoll() || hasPendingCleanup()) {
        return Promise.resolve(null);
    }
    const myEpoch = epoch;
    return cloud.call('/api/pk/squat/end', 'POST', {
        sessionId: sum.sessionId,
        requestId: sum.retryRequestId || genRequestId(),
        reason: 'MANUAL',
        elapsedSec: sum.durationSec || 0,
    }).then(function (serverSum) {
        if (stale(myEpoch) || hasPendingCleanup()) {
            return serverSum;
        }
        storeSummary(serverSum);
        if (summaryListener) {
            try { summaryListener(serverSum); } catch (e) { /* ignore */ }
        }
        return serverSum;
    }).catch(function () {
        return null;
    });
}

function clearLocalSession() {
    clearSession();
    stopHeartbeat();
}

function startWatchers() {
    if (watchersOn) {
        return;
    }
    watchersOn = true;
    appVisible = true;
    scheduleHeartbeat(20000);
}

function stopWatchers() {
    watchersOn = false;
    stopHeartbeat();
}

// App 回到前台：优先补办退出/关云待确认清理；其次续租、恢复轮询、补交待确认结束
function onAppShow() {
    appVisible = true;
    if (hasPendingCleanup()) {
        // 退出/关云/注销的待确认清理优先于任何会话恢复与普通同步
        retryPendingCleanup().then(function (done) {
            if (done) {
                resumeAfterCleanup();
            }
        });
        return;
    }
    if (!wx.getStorageSync('laleme_privacy_agreed')) {
        return;
    }
    const cfg = cloud.readConfig();
    if (!cfg.enabled || !cfg.token) {
        return;
    }
    resumeAfterCleanup();
}

function resumeAfterCleanup() {
    const cfg = cloud.readConfig();
    if (!cfg.enabled || !cfg.token || hasPendingCleanup()) {
        return;
    }
    const myEpoch = epoch;
    const s = readSession();
    if (s && !s.ending && Number(s.expiresAt || 0) <= Date.now()) {
        handleExpired().then(function (sum) {
            if (summaryListener) {
                try { summaryListener(sum); } catch (e) { /* ignore */ }
            }
        }).catch(function () {});
    }
    startWatchers();
    const cur = readSession();
    if (cur && cur.visibility === 'PUBLIC' && !cur.ending) {
        cloud.call('/api/pk/squat/heartbeat', 'POST', {
            sessionId: cur.sessionId,
            revision: cur.revision,
        }).then(function (res) {
            if (stale(myEpoch) || hasPendingCleanup()) {
                return null;
            }
            if (res && res.active === false) {
                return handleExpired();
            }
            if (res && res.active === true && !res.hidden) {
                const s2 = readSession();
                if (s2 && s2.sessionId === cur.sessionId && s2.visibility === 'PUBLIC') {
                    s2.leaseUntil = Number(res.leaseUntil || s2.leaseUntil || 0);
                    s2.leaseRemainMs = leaseRemain(s2.leaseUntil, res.serverTime);
                    s2.leaseSeenAt = Date.now();
                    writeSession(s2);
                }
            }
            return null;
        }).catch(function () {});
    }
    retryPendingEnd();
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
    leaseEndsAt: leaseEndsAt,
    readPendingSummary: readPendingSummary,
    clearSummary: clearSummary,
    markSummaryShown: markSummaryShown,
    isSummaryShown: isSummaryShown,
    markSummaryClosed: markSummaryClosed,
    isSummaryClosed: isSummaryClosed,
    cacheSummary: storeSummary,
    heartbeatNow: heartbeatNow,
    markSaved: markSaved,
    isSaved: isSaved,
    recordIdForSession: recordIdForSession,
    consumeConsent: consumeConsent,
    markConsent: markConsent,
    setJoined: setJoined,
    isJoinedLocal: isJoinedLocal,
    getState: getState,
    start: start,
    setVisibility: setVisibility,
    endCurrent: endCurrent,
    handleExpired: handleExpired,
    leavePk: leavePk,
    leaveForCloudOff: leaveForCloudOff,
    purgeAccount: purgeAccount,
    hasPendingCleanup: hasPendingCleanup,
    pendingCleanupKind: pendingCleanupKind,
    retryPendingCleanup: retryPendingCleanup,
    purgeLocalSquat: purgeLocalSquat,
    cleanupEpoch: cleanupEpoch,
    initNetworkRetry: initNetworkRetry,
    sendCheer: sendCheer,
    fetchInbox: fetchInbox,
    fetchInboxHistory: fetchInboxHistory,
    ackInbox: ackInbox,
    readAck: readAck,
    adoptFromMe: adoptFromMe,
    retryPendingEnd: retryPendingEnd,
    startWatchers: startWatchers,
    stopWatchers: stopWatchers,
    onAppShow: onAppShow,
    onAppHide: onAppHide,
    setSummaryListener: setSummaryListener,
    setCleanupListener: setCleanupListener,
    addCleanupListener: addCleanupListener,
    clearLocalSession: clearLocalSession,
};
