// 好运签开屏：每天首次打开小程序（任意 tab 落地）展示一次全屏动画
const haptics = require('../../utils/haptics.js');

const STORAGE_KEY = 'laleme_sign_intro_day_v3';

function todayKey() {
    const d = new Date();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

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
            }, 500);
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
            const today = todayKey();
            try {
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
                wx.setStorageSync(STORAGE_KEY, todayKey());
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

        goPk() {
            haptics.tap();
            this._markSeen();
            this.setData({ show: false });
            this._setTabBarHidden(false);
            const pages = getCurrentPages();
            const pg = pages[pages.length - 1];
            if (pg && pg.route === 'pages/friends/friends') {
                return;
            }
            wx.switchTab({ url: '/pages/friends/friends' });
        },
    },
});
