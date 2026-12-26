// 羊年启动动画：每次打开小程序（冷启动或从后台回到前台）展示一次
// 由 app.onShow 置 globalData.launchIntroPending，当前 tab 页组件消费后即清；
// 同一次打开内切换 tab、返回子页不再重复。隐私未同意时不消费，同意后补播。
const haptics = require('../../utils/haptics.js');

Component({
    data: {
        show: false,
    },

    lifetimes: {
        attached() {
            this._visible = false;
        },
        detached() {
            this._clearTimer();
        },
    },

    pageLifetimes: {
        show() {
            this._visible = true;
            this._schedule();
        },
        hide() {
            this._visible = false;
            this._clearTimer();
        },
    },

    methods: {
        _schedule() {
            this._clearTimer();
            const that = this;
            this._timer = setTimeout(function () {
                that._timer = null;
                if (that._visible) {
                    that.maybeShow();
                }
            }, 450);
        },

        _clearTimer() {
            if (this._timer) {
                clearTimeout(this._timer);
                this._timer = null;
            }
        },

        // 页面隐私弹窗关闭后可主动调用，补播本次打开尚未播出的开屏
        maybeShow() {
            if (this.data.show) {
                return;
            }
            const app = getApp();
            const gd = app && app.globalData;
            if (!gd || !gd.launchIntroPending) {
                return;
            }
            try {
                if (!wx.getStorageSync('laleme_privacy_agreed')) {
                    return;
                }
            } catch (e) {
                // 存储不可用时本次照常展示，不阻断
            }
            gd.launchIntroPending = false;
            this.setData({ show: true }, () => {
                this._setTabBarHidden(true);
            });
        },

        _clearPending() {
            const app = getApp();
            if (app && app.globalData) {
                app.globalData.launchIntroPending = false;
            }
        },

        _setTabBarHidden(hidden) {
            try {
                const pages = getCurrentPages();
                const pg = pages[pages.length - 1];
                if (pg && typeof pg.getTabBar === 'function') {
                    const bar = pg.getTabBar();
                    if (bar && typeof bar.setData === 'function') {
                        bar.setData({ hidden: hidden });
                    }
                }
            } catch (e) {
                // 忽略：非 tab 页或拿不到 tabBar 时不影响开屏
            }
        },

        noop() {},

        close() {
            haptics.light();
            this._clearPending();
            this.setData({ show: false });
            this._setTabBarHidden(false);
        },

        // 「先沾沾喜气」：关闭开屏并直接去 PK 榜沾喜气（已在 PK 榜则只关闭）
        goPk() {
            haptics.tap();
            this._clearPending();
            this.setData({ show: false });
            this._setTabBarHidden(false);
            const pages = getCurrentPages();
            const pg = pages[pages.length - 1];
            if (pg && pg.route === 'pages/friends/friends') {
                return;
            }
            wx.switchTab({
                url: '/pages/friends/friends',
                fail: function () {
                    if (wx.showToast) {
                        wx.showToast({ title: '打开 PK 榜失败', icon: 'none' });
                    }
                },
            });
        },

        // 「顺势记一笔」：收起开屏并直接唤起记录抽屉（任意 tab 页都能进入）
        onPrimary() {
            haptics.tap();
            this._clearPending();
            this.setData({ show: false });
            this._setTabBarHidden(false);
            const pages = getCurrentPages();
            const pg = pages[pages.length - 1];
            if (!pg) {
                return;
            }
            if (pg.route === 'pages/index/index' && typeof pg.openRecordSheet === 'function') {
                pg.openRecordSheet();
                return;
            }
            const app = getApp();
            if (app && app.globalData) {
                app.globalData.openTimer = true;
            }
            wx.switchTab({
                url: '/pages/index/index',
                fail: function () {
                    const a = getApp();
                    if (a && a.globalData && a.globalData.openTimer) {
                        a.globalData.openTimer = false;
                    }
                },
            });
        },
    },
});
