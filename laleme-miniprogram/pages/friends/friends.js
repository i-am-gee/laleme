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
    },

    onLoad() {
        this.setData({ navTop: getNavTop() });
    },

    onShow() {
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 2);
        subscribe.preload();
        // 首页挑战横幅用 switchTab 进来（tab 不能带参数），
        // 用一个一次性标记表达「进来后直接弹加入」
        const pending = wx.getStorageSync('laleme_pk_join_pending');
        if (pending && Date.now() - Number(pending) < 60 * 1000) {
            wx.removeStorageSync('laleme_pk_join_pending');
            this._autoJoin = true;
        }
        this.load();
    },

    load() {
        const that = this;
        return cloud.ensureToken()
            // 榜单读的是服务端聚合数据：先把本地刚打的卡推上去，否则会显示成「今天还未打卡」
            .then(function () {
                return sync.syncAfterWrite().catch(function () {});
            })
            .then(function () {
                return cloud.call('/api/pk/board', 'GET');
            })
            .then(function (res) {
                const list = (res.list || []).map(function (u) {
                    return Object.assign({}, u, { tierIcon: iconOf(u) });
                });
                const me = res.me || list.filter(function (u) { return u.isMe; })[0] || null;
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
                that.setData({ ready: true, boardError: true });
                wx.showToast({ title: err.message || '加载失败', icon: 'none' });
            });
    },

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
