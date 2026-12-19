const cloud = require('../../utils/cloud.js');
const sync = require('../../utils/sync.js');
const squat = require('../../utils/squat.js');
const timer = require('../../utils/timer.js');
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

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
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
        cloudEnabled: true,
        squatList: [],
        squatActiveCount: 0,
        squatMemberCount: 0,
        squatTodayCheers: 0,
        squatLoading: true,
        squatError: '',
        squatConsent: false,
        cheerSheet: false,
        cheerTarget: null,
        cheerOptions: cheerOptionsOf(''),
        cheerCode: '',
        cheerSending: false,
        summarySheet: false,
        summary: null,
        wishFlight: { show: false, label: '', nick: '' },
    },

    onLoad() {
        this.setData({ navTop: getNavTop() });
        const that = this;
        this._summaryListener = function (sum) {
            if (that._visible && that.data.summary && sum && that.data.summary.sessionId === sum.sessionId) {
                that.showSummary(sum);
            }
        };
        squat.setSummaryListener(this._summaryListener);
    },

    onShow() {
        this._visible = true;
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 2);
        subscribe.preload();
        const cfg = cloud.readConfig();
        this.setData({ cloudEnabled: !!cfg.enabled });
        // 首页挑战横幅用 switchTab 进来（tab 不能带参数），
        // 用一个一次性标记表达「进来后直接弹加入」
        const pending = wx.getStorageSync('laleme_pk_join_pending');
        if (pending && Date.now() - Number(pending) < 60 * 1000) {
            wx.removeStorageSync('laleme_pk_join_pending');
            this._autoJoin = true;
        }
        this.checkPendingSummary();
        this.load();
    },

    onHide() {
        this._visible = false;
        this.stopSquatTimers();
    },

    onUnload() {
        this._visible = false;
        this.stopSquatTimers();
        if (this._wishTimer) {
            clearTimeout(this._wishTimer);
            this._wishTimer = null;
        }
        squat.setSummaryListener(null);
    },

    /* ---------------- 榜单加载 ---------------- */

    load() {
        const that = this;
        this._boardLoading = true;
        this._lastBoardLoadAt = Date.now();
        return cloud.ensureToken()
            // 榜单读的是服务端聚合数据：先把本地刚打的卡推上去，否则会显示成「今天还未打卡」
            .then(function () {
                return sync.syncAfterWrite().catch(function () {});
            })
            .then(function () {
                return cloud.call('/api/pk/board', 'GET');
            })
            .then(function (res) {
                that._boardLoading = false;
                const list = (res.list || []).map(function (u) {
                    return Object.assign({}, u, {
                        memberId: u.memberId || u.id,
                        tierIcon: iconOf(u),
                    });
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
                });
                that.setData({ canShare: profileReady(that.data.me) });
                if (res.joined) {
                    that.refreshRemind();
                    if (that.data.cloudEnabled) {
                        that.refreshSquat().catch(function () {});
                    }
                    that.startSquatTimers();
                } else {
                    that.stopSquatTimers();
                    that._roster = [];
                    that.setData({
                        squatList: [],
                        squatActiveCount: 0,
                        squatMemberCount: 0,
                        squatLoading: false,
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
                that._boardLoading = false;
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            });
    },

    /* ---------------- 一起蹲：状态轮询与渲染 ---------------- */

    refreshSquat() {
        if (!this.data.joined || !this.data.cloudEnabled) {
            return Promise.resolve(null);
        }
        if (this._squatPromise) {
            return this._squatPromise;
        }
        const that = this;
        this._squatPromise = cloud.call('/api/pk/squat/state', 'GET').then(function (res) {
            that._squatPromise = null;
            if (!res || res.joined === false) {
                return res;
            }
            that.applySquatState(res);
            that.setData({ squatError: '' });
            return res;
        }, function (err) {
            that._squatPromise = null;
            that.setData({
                squatError: (err && err.message) || '暂时看不到实时状态',
                squatLoading: false,
            });
            throw err;
        });
        return this._squatPromise;
    },

    applySquatState(st) {
        const now = Date.now();
        const me = st.me || {};
        const boardList = this._boardList || [];
        const stateMap = {};
        (st.members || []).forEach(function (m) {
            stateMap[m.memberId] = m;
        });

        // 本人服务端会话与本地计时对齐（多设备/重装后自动接管）
        const local = squat.readSession();
        const pendingSum = squat.readPendingSummary();
        const endingId = pendingSum && pendingSum.pendingEnd ? pendingSum.sessionId : '';
        if (me.sessionId && me.sessionId !== endingId && (me.state === 'ACTIVE' || me.state === 'HIDDEN')) {
            if (!local || local.sessionId !== me.sessionId) {
                squat.adoptFromMe(me);
            } else {
                local.revision = Number(me.revision || local.revision);
                local.visibility = me.visibility || (me.state === 'HIDDEN' ? 'HIDDEN' : 'PUBLIC');
                local.startedAt = Number(me.startedAt);
                local.expiresAt = Number(me.expiresAt);
                local.cheerCount = Number(me.cheerCount || 0);
                local.ending = false;
                wx.setStorageSync('laleme_squat', local);
            }
        } else if (!me.sessionId && local && (local.ending || Date.now() >= Number(local.expiresAt || 0))) {
            wx.removeStorageSync('laleme_squat');
            timer.stop();
        }

        const roster = [];
        const seen = {};
        boardList.forEach(function (u, idx) {
            const sm = stateMap[u.memberId] || { state: 'IDLE', cheersRemaining: 3, nextCheerAt: 0 };
            const isMe = !!u.isMe || u.memberId === me.memberId;
            seen[u.memberId] = true;
            const item = {
                memberId: u.memberId,
                nick: u.nick,
                tierIcon: u.tierIcon,
                tierLevel: u.tierLevel,
                todayDone: !!u.todayDone,
                isMe: isMe,
                order: idx,
                state: sm.state,
                elapsedSec: Number(sm.elapsedSec || 0),
                endedAgoSec: Number(sm.endedAgoSec || 0),
                cheersRemaining: sm.cheersRemaining === undefined ? 3 : Number(sm.cheersRemaining),
                nextCheerAt: Number(sm.nextCheerAt || 0),
                seenAt: now,
            };
            if (isMe) {
                if (me.sessionId && (me.state === 'ACTIVE' || me.state === 'HIDDEN')) {
                    item.isSquatting = true;
                    item.hidden = me.state === 'HIDDEN';
                    item.startedAt = Number(me.startedAt);
                    item.expiresAt = Number(me.expiresAt);
                    item.sessionId = me.sessionId;
                    item.state = 'ACTIVE';
                } else {
                    item.isSquatting = false;
                    item.state = 'IDLE';
                }
            }
            roster.push(item);
        });

        // 新成员加入榜单后自动补拉一次名单（限频，避免状态轮询打回 board）
        const missing = (st.members || []).some(function (m) { return !seen[m.memberId]; });
        if (missing && !this._boardLoading && now - (this._lastBoardLoadAt || 0) > 10000) {
            const that = this;
            setTimeout(function () { that.load(); }, 0);
        }

        const order = { ACTIVE: 0, RECENT: 1, IDLE: 2 };
        roster.sort(function (a, b) {
            if (a.isMe !== b.isMe) {
                return a.isMe ? -1 : 1;
            }
            const sa = order[a.state] === undefined ? 2 : order[a.state];
            const sb = order[b.state] === undefined ? 2 : order[b.state];
            if (sa !== sb) {
                return sa - sb;
            }
            return a.order - b.order;
        });
        this._roster = roster;
        this._squatState = st;
        this.renderSquat();
    },

    renderSquat() {
        if (!this._roster) {
            return;
        }
        const now = Date.now();
        const list = this._roster.map(function (item) {
            let statusText = '';
            let statusClass = 'idle';
            let actionType = '';
            let actionText = '';
            let disabled = false;
            if (item.isMe) {
                if (item.isSquatting) {
                    const sec = Math.max(0, Math.min(3600, Math.floor((Math.min(now, item.expiresAt) - item.startedAt) / 1000)));
                    const t = pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
                    statusText = item.hidden ? '偷偷蹲 ' + t + ' · 隐身中' : '正在蹲 ' + t;
                    statusClass = item.hidden ? 'hidden' : 'active';
                    actionType = 'me-active';
                } else {
                    statusText = item.todayDone ? '今日已顺畅 · 还没开蹲' : '还在岸边观望';
                    statusClass = 'idle';
                    actionType = 'open';
                    actionText = '开蹲';
                }
            } else {
                if (item.state === 'ACTIVE') {
                    const sec = Math.max(0, Math.min(3600, Number(item.elapsedSec || 0) + Math.floor((now - item.seenAt) / 1000)));
                    const t = pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60);
                    statusText = '正在蹲 ' + t;
                    statusClass = 'active';
                } else if (item.state === 'RECENT') {
                    const ago = Number(item.endedAgoSec || 0) + Math.floor((now - item.seenAt) / 1000);
                    statusText = '刚收工 · ' + squat.agoText(ago);
                    statusClass = 'recent';
                } else {
                    statusText = item.todayDone ? '今日已顺畅' : '在岸边观望';
                    statusClass = 'idle';
                }
                if (item.nextCheerAt > now) {
                    actionType = 'cooldown';
                    actionText = '冷却 ' + Math.ceil((item.nextCheerAt - now) / 1000) + 's';
                    disabled = true;
                } else if (Number(item.cheersRemaining || 0) <= 0) {
                    actionType = 'full';
                    actionText = '今日已满';
                    disabled = true;
                } else {
                    actionType = 'cheer';
                    actionText = item.state === 'ACTIVE' ? '递好运签' : '祈愿';
                }
            }
            return Object.assign({}, item, {
                statusText: statusText,
                statusClass: statusClass,
                actionType: actionType,
                actionText: actionText,
                disabled: disabled,
            });
        });
        this.setData({
            squatList: list,
            squatActiveCount: (this._squatState && this._squatState.activeCount) || 0,
            squatMemberCount: list.length,
            squatTodayCheers: (this._squatState && this._squatState.todayCheers) || 0,
            squatLoading: false,
        });
    },

    startSquatTimers() {
        this.stopSquatTimers();
        if (!this._visible) {
            return;
        }
        const that = this;
        this._squatTickTimer = setInterval(function () {
            if (!that._visible) {
                return;
            }
            const s = squat.readSession();
            if (s && !s.ending && Date.now() >= Number(s.expiresAt || 0)) {
                squat.handleExpired().then(function (sum) {
                    if (sum && that._visible) {
                        that.showSummary(sum);
                    }
                    that.refreshSquat().catch(function () {});
                }).catch(function () {});
                return;
            }
            if (that._roster) {
                that.renderSquat();
            }
        }, 1000);
        this._squatPollFail = 0;
        this.scheduleSquatPoll(5000);
    },

    stopSquatTimers() {
        if (this._squatTickTimer) {
            clearInterval(this._squatTickTimer);
            this._squatTickTimer = null;
        }
        if (this._squatPollTimer) {
            clearTimeout(this._squatPollTimer);
            this._squatPollTimer = null;
        }
    },

    scheduleSquatPoll(delay) {
        if (this._squatPollTimer) {
            clearTimeout(this._squatPollTimer);
            this._squatPollTimer = null;
        }
        if (!this._visible) {
            return;
        }
        const that = this;
        this._squatPollTimer = setTimeout(function () {
            that._squatPollTimer = null;
            if (!that._visible || !that.data.joined) {
                return;
            }
            if (!that.data.cloudEnabled) {
                that.scheduleSquatPoll(30000);
                return;
            }
            that.refreshSquat().then(function () {
                that._squatPollFail = 0;
                that.scheduleSquatPoll(5000);
            }, function (err) {
                that._squatPollFail = (that._squatPollFail || 0) + 1;
                let wait = Math.min(60000, 5000 * Math.pow(2, Math.min(4, that._squatPollFail)));
                if (err && err.httpStatus === 429 && err.retryAfterSec) {
                    wait = Math.max(wait, Number(err.retryAfterSec) * 1000);
                }
                that.scheduleSquatPoll(wait);
            });
        }, delay === undefined ? 5000 : delay);
    },

    onSquatRetry() {
        haptics.light();
        this.setData({ squatError: '' });
        this.refreshSquat().catch(function () {});
    },

    /* ---------------- 一起蹲：动作 ---------------- */

    setTabBarHidden(hidden) {
        if (typeof this.getTabBar !== 'function') {
            return;
        }
        const bar = this.getTabBar();
        if (bar && bar.setData && bar.data.hidden !== hidden) {
            bar.setData({ hidden: hidden });
        }
    },

    syncTabbarHidden() {
        this.setTabBarHidden(!!(this.data.squatConsent || this.data.cheerSheet || this.data.summarySheet || this.data.sheetOpen));
    },

    onSquatOpen() {
        if (this._squatStarting) {
            return;
        }
        if (!squat.consumeConsent()) {
            haptics.light();
            this.setData({ squatConsent: true });
            this.setTabBarHidden(true);
            return;
        }
        this.doStart('PUBLIC');
    },

    onConsentPublic() {
        squat.markConsent();
        haptics.tap();
        this.setData({ squatConsent: false });
        this.doStart('PUBLIC');
    },

    onConsentHidden() {
        squat.markConsent();
        haptics.tap();
        this.setData({ squatConsent: false });
        this.doStart('HIDDEN');
    },

    closeConsent() {
        haptics.light();
        this.setData({ squatConsent: false });
        this.syncTabbarHidden();
    },

    doStart(visibility) {
        if (this._squatStarting) {
            return;
        }
        this._squatStarting = true;
        const that = this;
        const cfg = cloud.readConfig();
        const prep = cfg.token ? Promise.resolve() : cloud.ensureToken();
        prep.then(function () {
            return squat.start(visibility);
        }).then(function (res) {
            that._squatStarting = false;
            haptics.tap();
            that.setData({ squatConsent: false });
            that.syncTabbarHidden();
            if (res && res.state === 'ENDED') {
                wx.showToast({ title: '上一场已结束，再开一次吧', icon: 'none' });
            } else {
                wx.showToast({
                    title: visibility === 'HIDDEN' ? '悄悄占坑中，开始计时' : '占坑成功，开始计时！',
                    icon: 'none',
                });
            }
            that.refreshSquat().catch(function () {});
        }).catch(function (err) {
            that._squatStarting = false;
            wx.showToast({ title: (err && err.message) || '暂时没能开蹲，请重试', icon: 'none' });
            that.refreshSquat().catch(function () {});
        });
    },

    onSquatToggle() {
        if (this._squatToggling) {
            return;
        }
        const s = squat.readSession();
        if (!s) {
            return;
        }
        const target = s.visibility === 'PUBLIC' ? 'HIDDEN' : 'PUBLIC';
        this._squatToggling = true;
        haptics.light();
        const that = this;
        squat.setVisibility(target).then(function () {
            that._squatToggling = false;
            haptics.tap();
            wx.showToast({ title: target === 'HIDDEN' ? '已隐身，偷偷蹲' : '已公开，光明正大蹲', icon: 'none' });
            that.refreshSquat().catch(function () {});
        }).catch(function (err) {
            that._squatToggling = false;
            wx.showToast({ title: (err && err.message) || '操作没成功，请重试', icon: 'none' });
            that.refreshSquat().catch(function () {});
        });
    },

    onSquatEnd() {
        if (this._squatEnding) {
            return;
        }
        if (!squat.readSession()) {
            this.refreshSquat().catch(function () {});
            return;
        }
        this._squatEnding = true;
        haptics.tap();
        const that = this;
        squat.endCurrent().then(function (sum) {
            that._squatEnding = false;
            that.showSummary(sum);
            that.refreshSquat().catch(function () {});
        }).catch(function (err) {
            that._squatEnding = false;
            if (err && err.pendingSummary) {
                that.showSummary(err.pendingSummary);
                wx.showToast({ title: '已停止本机计时，正在确认下线', icon: 'none' });
            } else {
                wx.showToast({ title: (err && err.message) || '结束失败，请重试', icon: 'none' });
            }
            that.refreshSquat().catch(function () {});
        });
    },

    /* ---------------- 祈愿加油 ---------------- */

    onCheerTap(event) {
        const idx = Number(event.currentTarget.dataset.index);
        const item = (this.data.squatList || [])[idx];
        if (!item || item.isMe) {
            return;
        }
        if (item.actionType === 'cooldown') {
            haptics.light();
            wx.showToast({ title: '稍等一下，再送一句吧', icon: 'none' });
            return;
        }
        if (item.actionType === 'full') {
            haptics.light();
            wx.showToast({ title: '今天已经送过 3 次祈愿啦', icon: 'none' });
            return;
        }
        haptics.light();
        this.setData({
            cheerSheet: true,
            cheerTarget: {
                memberId: item.memberId,
                nick: item.nick,
                statusText: item.statusText,
                isActive: item.state === 'ACTIVE',
            },
            cheerCode: '',
            cheerOptions: cheerOptionsOf(''),
        });
        this.setTabBarHidden(true);
    },

    onPickCheer(event) {
        const code = event.currentTarget.dataset.code;
        haptics.light();
        this.setData({
            cheerCode: code,
            cheerOptions: cheerOptionsOf(code),
        });
    },

    closeCheer() {
        if (this.data.cheerSending) {
            return;
        }
        haptics.light();
        this.setData({ cheerSheet: false, cheerTarget: null, cheerCode: '' });
        this.syncTabbarHidden();
    },

    onSendCheer() {
        if (this.data.cheerSending) {
            return;
        }
        const target = this.data.cheerTarget;
        if (!target) {
            return;
        }
        if (!this.data.cheerCode) {
            wx.showToast({ title: '先选一句祝福语', icon: 'none' });
            return;
        }
        const that = this;
        const code = this.data.cheerCode;
        const label = squat.cheerLabel(code);
        const nick = target.nick;
        this.setData({ cheerSending: true });
        squat.sendCheer(target.memberId, code).then(function () {
            that.setData({
                cheerSending: false,
                cheerSheet: false,
                cheerTarget: null,
                cheerCode: '',
                wishFlight: { show: true, label: label, nick: nick },
            });
            that.syncTabbarHidden();
            haptics.tap();
            if (that._wishTimer) {
                clearTimeout(that._wishTimer);
            }
            that._wishTimer = setTimeout(function () {
                that._wishTimer = null;
                that.setData({ wishFlight: { show: false, label: '', nick: '' } });
            }, 1500);
            that.refreshSquat().catch(function () {});
        }).catch(function (err) {
            that.setData({ cheerSending: false });
            const code = err && err.serverCode;
            if (code === 'cheer_daily_limit') {
                wx.showToast({ title: '今天已经送过 3 次祈愿啦', icon: 'none' });
            } else if (code === 'target_unavailable') {
                wx.showToast({ title: 'TA 已退出 PK 榜', icon: 'none' });
                that.closeCheer();
            } else {
                wx.showToast({ title: (err && err.message) || '祈愿没送出去，请重试', icon: 'none' });
            }
            that.refreshSquat().catch(function () {});
        });
    },

    /* ---------------- 蹲坑小结 ---------------- */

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
                icon: TIER_ICON_BY_LEVEL[lvl] || '/assets/rank/none.png',
            };
        });
        const sec = Math.max(0, Number(sum.durationSec || 0));
        const durationMin = Number(sum.durationMin) || Math.max(1, Math.min(60, Math.round(sec / 60)));
        this.setData({
            summarySheet: true,
            summary: {
                sessionId: sum.sessionId,
                endedAt: Number(sum.endedAt || Date.now()),
                durationSec: sec,
                durationMin: durationMin,
                timeText: pad2(Math.floor(sec / 60)) + ':' + pad2(sec % 60),
                cheerCount: Number(sum.cheerCount || wall.length),
                wall: wall,
                pendingEnd: !!sum.pendingEnd,
            },
        });
        if (sum.sessionId) {
            squat.markSummaryShown(sum);
        }
        this.setTabBarHidden(true);
    },

    checkPendingSummary() {
        const sum = squat.readPendingSummary();
        if (!sum) {
            if (this.data.summarySheet) {
                this.setData({ summarySheet: false, summary: null });
                this.syncTabbarHidden();
            }
            return;
        }
        if (sum.sessionId && squat.isSaved(sum.sessionId)) {
            squat.clearSummary();
            this.setData({ summarySheet: false, summary: null });
            this.syncTabbarHidden();
            return;
        }
        if (this.data.summarySheet && this.data.summary && this.data.summary.sessionId === sum.sessionId) {
            return;
        }
        this.showSummary(sum);
    },

    onSummarySave() {
        const sum = this.data.summary;
        if (!sum) {
            return;
        }
        haptics.tap();
        // 先收起浮层，保留待处理小结：用户在表单里取消返回时还能回到小结
        this.setData({ summarySheet: false });
        this.syncTabbarHidden();
        wx.navigateTo({
            url: '/pages/record/record?durationMin=' + sum.durationMin
                + '&timestamp=' + sum.endedAt
                + '&sessionId=' + encodeURIComponent(sum.sessionId || ''),
            fail: function () {
                wx.showToast({ title: '打开记录表单失败', icon: 'none' });
            },
        });
    },

    onSummaryDiscard() {
        haptics.light();
        const sum = this.data.summary;
        if (sum && sum.pendingEnd && sum.sessionId) {
            // 断网结束留下的待确认下线：用户选择直接下线时顺手再撤销一次服务端状态（失败由租约兜底）
            cloud.call('/api/pk/squat/end', 'POST', {
                sessionId: sum.sessionId,
                requestId: squat.genRequestId(),
                reason: 'MANUAL',
                elapsedSec: sum.durationSec || 0,
            }).catch(function () {});
        }
        squat.clearSummary();
        this.setData({ summarySheet: false, summary: null });
        this.syncTabbarHidden();
    },

    /* ---------------- 昵称弹层 / 加入 / 退出 ---------------- */

    // 加入时一定要经过昵称授权这一步：即使已有昵称也打开确认，
    // 否则用户看不到「从哪里来、展示什么」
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

    // 榜单只需要一个昵称：加入时手填一次，不读取微信昵称，也不提供事后编辑
    askProfile(then) {
        if (profileReady(this.data.me)) {
            then();
            return;
        }
        this.openNickSheet(this.data.me || {}, then);
    },

    // 打开昵称授权浮层。preset 传 null 表示「无论有没有昵称都打开」，
    // 用于加入榜单时让用户看到授权这一步。
    openNickSheet(preset, then) {
        const me = preset || this.data.me || {};
        const rawNick = String(me.nick || '');
        // 「我」「拉友xxxx」都是本地兜底名，不算已设置
        const usable = rawNick && rawNick !== '我' && rawNick.indexOf('拉友') !== 0;
        this._afterProfile = then || null;
        const bar = this.getTabBar && this.getTabBar();
        if (bar) {
            bar.setData({ hidden: true });
        }
        this.setData({
            sheetOpen: true,
            sheetPending: !!then,
            // sheetNickInit 只用于回显初始值，输入过程中不回写，避免打断微信昵称快捷条
            sheetNickInit: usable ? rawNick : '',
            sheetNick: usable ? rawNick : '',
            sheetReady: usable,
        });
    },

    noop() {},

    // 「榜上有人打卡时提醒我」：一次性订阅，点一次攒一条 friend 额度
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

    // 退出：先确认再调接口；退出后立即回未加入态
    onLeave() {
        const that = this;
        haptics.tap();
        wx.showModal({
            title: '退出 PK 榜',
            content: '退出后立即从榜单消失，也看不到他人的排名。你的记录不受影响。',
            confirmText: '退出',
            cancelText: '再想想',
            confirmColor: '#8E8E93',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '退出中' });
                cloud.call('/api/pk/leave', 'POST', {})
                    .then(function () {
                        wx.hideLoading();
                        haptics.tap();
                        squat.setJoined(false);
                        squat.dropSessionOnLeave();
                        that.stopSquatTimers();
                        that._roster = [];
                        that.setData({
                            squatList: [],
                            squatActiveCount: 0,
                            squatMemberCount: 0,
                            summarySheet: false,
                            summary: null,
                        });
                        wx.showToast({ title: '已退出', icon: 'none' });
                        that.load();
                    })
                    .catch(function (err) {
                        wx.hideLoading();
                        wx.showToast({ title: err.message || '退出失败', icon: 'none' });
                    });
            },
        });
    },

    // 提醒状态：friend 额度 + 开关。没攒过额度就不显示「停止提醒」，避免多余引导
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
        // 资料不全时按钮不带 open-type=share，点击只会走到这里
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

    // 键盘弹起时把浮层整体上移，否则输入框和主按钮会被挡住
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
            bar.setData({ hidden: !!(this.data.squatConsent || this.data.cheerSheet || this.data.summarySheet) });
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
});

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
