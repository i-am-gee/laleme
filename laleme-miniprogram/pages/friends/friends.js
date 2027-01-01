const cloud = require('../../utils/cloud.js');
const sync = require('../../utils/sync.js');
const squat = require('../../utils/squat.js');
const subscribe = require('../../utils/subscribe.js');
const haptics = require('../../utils/haptics.js');
const { getNavTop } = require('../../utils/nav.js');
const theme = require('../../utils/theme.js');
const invite = require('../../utils/invite.js');
const pkSign = require('../../utils/pk-sign.js');

const TIER_ICON_BY_LEVEL = [
    '/assets/rank/bronze.png',
    '/assets/rank/silver.png',
    '/assets/rank/gold.png',
    '/assets/rank/platinum.png',
    '/assets/rank/diamond.png',
    '/assets/rank/star.png',
    '/assets/rank/king.png',
];

const CHEER_TAG = {};
squat.CHEER_OPTIONS.forEach(function (o) { CHEER_TAG[o.code] = o.tag; });

function cheerOptionsOf(selected) {
    return squat.CHEER_OPTIONS.map(function (o) {
        return { code: o.code, label: o.label, tag: o.tag, selected: o.code === selected };
    });
}

// 服务端能力记忆：新聚合接口（/api/pk/view、/api/pk/cheers/status）明确 404 时，
// 本次会话（同一服务地址 + 令牌，5 分钟内）改走旧接口，避免旧服务端上每次请求都先吃一次 404。
let pkApiCap = { key: '', legacyBoard: false, legacyCheer: false, at: 0 };

function pkCapability() {
    let cfg = {};
    try {
        cfg = cloud.readConfig() || {};
    } catch (e) {
        cfg = {};
    }
    const key = String(cfg.baseUrl || '') + '|' + String(cfg.token || '');
    const now = Date.now();
    if (pkApiCap.key !== key || now - pkApiCap.at > 5 * 60 * 1000) {
        pkApiCap = { key: key, legacyBoard: false, legacyCheer: false, at: now };
    }
    return pkApiCap;
}

function sessionKeyOf() {
    try {
        const cfg = cloud.readConfig() || {};
        return String(cfg.baseUrl || '') + '|' + String(cfg.mode || '') + '|' + String(cfg.token || '') + '|' + (cfg.enabled ? '1' : '0');
    } catch (e) {
        return '';
    }
}

// 响应结构校验：只有完整合约才按新接口/旧接口处理；畸形响应走降级或报错，不再被误当成空榜/未加入
function isFiniteNum(n) {
    return typeof n === 'number' && isFinite(n);
}
function isCountNum(n) {
    return isFiniteNum(n) && n >= 0;
}
function isNonEmptyStr(s) {
    return typeof s === 'string' && s.length > 0;
}
function validServerTime(t) {
    return isFiniteNum(t) && t > 0;
}
function isBoardMe(me) {
    return !!me && typeof me === 'object'
        && isNonEmptyStr(me.memberId)
        && typeof me.nick === 'string'
        && typeof me.tierName === 'string'
        && isFiniteNum(me.tierLevel)
        && isFiniteNum(me.streak)
        && typeof me.todayDone === 'boolean';
}
function isBoardRow(u) {
    return !!u && typeof u === 'object'
        && isNonEmptyStr(u.memberId)
        && typeof u.nick === 'string'
        && isFiniteNum(u.rank) && u.rank >= 0
        && isFiniteNum(u.weekDays) && u.weekDays >= 0
        && typeof u.tierName === 'string'
        && isFiniteNum(u.tierLevel)
        && typeof u.todayDone === 'boolean'
        && typeof u.isMe === 'boolean';
}
function isCheerMember(m) {
    return !!m && typeof m === 'object'
        && isNonEmptyStr(m.memberId)
        && isFiniteNum(m.receivedCount) && m.receivedCount >= 0
        && isFiniteNum(m.cheersRemaining)
        && isFiniteNum(m.nextCheerAt) && m.nextCheerAt >= 0;
}
function isCheerMe(me) {
    return !!me && typeof me === 'object'
        && isNonEmptyStr(me.memberId)
        && isFiniteNum(me.receivedCount) && me.receivedCount >= 0
        && isFiniteNum(me.unreadCount) && me.unreadCount >= 0;
}
function isCheersState(ch) {
    if (!ch || typeof ch !== 'object' || !Array.isArray(ch.members) || !isCheerMe(ch.me)) {
        return false;
    }
    if (ch.members.length === 0 || !ch.members.every(isCheerMember)) {
        return false;
    }
    const seen = {};
    for (let i = 0; i < ch.members.length; i += 1) {
        const id = ch.members[i].memberId;
        if (seen[id]) {
            return false;
        }
        seen[id] = true;
    }
    return !!seen[ch.me.memberId];
}
// 榜单行一致性：非空、成员唯一、恰好一行 isMe 且与 me.memberId 一致、myRank 与该行 rank 一致、count 不小于展示行数
function isConsistentBoardRows(list, me, myRank, count) {
    if (!Array.isArray(list) || list.length === 0 || !list.every(isBoardRow) || count < list.length) {
        return false;
    }
    const seen = {};
    let meRow = null;
    for (let i = 0; i < list.length; i += 1) {
        const u = list[i];
        if (seen[u.memberId]) {
            return false;
        }
        seen[u.memberId] = u;
        if (u.isMe) {
            if (meRow) {
                return false;
            }
            meRow = u;
        }
    }
    if (!meRow || !isBoardMe(me) || meRow.memberId !== me.memberId) {
        return false;
    }
    return myRank === meRow.rank;
}
function isViewResponse(res) {
    if (!res || res.version !== 1 || typeof res.joined !== 'boolean' || !validServerTime(res.serverTime)
        || !isCountNum(res.count) || !isCountNum(res.limit) || res.limit <= 0
        || !res.board || !isCountNum(res.board.myRank) || !isBoardMe(res.board.me)
        || !Array.isArray(res.board.list)) {
        return false;
    }
    if (!res.joined) {
        return res.board.myRank === 0 && res.board.list.length === 0 && res.cheers === null;
    }
    if (!isConsistentBoardRows(res.board.list, res.board.me, res.board.myRank, res.count)) {
        return false;
    }
    if (!isCheersState(res.cheers) || res.cheers.members.length !== res.board.list.length) {
        return false;
    }
    const boardIds = {};
    for (let i = 0; i < res.board.list.length; i += 1) {
        boardIds[res.board.list[i].memberId] = true;
    }
    return res.cheers.members.every(function (m) { return !!boardIds[m.memberId]; });
}
function isStatusResponse(res) {
    if (!res || res.version !== 1 || typeof res.joined !== 'boolean' || !validServerTime(res.serverTime)) {
        return false;
    }
    if (!res.joined) {
        return res.cheers === null;
    }
    return isCheersState(res.cheers);
}
function isLegacyBoardResponse(res) {
    if (!res || typeof res.joined !== 'boolean' || !isCountNum(res.count) || !isCountNum(res.limit) || res.limit <= 0
        || !isCountNum(res.myRank) || !Array.isArray(res.list) || !isBoardMe(res.me)) {
        return false;
    }
    if (!res.joined) {
        return res.myRank === 0 && res.list.length === 0;
    }
    return isConsistentBoardRows(res.list, res.me, res.myRank, res.count);
}
function isLegacyStateResponse(st) {
    if (!st || typeof st !== 'object' || typeof st.joined !== 'boolean' || !validServerTime(st.serverTime)) {
        return false;
    }
    if (!st.joined) {
        return true;
    }
    // 很旧的服务端没有一起蹲状态字段：保留「榜单可用、签不可用」的降级路径
    if (st.boardSquatVersion === undefined) {
        return true;
    }
    return isCheersState({ members: st.members, me: st.me });
}
function isAuthFailure(err) {
    return !!(err && (err.authFail || err.httpStatus === 401 || err.serverCode === 'session_stale'
        || err.serverCode === 'reauth_required' || err.serverCode === 'account_deleted'));
}

