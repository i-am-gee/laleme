const { BRISTOL, BADGES, streakDays, dayStr, AMOUNT_OPTIONS, SMELL_OPTIONS } = require('../../utils/constants.js');
const { createRecordStore } = require('../../utils/record-store.js');
const haptics = require('../../utils/haptics.js');
const share = require('../../utils/share.js');
const rank = require('../../utils/rank.js');
const { getNavTop } = require('../../utils/nav.js');
const theme = require('../../utils/theme.js');
const dateRange = require('../../utils/date-range.js');
const sync = require('../../utils/sync.js');
const invite = require('../../utils/invite.js');

const store = createRecordStore();

// 自定义范围默认：近 30 天（含今天的 30 个本地自然日）
function defaultRange() {
    const r = dateRange.lastNDays(30, Date.now());
    return { start: r.startStr, end: r.endStr };
}

Page({
    data: {
        xmas: false,
        period: 'week', // week | month | custom
        rangeStart: '',
        rangeEnd: '',
        rangeLabel: '',
        countText: '0',
        avgText: '-',
        avgNum: '',
        avgFallback: '-',
        streakText: '0',
        dist: [],
        amountDist: [],
        hasAmountDist: false,
        smellDist: [],
        hasSmellDist: false,
        achList: BADGES.map(function (b) {
            return { id: b.id, name: b.name, desc: b.desc, icon: b.iconOff, got: false };
        }),
        gotCount: 0,
        hasDist: false,
        navTop: 72,
        friendsLine: '开启云同步后可加入',
        rankName: '未定级',
        rankDays: 0,
        rankPct: 0,
        rankNextLine: '',
        rankHint: '',
        rankSub: '',
        rankIcon: '/assets/rank/none.png',
        rankPeakName: '—',
        rankTicks: [],
    },

    onLoad() {
        this.setData({ navTop: getNavTop() });
        // 接通实际同步完成事件：写后同步/后台拉取合入新记录后，段位页立即刷新分享快照与海报，避免分享旧日历
        this._syncOff = sync.onSyncDone(() => {
            this.onSyncDone();
        });
    },

    onUnload() {
        if (this._syncOff) {
            this._syncOff();
            this._syncOff = null;
        }
    },

    onShow() {
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 1);
        const that = this;
        store.list().then(function (res) {
            if (!res.error) {
                that._shareStats = share.makeStats(res.data);
                share.ensurePoster(that, that._shareStats);
            }
        });
        this.render(this.data.period);
        this.syncFriendsLine();
    },

    onSyncDone() {
        const that = this;
        this.render(this.data.period);
        this.syncFriendsLine();
        // 同步合并了新记录：刷新分享快照并重绘海报，避免分享仍用同步前的旧日历
        store.list().then(function (res) {
            if (!res.error) {
                that._shareStats = share.makeStats(res.data);
                share.ensurePoster(that, that._shareStats);
            }
        });
    },

    // 入口只显示状态，具体对比在 PK 页拉
    syncFriendsLine() {
        const cfg = require('../../utils/cloud.js').readConfig();
        this.setData({
            friendsLine: cfg.enabled && cfg.token
                ? '与榜上的人比比谁更稳'
                : '开启云同步后可加入',
        });
    },

    openFriends() {
        haptics.tap();
        wx.switchTab({ url: '/pages/friends/friends' });
    },

    onReady() {
        if (this._shareStats) {
            share.ensurePoster(this, this._shareStats);
        }
    },

    onShareAppMessage() {
        share.trackShare();
        // 从段位页发出的分享，带的是段位战报 + 挑战邀请
        const info = {
            title: '我连续 ' + (this.data.rankDays || 0) + ' 天，段位「' + (this.data.rankName || '未定级') + '」，敢来挑战吗',
            path: invite.withRef(
                '/pages/index/index?challenge=1&streak=' + (this.data.rankDays || 0)
                    + '&month=' + ((this._shareStats && this._shareStats.monthDays) || 0),
                'stats'
            ),
        };
        info.imageUrl = share.getPosterImage(this._shareStats);
        return info;
    },

    // 分享按钮按下即震（主操作，双段强调）
    onShareTouch() {
        haptics.tap();
    },

    setPeriod(event) {
        const period = event.currentTarget.dataset.period;
        if (period === this.data.period) {
            return;
        }
        haptics.tap();
        if (period === 'custom' && !this.data.rangeStart) {
            const range = defaultRange();
            this.setData({ rangeStart: range.start, rangeEnd: range.end });
        }
        this.render(period);
    },

    onRangeStart(event) {
        haptics.light();
        this.setData({ rangeStart: event.detail.value });
        this.render('custom');
    },

    onRangeEnd(event) {
        haptics.light();
        this.setData({ rangeEnd: event.detail.value });
        this.render('custom');
    },

    onBadgeTap(event) {
        haptics.tap();
        const id = event.currentTarget.dataset.id;
        const item = this.data.achList.filter(function (a) { return a.id === id; })[0];
        if (!item) {
            return;
        }
        wx.showToast({
            title: item.got ? '已点亮 · ' + item.name : item.desc,
            icon: 'none',
            duration: 1800,
        });
    },

    render(period) {
        const that = this;
        const seq = (this._seq || 0) + 1;
        this._seq = seq;
        store.list().then(function (res) {
            if (res.error) {
                wx.showToast({ title: '读取失败，请重试', icon: 'none' });
                return;
            }
            const records = res.data;
            // 段位：统计页与首页共用同一份结算结果
            const rk = rank.sync(records);
            let list;
            let rangeLabel = '';
            if (period === 'week') {
                const range = dateRange.lastNDays(7, Date.now());
                list = records.filter(function (r) { return dateRange.inRange(r.timestamp, range); });
            } else if (period === 'month') {
                const range = dateRange.lastNDays(30, Date.now());
                list = records.filter(function (r) { return dateRange.inRange(r.timestamp, range); });
            } else {
                let start = that.data.rangeStart || defaultRange().start;
                let end = that.data.rangeEnd || defaultRange().end;
                const range = dateRange.rangeFromStrings(start, end);
                if (!range) {
                    list = [];
                    rangeLabel = '';
                } else {
                    if (range.startStr !== start || range.endStr !== end) {
                        // 起止颠倒自动交换后回写，标签与筛选共用同一范围
                        that.setData({ rangeStart: range.startStr, rangeEnd: range.endStr });
                    }
                    list = records.filter(function (r) { return dateRange.inRange(r.timestamp, range); });
                    rangeLabel = '共 ' + range.days + ' 天';
                }
            }

            let avgText = '-';
            let avgNum = '';
            let avgFallback = '-';
            if (list.length > 0) {
                let total = 0;
                list.forEach(function (r) { total += r.durationMin; });
                const avg = Math.round(total / list.length);
                avgText = avg + ' 分';
                avgNum = String(avg);
                avgFallback = '';
            }

            const counts = {};
            let distTotal = 0;
            list.forEach(function (r) {
                if (r.bristol) {
                    counts[r.bristol] = (counts[r.bristol] || 0) + 1;
                    distTotal += 1;
                }
            });
            // key 带上本次渲染序号：节点会被重建，进度条 0→数值 的动画才能重播
            const barSeq = (that._barSeq || 0) + 1;
            that._barSeq = barSeq;
            const dist = [];
            BRISTOL.forEach(function (b) {
                const c = counts[b.t] || 0;
                if (!c) {
                    return;
                }
                dist.push({
                    key: barSeq + '-' + b.t,
                    label: b.t + ' ' + b.name,
                    pct: Math.round(c / distTotal * 100),
                    level: b.level,
                });
            });

            // 量 / 气味是选填项，只在有人填的时段出现，没填就不占地方
            const amountDist = buildDist(list, 'amount', AMOUNT_OPTIONS, barSeq);
            const smellDist = buildDist(list, 'smell', SMELL_OPTIONS, barSeq);

            const got = share.makeStats(records).badges;
            const gotMap = {};
            got.forEach(function (b) { gotMap[b.id] = b.on; });
            let gotCount = 0;
            const achList = BADGES.map(function (b) {
                const on = !!gotMap[b.id];
                if (on) {
                    gotCount += 1;
                }
                return {
                    id: b.id,
                    name: b.name,
                    // 点亮与否已经由卡片面色与图标表达，副标题始终说明达成条件
                    desc: b.desc,
                    icon: on ? b.iconOn : b.iconOff,
                    got: on,
                };
            });

            if (that._seq !== seq) {
                return; // 已被更新的渲染覆盖
            }
            that.setData({
                period: period,
                rangeLabel: rangeLabel,
                countText: String(list.length),
                avgText: avgText,
                avgNum: avgNum,
                avgFallback: avgFallback,
                streakText: String(streakDays(records)),
                dist: dist,
                hasDist: dist.length > 0,
                amountDist: amountDist,
                hasAmountDist: amountDist.length > 0,
                smellDist: smellDist,
                hasSmellDist: smellDist.length > 0,
                achList: achList,
                gotCount: gotCount,
                rankName: rk.name,
                rankDays: rk.days,
                rankPct: rk.pct,
                rankNextLine: rk.nextLine,
                rankHint: rk.hint,
                rankSub: rk.days > 0 ? '连续 ' + rk.days + ' 天' : '还没有记录，先记一次',
                rankIcon: rk.icon,
                rankPeakName: rk.peak > rk.level ? rk.peakName : '',
                rankTicks: rk.ticks,
            });
        });
    },
});

// 按选项顺序统计某一字段：total 只算填过该字段的记录（量/气味都是选填）
function buildDist(list, field, options, seq) {
    const counts = {};
    let total = 0;
    list.forEach(function (r) {
        const v = r[field];
        if (v) {
            counts[v] = (counts[v] || 0) + 1;
            total += 1;
        }
    });
    if (!total) {
        return [];
    }
    return options
        .filter(function (o) { return counts[o.key]; })
        .map(function (o) {
            return {
                key: seq + '-' + field + '-' + o.key,
                label: o.emoji + ' ' + o.text,
                pct: Math.round(counts[o.key] / total * 100),
            };
        });
}

// 自定义 tabBar 需要页面自己同步选中项
function syncTabBar(page, index) {
    if (typeof page.getTabBar !== 'function') {
        return;
    }
    const bar = page.getTabBar();
    if (bar && bar.setData) {
        bar.setData({ selected: index });
    }
}
