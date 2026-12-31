const timer = require('./utils/timer.js');
const { createRecordStore } = require('./utils/record-store.js');

const store = createRecordStore();

App({
    globalData: {
        appName: '拉了么',
        // 首页日历点击某天后，把目标日期交给历史页锚定（switchTab 无法带参数）
        historyTargetDay: '',
        // 计时浮条被点击后，让首页把记录抽屉弹出来
        openTimer: false,
        // 每次打开小程序（冷启动/从后台回到前台）由 onShow 置 true，启动动画组件展示后消费（组件内按自然日判断是否当天首次）
        launchIntroPending: false,
    },

    // 首次使用时间（本机存储）：2027 年及以后注册的新用户不展示 2026 年报入口。
    // 老用户升级时按最早记录时间回填；已有隐私/段位等历史存储也视为老用户；全新用户取当前时间。
    ensureRegisteredAt() {
        try {
            const existing = Number(wx.getStorageSync('laleme_registered_at') || 0);
            if (existing > 0) {
                return existing;
            }
            let ts = 0;
            try {
                const recs = wx.getStorageSync('laleme_records');
                if (Array.isArray(recs)) {
                    for (let i = 0; i < recs.length; i += 1) {
                        const t = recs[i] && Number(recs[i].timestamp);
                        if (isFinite(t) && t > 0 && (!ts || t < ts)) {
                            ts = t;
                        }
                    }
                }
            } catch (e) { /* 忽略 */ }
            if (!ts) {
                try {
                    if (wx.getStorageSync('laleme_privacy_agreed') || wx.getStorageSync('laleme_rank')) {
                        ts = new Date(2026, 10, 1).getTime();
                    }
                } catch (e) { /* 忽略 */ }
            }
            if (!ts) {
                ts = Date.now();
            }
            wx.setStorageSync('laleme_registered_at', ts);
            return ts;
        } catch (e) {
            return 0;
        }
    },

    onLaunch(options) {
        this.ensureRegisteredAt();
        // 邀请来源：冷启动时就把分享链上的 ref/ch 暂存下来（首次归属优先，登录成功后才清除）
        try {
            require('./utils/invite.js').capture(options && options.query, 'app');
        } catch (e) {
            // 忽略
        }
        // 注册微信官方隐私授权监听：哪一页触发隐私接口，就在哪一页就地弹窗应答
        // （请求调度、只结算一次、离开页面自动收尾见 utils/privacy-auth.js）
        if (wx.onNeedPrivacyAuthorization) {
            wx.onNeedPrivacyAuthorization(function (resolve) {
                require('./utils/privacy-auth.js').onNeed(resolve);
            });
        }
        // 旧版本曾让一起蹲借用普通计时存储：起点与已存蹲会话一致时只清掉这个旧挂钩，
        // 普通计时与自动收尾保持原行为
        try {
            const squat = require('./utils/squat.js');
            const ss = squat.readSession();
            if (ss && timer.running() && timer.startAt() === Number(ss.startedAt)) {
                timer.stop();
            }
        } catch (e) {
            // 忽略
        }
        // 冷启动先结算一次，避免带着一个过期计时进来
        this.settleExpiredTimer();
        // 预热订阅模板 ID：点击弹窗时必须是同步调用，ID 得提前在手
        try {
            require('./utils/subscribe.js').preload();
        } catch (e) {
            // 忽略
        }
        // 网络恢复时自动重试未完成的退出/关云/注销清理任务
        try {
            require('./utils/squat.js').initNetworkRetry();
        } catch (e) {
            // 忽略
        }
        // 开了云同步的用户，冷启动补一次同步（失败静默，不影响使用）
        this.syncInBackground();
    },

    onShow(options) {
        // 邀请来源：热启动/从分享卡片进入时补捕获 query（同一次冷启动已在 onLaunch 捕获，这里幂等）
        try {
            require('./utils/invite.js').capture(options && options.query, 'app');
        } catch (e) {
            // 忽略
        }
        // 每次打开小程序先置待播；是否真正弹出由启动动画组件按「当天首次」判断（同一次打开内切换 tab/页面不重复）
        this.globalData.launchIntroPending = true;
        // 一起蹲：优先补办退出/关云/注销的待确认清理，再恢复心跳与待确认结束
        try {
            require('./utils/squat.js').onAppShow();
        } catch (e) {
            // 忽略
        }
        // 从后台回来、切页回来都可能产生本地改动，节流后补一次同步（清理任务期间会被拦截）
        this.syncInBackground();
        // 邀请来源：补报访问记录、补拉自己的邀请码（内部按隐私同意与云同步开关门控，失败静默）
        try {
            require('./utils/invite.js').resume();
        } catch (e) {
            // 忽略
        }
    },

    onHide() {
        try {
            require('./utils/squat.js').onAppHide();
        } catch (e) {
            // 忽略
        }
    },

    syncInBackground() {
        try {
            if (require('./utils/squat.js').hasPendingCleanup()) {
                return;
            }
        } catch (e) {
            // 忽略
        }
        const cloud = require('./utils/cloud.js');
        const cfg = cloud.readConfig();
        // 云备份默认开启（choice === 'on'，已参与 PK 用户默认启用）；用户明确关闭（choice === 'off'）后不自动同步
        if (!cloud.isSyncOn(cfg)) {
            return;
        }
        // 没同意隐私指引之前一律不上传，这是隐私承诺的底线
        if (!wx.getStorageSync('laleme_privacy_agreed')) {
            return;
        }
        const now = Date.now();
        // 30 秒内不重复触发，避免频繁切页把请求打满
        if (this._lastSyncAt && now - this._lastSyncAt < 30 * 1000) {
            return;
        }
        this._lastSyncAt = now;

        const sync = require('./utils/sync.js');
        // 首次开启后还没有令牌时先静默换一次再同步
        const run = cfg.token
            ? sync.syncNow()
            : cloud.ensureToken().then(function () {
                return sync.syncNow();
            });
        const that = this;
        run.then(function (stat) {
            // 拉取合并到了新数据才通知页面重绘：首页在 onShow 里先读本地，
            // 后台同步完成后若不重绘，这次进入看到的还是旧次数与旧段位。
            if (stat && (stat.added > 0 || stat.updated > 0 || stat.removed > 0)) {
                that.notifySyncDone(stat);
            }
            // 首次静默登录拿到 token 后，补启动一起蹲的收件轮询
            try {
                require('./utils/squat.js').onAppShow();
            } catch (e) {
                // 忽略
            }
        }).catch(function () {});
    },

    // 后台同步改写了本地记录：让当前页面重新读取（没有此方法的页面自动跳过）
    notifySyncDone(stat) {
        const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
        pages.forEach(function (p) {
            if (p && typeof p.onSyncDone === 'function') {
                try {
                    p.onSyncDone(stat || {});
                } catch (e) {
                    // 单个页面刷新失败不影响同步结果
                }
            }
        });
    },

    // 普通计时超过上限（1 小时）视为忘了结束：自动收尾成一条记录（原行为）
    settleExpiredTimer() {
        // 清空本机数据进行中/未完成（持久标记）：不得把残留计时自动写成一条新记录
        try {
            if (wx.getStorageSync('laleme_clear_pending')) {
                return false;
            }
        } catch (e) {
            // 读取失败按原逻辑继续
        }
        if (!timer.expired()) {
            return false;
        }
        const durationMin = timer.MAX_MIN;
        timer.stop();
        store
            .create({
                timestamp: Date.now(),
                durationMin: durationMin,
                bristol: null,
                mood: null,
            })
            .then(function (res) {
                if (res.error) {
                    return;
                }
                wx.setStorageSync('laleme_celebrate_flag', Date.now());
                require('./utils/sync.js').syncAfterWrite().catch(function () {});
                wx.showToast({
                    title: '计时超过 1 小时，已按 ' + durationMin + ' 分钟记下',
                    icon: 'none',
                    duration: 2600,
                });
            });
        return true;
    },
});
