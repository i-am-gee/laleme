const { dayStr, streakDays } = require('../../utils/constants.js');

// 「2026-12-02 10:33」：用户要的是「最近一次同步发生在什么时候」，
// 只到天会让同一小时内多次同步看起来没变化。
function minuteStr(ts) {
    const d = new Date(Number(ts) || Date.now());
    const p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
        + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
const { createRecordStore } = require('../../utils/record-store.js');
const haptics = require('../../utils/haptics.js');
const share = require('../../utils/share.js');
const { getNavTop } = require('../../utils/nav.js');
const cloud = require('../../utils/cloud.js');
const sync = require('../../utils/sync.js');
const theme = require('../../utils/theme.js');
const privacyPopup = require('../../utils/privacy-popup.js');

const store = createRecordStore();

Page(Object.assign({
    data: Object.assign({}, privacyPopup.data, {
        xmas: false,
        countText: '0 条',
        firstText: '-',
        streakText: '未开始',
        navTop: 72,
        cloudOn: false,
        cloudStatus: '未同步',
        cloudHint: '开启后换手机、清缓存都能找回',
        cleanupPending: false,
        cleanupText: '',
        dailyRemind: false,
        remindQuota: 0,
        remindStatus: '点「开启」授权一次，攒一次提醒',
    }),

    onLoad() {
        this.setData({ navTop: getNavTop() });
    },

    onHide() {
        try {
            require('../../utils/squat.js').setCleanupListener(null);
        } catch (e) {
            // 忽略
        }
    },

    onUnload() {
        privacyPopup.onPageUnload(this);
    },

    onShow() {
        this.setData({ xmas: theme.enabled() });
        syncTabBar(this, 3);
        const that = this;
        try {
            require('../../utils/squat.js').setCleanupListener(function () {
                that.refreshCloudStatus();
                that.syncIfNeeded();
            });
        } catch (e) {
            // 忽略
        }
        this.refresh();
        this.refreshCloudStatus();
        this.syncIfNeeded();
    },

    onSyncDone() {
        this.refreshCloudStatus();
        this.refresh();
    },

    // 只读本地配置渲染开关，绝不触发同步。
    // 之前这个方法自己会调 syncNow，而同步成功后又回头调它 —— 形成无限递归，
    // 2 秒内打了几十次请求，触发服务端 120 次/分的限流（429），
    // 界面却显示成「连不上服务器」，把问题伪装成了网络故障。
    refreshCloudStatus() {
        const sut = cloud.syncState();
        const last = sut.lastSync ? minuteStr(sut.lastSync) : '';
        let cloudHint;
        if (sut.state === 'enabling') {
            cloudHint = '正在开启云同步…';
        } else if (sut.state === 'on') {
            cloudHint = last ? '最近同步 ' + last : '云备份已开启，等待首次同步';
        } else if (sut.state === 'suspended') {
            cloudHint = '此前已开启过云同步，点开关确认是否继续';
        } else if (sut.state === 'closing') {
            cloudHint = '关闭待确认，联网后自动完成';
        } else if (sut.state === 'off') {
            cloudHint = '已关闭，记录只保存在本机';
        } else {
            cloudHint = '云备份已开启，换手机、清缓存都能找回';
        }
        let kind = '';
        try {
            kind = require('../../utils/squat.js').pendingCleanupKind();
        } catch (e) {
            kind = '';
        }
        const CLEANUP_LABEL = { leave: '退出 PK 榜', cloud_off: '关闭云同步', purge: '删除云端数据' };
        this.setData({
            cloudOn: sut.state === 'on',
            cloudStatus: cloudHint,
            cloudHint: cloudHint,
            cleanupPending: sut.pendingCleanup,
            cleanupText: kind && CLEANUP_LABEL[kind] ? CLEANUP_LABEL[kind] : '',
        });
    },

    // 重试未完成的云端清理任务（退出 PK / 关闭云同步 / 删除云端数据）
    retryCleanup() {
        const that = this;
        haptics.tap();
        wx.showLoading({ title: '处理中' });
        require('../../utils/squat.js').retryPendingCleanup().then(function (ok) {
            wx.hideLoading();
            that.refreshCloudStatus();
            that.refresh();
            if (that.syncIfNeeded) {
                that.syncIfNeeded();
            }
            wx.showToast({ title: ok ? '已完成' : '仍未完成，联网后会自动重试', icon: 'none' });
        }).catch(function () {
            wx.hideLoading();
            that.refreshCloudStatus();
            wx.showToast({ title: '仍未完成，联网后会自动重试', icon: 'none' });
        });
    },

    // 同步只在这里发生一次，完成后仅刷新展示
    syncIfNeeded() {
        const cfg = cloud.readConfig();
        if (!cfg.enabled || !cfg.token) {
            return;
        }
        const that = this;
        sync.syncNow().then(function () {
            that.refreshCloudStatus();
            that.refresh();
        }).catch(function (err) {
            console.warn('[sync] failed', err && err.message);
            that.setData({ cloudStatus: '同步失败，稍后自动重试' });
        });
        this.refreshRemind();
    },

    // 提醒开关与剩余额度：一次性订阅，额度用一次少一次，要让用户看得见
    refreshRemind() {
        const that = this;
        require('../../utils/subscribe.js').preload();
        require('../../utils/subscribe.js').status().then(function (res) {
            const q = (res.quota && res.quota.daily) || 0;
            that.setData({
                remindQuota: q,
                // 一次性订阅：没有额度就等于收不到，不能显示成「已开启」
                dailyRemind: q > 0 && !(res.settings && res.settings.dailyRemind === false),
                remindStatus: q > 0 ? '已攒 ' + q + ' 次' : '未攒',
            });
        }).catch(function () {
            that.setData({ remindStatus: '连不上服务器，状态未知' });
        });
    },

    // 一次性订阅必须一次点击换一条额度，所以用按钮：点一次「开启」就多一次提醒
    onAskRemind() {
        const that = this;
        const sub = require('../../utils/subscribe.js');
        haptics.tap();
        sub.askSync('daily').then(function (r) {
            if (r !== 'accept') {
                wx.showToast({ title: '未授权，收不到提醒', icon: 'none' });
                that.refreshRemind();
                return;
            }
            sub.setSettings({ dailyRemind: true })
                .then(function () {
                    wx.showToast({ title: '已开启', icon: 'success' });
                    that.refreshRemind();
                })
                .catch(function (err) {
                    wx.showToast({ title: err.message || '开启失败，请重试', icon: 'none' });
                });
        });
    },

    onCloudToggle(e) {
        const that = this;
        const on = e.detail.value;
        if (!on) {
            const squat = require('../../utils/squat.js');
            // 关闭云同步 = 先退出 PK 榜并清理在线与好运签，再关闭本机同步
            wx.showModal({
                title: '关闭云同步',
                content: '关闭后将同时退出 PK 榜，并清除收到的好运签。本机记录和已上传的记录副本会保留，重新开启后可再次加入 PK 榜。',
                confirmText: '关闭',
                cancelText: '再想想',
                success(res) {
                    if (!res.confirm) {
                        that.refreshCloudStatus();
                        return;
                    }
                    wx.showLoading({ title: '正在关闭' });
                    squat.leaveForCloudOff().then(function () {
                        wx.hideLoading();
                        haptics.tap();
                        that.refreshCloudStatus();
                        wx.showToast({ title: '已关闭云同步', icon: 'none' });
                    }).catch(function (err) {
                        wx.hideLoading();
                        that.refreshCloudStatus();
                        const pending = squat.hasPendingCleanup();
                        wx.showToast({
                            title: pending ? '关闭待确认，联网后自动完成' : ((err && err.fromServer && err.message) || '关闭失败，请重试'),
                            icon: 'none',
                            duration: 2400,
                        });
                    });
                },
            });
            return;
        }
        const suspended = cloud.readConfig().choice === 'suspended';
        wx.showModal({
            title: suspended ? '继续使用云同步' : '开启云同步',
            content: (suspended
                ? '检测到此前开启过云同步。确认后会把本机记录与云端已有备份合并，用于换手机或清缓存后恢复。'
                : '开启后，记录会上传到云端，用于换手机或清缓存后恢复。') + '数据只用于你本人的记录恢复，不会展示给任何人。可随时关闭并删除云端数据。',
            confirmText: '开启',
            cancelText: '再想想',
            success(res) {
                if (!res.confirm) {
                    that.refreshCloudStatus();
                    return;
                }
                wx.showLoading({ title: '同步中' });
                sync.enable({}).then(function () {
                    wx.hideLoading();
                    haptics.tap();
                    that.refreshCloudStatus();
                    that.refresh();
                    try {
                        require('../../utils/squat.js').onAppShow();
                    } catch (err) {
                        // 忽略
                    }
                    wx.showToast({ title: '已开启', icon: 'success' });
                }).catch(function (err) {
                    wx.hideLoading();
                    that.refreshCloudStatus();
                    // 底层 errMsg（如 request:fail net::ERR_CONNECTION_RESET）对用户没有意义，
                    // 统一成一句可理解的提示，细节留给 console
                    console.warn('[cloud] enable failed', err && err.message, err && err.httpStatus);
                    const code = err && err.code;
                    if (code === 'clear_pending' || code === 'cleanup_pending') {
                        // 有未完成的本机清空或云端清理任务：弹窗引导先处理，不发起登录
                        wx.showModal({
                            title: '暂时无法开启云同步',
                            content: (err && err.message) || '请先完成未处理的云端操作。',
                            showCancel: false,
                            confirmText: '知道了',
                        });
                    } else {
                        // 服务端给了原因就照实说，只有真正的网络失败才提示检查网络
                        wx.showToast({
                            title: code === 'enable_skipped' ? '开启未完成，请稍后重试' : ((err && err.fromServer) ? err.message : '连不上服务器，请检查网络后重试'),
                            icon: 'none',
                        });
                    }
                });
            },
        });
    },

    onReady() {
        if (this._shareStats) {
            share.ensurePoster(this, this._shareStats);
        }
    },

    onShareAppMessage() {
        share.trackShare();
        return share.makeShareInfo(this._shareStats, 'me');
    },

    // 分享按钮按下即震
    onShareTouch() {
        haptics.tap();
    },

    // 历史已从底部导航移出，入口放在这里
    goHistory() {
        haptics.tap();
        wx.navigateTo({ url: '/pages/history/history' });
    },

    goPrivacy() {
        haptics.tap();
        wx.navigateTo({ url: '/pages/privacy/privacy' });
    },

    goDataPage() {
        haptics.tap();
        wx.navigateTo({ url: '/pages/data/data' });
    },

    // 小程序不能直接跳外链，复制仓库地址是最稳的落地方式
    copyRepo() {
        haptics.tap();
        wx.setClipboardData({
            data: 'https://github.com/i-am-gee/laleme',
            success: function () {
                wx.showToast({ title: '仓库地址已复制', icon: 'none' });
            },
        });
    },

    refresh() {
        const that = this;
        store.list().then(function (res) {
            if (res.error) {
                return;
            }
            const records = res.data;
            let earliest = null;
            records.forEach(function (r) {
                if (earliest === null || r.timestamp < earliest) {
                    earliest = r.timestamp;
                }
            });
            const stats = share.makeStats(records);
            that._shareStats = stats;
            share.ensurePoster(that, stats);
            that.setData({
                countText: records.length + ' 条',
                firstText: earliest !== null ? dayStr(earliest) : '-',
                streakText: streakDays(records) + ' 天',
            });
        });
    },
}, privacyPopup.methods));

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
