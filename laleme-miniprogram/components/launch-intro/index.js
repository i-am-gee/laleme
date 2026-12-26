// 羊年启动动画：羊年主题期内，每天首次打开小程序（任意 tab 落地）展示一次
// 替代原「好运签（PK）」开屏；非羊年主题期不展示任何开屏
const haptics = require('../../utils/haptics.js');
const theme = require('../../utils/theme.js');

const STORAGE_KEY = 'laleme_launch_intro_day_v1';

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

        // 页面隐私弹窗关闭后可主动调用，立即补播当天未播的开屏
        maybeShow() {
            if (this.data.show) {
                return;
            }
            const today = theme.dayKey();
            try {
                if (!theme.goatEnabled()) {
                    return;
                }
                if (wx.getStorageSync(STORAGE_KEY) === today) {
                    return;
                }
                if (!wx.getStorageSync('laleme_privacy_agreed')) {
                    return;
                }
            } catch (e) {
                // 存储不可用时本次照常展示，不阻断
            }
            this.setData({ show: true }, () => {
                this._setTabBarHidden(true);
            });
        },

        // 用户关闭开屏时才记为「今天已看」：应用刚启动即被系统重建/刷新时仍能再次展示
        _markSeen() {
            try {
                wx.setStorageSync(STORAGE_KEY, theme.dayKey());
            } catch (e) {
                // 写不进去只会当天多展示一次，不影响主流程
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
            this._markSeen();
            this.setData({ show: false });
            this._setTabBarHidden(false);
        },

        // 「记一次」：收起开屏并直接唤起记录抽屉（任意 tab 页都能进入）
        onPrimary() {
            haptics.tap();
            this._markSeen();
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
