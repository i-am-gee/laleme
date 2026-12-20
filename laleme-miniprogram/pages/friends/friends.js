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

        /* ---------- 好运签（榜单行尾「签」） ---------- */
        cheerOk: false,
        cheerUnavailable: false,
        receivedCount: 0,
        inboxUnread: 0,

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
        inboxAckText: '收起',
        inboxAckSeq: 0,
        inboxAcking: false,
        inboxUnreadHint: '',

        wishFlight: { show: false, label: '', nick: '' },
    },

    onLoad() {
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
        this._visible = false;
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this._stateSeenAt = 0;
        this._serverTime = 0;
        this._inboxGen = 0;
        this._inboxAcked = 0;
        this._stateEpoch = undefined;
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
            this.stopInboxPoll();
            this._stateMap = {};
            this._cheerMeta = {};
            this._countMap = {};
            this.setData({
                ready: true,
                boardError: false,
                joined: false,
                list: [],
                cheerOk: false,
                cheerUnavailable: false,
                receivedCount: 0,
                inboxUnread: 0,
                cheerSheet: false,
                inboxSheet: false,
                cheerTarget: null,
                cheerCode: '',
            });
            return;
        }
        const pending = wx.getStorageSync('laleme_pk_join_pending');
        if (pending && Date.now() - Number(pending) < 60 * 1000) {
            wx.removeStorageSync('laleme_pk_join_pending');
            this._autoJoin = true;
        }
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
        const myEpoch = squat.cleanupEpoch();
        const aborted = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch();
        };
        const p = cloud.ensureToken(aborted)
            .then(function () {
                if (aborted()) {
                    return null;
                }
                // 先拿榜单首屏：不再等全量记录同步，避免进页转圈很久
                return cloud.call('/api/pk/board', 'GET', undefined, { isCancelled: aborted });
            })
            .then(function (res) {
                if (!res) {
                    return null;
                }
                if (aborted() || !that._visible) {
                    return null;
                }
                that.applyBoard(res);
                if (res.joined) {
                    that.refreshRemind();
                    that.refreshState().catch(function () {});
                    that.startTimers();
                    that.kickBackgroundSync(myEpoch, aborted);
                } else {
                    that.stopTimers();
                    that._stateMap = {};
                    that._cheerMeta = {};
                    that._countMap = {};
                    that.setData({
                        cheerOk: false,
                        cheerUnavailable: false,
                        receivedCount: 0,
                        inboxUnread: 0,
                        cheerSheet: false,
                        inboxSheet: false,
                        cheerTarget: null,
                        cheerCode: '',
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
                if ((err && err.cancelled) || aborted()) {
                    return;
                }
                if (!that._visible) {
                    return;
                }
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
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
    },

    // 首屏渲染后在后台补一轮同步（本地刚打的卡推上去），完成后静默刷新榜单一次修正「今天已拉」
    kickBackgroundSync(myEpoch, aborted) {
        const that = this;
        const now = Date.now();
        if (this._bgSyncAt && now - this._bgSyncAt < 12000) {
            return;
        }
        this._bgSyncAt = now;
        let task;
        try {
            task = sync.syncNow();
        } catch (e) {
            return;
        }
        if (!task || typeof task.then !== 'function') {
            return;
        }
        task.then(function () {
            if (aborted() || !that._visible || !that.data.joined) {
                return;
            }
            that.refreshBoardQuiet(myEpoch);
        }, function () {});
    },

    refreshBoardQuiet(myEpoch) {
        if (this._boardQuietBusy) {
            return;
        }
        this._boardQuietBusy = true;
        const that = this;
        const aborted = function () {
            return squat.hasPendingCleanup() || myEpoch !== squat.cleanupEpoch();
        };
        cloud.call('/api/pk/board', 'GET', undefined, { isCancelled: aborted }).then(function (res) {
            that._boardQuietBusy = false;
            if (!res || aborted() || !that._visible || !that.data.joined || !res.joined) {
                return;
            }
            that.applyBoard(res);
        }, function () {
            that._boardQuietBusy = false;
        });
    },

    /* ================= 加入 / 昵称 / 提醒 / 退出 ================= */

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
            content: '退出后立即从榜单消失，也看不到他人的排名；收到的好运签会一并清除。你的记录不受影响。',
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
                        that.resetBoardUi();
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

    resetBoardUi() {
        this.stopTimers();
        this.stopInboxPoll();
        this._stateMap = {};
        this._cheerMeta = {};
        this._countMap = {};
        this._inboxGen = (this._inboxGen || 0) + 1;
        this.setData({
            cheerOk: false,
            cheerUnavailable: false,
            receivedCount: 0,
            inboxUnread: 0,
            cheerSheet: false,
            inboxSheet: false,
            cheerTarget: null,
            cheerCode: '',
            inboxItems: [],
            inboxHasMore: false,
            inboxCanAck: false,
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

    /* ================= 好运签状态：轮询收件数 / 送签额度 ================= */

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
                that._cheerMeta = {};
                that._countMap = {};
                that.setData({ cheerOk: false, joined: false, receivedCount: 0, inboxUnread: 0 });
                squat.setJoined(false);
                that.stopTimers();
                return st;
            }
            if (st.boardSquatVersion === undefined) {
                // 旧服务端：保留榜单，只隐藏行尾「签」
                that.degradeCheers();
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
                // 旧服务端无该路由：降级为只有榜单
                that.degradeCheers();
                throw err;
            }
            throw err;
        });
        return this._statePromise;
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
    },

    pollBase() {
        const busy = this.data.inboxSheet || this.data.cheerSheet;
        return busy ? 8000 : 15000;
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
            that.refreshState().then(function () {
                that._pollFail = 0;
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
        this.setData({
            inboxSheet: false,
            cheerSheet: true,
            cheerTarget: { memberId: mid, nick: nick || '拉友' },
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
            that.bumpCheerCount(target.memberId);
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

    /* ================= 收到的签：明细（显式已读） ================= */

    openInbox() {
        if (!this.data.joined || !this.data.cheerOk || this.data.cheerUnavailable) {
            return Promise.resolve();
        }
        haptics.light();
        this._inboxGen = (this._inboxGen || 0) + 1;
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
        return Promise.resolve();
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
            inboxAckText: canAck ? '本页标为已读' : (list.length ? '已标为已读' : '收起'),
            inboxUnreadHint: unread > 0 ? ('还有 ' + unread + ' 张未读，看完再一起标为已读') : '',
            inboxUnread: unread,
            receivedCount: received,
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
                        : Number(that.data.inboxUnread || 0);
                    const received = res && res.receivedCount !== undefined
                        ? Number(res.receivedCount)
                        : Number(that.data.receivedCount || 0);
                    that.setData({
                        inboxUnread: unread,
                        receivedCount: received,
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
