const cloud = require('../../utils/cloud.js');
const sync = require('../../utils/sync.js');
const squat = require('../../utils/squat.js');
const subscribe = require('../../utils/subscribe.js');
const haptics = require('../../utils/haptics.js');
const { getNavTop } = require('../../utils/nav.js');
const theme = require('../../utils/theme.js');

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

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function shortNick(nick) {
    const s = String(nick || '拉友');
    return s.length > 4 ? s.slice(0, 4) + '…' : s;
}

function cheerOptionsOf(selected) {
    return squat.CHEER_OPTIONS.map(function (o) {
        return { code: o.code, label: o.label, tag: o.tag, selected: o.code === selected };
    });
}

Page({
    data: {
        xmas: false,
        navTop: 72,
        ready: false,
        boardError: false,
        cloudOff: false,
        cloudEnabled: true,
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
        sheetAvatar: '',
        sheetNick: '',
        sheetReady: false,

        /* ---------- 顺气池 ---------- */
        squatOk: false,
        poolReady: false,
        poolUnavailable: false,
        poolError: '',
        poolExpanded: false,
        poolPage: 0,
        poolPages: 1,
        poolCanExpand: false,
        poolHasMorePages: false,
        poolUnread: 0,
        poolTodayCheers: 0,
        poolQuote: '',
        poolOthers: [],
        own: { cls: 'idle', statusText: '开蹲', running: false, timeText: '00:00', hasSummary: false, canManage: false },

        startSheet: false,
        ownSheet: false,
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
        inboxItems: [],
        inboxHasMore: false,
        inboxCanAck: false,
        inboxAckText: '收起',
        inboxAckSeq: 0,
        inboxAcking: false,
        inboxUnreadHint: '',

        summarySheet: false,
        summary: null,
        wishFlight: { show: false, label: '', nick: '' },
    },

    onLoad() {
        const self = this;
        const rawSetData = this.setData.bind(this);
        this.setData = function (patch, cb) {
            return rawSetData(patch, function () {
                if (patch && ('sheetOpen' in patch || 'startSheet' in patch || 'ownSheet' in patch
                    || 'cheerSheet' in patch || 'inboxSheet' in patch || 'summarySheet' in patch)) {
                    self._syncTabBar();
                }
                if (typeof cb === 'function') {
                    cb();
                }
            });
        };
        this.setData({ navTop: getNavTop() });
        this._visible = false;
        this._stateMap = {};
        this._stateSeenAt = 0;
        this._serverTime = 0;
        this._othersFull = [];
        this._order = [];
        this._recoverTried = {};
        this._inboxGen = 0;
        this._inboxAcked = 0;
        this._stateEpoch = undefined;
        const that = this;
        // 待确认结束重试成功后更新小结（只在当前页可见且同一场时刷新）
        this._summaryListener = function (sum) {
            if (!that._visible || !sum) {
                return;
            }
            if (that.data.summarySheet && that.data.summary && that.data.summary.sessionId === sum.sessionId) {
                that.showSummary(sum);
            }
            that.renderPool();
        };
        squat.setSummaryListener(this._summaryListener);
    },

    onShow() {
        this._visible = true;
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 2);
        this._syncTabBar();
        subscribe.preload();
        const cfg = cloud.readConfig();
        const cloudOn = !!cfg.enabled;
        this.setData({ cloudEnabled: cloudOn, cloudOff: !cloudOn });
        if (!cloudOn) {
            this.stopTimers();
            this.setData({
                ready: true,
                boardError: false,
                joined: false,
                list: [],
                squatOk: false,
                poolReady: false,
                poolUnavailable: false,
                poolError: '',
                poolOthers: [],
            });
            return;
        }
        const pending = wx.getStorageSync('laleme_pk_join_pending');
        if (pending && Date.now() - Number(pending) < 60 * 1000) {
            wx.removeStorageSync('laleme_pk_join_pending');
            this._autoJoin = true;
        }
        // 回页不强弹小结；已保存的旧小结顺手清掉，只刷新待看标记
        const pend = squat.readPendingSummary();
        if (pend && pend.sessionId && squat.isSaved(pend.sessionId)) {
            squat.clearSummary();
        }
        this.renderPool();
        this.load();
    },

    onHide() {
        this._visible = false;
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
    },

    onUnload() {
        this._visible = false;
        this.stopTimers();
        this.stopInboxPoll();
        this._stopWishTimer();
        squat.setSummaryListener(null);
    },

    /* ================= 榜单加载 ================= */

    load() {
        const that = this;
        if (!this.data.cloudEnabled) {
            return Promise.resolve();
        }
        const myEpoch = squat.cleanupEpoch();
        const aborted = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch();
        };
        return cloud.ensureToken(aborted)
            // 榜单读的是服务端聚合数据：先把本地刚打的卡推上去，否则会显示成「今天还未打卡」
            .then(function () {
                if (aborted()) {
                    return null;
                }
                return sync.syncAfterWrite().catch(function () {});
            })
            .then(function () {
                if (aborted()) {
                    return null;
                }
                return cloud.call('/api/pk/board', 'GET', undefined, { isCancelled: aborted });
            })
            .then(function (res) {
                if (!res) {
                    return null;
                }
                if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                    return null; // 清理前发出的榜单回包作废：不得写回 joined 等本机状态
                }
                const list = (res.list || []).map(function (u) {
                    return Object.assign({}, u, { tierIcon: iconOf(u) });
                });
                const me = res.me || list.filter(function (u) { return u.isMe; })[0] || null;
                that._boardList = list;
                squat.setJoined(!!res.joined);
                that.setData({
                    ready: true,
                    boardError: false,
                    joined: !!res.joined,
                    count: res.count || 0,
                    limit: res.limit || 100,
                    list: list,
                    myRank: res.myRank || 0,
                    me: me || that.data.me,
                    meIcon: me ? iconOf(me) : that.data.meIcon,
                    poolExpanded: false,
                    poolPage: 0,
                });
                that.setData({ canShare: profileReady(that.data.me) });
                if (res.joined) {
                    that.refreshRemind();
                    that.renderPool();
                    that.refreshState().catch(function () {});
                    that.startTimers();
                } else {
                    that.stopTimers();
                    that._stateMap = {};
                    that._othersFull = [];
                    that.setData({
                        poolReady: false,
                        poolUnavailable: false,
                        poolError: '',
                        poolOthers: [],
                        poolUnread: 0,
                        poolTodayCheers: 0,
                        own: { cls: 'idle', statusText: '开蹲', running: false, timeText: '00:00', hasSummary: false, canManage: false },
                    });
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
                if ((err && err.cancelled) || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                    return;
                }
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            });
    },

    /* ================= 加入 / 昵称 / 提醒 / 退出（沿用原逻辑） ================= */

    onJoin() {
        const that = this;
        haptics.tap();
        this.openNickSheet(null, function () {
            that.doJoin();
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
                that.load();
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
        const me = preset || this.data.me || {};
        const rawNick = String(me.nick || '');
        const usable = rawNick && rawNick !== '我' && rawNick.indexOf('拉友') !== 0;
        this._afterProfile = then || null;
        const bar = this.getTabBar && this.getTabBar();
        if (bar) {
            bar.setData({ hidden: true });
        }
        this.setData({
            sheetOpen: true,
            sheetPending: !!then,
            sheetNickInit: usable ? rawNick : '',
            sheetNick: usable ? rawNick : '',
            sheetReady: usable,
        });
    },

    noop() {},

    onPageScroll(e) {
        this._scrollTop = Number(e && e.scrollTop) || 0;
    },

    // 底部导航是自定义组件，任一底部浮层打开时先隐藏，避免遮挡
    _syncTabBar() {
        const any = !!(this.data.sheetOpen || this.data.startSheet || this.data.ownSheet
            || this.data.cheerSheet || this.data.inboxSheet || this.data.summarySheet);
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
                that.refreshRemind();
                return;
            }
            subscribe.setSettings({ friendNotify: true })
                .then(function () {
                    wx.showToast({ title: '已开启', icon: 'success' });
                    that.refreshRemind();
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
            content: '退出后立即从榜单消失，也看不到他人的排名；你的一起蹲状态与好运签会一并清除。你的记录不受影响。',
            confirmText: '退出',
            cancelText: '再想想',
            confirmColor: '#8E8E93',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '退出中' });
                squat.leavePk()
                    .then(function () {
                        wx.hideLoading();
                        haptics.tap();
                        wx.showToast({ title: '已退出', icon: 'none' });
                        that.resetPoolUi();
                        that.load();
                    })
                    .catch(function (err) {
                        wx.hideLoading();
                        if (squat.hasPendingCleanup()) {
                            wx.showToast({ title: '等待退出确认，联网后自动完成', icon: 'none', duration: 2400 });
                        } else {
                            wx.showToast({ title: (err && err.message) || '退出失败', icon: 'none' });
                        }
                    });
            },
        });
    },

    resetPoolUi() {
        this.stopTimers();
        this.stopInboxPoll();
        this._stateMap = {};
        this._othersFull = [];
        this._order = [];
        this.setData({
            poolReady: false,
            poolUnavailable: false,
            poolError: '',
            poolOthers: [],
            poolUnread: 0,
            poolTodayCheers: 0,
            poolExpanded: false,
            poolPage: 0,
            startSheet: false,
            ownSheet: false,
            cheerSheet: false,
            inboxSheet: false,
            summarySheet: false,
        });
    },

    refreshRemind() {
        const that = this;
        subscribe.status().then(function (res) {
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
        this.setData({ sheetNick: String(e.detail.value || '').trim() });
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
        const bar = this.getTabBar && this.getTabBar();
        if (bar) {
            bar.setData({ hidden: false });
        }
        this.setData({ sheetOpen: false, kbHeight: 0 });
    },

    onSheetSubmit() {
        const that = this;
        const nick = String(this.data.sheetNick || '').trim();
        if (!nick) {
            wx.showToast({ title: '先填一个昵称', icon: 'none' });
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

    onShareAppMessage() {
        const me = this.data.me || {};
        const days = Number(me.streak) || 0;
        return {
            title: days > 0
                ? '我连续 ' + days + ' 天，敢来挑战吗'
                : '拉了么 PK 榜 · 敢来挑战吗',
            path: '/pages/friends/friends',
        };
    },

    onShareTimeline() {
        const me = this.data.me || {};
        const days = Number(me.streak) || 0;
        return { title: days > 0 ? '我连续 ' + days + ' 天，敢来挑战吗' : '拉了么 PK 榜 · 敢来挑战吗' };
    },

    goMe() {
        haptics.tap();
        wx.switchTab({ url: '/pages/me/me' });
    },

    /* ================= 顺气池：状态轮询与本地渲染 ================= */

    refreshState() {
        if (!this.data.joined || !this.data.cloudEnabled || squat.hasPendingCleanup()) {
            return Promise.resolve(null);
        }
        if (this._statePromise) {
            return this._statePromise;
        }
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        const aborted = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch();
        };
        this._statePromise = cloud.call('/api/pk/squat/state', 'GET', undefined, { isCancelled: aborted }).then(function (st) {
            that._statePromise = null;
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return null; // 清理前发出的回包作废，不再落地到页面
            }
            if (!st || st.joined === false) {
                that._stateMap = {};
                that._othersFull = [];
                that.setData({ poolReady: false, joined: false, poolOthers: [] });
                squat.setJoined(false);
                that.stopTimers();
                return st;
            }
            if (st.boardSquatVersion === undefined) {
                // 旧服务端：保留榜单，一起蹲区域提示暂不可用
                that._stateMap = {};
                that._othersFull = [];
                that.setData({
                    poolReady: false,
                    poolUnavailable: true,
                    squatOk: false,
                    poolError: '',
                    poolOthers: [],
                    startSheet: false,
                    ownSheet: false,
                    cheerSheet: false,
                    cheerTarget: null,
                    cheerCode: '',
                    inboxSheet: false,
                });
                that.stopTimers();
                that.stopInboxPoll();
                return st;
            }
            that._stateEpoch = myEpoch;
            that.applyState(st);
            return st;
        }, function (err) {
            that._statePromise = null;
            if ((err && err.cancelled) || aborted()) {
                return null;
            }
            if (err && err.httpStatus === 404) {
                // 旧服务端无该路由：只降级顺气池，保留原榜功能
                that._stateMap = {};
                that._othersFull = [];
                that.setData({
                    poolReady: false,
                    poolUnavailable: true,
                    squatOk: false,
                    poolError: '',
                    poolOthers: [],
                    startSheet: false,
                    ownSheet: false,
                    cheerSheet: false,
                    cheerTarget: null,
                    cheerCode: '',
                    inboxSheet: false,
                });
                that.stopTimers();
                that.stopInboxPoll();
                throw err;
            }
            that.setData({
                poolReady: false,
                poolError: (err && err.message) || '暂时连不上顺气池',
            });
            that.renderPool();
            throw err;
        });
        return this._statePromise;
    },

    applyState(st) {
        if (squat.hasPendingCleanup()) {
            return;
        }
        if (this._stateEpoch !== undefined && this._stateEpoch !== squat.cleanupEpoch()) {
            return;
        }
        const now = Date.now();
        const map = {};
        (st.members || []).forEach(function (m) {
            map[m.memberId] = m;
        });
        this._stateMap = map;
        this._stateSeenAt = now;
        this._serverTime = Number(st.serverTime || now);
        this._activeCount = Number(st.activeCount || 0);
        this._memberCount = Number(st.memberCount || (st.members || []).length);

        const me = st.me || {};
        const local = squat.readSession();
        const pending = squat.readPendingSummary();
        const endingId = pending && pending.pendingEnd ? pending.sessionId : '';
        if (me.sessionId && me.sessionId !== endingId && (me.state === 'ACTIVE' || me.state === 'HIDDEN')) {
            if (!local || local.sessionId !== me.sessionId) {
                if (!squat.adoptFromMe(me, this._serverTime, this._stateEpoch)) {
                    return; // 代次已变，放弃接管
                }
            } else {
                local.revision = Number(me.revision || local.revision);
                local.visibility = me.visibility || (me.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
                local.startedAt = Number(me.startedAt);
                local.expiresAt = Number(me.expiresAt);
                local.cheerCount = Number(me.cheerCount || 0);
                local.ending = false;
                if (local.visibility === 'PUBLIC') {
                    local.leaseUntil = Number(me.leaseUntil || 0);
                    local.leaseRemainMs = Math.max(0, Number(me.leaseUntil || 0) - this._serverTime);
                    local.leaseSeenAt = now;
                } else {
                    local.leaseUntil = 0;
                    local.leaseRemainMs = 0;
                }
                wx.setStorageSync('laleme_squat', local);
            }
        } else if (!me.sessionId && local && (local.ending || now >= Number(local.expiresAt || 0))) {
            squat.clearLocalSession();
        }

        this.setData({
            poolReady: true,
            poolUnavailable: false,
            poolError: '',
            squatOk: true,
            poolUnread: Number(me.unreadCount || 0),
            poolTodayCheers: Number(st.todayCheers || 0),
        });

        // 崩溃恢复：服务端标记的最近一场已结束会话，转成「待看小结」折角卡（不自动弹窗）
        if (!squat.readSession() && !squat.readPendingSummary() && me.latestEndedSessionId) {
            this.tryRecoverSummary(me.latestEndedSessionId);
        }
        this.renderPool();
    },

    tryRecoverSummary(sid) {
        if (!sid || this._recoverTried[sid]) {
            return;
        }
        if (squat.isSaved(sid) || squat.isSummaryClosed(sid)) {
            return;
        }
        this._recoverTried[sid] = true;
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        cloud.call('/api/pk/squat/summary?sessionId=' + encodeURIComponent(sid), 'GET')
            .then(function (sum) {
                if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                    return; // 清理前发出的恢复回包不得写回本机小结缓存
                }
                if (sum && sum.sessionId && !squat.isSaved(sum.sessionId) && !squat.isSummaryClosed(sum.sessionId)) {
                    squat.cacheSummary(sum);
                    that.renderPool();
                }
            })
            .catch(function (err) {
                if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                    return;
                }
                // 仅 404 视为永久不可取；网络/5xx 临时失败允许下一次轮询重试
                if (!(err && Number(err.httpStatus) === 404)) {
                    delete that._recoverTried[sid];
                }
            });
    },

    renderPool(done) {
        const now = Date.now();
        const boardList = this._boardList || [];
        const stateMap = this._stateMap || {};
        const seenAt = this._stateSeenAt || now;
        const serverTime = this._serverTime || seenAt;

        /* ----- 我的圆岛 ----- */
        const local = squat.readSession();
        const pending = squat.readPendingSummary();
        const pendingVisible = !!(pending && pending.sessionId
            && !squat.isSaved(pending.sessionId) && !squat.isSummaryClosed(pending.sessionId));
        let own = {
            cls: 'idle', statusText: '开蹲', running: false, timeText: '00:00',
            hasSummary: pendingVisible, canManage: false, paused: false, hidden: false,
        };
        if (local && local.ending) {
            own.running = true;
            own.canManage = true;
            own.cls = 'ending';
            own.statusText = '正在收工…';
            own.hasSummary = false;
        } else if (local && now < Number(local.expiresAt || 0)) {
            const timeText = squat.elapsedText(local);
            own.running = true;
            own.canManage = true;
            own.timeText = timeText;
            own.hasSummary = false;
            if (local.visibility === 'HIDDEN') {
                own.cls = 'hidden';
                own.hidden = true;
                own.statusText = '隐身中 ' + timeText;
            } else {
                const leaseEnd = squat.leaseEndsAt(local);
                if (leaseEnd && now < leaseEnd) {
                    own.cls = 'active';
                    own.statusText = '正在蹲 ' + timeText;
                } else {
                    own.cls = 'paused';
                    own.paused = true;
                    own.statusText = '暂未公开 ' + timeText;
                }
            }
        }

        /* ----- 榜友圆岛 ----- */
        const boardById = {};
        boardList.forEach(function (u) { boardById[u.memberId] = u; });
        const meMemberId = ((boardList.filter(function (u) { return u.isMe; })[0]) || {}).memberId || '';
        const candidates = [];
        const seen = {};
        boardList.forEach(function (u, idx) {
            if (u.isMe || u.memberId === meMemberId) {
                return;
            }
            seen[u.memberId] = true;
            candidates.push({ mid: u.memberId, board: u, order: idx });
        });
        Object.keys(stateMap).forEach(function (mid) {
            if (mid === meMemberId || seen[mid]) {
                return;
            }
            seen[mid] = true;
            candidates.push({ mid: mid, board: null, order: 1000 + candidates.length });
        });

        const list = candidates.map(function (c) {
            const sm = stateMap[c.mid] || { state: 'IDLE', cheersRemaining: 3, nextCheerAt: 0 };
            const b = c.board;
            let st = sm.state === 'ACTIVE' || sm.state === 'RECENT' ? sm.state : 'IDLE';
            let validUntil = 0;
            let recentUntil = 0;
            if (st === 'ACTIVE') {
                validUntil = seenAt + Math.max(0, Number(sm.publicValidForSec || 0)) * 1000;
                if (now >= validUntil) {
                    st = 'IDLE';
                }
            } else if (st === 'RECENT') {
                recentUntil = seenAt + Math.max(0, 30 * 60 - Number(sm.endedAgoSec || 0)) * 1000;
                if (now >= recentUntil) {
                    st = 'IDLE';
                }
            }
            const cls = st === 'ACTIVE' ? 'active' : (st === 'RECENT' ? 'recent' : 'idle');
            const statusText = st === 'ACTIVE' ? '正在蹲' : (st === 'RECENT' ? '刚结束' : '在岸边');
            const nick = (b && b.nick) || sm.nick || ('拉友' + c.mid.slice(-3));
            const tierLevel = b ? b.tierLevel : (typeof sm.tierLevel === 'number' ? sm.tierLevel : -1);
            const nextAtLocal = Number(sm.nextCheerAt || 0) > 0
                ? seenAt + Math.max(0, Number(sm.nextCheerAt) - serverTime)
                : 0;
            return {
                memberId: c.mid,
                nick: nick,
                shortNick: shortNick(nick),
                tierIcon: b ? b.tierIcon : (TIER_ICON_BY_LEVEL[tierLevel] || '/assets/rank/none.png'),
                tierLevel: tierLevel,
                todayDone: b ? !!b.todayDone : !!sm.todayDone,
                state: st,
                cls: cls,
                statusText: statusText,
                cheersRemaining: sm.cheersRemaining === undefined ? 3 : Number(sm.cheersRemaining),
                nextAtLocal: nextAtLocal,
                validUntil: validUntil,
                recentUntil: recentUntil,
                order: c.order,
            };
        });

        // 选签期间保持槽位稳定，不让正在看的目标换位置
        const rankCls = { active: 0, recent: 1, idle: 2 };
        let ordered;
        if (this.data.cheerSheet && this._order && this._order.length) {
            const prev = {};
            this._order.forEach(function (id) { prev[id] = 1; });
            ordered = [];
            this._order.forEach(function (id) {
                const hit = list.filter(function (x) { return x.memberId === id; })[0];
                if (hit) {
                    ordered.push(hit);
                }
            });
            list.forEach(function (x) {
                if (!prev[x.memberId]) {
                    ordered.push(x);
                }
            });
        } else {
            ordered = list.slice().sort(function (a, b) {
                return (rankCls[a.cls] - rankCls[b.cls]) || (a.order - b.order);
            });
        }
        this._othersFull = ordered;
        this._order = ordered.map(function (x) { return x.memberId; });

        const collapsedCount = 4;
        const pageSize = 6;
        const expanded = !!this.data.poolExpanded;
        const total = ordered.length;
        // 展开最多两批（每批 6 人），避免无限轮换
        const pages = Math.min(2, Math.max(1, Math.ceil(total / pageSize)));
        let page = Math.min(Number(this.data.poolPage) || 0, pages - 1);
        if (page < 0) {
            page = 0;
        }
        const shown = expanded
            ? ordered.slice(page * pageSize, page * pageSize + pageSize)
            : ordered.slice(0, collapsedCount);
        const activeCount = Number(this._activeCount || 0);
        const todayCheers = Number(this.data.poolTodayCheers || 0);
        let quote = activeCount > 0 ? (activeCount + ' 人正在蹲') : (total ? '池边很安静，递张签等 TA 回来' : '先坐一会儿，等榜友路过');
        if (todayCheers > 0) {
            quote += ' · 今日已递出 ' + todayCheers + ' 张签';
        }
        this.setData({
            own: own,
            poolOthers: shown.map(function (x) {
                return {
                    memberId: x.memberId,
                    shortNick: x.shortNick,
                    tierIcon: x.tierIcon,
                    todayDone: x.todayDone,
                    cls: x.cls,
                    statusText: x.statusText,
                };
            }),
            poolPage: page,
            poolPages: pages,
            poolHasMorePages: pages > 1,
            poolCanExpand: total > collapsedCount,
            poolQuote: quote,
        }, typeof done === 'function' ? done : undefined);
    },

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
        this.schedulePoll(15000);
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
        if (this._expiring) {
            this._expiring = false;
        }
    },

    pollBase() {
        const busy = this.data.poolExpanded || this.data.inboxSheet || this.data.cheerSheet;
        return busy ? 8000 : 15000;
    },

    schedulePoll(delay) {
        if (this._pollTimer) {
            clearTimeout(this._pollTimer);
            this._pollTimer = null;
        }
        if (!this._visible || !this.data.joined || !this.data.cloudEnabled) {
            return;
        }
        const that = this;
        this._pollTimer = setTimeout(function () {
            that._pollTimer = null;
            if (!that._visible || !that.data.joined || !that.data.cloudEnabled) {
                return;
            }
            that.refreshState().then(function () {
                that._pollFail = 0;
                if (that.data.poolUnavailable || !that.data.squatOk) {
                    return;
                }
                that.schedulePoll(that.pollBase());
            }, function (err) {
                if (that.data.poolUnavailable) {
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
        const now = Date.now();
        const s = squat.readSession();
        if (s && !s.ending && now >= Number(s.expiresAt || 0) && !this._expiring) {
            this._expiring = true;
            const that = this;
            const myEpoch = squat.cleanupEpoch();
            squat.handleExpired().then(function (sum) {
                that._expiring = false;
                if (that._visible && sum && myEpoch === squat.cleanupEpoch() && !squat.hasPendingCleanup()) {
                    that.showSummary(sum);
                }
                that.refreshState().catch(function () {});
            }).catch(function () {
                that._expiring = false;
            });
        }
        this.renderPool();
        if (this.data.cheerSheet) {
            this.refreshCheerSheet();
        }
    },

    onPoolRetry() {
        haptics.light();
        this.setData({ poolError: '' });
        const that = this;
        this.refreshState().then(function () {
            that.schedulePoll(that.pollBase());
        }, function () {});
    },

    _keepScrollAfterRender() {
        const top = Number(this._scrollTop || 0);
        if (top > 0) {
            wx.pageScrollTo({ scrollTop: top, duration: 0 });
        }
    },

    onPoolToggleExpand() {
        haptics.light();
        const next = !this.data.poolExpanded;
        this.setData({ poolExpanded: next, poolPage: 0 });
        const that = this;
        this.renderPool(function () {
            that._keepScrollAfterRender();
        });
    },

    onPoolNextPage() {
        haptics.light();
        const pages = Math.max(1, Number(this.data.poolPages) || 1);
        const next = ((Number(this.data.poolPage) || 0) + 1) % pages;
        this.setData({ poolPage: next });
        const that = this;
        this.renderPool(function () {
            that._keepScrollAfterRender();
        });
    },

    /* ================= 开蹲 / 隐身 / 收工 ================= */

    onPoolOwnTap() {
        if (!this.data.squatOk || this.data.poolUnavailable) {
            if (this.data.poolUnavailable) {
                wx.showToast({ title: '顺气池暂不可用', icon: 'none' });
            }
            return;
        }
        const own = this.data.own || {};
        if (own.canManage) {
            haptics.light();
            this.setData({ ownSheet: true, startSheet: false });
            return;
        }
        if (own.hasSummary) {
            this.onPoolOpenSummary();
            return;
        }
        haptics.light();
        this.setData({ startSheet: true, ownSheet: false, cheerSheet: false, inboxSheet: false });
    },

    closeStartSheet() {
        haptics.light();
        this.setData({ startSheet: false });
    },

    onStartPublic() {
        haptics.tap();
        this.doStart('PUBLIC');
    },

    onStartHidden() {
        haptics.tap();
        this.doStart('HIDDEN');
    },

    doStart(visibility) {
        if (this._starting) {
            return;
        }
        if (!this.data.squatOk || this.data.poolUnavailable) {
            wx.showToast({ title: '顺气池暂不可用', icon: 'none' });
            return;
        }
        if (squat.hasPendingCleanup()) {
            wx.showToast({ title: '正在处理退出确认，请稍后再试', icon: 'none' });
            return;
        }
        this._starting = true;
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        const aborted = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch();
        };
        const cfg = cloud.readConfig();
        const prep = cfg.token ? Promise.resolve() : cloud.ensureToken(aborted);
        prep.then(function () {
            if (aborted()) {
                const e = new Error('操作已取消');
                e.aborted = true;
                throw e;
            }
            return squat.start(visibility);
        }).then(function (res) {
            that._starting = false;
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return; // 清理已开始：不写 consent、不提示开蹲成功
            }
            squat.markConsent();
            haptics.tap();
            that.setData({ startSheet: false });
            if (res && res.state === 'ENDED') {
                wx.showToast({ title: '上一场已结束，再开一次吧', icon: 'none' });
            } else {
                wx.showToast({
                    title: visibility === 'HIDDEN' ? '悄悄占坑中' : '公开占坑成功',
                    icon: 'none',
                });
            }
            that.renderPool();
            that.refreshState().catch(function () {});
        }).catch(function (err) {
            that._starting = false;
            if ((err && err.aborted) || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return; // 被清理中止的操作静默结束
            }
            wx.showToast({ title: (err && err.message) || '暂时没能开蹲，请重试', icon: 'none' });
            that.refreshState().catch(function () {});
        });
    },

    closeOwnSheet() {
        haptics.light();
        this.setData({ ownSheet: false });
    },

    onToggleVisibility() {
        if (this._toggling) {
            return;
        }
        const own = this.data.own || {};
        const s = squat.readSession();
        if (!s) {
            this.closeOwnSheet();
            return;
        }
        this._toggling = true;
        const that = this;
        haptics.light();
        let task;
        let msg;
        if (own.paused) {
            task = squat.heartbeatNow();
            msg = '已恢复公开';
        } else if (s.visibility === 'PUBLIC') {
            task = squat.setVisibility('HIDDEN');
            msg = '已隐身，偷偷蹲';
        } else {
            task = squat.setVisibility('PUBLIC');
            msg = '已公开，光明正大蹲';
        }
        const myEpoch = squat.cleanupEpoch();
        Promise.resolve(task).then(function () {
            that._toggling = false;
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return;
            }
            haptics.tap();
            wx.showToast({ title: msg, icon: 'none' });
            that.setData({ ownSheet: false });
            that.renderPool();
            that.refreshState().catch(function () {});
        }).catch(function (err) {
            that._toggling = false;
            if ((err && err.aborted) || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return;
            }
            wx.showToast({ title: (err && err.message) || '操作没成功，请重试', icon: 'none' });
            that.refreshState().catch(function () {});
        });
    },

    onOwnEnd() {
        if (this._ending) {
            return;
        }
        if (!squat.readSession()) {
            this.setData({ ownSheet: false });
            this.refreshState().catch(function () {});
            return;
        }
        this._ending = true;
        haptics.tap();
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        squat.endCurrent().then(function (sum) {
            that._ending = false;
            that.setData({ ownSheet: false });
            if (myEpoch !== squat.cleanupEpoch() || squat.hasPendingCleanup()) {
                return;
            }
            that.showSummary(sum);
            that.renderPool();
            that.refreshState().catch(function () {});
        }).catch(function (err) {
            that._ending = false;
            that.setData({ ownSheet: false });
            if (myEpoch !== squat.cleanupEpoch() || squat.hasPendingCleanup()) {
                return;
            }
            if (err && err.pendingSummary) {
                that.showSummary(err.pendingSummary);
                wx.showToast({ title: '已停止本机计时，正在确认下线', icon: 'none' });
            } else {
                wx.showToast({ title: (err && err.message) || '结束失败，请重试', icon: 'none' });
            }
            that.renderPool();
            that.refreshState().catch(function () {});
        });
    },

    /* ================= 递好运签 ================= */

    onIslandTap(e) {
        const mid = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mid : '';
        this.openCheerByMember(mid);
    },

    onRowCheer(e) {
        const mid = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mid : '';
        this.openCheerByMember(mid);
    },

    openCheerByMember(mid) {
        if (!mid || !this.data.squatOk || this.data.poolUnavailable) {
            return;
        }
        let hit = (this._othersFull || []).filter(function (x) { return x.memberId === mid; })[0];
        if (!hit) {
            // 状态还没回来或成员只在榜单里：用榜单资料补齐目标，额度以服务端返回为准
            const b = (this._boardList || []).filter(function (u) { return u.memberId === mid && !u.isMe; })[0];
            if (!b) {
                return;
            }
            hit = {
                memberId: b.memberId,
                nick: b.nick || '拉友',
                statusText: '在岸边',
                cheersRemaining: 3,
                nextAtLocal: 0,
            };
        }
        haptics.light();
        this.setData({
            cheerSheet: true,
            startSheet: false,
            ownSheet: false,
            inboxSheet: false,
            cheerTarget: {
                memberId: hit.memberId,
                nick: hit.nick,
                statusText: hit.statusText,
            },
            cheerCode: '',
            cheerOptions: cheerOptionsOf(''),
            cheerSending: false,
        });
        this.refreshCheerSheet();
    },

    onInboxBack(e) {
        const mid = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.mid : '';
        const nick = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.nick : '';
        if (!mid) {
            return;
        }
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this.stopInboxPoll();
        let hit = (this._othersFull || []).filter(function (x) { return x.memberId === mid; })[0];
        if (!hit) {
            hit = { memberId: mid, nick: nick || '拉友', statusText: '在岸边' };
        }
        this.setData({
            inboxSheet: false,
            cheerSheet: true,
            startSheet: false,
            ownSheet: false,
            cheerTarget: { memberId: hit.memberId, nick: hit.nick, statusText: hit.statusText },
            cheerCode: '',
            cheerOptions: cheerOptionsOf(''),
            cheerSending: false,
        });
        this.refreshCheerSheet();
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
        const hit = (this._othersFull || []).filter(function (x) { return x.memberId === target.memberId; })[0];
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
        this.renderPool();
    },

    onSendCheer() {
        if (this.data.cheerSending || !this.data.cheerCanSend) {
            return;
        }
        if (!this.data.squatOk || this.data.poolUnavailable) {
            this.setData({ cheerSheet: false, cheerTarget: null, cheerCode: '' });
            wx.showToast({ title: '顺气池暂不可用', icon: 'none' });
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
        this.setData({ cheerSending: true });
        this.refreshCheerSheet();
        squat.sendCheer(target.memberId, code).then(function () {
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                that.setData({ cheerSending: false });
                return;
            }
            that.setData({
                cheerSending: false,
                cheerSheet: false,
                cheerTarget: null,
                cheerCode: '',
                wishFlight: { show: true, label: label, nick: nick },
            });
            haptics.tap();
            that._stopWishTimer();
            that._wishTimer = setTimeout(function () {
                that._wishTimer = null;
                that.setData({ wishFlight: { show: false, label: '', nick: '' } });
            }, 1500);
            that.renderPool();
            that.refreshState().catch(function () {});
        }).catch(function (err) {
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

    /* ================= 收件箱（显式已读） ================= */

    onPoolEnvelope() {
        if (!this.data.poolReady || !this.data.joined) {
            return;
        }
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this._inboxAcked = 0;
        this.setData({
            inboxSheet: true,
            startSheet: false,
            ownSheet: false,
            cheerSheet: false,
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
    },

    loadInboxFirst(gen) {
        const that = this;
        const myEpoch = squat.cleanupEpoch();
        const guard = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                || gen !== that._inboxGen || !that.data.inboxSheet;
        };
        squat.fetchInbox(undefined, 50, { isCancelled: guard }).then(function (res) {
            if (guard()) {
                return;
            }
            that.applyInbox(res, false);
        }).catch(function (err) {
            if (guard() || (err && err.cancelled)) {
                return;
            }
            that.setData({
                inboxLoading: false,
                inboxError: (err && err.message) || '收件箱暂时打不开',
                inboxAckText: '收起',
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
        const unread = res && res.unreadCount !== undefined ? Number(res.unreadCount) : Number(this.data.poolUnread || 0);
        const canAck = list.length > 0 && lastSeq > this._inboxAcked;
        this.setData({
            inboxItems: list,
            inboxLoading: false,
            inboxError: '',
            inboxHasMore: !!(res && res.hasMore),
            inboxCanAck: canAck,
            inboxAckSeq: lastSeq,
            inboxAckText: canAck ? '本页标为已读' : (list.length ? '已标为已读' : '收起'),
            inboxUnreadHint: unread > 0 ? ('还有 ' + unread + ' 张未读，看完再一起标为已读') : '',
            poolUnread: unread,
        });
    },

    onInboxMore() {
        if (this.data.inboxLoading || !this.data.inboxHasMore || this.data.inboxAcking) {
            return;
        }
        const that = this;
        const gen = this._inboxGen;
        haptics.light();
        this.setData({ inboxLoading: true });
        const after = Number(this.data.inboxAckSeq) || 0;
        const myEpoch = squat.cleanupEpoch();
        const guard = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                || gen !== that._inboxGen || !that.data.inboxSheet;
        };
        squat.fetchInbox(after, 50, { isCancelled: guard }).then(function (res) {
            if (guard()) {
                return; // 抽屉已关闭/重开或清理已开始：丢弃过期回包
            }
            if (that.data.inboxAcking) {
                // 确认进行中不追加，避免确认范围与展示列表错位
                that.setData({ inboxLoading: false });
                return;
            }
            that.applyInbox(res, true);
        }).catch(function (err) {
            if (guard() || (err && err.cancelled)) {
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
        haptics.tap();
        this.setData({ inboxAcking: true });
        squat.ackInbox(seq).then(function (ar) {
            if (gen !== that._inboxGen || !that.data.inboxSheet) {
                return;
            }
            if (squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                that.setData({ inboxAcking: false });
                return;
            }
            if (!ar || typeof ar.ackedSeq !== 'number') {
                // 未拿到服务端确认序号：不更新页面游标、不提示已读
                that.setData({ inboxAcking: false });
                return;
            }
            const confirmed = Number(ar.ackedSeq);
            that._inboxAcked = Math.max(Number(that._inboxAcked || 0), confirmed);
            // 按「服务端实际确认序号」与「当前展示尾序号」重算按钮：
            // 确认期间若有新页/新签追加超出本次确认范围，按钮保持可点
            const items = that.data.inboxItems || [];
            const lastSeq = items.length ? items[items.length - 1].seq : 0;
            const canAck = items.length > 0 && lastSeq > that._inboxAcked;
            that.setData({
                inboxAcking: false,
                inboxCanAck: canAck,
                inboxAckText: canAck ? '本页标为已读' : (items.length ? '已标为已读' : '收起'),
                inboxUnreadHint: canAck ? '还有新签未标读，再点一次标为已读' : '',
            });
            wx.showToast({ title: '已标为已读', icon: 'none' });
            that.refreshState().catch(function () {});
        }).catch(function (err) {
            if (gen !== that._inboxGen || !that.data.inboxSheet) {
                return;
            }
            that.setData({ inboxAcking: false });
            if ((err && (err.aborted || err.cancelled)) || squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()) {
                return; // 清理任务中止/代次已变：静默收尾，不弹失败提示
            }
            wx.showToast({ title: (err && err.message) || '标记失败，请重试', icon: 'none' });
        });
    },

    closeInbox() {
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
        this.stopInboxPoll();
        this.setData({ inboxSheet: false });
    },

    scheduleInboxPoll() {
        const that = this;
        if (this._inboxPollTimer) {
            clearTimeout(this._inboxPollTimer);
        }
        this._inboxPollTimer = setTimeout(function () {
            that._inboxPollTimer = null;
            if (!that._visible || !that.data.inboxSheet) {
                return;
            }
            if (that.data.inboxAcking) {
                that.scheduleInboxPoll();
                return;
            }
            // 打开收件箱时每 10 秒只把「已展示最后一页之后」的新签追加进来，
            // 不覆盖已加载分页，也不回退确认范围
            const hasItems = (that.data.inboxItems || []).length > 0;
            const after = hasItems ? that.data.inboxAckSeq : undefined;
            const gen = that._inboxGen;
            const myEpoch = squat.cleanupEpoch();
            const guard = function () {
                return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch()
                    || gen !== that._inboxGen || !that.data.inboxSheet;
            };
            squat.fetchInbox(after, 20, { isCancelled: guard }).then(function (res) {
                if (guard() || that.data.inboxAcking) {
                    return;
                }
                const rows = (res && res.items) || [];
                if (rows.length) {
                    that.applyInbox(res, true);
                } else {
                    const unread = res && res.unreadCount !== undefined
                        ? Number(res.unreadCount)
                        : Number(that.data.poolUnread || 0);
                    that.setData({
                        poolUnread: unread,
                        inboxUnreadHint: unread > 0 ? ('还有 ' + unread + ' 张未读，看完再一起标为已读') : '',
                    });
                }
            }).catch(function () {});
            that.scheduleInboxPoll();
        }, 10000);
    },

    stopInboxPoll() {
        if (this._inboxPollTimer) {
            clearTimeout(this._inboxPollTimer);
            this._inboxPollTimer = null;
        }
    },

    /* ================= 收工小结 ================= */

    onPoolOpenSummary() {
        const sum = squat.readPendingSummary();
        if (!sum) {
            this.renderPool();
            return;
        }
        haptics.light();
        this.showSummary(sum);
    },

    showSummary(sum) {
        if (!sum) {
            return;
        }
        const wall = (sum.wall || []).map(function (w) {
            const lvl = typeof w.tierLevel === 'number' ? w.tierLevel : -1;
            return {
                id: w.id,
                nick: w.nick || '拉友',
                label: squat.cheerLabel(w.code),
                tag: CHEER_TAG[w.code] || '好运签',
                icon: TIER_ICON_BY_LEVEL[lvl] || '/assets/rank/none.png',
            };
        });
        const sec = Math.max(0, Number(sum.durationSec || 0));
        const durationMin = Number(sum.durationMin) || Math.max(1, Math.min(60, Math.round(sec / 60)));
        const expired = sum.endReason === 'EXPIRED';
        this.setData({
            summarySheet: true,
            startSheet: false,
            ownSheet: false,
            cheerSheet: false,
            inboxSheet: false,
            summary: {
                sessionId: sum.sessionId,
                endedAt: Number(sum.endedAt || Date.now()),
                durationSec: sec,
                durationMin: durationMin,
                timeText: pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60),
                cheerCount: Number(sum.cheerCount !== undefined ? sum.cheerCount : wall.length),
                wall: wall,
                pendingEnd: !!sum.pendingEnd,
                expired: expired,
                headline: expired
                    ? '本次已到 60 分钟，已收工 · 收到 ' + Number(sum.cheerCount !== undefined ? sum.cheerCount : wall.length) + ' 张好运签'
                    : '本次奋战 ' + pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60) + ' · 收到 ' + Number(sum.cheerCount !== undefined ? sum.cheerCount : wall.length) + ' 张好运签',
            },
        });
        if (sum.sessionId) {
            squat.markSummaryShown(sum);
        }
        this.renderPool();
    },

    onSummarySave() {
        const sum = this.data.summary;
        if (!sum) {
            return;
        }
        haptics.tap();
        this.setData({ summarySheet: false });
        const that = this;
        wx.navigateTo({
            url: '/pages/record/record?durationMin=' + sum.durationMin
                + '&timestamp=' + sum.endedAt
                + '&sessionId=' + encodeURIComponent(sum.sessionId || ''),
            fail: function () {
                wx.showToast({ title: '打开记录表单失败', icon: 'none' });
                that.setData({ summarySheet: true });
            },
        });
    },

    onSummaryClose() {
        haptics.light();
        const sum = this.data.summary;
        if (sum && sum.sessionId) {
            squat.markSummaryClosed(sum.sessionId);
            if (sum.pendingEnd) {
                // 保留待确认结束的重试凭据，联网后由全局重试补交，不再弹小结
                const myEpoch = squat.cleanupEpoch();
                cloud.call('/api/pk/squat/end', 'POST', {
                    sessionId: sum.sessionId,
                    requestId: sum.retryRequestId || squat.genRequestId(),
                    reason: 'MANUAL',
                    elapsedSec: sum.durationSec || 0,
                }).then(function (serverSum) {
                    if (myEpoch !== squat.cleanupEpoch() || squat.hasPendingCleanup()) {
                        return; // 清理已开始：晚到的小结回包不得重新写回本机缓存
                    }
                    squat.cacheSummary(serverSum);
                }).catch(function () {});
            } else {
                squat.clearSummary();
            }
        }
        this.setData({ summarySheet: false, summary: null });
        this.renderPool();
        this.refreshState().catch(function () {});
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
