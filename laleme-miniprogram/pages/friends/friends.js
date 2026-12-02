const cloud = require('../../utils/cloud.js');
const subscribe = require('../../utils/subscribe.js');
const haptics = require('../../utils/haptics.js');
const { getNavTop } = require('../../utils/nav.js');

const TIER_ICON_BY_LEVEL = [
    '/assets/rank/bronze.png',
    '/assets/rank/silver.png',
    '/assets/rank/gold.png',
    '/assets/rank/platinum.png',
    '/assets/rank/diamond.png',
    '/assets/rank/star.png',
    '/assets/rank/king.png',
];

Page({
    data: {
        navTop: 72,
        ready: false,
        joined: false,
        count: 0,
        limit: 100,
        list: [],
        myRank: 0,
        me: { nick: '我', tierName: '未定级', streak: 0, todayDone: false, tierLevel: -1 },
        meIcon: '/assets/rank/none.png',
        quota: 0,
        friendNotify: true,
    },

    onLoad(options) {
        this.setData({ navTop: getNavTop() });
        // 从挑战横幅跳进来时带 join=1：落地后直接把加入确认弹出来，
        // 不让用户再找一次入口
        this._autoJoin = !!(options && options.join === '1');
    },

    onShow() {
        subscribe.preload();
        this.load();
    },

    load() {
        const that = this;
        return cloud.ensureToken()
            .then(function () {
                return cloud.call('/api/pk/board', 'GET');
            })
            .then(function (res) {
                const list = (res.list || []).map(function (u) {
                    return Object.assign({}, u, { initial: initialOf(u.nick) });
                });
                const me = list.filter(function (u) { return u.isMe; })[0] || null;
                that.setData({
                    ready: true,
                    joined: !!res.joined,
                    count: res.count || 0,
                    limit: res.limit || 100,
                    list: list,
                    myRank: res.myRank || 0,
                    me: me || that.data.me,
                    meIcon: me ? iconOf(me) : that.data.meIcon,
                });
                if (res.joined) {
                    that.refreshRemind();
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
                that.setData({ ready: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            });
    },

    // 加入前把「谁会看到什么」说清楚，这是隐私承诺落地的位置
    onJoin() {
        const that = this;
        haptics.tap();
        wx.showModal({
            title: '加入 PK 榜',
            content: '加入后，榜上所有人可以互相看到：昵称、今天有没有记录、连续天数、段位、近七天记录天数、平均时长。任何一条记录的时间、形态、颜色都不会展示。可随时退出，退出后立即从榜单消失。',
            confirmText: '加入',
            cancelText: '再想想',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                wx.showLoading({ title: '加入中' });
                cloud.call('/api/pk/join', 'POST', {})
                    .then(function () {
                        wx.hideLoading();
                        haptics.tap();
                        wx.showToast({ title: '已加入', icon: 'success' });
                        that.load();
                    })
                    .catch(function (err) {
                        wx.hideLoading();
                        wx.showToast({ title: err.message || '加入失败', icon: 'none' });
                    });
            },
        });
    },

    onLeave() {
        const that = this;
        wx.showModal({
            title: '退出 PK 榜',
            content: '退出后你立即从榜单消失，也看不到其他人的排名。已同步的记录不受影响。',
            confirmText: '退出',
            confirmColor: '#ff3b30',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                cloud.call('/api/pk/leave', 'POST', {})
                    .then(function () {
                        haptics.tap();
                        wx.showToast({ title: '已退出', icon: 'none' });
                        that.setData({ joined: false, list: [], myRank: 0 });
                        that.load();
                    })
                    .catch(function (err) {
                        wx.showToast({ title: err.message || '操作失败', icon: 'none' });
                    });
            },
        });
    },

    refreshRemind() {
        const that = this;
        subscribe.status()
            .then(function (res) {
                const q = (res.quota && res.quota.friend) || 0;
                that.setData({
                    quota: q,
                    // 没有额度就等于收不到，不能显示成「已开启」——一次性订阅下
                    // settings 默认是 true，光看开关会骗人。
                    friendNotify: q > 0 && !(res.settings && res.settings.friendNotify === false),
                });
            })
            .catch(function () {});
    },

    // 一次性订阅：每点一次「开启」换一条提醒额度，所以用按钮而不是开关
    onAskRemind() {
        const that = this;
        haptics.tap();
        subscribe.askSync('friend').then(function (r) {
            if (r === 'accept') {
                subscribe.setSettings({ friendNotify: true })
                    .then(function () {
                        wx.showToast({ title: '已开启', icon: 'success' });
                        that.refreshRemind();
                    })
                    .catch(function (err) {
                        wx.showToast({ title: err.message || '开启失败', icon: 'none' });
                    });
                return;
            }
            wx.showToast({ title: '未授权，收不到提醒', icon: 'none' });
            that.refreshRemind();
        });
    },

    onStopRemind() {
        const that = this;
        subscribe.setSettings({ friendNotify: false })
            .then(function () {
                haptics.tap();
                that.setData({ friendNotify: false });
                wx.showToast({ title: '已关闭提醒', icon: 'none' });
            })
            .catch(function (err) {
                wx.showToast({ title: err.message || '操作失败', icon: 'none' });
            });
    },

    onShareAppMessage() {
        return {
            title: '拉了么 PK 榜 · 来看看谁更稳',
            path: '/pages/friends/friends',
        };
    },

    onShareTimeline() {
        return { title: '拉了么 PK 榜 · 来看看谁更稳' };
    },

    goMe() {
        haptics.tap();
        wx.switchTab({ url: '/pages/me/me' });
    },
});

function initialOf(nick) {
    const t = String(nick || '拉').trim();
    return t ? t.slice(0, 1) : '拉';
}

function iconOf(u) {
    const level = typeof u.tierLevel === 'number' ? u.tierLevel : -1;
    return TIER_ICON_BY_LEVEL[level] || '/assets/rank/none.png';
}
