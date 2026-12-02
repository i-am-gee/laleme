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

    // 头像与昵称是榜单的展示前提，发起挑战和加入榜单前都要先备齐
    askProfile(then) {
        const me = this.data.me || {};
        if (profileReady(me)) {
            then();
            return;
        }
        const that = this;
        this._afterProfile = then;
        wx.showModal({
            title: '先亮个相',
            content: '榜单会展示你的头像和昵称。设置好之后才能加入榜单或发起挑战。',
            confirmText: '设置昵称',
            cancelText: '稍后',
            success(res) {
                if (res.confirm) {
                    that.onEditNick();
                }
            },
        });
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

    // 微信要求头像必须由用户主动选择；选完压缩再上传，避免几 MB 的原图
    onChooseAvatar(e) {
        const that = this;
        const src = e.detail && e.detail.avatarUrl;
        if (!src) {
            return;
        }
        wx.showLoading({ title: '上传中' });
        compressAvatar(src, function (base64) {
            cloud.updateProfile({ avatar: base64 })
                .then(function () {
                    wx.hideLoading();
                    haptics.tap();
                    that.load();
                    that.afterProfileStep();
                })
                .catch(function (err) {
                    wx.hideLoading();
                    wx.showToast({ title: err.message || '上传失败', icon: 'none' });
                });
        });
    },

    onEditNick() {
        const that = this;
        wx.showModal({
            title: '修改昵称',
            editable: true,
            placeholderText: '最多 20 个字',
            content: (this.data.me && this.data.me.nick) || '',
            success(res) {
                if (!res.confirm) {
                    return;
                }
                const nick = String(res.content || '').trim();
                if (!nick) {
                    wx.showToast({ title: '昵称不能为空', icon: 'none' });
                    return;
                }
                cloud.updateProfile({ nick: nick })
                    .then(function () {
                        haptics.tap();
                        that.load();
                        that.afterProfileStep();
                    })
                    .catch(function (err) {
                        wx.showToast({ title: err.message || '保存失败', icon: 'none' });
                    });
            },
        });
    },

    // 分享即邀请：和首页/统计页的挑战卡片保持同一套说法，
    // 对方点开落在 PK 榜页，加入后才能互相比
    // 资料补一步后继续：齐了就执行挂起的动作，没齐就提示下一步
    afterProfileStep() {
        const that = this;
        setTimeout(function () {
            const me = that.data.me || {};
            if (that._afterProfile && profileReady(me)) {
                const next = that._afterProfile;
                that._afterProfile = null;
                next();
                return;
            }
            if (that._afterProfile) {
                wx.showToast({ title: '再点一下头像选张图', icon: 'none' });
            }
        }, 600);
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
