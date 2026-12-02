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
            .then(function () {
                return cloud.call('/api/pk/board', 'GET');
            })
            .then(function (res) {
                const list = (res.list || []).map(function (u) {
                    return Object.assign({}, u, {
                        initial: initialOf(u.nick),
                        avatar: cloud.absoluteUrl(u.avatar),
                    });
                });
                const me = list.filter(function (u) { return u.isMe; })[0] || null;
                that.setData({
                    ready: true,
                    joined: !!res.joined,
                    count: res.count || 0,
                    limit: res.limit || 100,
                    list: list,
                    myRank: res.myRank || 0,
                    me: me
                        ? Object.assign({}, me, { avatar: cloud.absoluteUrl(me.avatar) })
                        : that.data.me,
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
            content: '加入后，榜上所有人可以互相看到：微信头像、昵称、今天有没有记录、连续天数、段位、近七天记录天数、平均时长。任何一条记录的时间、形态、颜色都不会展示。可随时退出，退出后立即从榜单消失。',
            confirmText: '加入',
            cancelText: '再想想',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                // 榜单要展示头像与昵称，资料不全先补齐再入榜
                that.askProfile(function () {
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
                wx.showToast({ title: '已加入', icon: 'success' });
                that.load();
            })
            .catch(function (err) {
                wx.hideLoading();
                wx.showToast({ title: err.message || '加入失败', icon: 'none' });
            });
    },

    // 头像与昵称走微信官方授权入口：头像用 chooseAvatar，昵称用 nickname 输入框，
    // 不另做编辑页，也不允许事后再改
    askProfile(then) {
        if (profileReady(this.data.me)) {
            then();
            return;
        }
        const me = this.data.me || {};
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
            sheetAvatar: me.avatar || '',
            sheetNick: usable ? rawNick : '',
            sheetReady: false,
        });
    },

    noop() {},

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

    onSheetAvatar(e) {
        const url = e.detail && e.detail.avatarUrl;
        if (!url) {
            return;
        }
        this.setData({ sheetAvatar: url });
        this.syncSheetReady();
    },

    onSheetNick(e) {
        this.setData({ sheetNick: String(e.detail.value || '').trim() });
        this.syncSheetReady();
    },

    syncSheetReady() {
        const nick = String(this.data.sheetNick || '').trim();
        this.setData({
            sheetReady: !!this.data.sheetAvatar && nick.length > 0 && nick.indexOf('拉友') !== 0,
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
        this.setData({ sheetOpen: false });
    },

    onSheetSave() {
        const that = this;
        if (!this.data.sheetReady) {
            wx.showToast({ title: '先选头像、填昵称', icon: 'none' });
            return;
        }
        const nick = String(this.data.sheetNick || '').trim();
        const avatar = this.data.sheetAvatar;
        const isLocalFile = avatar.indexOf('http') !== 0;

        wx.showLoading({ title: '保存中' });
        const chain = isLocalFile
            ? new Promise(function (resolve) {
                compressAvatar(avatar, function (base64) {
                    cloud.updateProfile({ avatar: base64 }).then(resolve).catch(function (err) {
                        wx.hideLoading();
                        wx.showToast({ title: err.message || '头像上传失败', icon: 'none' });
                        throw err;
                    });
                });
            })
            : Promise.resolve();

        chain
            .then(function () {
                return cloud.updateProfile({ nick: nick });
            })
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
            .catch(function () {});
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

// 头像压缩到 200px 宽的 JPEG，再转 base64 上传（原图动辄几百 KB）
function compressAvatar(src, cb) {
    wx.compressImage({
        src: src,
        quality: 80,
        compressedWidth: 200,
        success(res) {
            readAsBase64(res.tempFilePath, cb);
        },
        fail() {
            readAsBase64(src, cb);
        },
    });
}

function readAsBase64(file, cb) {
    wx.getFileSystemManager().readFile({
        filePath: file,
        encoding: 'base64',
        success(res) {
            cb('data:image/jpeg;base64,' + res.data);
        },
        fail() {
            wx.showToast({ title: '读取头像失败', icon: 'none' });
        },
    });
}

// 资料是否够用于榜单展示：要有头像，昵称不能还是「拉友xxxx」这种兜底名
function profileReady(me) {
    if (!me || !me.avatar || !me.nick) {
        return false;
    }
    return String(me.nick).indexOf('拉友') !== 0;
}

function initialOf(nick) {
    const t = String(nick || '拉').trim();
    return t ? t.slice(0, 1) : '拉';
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
