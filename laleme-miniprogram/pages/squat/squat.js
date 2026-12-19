const cloud = require('../../utils/cloud.js');
const sync = require('../../utils/sync.js');
const squat = require('../../utils/squat.js');
const timer = require('../../utils/timer.js');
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
        me: { nick: '我', tierName: '未定级', streak: 0, todayDone: false, tierLevel: -1 },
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
        this._cheerListener = function () {
            if (that._visible) {
                that.refreshSquat().catch(function () {});
            }
        };
        squat.setSummaryListener(this._summaryListener);
        squat.setCheerListener(this._cheerListener);
    },

    onShow() {
        this._visible = true;
        this.setData({ xmas: theme.enabled() });
        const cfg = cloud.readConfig();
        this.setData({ cloudEnabled: !!cfg.enabled });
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
        squat.setCheerListener(null);
    },

    goBack() {
        haptics.light();
        const pages = getCurrentPages();
        if (pages.length > 1) {
            wx.navigateBack();
        } else {
            wx.switchTab({ url: '/pages/index/index' });
        }
    },

    goPk() {
        haptics.tap();
        wx.switchTab({ url: '/pages/friends/friends' });
    },

    goMe() {
        haptics.tap();
        wx.switchTab({ url: '/pages/me/me' });
    },

    /* ---------------- 加载：先确认是否已加入 PK 榜，再拉实时状态 ---------------- */

    load() {
        if (!this.data.cloudEnabled) {
            this.setData({ ready: true, boardError: false, joined: false, squatLoading: false });
            return Promise.resolve();
        }
        const that = this;
        this._boardLoading = true;
        this._lastBoardLoadAt = Date.now();
        return cloud.ensureToken()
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
                    me: me || that.data.me,
                });
                if (res.joined) {
                    that.refreshSquat().catch(function () {});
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
                return null;
            })
            .catch(function (err) {
                that._boardLoading = false;
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            });
    },

    onSquatRetry() {
        haptics.light();
        this.setData({ squatError: '' });
        this.refreshSquat().catch(function () {});
    },

    onBoardRetry() {
        haptics.light();
        this.setData({ boardError: false, ready: false });
        this.load();
    },

    /* ---------------- 状态轮询与渲染 ---------------- */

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

    /* ---------------- 开蹲 / 隐身 / 结束 ---------------- */

    onSquatOpen() {
        if (this._squatStarting) {
            return;
        }
        if (!squat.consumeConsent()) {
            haptics.light();
            this.setData({ squatConsent: true });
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

    /* ---------------- 递好运签 ---------------- */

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
            wx.showToast({ title: '先抽一张好运签', icon: 'none' });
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
            const codeErr = err && err.serverCode;
            if (codeErr === 'cheer_daily_limit') {
                wx.showToast({ title: '今天已经送过 3 次祈愿啦', icon: 'none' });
            } else if (codeErr === 'target_unavailable') {
                wx.showToast({ title: 'TA 已退出 PK 榜', icon: 'none' });
                that.closeCheer();
            } else {
                wx.showToast({ title: (err && err.message) || '祈愿没送出去，请重试', icon: 'none' });
            }
            that.refreshSquat().catch(function () {});
        });
    },

    /* ---------------- 顺畅收工小结 ---------------- */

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
    },

    checkPendingSummary() {
        const sum = squat.readPendingSummary();
        if (!sum) {
            if (this.data.summarySheet) {
                this.setData({ summarySheet: false, summary: null });
            }
            return;
        }
        if (sum.sessionId && squat.isSaved(sum.sessionId)) {
            squat.clearSummary();
            this.setData({ summarySheet: false, summary: null });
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
        this.setData({ summarySheet: false });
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
            cloud.call('/api/pk/squat/end', 'POST', {
                sessionId: sum.sessionId,
                requestId: squat.genRequestId(),
                reason: 'MANUAL',
                elapsedSec: sum.durationSec || 0,
            }).catch(function () {});
        }
        squat.clearSummary();
        this.setData({ summarySheet: false, summary: null });
    },

    noop() {},
});

function iconOf(u) {
    const level = typeof u.tierLevel === 'number' ? u.tierLevel : -1;
    return TIER_ICON_BY_LEVEL[level] || '/assets/rank/none.png';
}