Page({
    data: {
        xmas: false,
        navTop: 72,
        ready: false,
        boardError: false,
        cloudOff: false,
        cloudEnabled: true,
        cloudSuspended: false,
        joined: false,
        count: 0,
        limit: 100,
        list: [],
        myRank: 0,
        me: { nick: '我', tierName: '未定级', streak: 0, todayDone: false, tierLevel: -1 },
        meIcon: '/assets/rank/none.png',
        quota: 0,
        friendNotify: true,
        canShare: false,
        sheetOpen: false,
        sheetPending: false,
        sheetNick: '',
        sheetNickInit: '',
        sheetReady: false,
        sheetFocus: false,

        /* ---------- PK 签（个人签文：本地先存，云端恢复） ---------- */
        meSign: '',
        meSignDirty: false,
        signSheetOpen: false,
        signDraft: '',
        signDraftLen: 0,
        signSaving: false,
        signHint: '',

        /* ---------- 好运签（榜单行尾「签」） ---------- */
        cheerOk: false,
        cheerUnavailable: false,
        receivedCount: 0,
        inboxUnread: 0,
        cleanupPending: false,
        cleanupText: '',

        cheerSheet: false,
        cheerTarget: null,
        cheerOptions: cheerOptionsOf(''),
        cheerCode: '',
        cheerSending: false,
        cheerQuotaText: '',
        cheerCanSend: false,
        cheerBtnText: '递出好运签',

        inboxSheet: false,
        inboxLoading: false,
        inboxError: '',
        inboxItems: [],
        inboxHasMore: false,
        inboxCanAck: false,
        inboxAckText: '已标为已读',
        inboxAckSeq: 0,
        inboxAcking: false,
        inboxUnreadHint: '',

        wishFlight: { show: false, label: '', nick: '' },
    },

    onLoad(options) {
        // 分享落地：捕获邀请来源 ref/ch（PK 榜分享卡片带 ref/ch 参数）
        invite.capture(options, 'friends');
        const self = this;
        const rawSetData = this.setData.bind(this);
        this.setData = function (patch, cb) {
            return rawSetData(patch, function () {
                if (patch && ('sheetOpen' in patch || 'cheerSheet' in patch || 'inboxSheet' in patch)) {
                    self._syncTabBar();
                }
                if (typeof cb === 'function') {
                    cb();
                }
            });
        };
        this.setData({ navTop: getNavTop() });
        this._signPromise = null;
        this._signDraftTouched = false;
        this._loadSignLocal();
        this._visible = false;
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this._stateSeenAt = 0;
        this._serverTime = 0;
        this._inboxGen = 0;
        this._inboxAcked = 0;
        this._stateEpoch = undefined;
        // 页面数据代次：退出/清理/确认未加入/重新进入时递增，用来作废在途榜单与状态回包
        this._boardEpoch = 0;
        this._boardQuietBusy = false;
        this._boardQuietDirty = false;
        this._boardQuietSeq = 0;
        this._stateSeq = 0;
        this._lastStateTime = 0;
        this._inboxReadSeq = 0;
        this._inboxBusy = false;
        this._remindAt = 0;
        this._sessionKey = '';
        this._leaving = false;
        this._needBoardAfterSync = false;
        this._syncNotifySeq = 0;
        this._syncRetryMs = 0;
        this._syncRefreshTimer = null;
        try {
            const that = this;
            this._syncOff = sync.onSyncDone(function (info) {
                if (!info || !that._visible) {
                    return;
                }
                // 只在确有本机写入或拉取变更时补一次榜单校验，普通前台同步不触发整榜重拉
                if (!(info.fromWrite || info.added || info.updated || info.removed)) {
                    return;
                }
                // 首屏确认期间先记待刷新，确认已加入后合并补拉
                that._syncNotifySeq = (that._syncNotifySeq || 0) + 1;
                that._needBoardAfterSync = true;
                that._syncRetryMs = 0;
                that._scheduleSyncRefresh();
            });
        } catch (e) {
            this._syncOff = null;
        }
        try {
            const that = this;
            this._cleanupOff = squat.addCleanupListener(function () {
                if (!that._visible || that._leaving) {
                    return;
                }
                that.invalidateBoard();
                that.onShow();
            });
        } catch (e) {
            this._cleanupOff = null;
        }
    },

    _scheduleSyncRefresh(delay) {
        const that = this;
        if (this._syncRefreshTimer) {
            clearTimeout(this._syncRefreshTimer);
            this._syncRefreshTimer = null;
        }
        if (!this._needBoardAfterSync || !this._visible || !this.data.joined || !this.data.ready || !this.data.cloudEnabled) {
            return;
        }
        const wait = typeof delay === 'number' && delay >= 0 ? delay : 260;
        this._syncRefreshTimer = setTimeout(function () {
            that._syncRefreshTimer = null;
            if (!that._needBoardAfterSync || !that._visible || !that.data.joined || !that.data.ready || !that.data.cloudEnabled) {
                return;
            }
            // 不预先清除待刷新标记：由 refreshBoardQuiet 在确认刷新成功且期间没有新同步通知时清除；
            // 失败时由 refreshBoardQuiet 安排独立退避重试（兼容「仅榜单」模式停轮询后仍有重试来源）
            that.refreshBoardQuiet();
        }, wait);
    },

    // 每次回到 PK 页先收起所有浮层与旧角标，等服务器确认成员资格后再渲染
    _closeOverlaysForConfirm() {
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._statePromise = null;
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this._afterProfile = null;
        this._signDraftTouched = false;
        this.setData({
            sheetOpen: false,
            sheetPending: false,
            signSheetOpen: false,
            signSaving: false,
            signHint: '',
            kbHeight: 0,
            cheerOk: false,
            cheerUnavailable: false,
            cheerSheet: false,
            inboxSheet: false,
            cheerTarget: null,
            cheerCode: '',
            cheerSending: false,
            inboxItems: [],
            inboxHasMore: false,
            inboxCanAck: false,
            inboxAcking: false,
            inboxLoading: false,
            inboxError: '',
            wishFlight: { show: false, label: '', nick: '' },
        });
    },

    onShow() {
        this._visible = true;
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 2);
        this._syncTabBar();
        subscribe.preload();
        const cfg = cloud.readConfig();
        const cloudOn = !!cfg.enabled;
        // 开启流程中断且留有同步历史的账号为 suspended；提示卡据此改成「继续使用云同步」
        const cloudSuspended = !cloudOn && cfg.choice === 'suspended';
        this.setData({ cloudEnabled: cloudOn, cloudOff: !cloudOn, cloudSuspended: cloudSuspended, cleanupPending: false, cleanupText: '' });
        // 回前台 / 切回本页：收起旧浮层并停轮询，先向服务端确认当前成员资格
        this._closeOverlaysForConfirm();
        if (squat.hasPendingCleanup()) {
            // 清理任务未确认（优先于云关闭判断）：不展示任何榜单与浮层，也不假装在读取；给出明确状态与重试入口
            this.setCleanupPending();
            return;
        }
        if (!cloudOn) {
            this.invalidateBoard();
            this.setData({ ready: true, boardError: false });
            return;
        }
        const sk = sessionKeyOf();
        if (this._sessionKey && sk !== this._sessionKey) {
            this.invalidateBoard();
        }
        const pending = wx.getStorageSync('laleme_pk_join_pending');
        if (pending && Date.now() - Number(pending) < 60 * 1000) {
            wx.removeStorageSync('laleme_pk_join_pending');
            this._autoJoin = true;
        }
        this._boardEpoch = (this._boardEpoch || 0) + 1;
        this._loadPromise = null;
        this._statePromise = null;
        this._boardQuietSeq = (this._boardQuietSeq || 0) + 1;
        this._boardQuietBusy = false;
        this._boardQuietDirty = false;
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._lastStateTime = 0;
        this._needBoardAfterSync = false;
        this._syncRetryMs = 0;
        this.setData({ ready: false, boardError: false });
        this.load();
    },

    // 清理任务待确认（退出/关云/删云未获服务器确认）：收起旧榜与浮层，展示待确认卡与重试入口。
    // 榜单读取/退榜失败等真实入口都复用它，避免停留在「正在读取榜单…」且无法重试。
    setCleanupPending(kindOverride) {
        this.invalidateBoard();
        const CLEANUP_LABEL = { leave: '退出 PK 榜', cloud_off: '关闭云同步', purge: '删除云端数据' };
        let kind = typeof kindOverride === 'string' ? kindOverride : '';
        if (!kind) {
            try {
                kind = squat.pendingCleanupKind ? squat.pendingCleanupKind() : '';
            } catch (e) {
                kind = '';
            }
        }
        this.setData({
            ready: true,
            boardError: false,
            cleanupPending: true,
            cleanupText: kind && CLEANUP_LABEL[kind] ? CLEANUP_LABEL[kind] : '',
        });
    },

    onHide() {
        this._visible = false;
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
        if (this._syncRefreshTimer) {
            clearTimeout(this._syncRefreshTimer);
            this._syncRefreshTimer = null;
        }
    },

    onUnload() {
        this._visible = false;
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
        if (this._syncRefreshTimer) {
            clearTimeout(this._syncRefreshTimer);
            this._syncRefreshTimer = null;
        }
        if (typeof this._syncOff === 'function') {
            this._syncOff();
            this._syncOff = null;
        }
        if (typeof this._cleanupOff === 'function') {
            this._cleanupOff();
            this._cleanupOff = null;
        }
    },

    /* ================= 榜单加载 ================= */

    load() {
        const that = this;
        if (!this.data.cloudEnabled) {
            return Promise.resolve();
        }
        if (this._loadPromise) {
            return this._loadPromise;
        }
        if (squat.hasPendingCleanup()) {
            return Promise.resolve();
        }
        if (this.data.boardError) {
            // 失败页点「重试」：立即回到读取中状态，避免停留在旧错误页
            this.setData({ ready: false, boardError: false });
        }
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        const aborted = function () {
            return boardEpoch !== that._boardEpoch || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch() || !that._visible;
        };
        const p = cloud.ensureToken(aborted)
            .then(function () {
                if (aborted()) {
                    return null;
                }
                const cap = pkCapability();
                if (cap.legacyBoard) {
                    return that._fetchLegacyBoard(aborted).then(function (res) {
                        return res ? { legacy: true, res: res } : null;
                    });
                }
                // 首屏聚合：一次请求拿回成员资格 + 榜单 + 好运签状态/额度
                return cloud.call('/api/pk/view', 'GET', undefined, { isCancelled: aborted })
                    .then(function (res) {
                        return { legacy: false, res: res };
                    }, function (err) {
                        if (err && err.httpStatus === 404) {
                            cap.legacyBoard = true;
                            cap.legacyCheer = true;
                            cap.at = Date.now();
                            return that._fetchLegacyBoard(aborted).then(function (res) {
                                return res ? { legacy: true, res: res } : null;
                            });
                        }
                        throw err;
                    });
            })
            .then(function (out) {
                if (!out) {
                    return null;
                }
                if (aborted()) {
                    return null;
                }
                if (out.legacy) {
                    that._applyLegacyBoardResult(out.res || {}, aborted);
                    return null;
                }
                const res = out.res || {};
                if (!isViewResponse(res)) {
                    // 带 version 的畸形响应：按能力不支持走旧接口降级，不误判成未加入/空榜
                    const cap = pkCapability();
                    cap.legacyBoard = true;
                    cap.legacyCheer = true;
                    cap.at = Date.now();
                    return that._fetchLegacyBoard(aborted).then(function (lres) {
                        if (!lres || aborted()) {
                            return null;
                        }
                        that._applyLegacyBoardResult(lres, aborted);
                        return null;
                    });
                }
                const applied = that.applyView(res);
                if (!applied) {
                    // 时间门拒绝（如服务端时钟回拨/换实例）时不能静默停在读取中：清空并给出重试入口
                    that.invalidateBoard();
                    that.setData({ ready: true, boardError: true });
                    wx.showToast({ title: '榜单已更新，请重试', icon: 'none' });
                    return null;
                }
                if (res.joined) {
                    that.refreshRemind();
                    that.startTimers();
                    // PK 签与账号云端对齐：恢复其他设备/换机保存的签文，或补推本机离线草稿
                    that._syncSign();
                    // 首屏读取期间若已有本机写入/拉取变更通知，首屏确认后补一次榜单
                    that._scheduleSyncRefresh();
                }
                if (that._autoJoin) {
                    that._autoJoin = false;
                    if (!res.joined) {
                        that.onJoin();
                    }
                }
                return null;
            })
            .catch(function (err) {
                if ((err && err.cancelled) || aborted()) {
                    return;
                }
                if (!that._visible) {
                    return;
                }
                // 资格确认失败（含 401/账号重建）：不恢复旧榜、不留旧会话缓存与浮层，
                // 清空后显示带「重试」按钮的失败页（重试重新走 load 确认资格）
                const authFail = isAuthFailure(err);
                that.invalidateBoard();
                that.setData({ ready: true, boardError: true });
                wx.showToast({
                    title: (err && err.message) || (authFail ? '登录已失效，请重新进入' : '加载失败'),
                    icon: 'none',
                });
            });
        this._loadPromise = p;
        const clear = function () {
            if (that._loadPromise === p) {
                that._loadPromise = null;
            }
        };
        p.then(clear, clear);
        return p;
    },

    _fetchLegacyBoard(aborted) {
        return cloud.call('/api/pk/board', 'GET', undefined, { isCancelled: aborted }).then(function (res) {
            if (!isLegacyBoardResponse(res)) {
                const e = new Error('榜单响应格式异常');
                e.badPayload = true;
                throw e;
            }
            return res;
        });
    },

    _applyLegacyBoardResult(res, aborted) {
        if (aborted && aborted()) {
            return;
        }
        this._sessionKey = sessionKeyOf();
        this.applyBoard(res);
        if (res.joined) {
            this.refreshRemind();
            this.refreshState().catch(function () {});
            this.startTimers();
            this._syncSign();
            this._scheduleSyncRefresh();
        } else {
            this._afterUnjoined();
        }
        if (this._autoJoin) {
            this._autoJoin = false;
            if (!res.joined) {
                this.onJoin();
            }
        }
    },

    // 新首屏聚合结构 → 页面既有状态：先应用榜单，再把同一响应里带回来的好运签状态铺上
    // 时间门：任何晚到的旧快照（serverTime 早于已应用状态）都整包丢弃，不能覆盖更新的榜单/好运签计数
    applyView(res) {
        if (!isViewResponse(res)) {
            return false;
        }
        const serverTime = Number(res.serverTime);
        if (this._lastStateTime && serverTime < this._lastStateTime) {
            return false;
        }
        this._sessionKey = sessionKeyOf();
        const boardRes = {
            joined: res.joined,
            count: res.count,
            limit: res.limit,
            list: res.board.list,
            myRank: res.board.myRank,
            me: res.board.me,
        };
        this.applyBoard(boardRes);
        if (!res.joined) {
            this._afterUnjoined();
            return true;
        }
        this._stateEpoch = squat.cleanupEpoch();
        this.applyState({
            members: res.cheers.members,
            me: res.cheers.me,
            serverTime: serverTime,
        });
        return true;
    },

    applyBoard(res) {
        const that = this;
        const counts = this._countMap || {};
        const list = (res.list || []).map(function (u) {
            const count = u.isMe
                ? Number(that.data.receivedCount || 0)
                : Number(counts[u.memberId] || 0);
            return Object.assign({}, u, { tierIcon: iconOf(u), cheerCount: count });
        });
        const me = res.me || list.filter(function (u) { return u.isMe; })[0] || null;
        this._boardList = list;
        squat.setJoined(!!res.joined);
        this.setData({
            ready: true,
            boardError: false,
            joined: !!res.joined,
            count: res.count || 0,
            limit: res.limit || 100,
            list: list,
            myRank: res.myRank || 0,
            me: me || this.data.me,
            meIcon: me ? iconOf(me) : this.data.meIcon,
            canShare: profileReady(me || this.data.me),
        });
        if (this.data.cheerSheet) {
            this.refreshCheerSheet();
        }
    },

    // 未加入/退榜后的清理：停止轮询、清空好运签状态与他人数据引用
    _resetCheerState() {
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._statePromise = null;
        this._lastStateTime = 0;
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this.setData({
            cheerOk: false,
            cheerUnavailable: false,
            receivedCount: 0,
            inboxUnread: 0,
            cheerSheet: false,
            inboxSheet: false,
            cheerTarget: null,
            cheerCode: '',
            cheerSending: false,
            inboxItems: [],
            inboxHasMore: false,
            inboxCanAck: false,
            inboxAcking: false,
            inboxLoading: false,
            inboxError: '',
            wishFlight: { show: false, label: '', nick: '' },
        });
    },

    _afterUnjoined() {
        this._needBoardAfterSync = false;
        this._resetCheerState();
    },

    // 服务端明确答复未加入（换设备退出等）：立刻清空榜单与一切派生态
    _handleServerUnjoined() {
        if (squat.hasPendingCleanup()) {
            return;
        }
        this._needBoardAfterSync = false;
        squat.setJoined(false);
        this.invalidateBoard();
        this.setData({ ready: true, boardError: false });
    },

    // 统一失效出口：递增数据代次作废在途回包，清空榜单/好运签/弹层/轮询与会话缓存
    invalidateBoard() {
        this._boardEpoch = (this._boardEpoch || 0) + 1;
        this._loadPromise = null;
        this._statePromise = null;
        this._boardQuietSeq = (this._boardQuietSeq || 0) + 1;
        this._boardQuietBusy = false;
        this._boardQuietDirty = false;
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._lastStateTime = 0;
        this._stateEpoch = undefined;
        this._sessionKey = '';
        this._remindAt = 0;
        this._needBoardAfterSync = false;
        this._syncRetryMs = 0;
        this._afterProfile = null;
        this._boardList = [];
        if (this._syncRefreshTimer) {
            clearTimeout(this._syncRefreshTimer);
            this._syncRefreshTimer = null;
        }
        this._resetCheerState();
        this._signDraftTouched = false;
        this.setData({
            sheetOpen: false,
            sheetPending: false,
            signSheetOpen: false,
            signSaving: false,
            signHint: '',
            kbHeight: 0,
            joined: false,
            list: [],
            myRank: 0,
            count: 0,
            limit: 100,
            me: { nick: '我', tierName: '未定级', streak: 0, todayDone: false, tierLevel: -1 },
            meIcon: '/assets/rank/none.png',
            canShare: false,
            quota: 0,
            friendNotify: true,
            cheerTarget: null,
            cheerSending: false,
        });
    },

    // 加入等写操作成功后强制以新代次重新拉取，避免复用写操作前发出的旧请求
    _reloadFresh() {
        this._boardEpoch = (this._boardEpoch || 0) + 1;
        this._loadPromise = null;
        this._statePromise = null;
        this._boardQuietSeq = (this._boardQuietSeq || 0) + 1;
        this._boardQuietBusy = false;
        this._boardQuietDirty = false;
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._stateEpoch = undefined;
        this._lastStateTime = 0;
        this.setData({ ready: false, boardError: false });
        return this.load();
    },

    // 轻量状态发现成员集合与当前榜单不一致 / 同步完成后，合并触发一次榜单校验。
    // 返回 Promise<boolean>：true 表示本次成功应用了最新榜单（或明确未加入），false 表示未执行/失败/过期。
    // 有在途校验时只标记脏位，等当前请求成功结束后再补一次。
    refreshBoardQuiet() {
        if (!this._visible || !this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup()) {
            return Promise.resolve(false);
        }
        if (this._boardQuietBusy) {
            this._boardQuietDirty = true;
            return Promise.resolve(false);
        }
        const token = (this._boardQuietSeq = (this._boardQuietSeq || 0) + 1);
        this._boardQuietBusy = true;
        const that = this;
        const boardEpoch = this._boardEpoch;
        const myEpoch = squat.cleanupEpoch();
        const syncSeq = this._syncNotifySeq || 0;
        const aborted = function () {
            return token !== that._boardQuietSeq || boardEpoch !== that._boardEpoch || squat.hasPendingCleanup()
                || myEpoch !== squat.cleanupEpoch() || !that._visible;
        };
        const finish = function (ok) {
            if (token !== that._boardQuietSeq) {
                return false;
            }
            that._boardQuietBusy = false;
            if (ok) {
                that._syncRetryMs = 0;
                // 发起请求之后没有新的同步通知才清除待补拉标记；期间有新写入/拉取变更则再补一次
                if ((that._syncNotifySeq || 0) === syncSeq) {
                    that._needBoardAfterSync = false;
                } else {
                    that._scheduleSyncRefresh();
                }
                that._flushQuietDirty();
            } else {
                // 失败时保留 _needBoardAfterSync（如有），安排独立退避重试；
                // 「仅榜单」兼容模式停掉轮询后也仍有重试来源，不依赖下一次 state 轮询
                that._boardQuietDirty = false;
                if (that._needBoardAfterSync && that._visible && that.data.joined && that.data.ready
                    && that.data.cloudEnabled && !squat.hasPendingCleanup()) {
                    const prev = Number(that._syncRetryMs || 0);
                    const next = Math.min(60000, prev ? prev * 2 : 3000);
                    that._syncRetryMs = next;
                    that._scheduleSyncRefresh(next);
                }
            }
            return ok;
        };
        const failAuth = function (err) {
            if (!isAuthFailure(err) || aborted()) {
                return false;
            }
            that.invalidateBoard();
            that.setData({ ready: true, boardError: true });
            wx.showToast({ title: (err && err.message) || '登录已失效，请重新进入', icon: 'none' });
            return true;
        };
        const cap = pkCapability();
        const callLegacy = function () {
            return that._fetchLegacyBoard(aborted).then(function (res) {
                return { legacy: true, res: res };
            });
        };
        let req;
        if (cap.legacyBoard) {
            req = callLegacy();
        } else {
            req = cloud.call('/api/pk/view', 'GET', undefined, { isCancelled: aborted }).then(function (res) {
                if (isViewResponse(res)) {
                    return { legacy: false, res: res };
                }
                // 畸形响应：标记能力降级，并在同一次请求内回退旧接口，不误判空榜/未加入
                cap.legacyBoard = true;
                cap.legacyCheer = true;
                cap.at = Date.now();
                return callLegacy();
            }, function (err) {
                if (err && err.httpStatus === 404) {
                    cap.legacyBoard = true;
                    cap.legacyCheer = true;
                    cap.at = Date.now();
                    return callLegacy();
                }
                throw err;
            });
        }
        return req.then(function (out) {
            if (aborted()) {
                return finish(false);
            }
            if (out.legacy) {
                const res = out.res;
                if (res.joined === false) {
                    // 旧 /board 无 serverTime，不能凭这一次可能过期的未加入直接清榜；
                    // 交给旧 state 复核资格（确认未加入时由 _handleServerUnjoined 清榜）
                    that.refreshState().catch(function () {});
                    return finish(false);
                }
                that._sessionKey = sessionKeyOf();
                that.applyBoard(res);
                return finish(true);
            }
            const res = out.res;
            if (res.joined === false) {
                const done = that.applyView(res);
                finish(!!done);
                return !!done;
            }
            const applied = that.applyView(res);
            return finish(!!applied);
        }).catch(function (err) {
            if (err && (err.cancelled || err.aborted)) {
                return finish(false);
            }
            if (failAuth(err)) {
                return false;
            }
            return finish(false);
        });
    },

    _flushQuietDirty() {
        const dirty = this._boardQuietDirty;
        this._boardQuietDirty = false;
        if (dirty && this._visible && this.data.joined && !this._boardQuietBusy) {
            this.refreshBoardQuiet();
        }
    },

    /* ================= 加入 / 昵称 / 提醒 / 退出 ================= */

    // 加入 PK 榜：先弹出微信原生授权确认弹窗（wx.showModal，申请使用微信昵称），
    // 用户点「允许」后用微信「昵称填写」能力拉起键盘上方的微信昵称候选条，点选即填入。
    // 说明：微信已下线「获取昵称/头像」的原生授权弹窗（getUserProfile 不再弹窗），
    // 这里用系统弹窗确认用途 + 官方昵称填写能力，是当前平台下最接近授权的合规做法。
    onJoin() {
        const that = this;
        haptics.tap();
        if (profileReady(this.data.me)) {
            this.openNickSheet(null, function () {
                that.doJoin();
            });
            return;
        }
        wx.showModal({
            title: '申请使用你的微信昵称',
            content: '用于在 PK 榜展示你的昵称、段位图标与打卡天数，记录明细不会展示。允许后请在键盘上方点选微信昵称。',
            confirmText: '允许',
            cancelText: '暂不加入',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                haptics.tap();
                that.openNickSheet(null, function () {
                    that.doJoin();
                });
            },
        });
    },

    doJoin() {
        const that = this;
        wx.showLoading({ title: '加入中' });
        cloud.call('/api/pk/join', 'POST', {})
            .then(function () {
                wx.hideLoading();
                haptics.tap();
                squat.setJoined(true);
                wx.showToast({ title: '已加入', icon: 'success' });
                // 加入成功后强制新代次重新确认，不复用加入前发出的资格响应
                that._reloadFresh();
            })
            .catch(function (err) {
                wx.hideLoading();
                wx.showToast({ title: err.message || '加入失败', icon: 'none' });
            });
    },

    askProfile(then) {
        if (profileReady(this.data.me)) {
            then();
            return;
        }
        this.openNickSheet(this.data.me || {}, then);
    },

    openNickSheet(preset, then) {
        const that = this;
        const me = preset || this.data.me || {};
        const rawNick = String(me.nick || '');
        const usable = rawNick && rawNick !== '我' && rawNick.indexOf('拉友') !== 0;
        this._afterProfile = then || null;
        const bar = this.getTabBar && this.getTabBar();
        if (bar) {
            bar.setData({ hidden: true });
        }
        if (this._sheetFocusTimer) {
            clearTimeout(this._sheetFocusTimer);
            this._sheetFocusTimer = null;
        }
        this.setData({
            sheetOpen: true,
            sheetPending: !!then,
            sheetNickInit: usable ? rawNick : '',
            sheetNick: usable ? rawNick : '',
            sheetReady: usable,
            // 每次打开先复位，避免沿用上次的聚焦状态
            sheetFocus: false,
        }, function () {
            if (usable || !that.data.sheetOpen) {
                return;
            }
            // 没有可用昵称（首次加入 / 分享前补资料）：自动聚焦，拉起键盘上方的微信昵称建议
            that._sheetFocusTimer = setTimeout(function () {
                that._sheetFocusTimer = null;
                if (that.data.sheetOpen) {
                    that.setData({ sheetFocus: true });
                }
            }, 260);
        });
    },

    noop() {},

    // 底部导航是自定义组件，任一底部浮层打开时先隐藏，避免遮挡
    _syncTabBar() {
        const any = !!(this.data.sheetOpen || this.data.cheerSheet || this.data.inboxSheet);
        if (typeof this.getTabBar !== 'function') {
            return;
        }
        const bar = this.getTabBar();
        if (bar && bar.setData) {
            bar.setData({ hidden: any });
        }
    },

    onAskRemind() {
        const that = this;
        haptics.tap();
        subscribe.askSync('friend').then(function (r) {
            if (r !== 'accept') {
                wx.showToast({ title: '未授权，收不到提醒', icon: 'none' });
                that.refreshRemind(true);
                return;
            }
            subscribe.setSettings({ friendNotify: true })
                .then(function () {
                    wx.showToast({ title: '已开启', icon: 'success' });
                    that.refreshRemind(true);
                })
                .catch(function (err) {
                    wx.showToast({ title: err.message || '开启失败，请重试', icon: 'none' });
                });
        });
    },

    onLeave() {
        const that = this;
        haptics.tap();
        wx.showModal({
            title: '退出 PK 榜',
            content: '退出后立即从榜单消失，也看不到他人的排名；收到的好运签会一并清除。你的记录不受影响。',
            confirmText: '退出',
            cancelText: '再想想',
            confirmColor: '#8E8E93',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                that._leaving = true;
                wx.showLoading({ title: '退出中' });
                squat.leavePk()
                    .then(function () {
                        that._leaving = false;
                        wx.hideLoading();
                        haptics.tap();
                        wx.showToast({ title: '已退出', icon: 'none' });
                        squat.setJoined(false);
                        that.invalidateBoard();
                        that.setData({ ready: true, boardError: false });
                        that.load();
                    })
                    .catch(function (err) {
                        that._leaving = false;
                        wx.hideLoading();
                        if (squat.hasPendingCleanup()) {
                            // 弱网/离线：清理任务待确认，立即收起榜单与浮层并展示待确认卡与重试入口（不再停在读取中）
                            that.setCleanupPending('leave');
                            wx.showToast({ title: '等待退出确认，联网后自动完成', icon: 'none', duration: 2400 });
                        } else {
                            wx.showToast({ title: (err && err.message) || '退出失败', icon: 'none' });
                        }
                    });
            },
        });
    },

    resetBoardUi() {
        this.invalidateBoard();
    },

    // 提醒额度不是首屏关键路径：成功结果 60 秒内复用，授权/设置变更后强制刷新
    refreshRemind(force) {
        if (!force && this._remindAt && Date.now() - this._remindAt < 60000) {
            return;
        }
        const that = this;
        const boardEpoch = this._boardEpoch;
        const myEpoch = squat.cleanupEpoch();
        subscribe.status().then(function (res) {
            if (boardEpoch !== that._boardEpoch || myEpoch !== squat.cleanupEpoch() || squat.hasPendingCleanup()) {
                return;
            }
            that._remindAt = Date.now();
            const q = (res.quota && res.quota.friend) || 0;
            const on = !!(res.settings && res.settings.friendNotify !== false);
            that.setData({
                quota: q,
                friendNotify: q > 0 && on,
            });
        }).catch(function () {});
    },

    onShareTap() {
        if (this.data.canShare) {
            return;
        }
        const that = this;
        this.askProfile(function () {
            that.setData({ canShare: true });
            wx.showToast({ title: '资料齐了，再点一次就能邀请', icon: 'none' });
        });
    },

    onSheetNick(e) {
        const v = e && e.detail && e.detail.value !== undefined ? e.detail.value : this.data.sheetNick;
        this.setData({ sheetNick: String(v || '').trim() });
        this.syncSheetReady();
    },

    // 微信昵称建议填入可能不走 bindinput，失焦时兜底读值并复位 focus，避免 data 更新时反复拉起键盘
    onSheetNickBlur(e) {
        const v = e && e.detail && e.detail.value !== undefined ? e.detail.value : this.data.sheetNick;
        const patch = { sheetNick: String(v || '').trim() };
        if (this.data.sheetFocus) {
            patch.sheetFocus = false;
        }
        this.setData(patch);
        this.syncSheetReady();
    },

    onKbChange(e) {
        const h = (e.detail && e.detail.height) || 0;
        this.setData({ kbHeight: h });
    },

    syncSheetReady() {
        const nick = String(this.data.sheetNick || '').trim();
        this.setData({
            sheetReady: nick.length > 0 && nick.indexOf('拉友') !== 0,
        });
    },

    onSheetCancel() {
        this._afterProfile = null;
        this.closeSheet();
    },

    closeSheet() {
        if (this._sheetFocusTimer) {
            clearTimeout(this._sheetFocusTimer);
            this._sheetFocusTimer = null;
        }
        const bar = this.getTabBar && this.getTabBar();
        if (bar) {
            bar.setData({ hidden: false });
        }
        this.setData({ sheetOpen: false, sheetFocus: false, kbHeight: 0 });
    },

    // form-type="submit"：直接取表单当前值（微信昵称安全检测在失焦后异步执行，表单取值才拿得准）
    onSheetSubmit(e) {
        const that = this;
        const fromForm = e && e.detail && e.detail.value ? String(e.detail.value.nick || '') : '';
        const nick = String(fromForm || this.data.sheetNick || '').trim();
        if (!nick) {
            // 还没取到昵称：主动再拉起一次微信昵称键盘（先复位 focus 再置 true，真机才会重新聚焦）
            this.setData({ sheetFocus: false }, function () {
                that.setData({ sheetFocus: true });
            });
            wx.showToast({ title: '请在键盘上方点选微信昵称', icon: 'none' });
            return;
        }
        if (nick.indexOf('拉友') === 0) {
            wx.showToast({ title: '换一个昵称吧，不能以「拉友」开头', icon: 'none' });
            return;
        }
        wx.showLoading({ title: '保存中' });
        cloud.updateProfile({ nick: nick })
            .then(function () {
                wx.hideLoading();
                that.closeSheet();
                haptics.tap();
                return that.load().then(function () {
                    const next = that._afterProfile;
                    that._afterProfile = null;
                    if (next) {
                        next();
                    }
                });
            })
            .catch(function (err) {
                wx.hideLoading();
                wx.showToast({ title: err.message || '保存失败', icon: 'none' });
            });
    },

    /* ================= PK 签（个人签文：本地优先 + 云端同步/恢复） ================= */

    _loadSignLocal() {
        const rec = pkSign.read();
        this.setData({ meSign: rec.content, meSignDirty: !!rec.dirty });
    },

    // 与云端对齐（恢复/推送/冲突合并）。仅当已加入、云同步开启、无清理挂起且页面可见时执行；
    // 离线或异常时保留本机缓存与待同步标记，等下次进入页面 / 轮询时自动重试。
    _syncSign() {
        const that = this;
        if (!this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup() || !this._visible) {
            return Promise.resolve(null);
        }
        if (this._signPromise) {
            return this._signPromise;
        }
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        const aborted = function () {
            return !that._visible || !that.data.joined || !that.data.cloudEnabled
                || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch() || boardEpoch !== that._boardEpoch;
        };
        let p;
        p = pkSign.sync().then(function (out) {
            if (that._signPromise === p) {
                that._signPromise = null;
            }
            if (aborted() || !out) {
                return out || null;
            }
            const sig = out.sign || pkSign.read();
            const patch = { meSign: sig.content || '', meSignDirty: !!out.dirty };
            // 编辑弹层开着且用户还没改草稿时，把同步后的最新签文同步进草稿
            if (that.data.signSheetOpen && !that._signDraftTouched) {
                patch.signDraft = sig.content || '';
                patch.signDraftLen = (sig.content || '').length;
            }
            that.setData(patch);
            return out;
        }, function (err) {
            if (that._signPromise === p) {
                that._signPromise = null;
            }
            const local = pkSign.read();
            if (!aborted()) {
                that.setData({ meSign: local.content, meSignDirty: !!local.dirty });
            }
            return { error: err || new Error('同步失败'), sign: local, dirty: !!local.dirty, conflict: false };
        });
        this._signPromise = p;
        return p;
    },

    onOpenSign() {
        if (!this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup()) {
            return;
        }
        haptics.tap();
        const local = pkSign.read();
        this._signDraftTouched = false;
        this.setData({
            meSign: local.content,
            meSignDirty: !!local.dirty,
            signSheetOpen: true,
            signDraft: local.content,
            signDraftLen: local.content.length,
            signSaving: false,
            signHint: '',
            kbHeight: 0,
        });
        // 打开编辑时先对齐一次云端：若其他设备刚更新，草稿自动带出最新签文
        this._syncSign();
    },

    onSignInput(e) {
        const v = e && e.detail && e.detail.value !== undefined ? String(e.detail.value || '') : this.data.signDraft;
        const val = v.slice(0, pkSign.MAX_LEN);
        this._signDraftTouched = true;
        this.setData({ signDraft: val, signDraftLen: val.length, signHint: '' });
    },

    onSignBlur(e) {
        const v = e && e.detail && e.detail.value !== undefined ? String(e.detail.value || '') : this.data.signDraft;
        const val = v.slice(0, pkSign.MAX_LEN);
        this.setData({ signDraft: val, signDraftLen: val.length });
    },

    closeSignSheet() {
        this._signDraftTouched = false;
        this.setData({ signSheetOpen: false, signSaving: false, signHint: '', kbHeight: 0 });
    },

    onSaveSign() {
        if (this.data.signSaving) {
            return;
        }
        if (!this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup()) {
            wx.showToast({ title: '加入 PK 榜后才能保存 PK 签', icon: 'none' });
            return;
        }
        const that = this;
        const content = pkSign.normalizeContent(this.data.signDraft);
        const before = pkSign.read();
        if (content === before.content && !before.dirty) {
            this.closeSignSheet();
            return;
        }
        haptics.tap();
        // 本地优先：先写本机并标记 dirty，任何网络问题都不丢用户刚填的内容
        const rec = pkSign.saveLocal(content);
        const sent = content;
        this._signDraftTouched = true;
        this.setData({
            meSign: rec.content,
            meSignDirty: !!rec.dirty,
            signDraft: rec.content,
            signDraftLen: rec.content.length,
            signSaving: true,
            signHint: '',
        });
        const finish = function (out) {
            that.setData({ signSaving: false });
            const cur = pkSign.read();
            if (out && out.error) {
                const err = out.error;
                if (err && err.serverCode === 'not_pk_member') {
                    that.setData({ meSign: cur.content, meSignDirty: !!cur.dirty, signHint: '你已不在 PK 榜，重新加入后会自动同步；草稿已保存在本机' });
                    wx.showToast({ title: '已保存到本机，重新加入 PK 后自动同步', icon: 'none' });
                } else if (err && err.serverCode === 'cleanup_pending') {
                    that.setData({ meSign: cur.content, meSignDirty: !!cur.dirty, signHint: '正在处理退出/清理，完成后再试；草稿已保存在本机' });
                } else {
                    that.setData({ meSign: cur.content, meSignDirty: !!cur.dirty, signHint: '已保存到本机，联网后会自动同步' });
                    wx.showToast({ title: '已保存到本机，联网后自动同步', icon: 'none' });
                }
                return;
            }
            if (cur.dirty) {
                // 首次同步在途时，本轮返回可能还没包含刚保存的内容：再同步一次；仍待同步则保留提示
                if (cur.content === sent) {
                    that._syncSign().then(finish, finish);
                    return;
                }
                that.setData({ meSign: cur.content, meSignDirty: true, signHint: '已保存到本机，联网后会自动同步' });
                return;
            }
            if (cur.content !== sent) {
                // 另一台设备写了更新的版本（LWW）：采用远端并明示
                that.setData({
                    meSign: cur.content,
                    meSignDirty: false,
                    signDraft: cur.content,
                    signDraftLen: cur.content.length,
                    signHint: '另一台设备有更新的签文，已同步为最新版本',
                });
                wx.showToast({ title: '已合并另一台设备更新的签文', icon: 'none' });
                return;
            }
            that.closeSignSheet();
            wx.showToast({ title: cur.content ? 'PK 签已保存' : 'PK 签已清空', icon: 'success' });
        };
        this._syncSign().then(finish, function (err) {
            finish({ error: err || new Error('同步失败') });
        });
    },

    onShareAppMessage() {
        const me = this.data.me || {};
        const days = Number(me.streak) || 0;
        return {
            title: days > 0
                ? '我连续 ' + days + ' 天，敢来挑战吗'
                : '拉了么 PK 榜 · 敢来挑战吗',
            path: invite.withRef('/pages/friends/friends', 'pk'),
        };
    },

    onShareTimeline() {
        const me = this.data.me || {};
        const days = Number(me.streak) || 0;
        return {
            title: days > 0 ? '我连续 ' + days + ' 天，敢来挑战吗' : '拉了么 PK 榜 · 敢来挑战吗',
            query: invite.timelineQuery('pk_timeline'),
        };
    },

    // PK 页内直接开启云同步：与「我的」页同一套确认弹窗与 sync.enable 流程（仅云同步被关闭/待确认时出现，需用户确认）
    // 开启只代表允许上传/恢复记录，不会自动加入 PK 榜；加入仍需在下方卡片确认微信昵称
    onEnableCloud() {
        const that = this;
        haptics.tap();
        const cfg = cloud.readConfig();
        if (cfg.enabled) {
            this.onShow();
            return;
        }
        const suspended = cfg.choice === 'suspended';
        wx.showModal({
            title: suspended ? '继续使用云同步' : '开启云同步',
            content: (suspended
                ? '检测到此前开启过云同步。确认后会把本机记录与云端已有备份合并，用于换手机或清缓存后恢复。'
                : '开启后，记录会上传到云端，用于换手机或清缓存后恢复。') + '是否加入 PK 榜由你决定；加入后榜友才能看到你的昵称、段位、今日是否记录与连续天数。数据只用于你本人恢复与 PK 榜，可随时关闭并删除云端数据。',
            confirmText: '开启',
            cancelText: '再想想',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '同步中' });
                sync.enable({}).then(function () {
                    wx.hideLoading();
                    haptics.tap();
                    try {
                        squat.onAppShow();
                    } catch (e) {
                        // 忽略
                    }
                    wx.showToast({ title: '已开启', icon: 'success' });
                    if (that._visible) {
                        that.onShow();
                    }
                }).catch(function (err) {
                    wx.hideLoading();
                    console.warn('[cloud] enable failed', err && err.message, err && err.httpStatus);
                    const code = err && err.code;
                    if (code === 'clear_pending' || code === 'cleanup_pending') {
                        wx.showModal({
                            title: '暂时无法开启云同步',
                            content: (err && err.message) || '请先完成未处理的云端操作。',
                            showCancel: false,
                            confirmText: '知道了',
                        });
                    } else {
                        wx.showToast({
                            title: code === 'enable_skipped' ? '开启未完成，请稍后重试' : ((err && err.fromServer) ? err.message : '连不上服务器，请检查网络后重试'),
                            icon: 'none',
                        });
                    }
                });
            },
        });
    },

    goMe() {
        haptics.tap();
        wx.switchTab({ url: '/pages/me/me' });
    },

    // 重试待确认的云端清理任务（退出 PK / 关闭云同步 / 删除云端数据）
    retryCleanup() {
        const that = this;
        haptics.tap();
        wx.showToast({ title: '正在重试', icon: 'none', duration: 1200 });
        squat.retryPendingCleanup().then(function () {
            if (that._visible && typeof that.onShow === 'function') {
                that.onShow();
            }
        }, function () {
            if (that._visible && typeof that.onShow === 'function') {
                that.onShow();
            }
        });
    },

    /* ================= 好运签状态：轮询收件数 / 送签额度 ================= */

    _invalidateStateReads() {
        this._stateSeq = (this._stateSeq || 0) + 1;
        this._statePromise = null;
        // 写操作成功后同时作废写前发出的静默榜单读取，避免其写前快照晚到回写计数/额度/资格
        this._boardQuietSeq = (this._boardQuietSeq || 0) + 1;
        this._boardQuietBusy = false;
        this._boardQuietDirty = false;
    },

    refreshState() {
        if (!this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup()) {
            return Promise.resolve(null);
        }
        if (this._statePromise) {
            return this._statePromise;
        }
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        const readSeq = this._stateSeq || 0;
        const aborted = function () {
            return readSeq !== (that._stateSeq || 0) || boardEpoch !== that._boardEpoch
                || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch() || !that._visible;
        };
        const cap = pkCapability();
        const callOldState = function () {
            return cloud.call('/api/pk/squat/state', 'GET', undefined, { isCancelled: aborted })
                .then(function (st) {
                    if (!isLegacyStateResponse(st)) {
                        const e = new Error('状态响应格式异常');
                        e.badPayload = true;
                        throw e;
                    }
                    return { legacy: true, st: st };
                });
        };
        const callStatus = function () {
            if (cap.legacyCheer) {
                return callOldState();
            }
            return cloud.call('/api/pk/cheers/status', 'GET', undefined, { isCancelled: aborted })
                .then(function (res) {
                    if (!isStatusResponse(res)) {
                        if (!aborted()) {
                            cap.legacyCheer = true;
                            cap.at = Date.now();
                        }
                        return callOldState();
                    }
                    return { legacy: false, res: res };
                }, function (err) {
                    if (err && err.httpStatus === 404) {
                        if (!aborted()) {
                            cap.legacyCheer = true;
                            cap.at = Date.now();
                        }
                        return callOldState();
                    }
                    throw err;
                });
        };
        const p = callStatus().then(function (out) {
            if (!out || aborted()) {
                return null;
            }
            if (out.legacy) {
                const st = out.st;
                const stTime = Number(st.serverTime) || 0;
                if (stTime && that._lastStateTime && stTime < that._lastStateTime) {
                    return st;
                }
                if (st.joined === false) {
                    that._handleServerUnjoined();
                    return st;
                }
                if (st.boardSquatVersion === undefined) {
                    // 旧服务端：保留榜单，只隐藏行尾「签」
                    that.degradeCheers();
                    return st;
                }
                that._stateEpoch = myEpoch;
                that.applyState(st);
                that._checkLegacyMembership(st);
                return st;
            }
            const res = out.res;
            const serverTime = Number(res.serverTime) || 0;
            if (serverTime && that._lastStateTime && serverTime < that._lastStateTime) {
                // 晚到的旧状态：不触发未加入/成员变更等任何副作用
                return res;
            }
            if (res.joined === false) {
                that._handleServerUnjoined();
                return res;
            }
            that._stateEpoch = myEpoch;
            that.applyState({
                members: res.cheers.members,
                me: res.cheers.me,
                serverTime: serverTime || Date.now(),
            });
            // 成员集合变化（有人加入/退出/被清理）时合并触发一次榜单校验
            that._checkMembership(res.cheers.members);
            return res;
        }).catch(function (err) {
            if (isAuthFailure(err) && !aborted()) {
                // 前台轮询/送签对账遇到登录失效或账号重建：与首屏一致，清空榜单并给可重试失败页
                that.invalidateBoard();
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: (err && err.message) || '登录已失效，请重新进入', icon: 'none' });
                throw err;
            }
            if (err && err.httpStatus === 404 && !aborted()) {
                // 旧服务端无该路由：仅当前代次的请求才降级为只有榜单；
                // 过期请求的迟到 404 不得停掉新一轮轮询
                that.degradeCheers();
            }
            throw err;
        });
        this._statePromise = p;
        const clear = function () {
            if (that._statePromise === p) {
                that._statePromise = null;
            }
        };
        p.then(clear, clear);
        return p;
    },

    _checkMembership(members) {
        const list = this._boardList || this.data.list || [];
        const cur = list.map(function (u) { return u.memberId; }).sort().join(',');
        const next = (members || []).map(function (m) { return m.memberId; }).sort().join(',');
        if (cur !== next) {
            this.refreshBoardQuiet();
        }
    },

    // 旧服务端 state 也能提供成员集合：缺人立即补榜；仅当榜单未满员时把多出的人视为新增
    _checkLegacyMembership(st) {
        const list = this._boardList || this.data.list || [];
        const stateMembers = (st && st.members) || [];
        if (!stateMembers.length) {
            return;
        }
        const curIds = {};
        list.forEach(function (u) { curIds[u.memberId] = 1; });
        const stateIds = {};
        stateMembers.forEach(function (m) { stateIds[m.memberId] = 1; });
        let missing = false;
        for (let i = 0; i < list.length; i += 1) {
            if (!stateIds[list[i].memberId]) {
                missing = true;
                break;
            }
        }
        let extra = false;
        const limit = Number(this.data.limit || 100);
        if (list.length < limit) {
            for (let i = 0; i < stateMembers.length; i += 1) {
                if (!curIds[stateMembers[i].memberId]) {
                    extra = true;
                    break;
                }
            }
        }
        if (missing || extra) {
            this.refreshBoardQuiet();
        }
    },

    degradeCheers() {
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this._inboxGen = (this._inboxGen || 0) + 1;
        this.setData({
            cheerOk: false,
            cheerUnavailable: true,
            receivedCount: 0,
            inboxUnread: 0,
            cheerSheet: false,
            inboxSheet: false,
            cheerTarget: null,
            cheerCode: '',
        });
        this.stopTimers();
        this.stopInboxPoll();
    },

    applyState(st) {
        if (squat.hasPendingCleanup()) {
            return;
        }
        if (this._stateEpoch !== undefined && this._stateEpoch !== squat.cleanupEpoch()) {
            return;
        }
        const now = Date.now();
        const serverTime = Number(st.serverTime || now);
        // 旧读取（如送签前发出的轮询）晚到不得覆盖已经更新的状态
        if (serverTime && this._lastStateTime && serverTime < this._lastStateTime) {
            return;
        }
        if (serverTime) {
            this._lastStateTime = Math.max(this._lastStateTime || 0, serverTime);
        }
        const map = {};
        const meta = {};
        const counts = {};
        (st.members || []).forEach(function (m) {
            map[m.memberId] = m;
            const nextAt = Number(m.nextCheerAt || 0) > 0
                ? now + Math.max(0, Number(m.nextCheerAt) - serverTime)
                : 0;
            const received = Number(m.receivedCount || 0);
            counts[m.memberId] = received;
            meta[m.memberId] = {
                memberId: m.memberId,
                nick: m.nick || '',
                tierLevel: typeof m.tierLevel === 'number' ? m.tierLevel : -1,
                cheersRemaining: m.cheersRemaining === undefined ? 3 : Number(m.cheersRemaining),
                nextAtLocal: nextAt,
                receivedCount: received,
            };
        });
        this._stateMap = map;
        this._cheerMeta = meta;
        this._countMap = counts;
        this._stateSeenAt = now;
        this._serverTime = serverTime;

        const me = st.me || {};
        const meReceived = Number(me.receivedCount !== undefined ? me.receivedCount : (this.data.receivedCount || 0));
        if (me.memberId) {
            counts[me.memberId] = meReceived;
        }
        this.setData({
            cheerOk: true,
            cheerUnavailable: false,
            receivedCount: meReceived,
            inboxUnread: Number(me.unreadCount || 0),
        });
        // 行尾「签」数量角标：仅变化时按路径更新，避免整表重绘
        const patch = {};
        let any = false;
        (this.data.list || []).forEach(function (u, i) {
            const want = u.isMe ? meReceived : Number(counts[u.memberId] || 0);
            if (Number(u.cheerCount || 0) !== want) {
                patch['list[' + i + '].cheerCount'] = want;
                any = true;
            }
        });
        if (any) {
            this.setData(patch);
        }
        if (this.data.cheerSheet) {
            this.refreshCheerSheet();
        }
    },

    // 送签成功先本机 +1 更新对方「签」上的数量，随后 refreshState 以服务端为准
    bumpCheerCount(mid) {
        if (!mid) {
            return;
        }
        const map = Object.assign({}, this._countMap || {});
        map[mid] = Number(map[mid] || 0) + 1;
        this._countMap = map;
        const list = this.data.list || [];
        const idx = list.findIndex(function (u) { return u.memberId === mid; });
        if (idx >= 0) {
            const patch = {};
            patch['list[' + idx + '].cheerCount'] = map[mid];
            this.setData(patch);
        }
    },

    /* ================= 计时与轮询 ================= */

    startTimers() {
        this.stopTimers();
        if (!this._visible || !this.data.joined || !this.data.cloudEnabled) {
            return;
        }
        const that = this;
        this._tickTimer = setInterval(function () {
            if (!that._visible) {
                return;
            }
            that.onTick();
        }, 1000);
        this._pollFail = 0;
        this.schedulePoll(this.pollBase());
    },

    stopTimers() {
        if (this._tickTimer) {
            clearInterval(this._tickTimer);
            this._tickTimer = null;
        }
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
            this._pollTimer = null;
        }
    },

    // 前台空闲 20 秒一轮轻量状态；送签浮层 8 秒（冷却需及时刷新）；收件箱打开 30 秒
    //（明细另有 10 秒增量读取，且该轮由各请求自己更新角标）
    pollBase() {
        if (this.data.inboxSheet) {
            return 30000;
        }
        if (this.data.cheerSheet) {
            return 8000;
        }
        return 20000;
    },

    schedulePoll(delay) {
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
            this._pollTimer = null;
        }
        if (!this._visible || !this.data.joined || !this.data.cloudEnabled || this.data.cheerUnavailable) {
            return;
        }
        const that = this;
        this._pollTimer = setTimeout(function () {
            that._pollTimer = null;
            if (!that._visible || !that.data.joined || !that.data.cloudEnabled) {
                return;
            }
            // 离线保存的 PK 签：轮询成功即视为网络可用，顺手补一次同步（成功/失败都不影响轮询）
            if (that.data.meSignDirty) {
                that._syncSign();
            }
            that.refreshState().then(function () {
                that._pollFail = 0;
                if (that._needBoardAfterSync) {
                    // 之前被网络错误留下的写入补拉意图：轮询成功后继续补一次榜单
                    that._scheduleSyncRefresh();
                }
                if (that.data.cheerUnavailable) {
                    return;
                }
                that.schedulePoll(that.pollBase());
            }, function (err) {
                if (that.data.cheerUnavailable) {
                    return;
                }
                that._pollFail = Number(that._pollFail || 0) + 1;
                const base = that.pollBase();
                let wait = Math.min(60000, base * Math.pow(2, Math.min(4, that._pollFail)));
                wait += Math.floor(Math.random() * 600);
                if (err && err.httpStatus === 429 && err.retryAfterSec) {
                    wait = Math.max(wait, Number(err.retryAfterSec) * 1000 + 500);
                }
                that.schedulePoll(wait);
            });
        }, delay === undefined ? this.pollBase() : delay);
    },

    onTick() {
        if (this.data.cheerSheet) {
            this.refreshCheerSheet();
        }
    },

    /* ================= 递好运签 ================= */

    onRowCheer(e) {
        const mid = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mid : '';
        this.openCheerByMember(mid);
    },

    openCheerByMember(mid) {
        if (!mid || !this.data.cheerOk || this.data.cheerUnavailable) {
            return;
        }
        const b = (this._boardList || []).filter(function (u) { return u.memberId === mid && !u.isMe; })[0];
        const meta = (this._cheerMeta || {})[mid];
        if (!b && !meta) {
            return;
        }
        haptics.light();
        this.setData({
            cheerSheet: true,
            inboxSheet: false,
            cheerTarget: {
                memberId: mid,
                nick: (b && b.nick) || (meta && meta.nick) || '拉友',
            },
            cheerCode: '',
            cheerOptions: cheerOptionsOf(''),
            cheerSending: false,
        });
        this.refreshCheerSheet();
        if (this._visible && this.data.joined) {
            this.schedulePoll(this.pollBase());
        }
    },

    onInboxBack(e) {
        const mid = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mid : '';
        const nick = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.nick : '';
        if (!mid) {
            return;
        }
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this.stopInboxPoll();
        this.setData({
            inboxSheet: false,
            inboxLoading: false,
            inboxAcking: false,
            cheerSheet: true,
            cheerTarget: { memberId: mid, nick: nick || '拉友' },
            cheerCode: '',
            cheerOptions: cheerOptionsOf(''),
            cheerSending: false,
        });
        this.refreshCheerSheet();
        if (this._visible && this.data.joined) {
            this.schedulePoll(this.pollBase());
        }
    },

    onPickCheer(e) {
        const code = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.code : '';
        if (!code) {
            return;
        }
        haptics.light();
        this.setData({
            cheerCode: code,
            cheerOptions: cheerOptionsOf(code),
        });
        this.refreshCheerSheet();
    },

    refreshCheerSheet() {
        const target = this.data.cheerTarget;
        if (!target) {
            return;
        }
        const now = Date.now();
        const hit = (this._cheerMeta || {})[target.memberId];
        const remaining = hit ? hit.cheersRemaining : 3;
        const nextAt = hit ? hit.nextAtLocal : 0;
        const sending = !!this.data.cheerSending;
        let quotaText;
        let canSend = !!this.data.cheerCode && !sending;
        if (nextAt > now) {
            quotaText = '稍等 ' + Math.ceil((nextAt - now) / 1000) + ' 秒，再递下一张';
            canSend = false;
        } else if (remaining <= 0) {
            quotaText = '今天的签送完啦，明天再来';
            canSend = false;
        } else {
            quotaText = '今天还能给 TA 送 ' + remaining + ' 张';
        }
        this.setData({
            cheerQuotaText: quotaText,
            cheerCanSend: canSend,
            cheerBtnText: sending ? '签正在飞…' : '递出好运签',
        });
    },

    closeCheer() {
        if (this.data.cheerSending) {
            return;
        }
        haptics.light();
        this.setData({ cheerSheet: false, cheerTarget: null, cheerCode: '' });
        if (this._visible && this.data.joined) {
            this.schedulePoll(this.pollBase());
        }
    },

    onSendCheer() {
        if (this.data.cheerSending || !this.data.cheerCanSend) {
            return;
        }
        if (!this.data.cheerOk || this.data.cheerUnavailable) {
            this.setData({ cheerSheet: false, cheerTarget: null, cheerCode: '' });
            wx.showToast({ title: '好运签暂不可用', icon: 'none' });
            return;
        }
        if (squat.hasPendingCleanup()) {
            wx.showToast({ title: '正在处理退出确认，请稍后再试', icon: 'none' });
            return;
        }
        const target = this.data.cheerTarget;
        const code = this.data.cheerCode;
        if (!target || !code) {
            if (!code) {
                wx.showToast({ title: '先选一张好运签', icon: 'none' });
            }
            return;
        }
        const that = this;
        const label = squat.cheerLabel(code);
        const nick = target.nick;
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        this.setData({ cheerSending: true });
        this.refreshCheerSheet();
        squat.sendCheer(target.memberId, code).then(function () {
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch() || boardEpoch !== that._boardEpoch) {
                if (boardEpoch === that._boardEpoch) {
                    that.setData({ cheerSending: false });
                }
                return;
            }
            that._stopWishTimer();
            that.setData({
                cheerSending: false,
                cheerSheet: false,
                cheerTarget: null,
                cheerCode: '',
                wishFlight: { show: true, label: label, nick: nick },
            });
            haptics.tap();
            that._wishTimer = setTimeout(function () {
                that._wishTimer = null;
                that.setData({ wishFlight: { show: false, label: '', nick: '' } });
            }, 1500);
            // 写入已完成：作废发送前发出的状态读取，再以发送成功后新发起的读取对账
            that._invalidateStateReads();
            that.bumpCheerCount(target.memberId);
            that.refreshState().catch(function () {});
            if (that._visible) {
                that.schedulePoll(that.pollBase());
            }
        }).catch(function (err) {
            if (boardEpoch !== that._boardEpoch) {
                return;
            }
            that.setData({ cheerSending: false });
            if ((err && err.aborted) || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return;
            }
            const codeErr = err && err.serverCode;
            if (codeErr === 'cheer_daily_limit') {
                wx.showToast({ title: '今天的签送完啦', icon: 'none' });
            } else if (codeErr === 'cheer_cooldown') {
                const sec = (err && err.retryAfterSec) ? err.retryAfterSec : 60;
                wx.showToast({ title: '稍等 ' + sec + ' 秒再递下一张', icon: 'none' });
            } else if (codeErr === 'target_unavailable') {
                wx.showToast({ title: 'TA 已退出 PK 榜', icon: 'none' });
                that.setData({ cheerSheet: false, cheerTarget: null, cheerCode: '' });
            } else if (err && !err.fromServer) {
                wx.showToast({ title: '送出结果待确认，再点一次可重试', icon: 'none', duration: 2400 });
            } else {
                wx.showToast({ title: (err && err.message) || '好运签没送出去，请重试', icon: 'none' });
            }
            that.refreshCheerSheet();
            // 失败/超时可能已在服务端落库：同样作废旧状态读取后重新对账
            that._invalidateStateReads();
            that.refreshState().catch(function () {});
        });
    },

    _stopWishTimer() {
        if (this._wishTimer) {
            clearTimeout(this._wishTimer);
            this._wishTimer = null;
        }
        if (this.data.wishFlight && this.data.wishFlight.show) {
            this.setData({ wishFlight: { show: false, label: '', nick: '' } });
        }
    },

    /* ================= 收到的签：明细（显式已读） ================= */

    openInbox() {
        if (!this.data.joined || !this.data.cheerOk || this.data.cheerUnavailable) {
            return Promise.resolve();
        }
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this._inboxAcked = 0;
        this.setData({
            inboxSheet: true,
            cheerSheet: false,
            inboxError: '',
            inboxLoading: true,
            inboxItems: [],
            inboxHasMore: false,
            inboxCanAck: false,
            inboxAckText: '正在拆签…',
            inboxAckSeq: 0,
            inboxAcking: false,
            inboxUnreadHint: '',
        });
        this.loadInboxFirst(this._inboxGen);
        this.scheduleInboxPoll();
        if (this._visible && this.data.joined) {
            this.schedulePoll(this.pollBase());
        }
        return Promise.resolve();
    },

    loadInboxFirst(gen) {
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        const token = (this._inboxReadSeq = (this._inboxReadSeq || 0) + 1);
        this._inboxBusy = true;
        const guard = function () {
            return token !== that._inboxReadSeq || boardEpoch !== that._boardEpoch
                || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                || gen !== that._inboxGen || !that.data.inboxSheet;
        };
        squat.fetchInbox(undefined, 50, { isCancelled: guard }).then(function (res) {
            if (token === that._inboxReadSeq) {
                that._inboxBusy = false;
            }
            if (guard() || that.data.inboxAcking) {
                return;
            }
            that.applyInbox(res, false);
        }).catch(function (err) {
            if (token === that._inboxReadSeq) {
                that._inboxBusy = false;
            }
            if (guard() || (err && err.cancelled)) {
                return;
            }
            that.setData({
                inboxLoading: false,
                inboxError: (err && err.message) || '收件箱暂时打不开',
                inboxAckText: '已标为已读',
            });
        });
    },

    applyInbox(res, append) {
        const rows = (res && res.items) || [];
        const mapped = rows.map(function (it) {
            return {
                id: it.id,
                seq: Number(it.seq),
                sessionId: it.sessionId || null,
                senderMemberId: it.senderMemberId || '',
                nick: it.nick || '拉友',
                tierIcon: TIER_ICON_BY_LEVEL[typeof it.tierLevel === 'number' ? it.tierLevel : -1] || '/assets/rank/none.png',
                code: it.code,
                label: squat.cheerLabel(it.code),
                tag: CHEER_TAG[it.code] || '好运签',
                timeText: squat.agoText((Date.now() - Number(it.createdAt || Date.now())) / 1000),
            };
        });
        let list = append ? (this.data.inboxItems || []).concat(mapped) : mapped;
        // 去重（按 id）
        const seen = {};
        list = list.filter(function (it) {
            if (seen[it.id]) {
                return false;
            }
            seen[it.id] = 1;
            return true;
        });
        const acked = Number((res && res.ackedSeq) || 0);
        this._inboxAcked = Math.max(Number(this._inboxAcked || 0), acked);
        const lastSeq = list.length ? list[list.length - 1].seq : acked;
        const unread = res && res.unreadCount !== undefined ? Number(res.unreadCount) : Number(this.data.inboxUnread || 0);
        const received = res && res.receivedCount !== undefined
            ? Number(res.receivedCount)
            : Number(this.data.receivedCount || 0);
        const canAck = list.length > 0 && lastSeq > this._inboxAcked;
        this.setData({
            inboxItems: list,
            inboxLoading: false,
            inboxError: '',
            inboxHasMore: !!(res && res.hasMore),
            inboxCanAck: canAck,
            inboxAckSeq: lastSeq,
            inboxAckText: canAck ? '本页标为已读' : '已标为已读',
            inboxUnreadHint: unread > 0 ? ('还有 ' + unread + ' 张未读，看完再一起标为已读') : '',
            inboxUnread: unread,
            receivedCount: received,
        });
    },

    onInboxMore() {
        if (this.data.inboxLoading || !this.data.inboxHasMore || this.data.inboxAcking || this._inboxBusy) {
            return;
        }
        const that = this;
        const gen = this._inboxGen;
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        const token = (this._inboxReadSeq = (this._inboxReadSeq || 0) + 1);
        this._inboxBusy = true;
        haptics.light();
        this.setData({ inboxLoading: true });
        const after = Number(this.data.inboxAckSeq) || 0;
        const guard = function () {
            return token !== that._inboxReadSeq || boardEpoch !== that._boardEpoch
                || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                || gen !== that._inboxGen || !that.data.inboxSheet;
        };
        squat.fetchInbox(after, 50, { isCancelled: guard }).then(function (res) {
            if (token === that._inboxReadSeq) {
                that._inboxBusy = false;
            }
            if (guard()) {
                return; // 抽屉已关闭/重开、ACK 已发起或清理开始：丢弃过期回包
            }
            if (that.data.inboxAcking) {
                that.setData({ inboxLoading: false });
                return;
            }
            that.applyInbox(res, true);
        }).catch(function (err) {
            if (token === that._inboxReadSeq) {
                that._inboxBusy = false;
            }
            if (guard() || (err && err.cancelled)) {
                if (gen === that._inboxGen && that.data.inboxSheet && !that.data.inboxAcking) {
                    that.setData({ inboxLoading: false });
                }
                return;
            }
            that.setData({ inboxLoading: false });
            wx.showToast({ title: '加载失败，请重试', icon: 'none' });
        });
    },

    onInboxAck() {
        if (this.data.inboxAcking || !this.data.inboxCanAck) {
            return;
        }
        const seq = Number(this.data.inboxAckSeq) || 0;
        if (seq <= 0) {
            return;
        }
        const that = this;
        const gen = this._inboxGen;
        const myEpoch = squat.cleanupEpoch();
        const boardEpoch = this._boardEpoch;
        haptics.tap();
        // 丢弃所有在 ACK 之前发出的收件箱读取，避免旧未读数/旧列表晚到回写
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this.setData({ inboxAcking: true, inboxLoading: false });
        squat.ackInbox(seq).then(function (ar) {
            // 账号/榜单代次/清理状态失效：丢弃整包（页面级对账也不再做）
            if (boardEpoch !== that._boardEpoch || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return;
            }
            const sheetOwned = gen === that._inboxGen && that.data.inboxSheet;
            if (ar && typeof ar.ackedSeq === 'number') {
                that._inboxAcked = Math.max(Number(that._inboxAcked || 0), Number(ar.ackedSeq));
                if (sheetOwned) {
                    const items = that.data.inboxItems || [];
                    const lastSeq = items.length ? items[items.length - 1].seq : 0;
                    const canAck = items.length > 0 && lastSeq > that._inboxAcked;
                    that.setData({
                        inboxAcking: false,
                        inboxCanAck: canAck,
                        inboxAckText: canAck ? '本页标为已读' : '已标为已读',
                        inboxUnreadHint: canAck ? '还有新签未标读，再点一次标为已读' : '',
                    });
                    wx.showToast({ title: '已标为已读', icon: 'none' });
                }
            } else if (sheetOwned) {
                // 畸形成功回包：结果不明，复位按钮并重新对账
                that.setData({ inboxAcking: false });
            }
            // 页面级对账与收件箱重取：即使 ACK 回包前抽屉已关闭/点回赠/重开也执行；
            // 作废 ACK 结算前发出的收件箱读取（重开抽屉后的首批 GET 可能在 ACK 提交前读到旧未读数）
            that._reconcileInboxAfterAck();
        }).catch(function (err) {
            if (boardEpoch !== that._boardEpoch || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return;
            }
            const sheetOwned = gen === that._inboxGen && that.data.inboxSheet;
            if (sheetOwned) {
                that.setData({ inboxAcking: false });
                if (!(err && (err.aborted || err.cancelled))) {
                    wx.showToast({ title: (err && err.message) || '标记失败，请重试', icon: 'none' });
                }
            }
            if (err && (err.aborted || err.cancelled)) {
                return;
            }
            // 超时/网络失败可能已在服务端落库：同样作废在途读数并以服务端为准重新对账
            that._reconcileInboxAfterAck();
        });
    },

    // ACK 结算后统一对账：作废此前发出的收件箱读取与状态读取，重新拉取状态与当前抽屉首批
    _reconcileInboxAfterAck() {
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this._invalidateStateReads();
        this.refreshState().catch(function () {});
        if (this._visible) {
            this.schedulePoll(this.pollBase());
        }
        if (this.data.inboxSheet && this.data.joined && this.data.cheerOk && !this.data.cheerUnavailable) {
            // 当前仍打开收件箱：按当前代次重新取首批，纠正与 ACK 交错读到的旧未读数/旧列表
            this.loadInboxFirst(this._inboxGen);
            this.scheduleInboxPoll();
        }
    },

    closeInbox() {
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._inboxReadSeq = (this._inboxReadSeq || 0) + 1;
        this._inboxBusy = false;
        this.stopInboxPoll();
        this.setData({ inboxSheet: false, inboxAcking: false, inboxLoading: false });
        if (this._visible && this.data.joined) {
            this.schedulePoll(this.pollBase());
        }
    },

    // 成功空响应：清掉首次请求可能留下的错误态与加载态；已有分页的列表/游标/已读边界保持不变
    _applyInboxEmpty(res) {
        const unread = res && res.unreadCount !== undefined
            ? Number(res.unreadCount)
            : Number(this.data.inboxUnread || 0);
        const received = res && res.receivedCount !== undefined
            ? Number(res.receivedCount)
            : Number(this.data.receivedCount || 0);
        this.setData({
            inboxUnread: unread,
            receivedCount: received,
            inboxUnreadHint: unread > 0 ? ('还有 ' + unread + ' 张未读，看完再一起标为已读') : '',
            inboxError: '',
            inboxLoading: false,
        });
    },

    scheduleInboxPoll() {
        const that = this;
        if (this._inboxPollTimer) {
            clearTimeout(this._inboxPollTimer);
            this._inboxPollTimer = null;
        }
        this._inboxPollTimer = setTimeout(function () {
            that._inboxPollTimer = null;
            if (!that._visible || !that.data.inboxSheet) {
                return;
            }
            if (that.data.inboxAcking || that._inboxBusy || that.data.inboxLoading) {
                that.scheduleInboxPoll();
                return;
            }
            // 每 10 秒只把「已展示最后一页之后」的新签追加进来，不覆盖已加载分页、不回退确认范围
            const hasItems = (that.data.inboxItems || []).length > 0;
            const after = hasItems ? that.data.inboxAckSeq : undefined;
            const gen = that._inboxGen;
            const myEpoch = squat.cleanupEpoch();
            const boardEpoch = that._boardEpoch;
            const token = (that._inboxReadSeq = (that._inboxReadSeq || 0) + 1);
            that._inboxBusy = true;
            const guard = function () {
                return token !== that._inboxReadSeq || boardEpoch !== that._boardEpoch
                    || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                    || gen !== that._inboxGen || !that.data.inboxSheet;
            };
            const scheduleNext = function () {
                if (!that._inboxPollTimer && that._visible && that.data.inboxSheet) {
                    that.scheduleInboxPoll();
                }
            };
            squat.fetchInbox(after, 20, { isCancelled: guard }).then(function (res) {
                if (token === that._inboxReadSeq) {
                    that._inboxBusy = false;
                }
                if (guard() || that.data.inboxAcking) {
                    scheduleNext();
                    return;
                }
                const rows = (res && res.items) || [];
                if (rows.length) {
                    that.applyInbox(res, true);
                } else {
                    that._applyInboxEmpty(res);
                }
                scheduleNext();
            }).catch(function () {
                if (token === that._inboxReadSeq) {
                    that._inboxBusy = false;
                }
                scheduleNext();
            });
        }, 10000);
    },

    stopInboxPoll() {
        if (this._inboxPollTimer) {
            clearTimeout(this._inboxPollTimer);
            this._inboxPollTimer = null;
        }
    },
});

/* ---------------- 工具函数 ---------------- */

// 榜单只展示昵称与段位图标：昵称不能还是「我」「拉友xxxx」这种兜底名
function profileReady(me) {
    if (!me || !me.nick || me.nick === '我') {
        return false;
    }
    return String(me.nick).indexOf('拉友') !== 0;
}

function iconOf(u) {
    const level = typeof u.tierLevel === 'number' ? u.tierLevel : -1;
    return TIER_ICON_BY_LEVEL[level] || '/assets/rank/none.png';
}

// 底部导航是自定义组件，切页后要主动告诉它高亮第几项
function syncTabBar(page, index) {
    if (typeof page.getTabBar !== 'function') {
        return;
    }
    const bar = page.getTabBar();
    if (bar && bar.setData) {
        bar.setData({ selected: index });
    }
}
