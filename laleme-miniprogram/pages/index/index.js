const { fmtDT, fmtTime, fmtDur, bristolLabel, dayStr, todayStr, CHEERS, monthCalendar } = require('../../utils/constants.js');
const { createRecordStore } = require('../../utils/record-store.js');
const haptics = require('../../utils/haptics.js');
const share = require('../../utils/share.js');
const { getNavTop } = require('../../utils/nav.js');
const rank = require('../../utils/rank.js');
const theme = require('../../utils/theme.js');
const annualReport = require('../../utils/annual-report.js');
const invite = require('../../utils/invite.js');

const store = createRecordStore();

const CONFETTI_COLORS = ['#f0997b', '#97c459', '#85b7eb', '#ed93b1', '#fac775', '#5dcaa5'];
// 分享致谢走金色系，和「闪闪发光」的文案对上
const THANKS_COLORS = ['#f3d18a', '#e9cb80', '#ffd980', '#c9a04e', '#f6e3b0', '#f0997b'];

const privacyPopup = require('../../utils/privacy-popup.js');
const PRIVACY_SUMMARY = privacyPopup.PRIVACY_SUMMARY;

// 分享致谢的彩带：金色系为主，落得比庆祝慢一点，才有"飘下来"的感觉
function buildThanksConfetti() {
    const pieces = [];
    for (let i = 0; i < 28; i += 1) {
        pieces.push({
            left: Math.round(2 + Math.random() * 96),
            color: THANKS_COLORS[i % THANKS_COLORS.length],
            delay: (Math.random() * 1.2).toFixed(2),
            duration: (2 + Math.random() * 1.6).toFixed(2),
            size: 10 + Math.round(Math.random() * 8),
            round: i % 3 === 0,
        });
    }
    return pieces;
}

// 彩屑：数量与时长比早些的版本更足，让庆祝有持续感
function buildConfetti() {
    const pieces = [];
    for (let i = 0; i < 18; i += 1) {
        pieces.push({
            left: Math.round(3 + Math.random() * 94),
            color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
            delay: (Math.random() * 1.6).toFixed(2),
            duration: (1.9 + Math.random() * 1.9).toFixed(2),
            size: 10 + Math.round(Math.random() * 9),
            round: i % 3 === 0,
        });
    }
    return pieces;
}

// 圣诞：雪花与星光混着落，比彩带慢，靠透明度做层次
function buildSnow() {
    const pieces = [];
    for (let i = 0; i < 18; i += 1) {
        pieces.push({
            snow: true,
            star: i % 5 === 0,
            // 中间 30%–68% 是文案区，飘落物避开，免得穿过标题
            left: i % 2 === 0
                ? Math.round(2 + Math.random() * 32)
                : Math.round(70 + Math.random() * 28),
            // 入场时间按序号均分，5 秒里始终有新雪花加入，而不是一开场全涌进来
            delay: ((i / 18) * 3.8 + Math.random() * 0.2).toFixed(2),
            duration: (4.0 + Math.random() * 1.6).toFixed(2),
            size: 56 + Math.round(Math.random() * 38),
            opacity: (0.86 + Math.random() * 0.14).toFixed(2),
        });
    }
    return pieces;
}

// 羊年庆祝粒子：36 个（梅花/金星/金箔各 12），尺寸池覆盖 16–60rpx 大中小层次
// 每次触发用分层随机：横向 36 条细带内抖动 + 相位 36 个时段内抖动，分布均匀但不成规律排列、不扎堆
const GOAT_PARTICLE_COUNT = 36;
const GOAT_PARTICLE_DURATION_MIN = 4.6;   // 单粒下落时长（秒）；单粒保持线性匀速，仅小幅差异避免整屏同拍
const GOAT_PARTICLE_DURATION_MAX = 5.0;
const GOAT_FALL_RATIO = 0.68;              // 下落高度占屏高比例（约七成后淡出）
const GOAT_CELEBRATE_MS = 7200;            // 整场庆祝自动收起时长（粒子在此前无限循环飘落）

// 三种素材各自的尺寸池（打乱后随机分配，保证大小配置齐全）
const GOAT_WIDTH_POOL = {
    plum: [56, 30, 44, 22, 38, 26, 50, 34, 18, 40, 28, 54],
    spark: [60, 36, 20, 52, 32, 24, 44, 16, 40, 28, 48, 22],
    foil: [48, 26, 38, 18, 42, 30, 22, 52, 34, 20, 44, 28],
};

function goatRand(min, max) {
    return min + Math.random() * (max - min);
}

function goatShuffle(list) {
    for (let i = list.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        const t = list[i];
        list[i] = list[j];
        list[j] = t;
    }
    return list;
}

// 羊年「新年顺顺」庆祝粒子：花瓣、金星与金箔缓慢飘落，无限循环
function buildGoatParticles() {
    let win = {};
    try {
        win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    } catch (err) {
        win = {};
    }
    const w = Number(win.windowWidth) || 375;
    const h = Number(win.windowHeight) || 812;
    // 屏幕高度按设备窗口计算：从顶部出发，约走完七成屏高后淡出
    const fall = Math.round((h * 750 / w) * GOAT_FALL_RATIO);
    const src = {
        plum: '/assets/goat-new-year/plum-success.png',
        spark: '/assets/goat-new-year/spark-gold.png',
        foil: '/assets/goat-new-year/foil-gold.png',
    };
    const total = GOAT_PARTICLE_COUNT;

    // 1) 素材等量混合后打乱（每类 12 颗），避免同类扎堆在相邻位置
    const kinds = [];
    Object.keys(GOAT_WIDTH_POOL).forEach(function (kind) {
        for (let i = 0; i < 12; i += 1) {
            kinds.push(kind);
        }
    });
    goatShuffle(kinds);
    const pools = {};
    const used = {};
    Object.keys(GOAT_WIDTH_POOL).forEach(function (kind) {
        pools[kind] = goatShuffle(GOAT_WIDTH_POOL[kind].slice());
        used[kind] = 0;
    });

    // 2) 横向：36 条细带各放一颗，带内随机抖动并打乱带序 → 覆盖均匀但无等距栅格、不聚集
    const lanes = [];
    const slots = [];
    for (let i = 0; i < total; i += 1) {
        lanes.push(i);
        slots.push(i);
    }
    goatShuffle(lanes);
    goatShuffle(slots);

    const items = [];
    for (let i = 0; i < total; i += 1) {
        const kind = kinds[i];
        const width = pools[kind][used[kind]];
        used[kind] += 1;
        const isFoil = kind === 'foil';
        // 金箔按原图 96×60 比例缩放，其余为方形
        const height = isFoil ? Math.round(width * 60 / 96) : width;

        // 横向中心：带内随机抖动，限制在 4%–96%，再按自身宽度反推左边界并防出屏
        const lane = lanes[i];
        const xPct = 4 + ((lane + goatRand(0.12, 0.88)) / total) * 92;
        const widthPct = width / 7.5;
        let leftPct = xPct - widthPct / 2;
        leftPct = Math.max(0.2, Math.min(99.8 - widthPct, leftPct));

        // 3) 单粒时长小幅随机（4.6–5.0s），相位在 36 个时段内随机取负延迟：
        //    开播瞬间粒子已错落分布在不同高度，之后无限循环、源源不断，不会集中堆在某一带
        const duration = +goatRand(GOAT_PARTICLE_DURATION_MIN, GOAT_PARTICLE_DURATION_MAX).toFixed(2);
        const progress = (slots[i] + goatRand(0.15, 0.85)) / total;
        const delay = +(-(progress * duration)).toFixed(2);

        // 4) 大小层次：大件更稳（横移小、转得慢、透明度略低做远景），小件更灵动
        const large = width >= 46;
        const small = width <= 26;
        const driftAmp = large ? 9 : (small ? 20 : 14);
        const dir = Math.random() < 0.5 ? 1 : -1;
        const drift = dir * (driftAmp + Math.floor(Math.random() * 5));
        const rot0 = Math.round(goatRand(-18, 18));
        const rotWeight = large ? 0.68 : (small ? 1.2 : 0.95);
        const rot1 = rot0 + dir * Math.round(goatRand(26, 52) * rotWeight);

        items.push({
            goat: true,
            kind: kind,
            src: src[kind],
            left: +leftPct.toFixed(2),
            width: width,
            height: height,
            opacity: isFoil ? 0.62 : (large ? 0.78 : (small ? 0.94 : 0.88)),
            delay: delay,
            duration: duration,
            fall: fall,
            drift: drift,
            rot0: rot0,
            rot1: rot1,
        });
    }
    return items;
}

// 羊年款打卡按钮：沿用当前段位图标的配色，只把切图换成带金羊角的版本
function goatRankIconOf(icon) {
    const name = String(icon || '').split('/').pop();
    return '/assets/goat-new-year/rank/' + (name || 'none.png');
}

Page({
    data: {
        statusClass: 'notyet',
        xmas: false,
        goat: false,
        annualEntry: false,
        statusTitle: '拉了么？',
        statusSub: '今天还没拉',
        lastText: '还没有记录',
        lastTime: '还没有记录',
        lastDur: '',
        lastShape: '',
        streakText: '未开始',
        monthCountText: '0 次',
        challenge: null,
        calendar: null,
        fabPressed: false,
        sheetShow: false,
        showCelebrate: false,
        showThanks: false,
        thanksConfetti: [],
        celebrateText: '',
        celebrateTitle: '打卡成功！',
        celebrateGrand: false,
        confetti: [],
        goldMode: false,
        showPrivacy: false,
        privacySummary: PRIVACY_SUMMARY,
        privacyContractName: '《小程序隐私保护指引》',
        navTop: 72,
        monthOffset: 0,
        streakNum: '',
        monthCountNum: '0',
        streakFallback: '未开始',
        rankShort: '',
        rankLabel: '连续记录',
        rankName: '',
        rankNotice: '',
        rankIcon: '/assets/rank/none.png',
        goatRankIcon: '/assets/goat-new-year/rank/none.png',
        celebrateIcon: '',
        celebrateKind: '',
        celebrateActions: false,
        celebrateHold: false,
    },

    onLoad(options) {
        // 分享落地：捕获邀请来源 ref/ch（App.onLaunch 也会捕获，幂等且首次归属优先）
        invite.capture(options, 'index');
        this.setData({ navTop: getNavTop() });
        if (options && options.challenge === '1') {
            this.setData({
                challenge: {
                    streak: parseInt(options.streak, 10) || 0,
                    month: parseInt(options.month, 10) || 0,
                },
            });
        }
    },

    onShow() {
        this._visible = true;
        // 主题在 onShow 结算：跨天后从后台回来能立刻切换；羊年与圣诞互斥
        const activeTheme = theme.active();
        this.setData({ xmas: activeTheme === 'xmas', goat: activeTheme === 'goat' });
        if (!this.data.sheetShow) {
            this.setTabBarHidden(false);
        }
        syncTabBar(this, 0);
        // 从分享面板回来：分享动作已经完成，把晋级庆祝收掉
        if (this._closeAfterShare) {
            this._closeAfterShare = false;
            if (this.data.showCelebrate) {
                this.hideCelebrate();
            }
        }
        // refresh 读完记录后顺手结算段位，再决定播哪一场庆祝（顺序不能拆开）
        this.refresh();
        this.checkPrivacy();
        // 回到前台时把抽屉里的计时补上（切后台期间也计入）
        const form = this.selectComponent('#recordForm');
        if (form && typeof form.resume === 'function') {
            form.resume();
        }
        // 组件 attached 早于页面 onShow，这里主动同步一次分享进度
        const cb = this.selectComponent('#challengeBtn');
        if (cb && cb.sync) {
            cb.sync();
        }

        const app = getApp();
        if (app && typeof app.settleExpiredTimer === 'function') {
            app.settleExpiredTimer();
        }
        // 从其他页的计时浮条跳回来，直接把抽屉弹出来
        if (app && app.globalData && app.globalData.openTimer) {
            app.globalData.openTimer = false;
            const that = this;
            // 跨页唤起记录抽屉时也要先收起自定义 tabBar，避免压住抽屉底部
            this.setTabBarHidden(true);
            this.setData({ sheetShow: true }, function () {
                that.openSheetForm();
            });
        }
    },

    onReady() {
        // 数据早于画布就绪时，补绘分享海报
        if (this._stats) {
            share.ensurePoster(this, this._stats);
        }
    },

    refresh() {
        const that = this;
        store.list().then(function (res) {
            if (res.error) {
                // 读取失败时入口保持隐藏，不留空位
                that.setData({ annualEntry: false });
                wx.showToast({ title: '读取失败，请重试', icon: 'none' });
                return;
            }
            const records = res.data;
            // 年报入口资格：统计周期截止 2026-12-31（含当天），2027 年新注册用户不展示；
            // 只看已有记录是否存在，不排序不汇总，统计仍在用户点「同意并生成」后才读取计算。
            let registeredAt = 0;
            try {
                registeredAt = Number(wx.getStorageSync(annualReport.REGISTERED_AT_KEY) || 0);
            } catch (e) {
                registeredAt = 0;
            }
            if (!registeredAt && getApp() && typeof getApp().ensureRegisteredAt === 'function') {
                registeredAt = getApp().ensureRegisteredAt();
            }
            const canAnnual = annualReport.canShowEntry(records, registeredAt);
            const today = records.filter(function (r) { return dayStr(r.timestamp) === todayStr(); });
            if (today.length > 0) {
                that.setData({
                    statusClass: 'done',
                    statusTitle: '拉过了',
                    statusSub: '今天已拉 ' + today.length + ' 次',
                });
            } else {
                that.setData({
                    statusClass: 'notyet',
                    statusTitle: '拉了么？',
                    statusSub: '今天还没拉',
                });
            }
            let lastText = '还没有记录';
            let lastTime = '还没有记录';
            let lastDur = '';
            let lastShape = '';
            if (records.length > 0) {
                let latest = records[0];
                for (let i = 1; i < records.length; i += 1) {
                    if (records[i].timestamp > latest.timestamp) {
                        latest = records[i];
                    }
                }
                const ld = new Date(latest.timestamp);
                // 当天只显示「今天 时:分」，省下的横向空间留给时长与性状
                lastTime = dayStr(latest.timestamp) === todayStr()
                    ? '今天 ' + fmtTime(latest.timestamp)
                    : (ld.getMonth() + 1) + '月' + ld.getDate() + '日 ' + fmtTime(latest.timestamp);
                lastDur = fmtDur(latest.durationMin);
                lastShape = bristolLabel(latest.bristol);
                lastText = lastTime + ' · ' + lastDur + ' · ' + lastShape;
            }
            const monthAgo = Date.now() - 30 * 24 * 3600 * 1000;
            const monthCount = records.filter(function (r) { return r.timestamp >= monthAgo; }).length;
            const stats = share.makeStats(records);
            that._stats = stats;
            // 段位结算：记录变化时同步一次，顺带拿到是否晋升 / 是否掉级
            const rk = rank.sync(records);
            // 晋级动画挂在存储里，首页与统计页谁先结算都不丢；这里取走并负责播。
            // 只在取到东西时覆盖：同一屏可能连跑两次 refresh，后一次的空值会把待播动画冲掉
            const pendingUp = rank.takePendingUp();
            if (pendingUp) {
                that._rankUp = pendingUp;
            }
            const now = new Date();
            const WD = ['日', '一', '二', '三', '四', '五', '六'];
            const dateText = (now.getMonth() + 1) + '月' + now.getDate() + '日 周' + WD[now.getDay()];
            // 日历默认停在当前月；切月由 shiftMonth 负责重算
            const monthBase = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
            that._records = records;
            that.setData({
                annualEntry: canAnnual,
                lastText: lastText,
                lastTime: lastTime,
                lastDur: lastDur,
                lastShape: lastShape,
                streakText: stats.streak > 0 ? stats.streak + ' 天' : '未开始',
                streakNum: stats.streak > 0 ? String(stats.streak) : (rk.level >= 0 ? '0' : ''),
                streakFallback: stats.streak > 0 || rk.level >= 0 ? '' : '未开始',
                monthCountText: monthCount + ' 次',
                monthCountNum: String(monthCount),
                dateText: dateText,
                todayCount: today.length,
                monthOffset: 0,
                calendar: monthCalendar(records, monthBase),
                goldMode: share.shareGold(),
                rankShort: rk.level >= 0 ? rk.short : '',
                rankLabel: rk.level >= 0 ? '段位 · ' + rk.short : '连续记录',
                rankName: rk.name,
                rankIcon: rk.icon,
                goatRankIcon: goatRankIconOf(rk.icon),
                rankNotice: rank.notice(),
            }, function () {
                share.ensurePoster(that, that._stats);
                that.autoHideRankNotice();
                that.maybeCelebrate();
            });
        });
    },

    // 后台同步拉到了别处的改动：重读本地记录，刷新次数与段位
    onSyncDone() {
        this.refresh();
    },

    onShareAppMessage() {
        this.afterShare(share.trackShare());
        if (this._shareRank) {
            // 微信不回调分享结果，只能借"分享后回到前台"这一刻收掉庆祝层
            this._closeAfterShare = true;
            return this.rankShareInfo(this._shareRank);
        }
        return share.makeShareInfo(this._stats, 'home');
    },

    // 晋级战报：把「我刚升到哪一档」说清楚，后半句转成挑战邀请
    rankShareInfo(up) {
        const month = (this._stats && this._stats.monthDays) || 0;
        const info = {
            title: '我连续 ' + up.days + ' 天，升到「' + up.name + '」，你敢来挑战吗',
            path: invite.withRef('/pages/index/index?challenge=1&streak=' + up.days + '&month=' + month, 'rank'),
        };
        info.imageUrl = share.getPosterImage(this._stats);
        return info;
    },

    // 分享被拉起后的本地记账；称号达成的标记由 share.trackShare 写入
    afterShare(result) {
        this.setData({ goldMode: share.shareGold() });
    },

    // 组件里点了「切换身份」，主按钮与日历跟着一起换装
    onGoldChange(event) {
        const gold = !!(event && event.detail && event.detail.gold);
        this.setData({ goldMode: gold });
    },

    onShareTimeline() {
        const stats = this._stats || { streak: 0, monthDays: 0 };
        const streak = stats.streak || 0;
        const info = this._shareRank
            ? { title: '我连续 ' + this._shareRank.days + ' 天，升到「' + this._shareRank.name + '」，来挑战' }
            : { title: '今天拉了么？我已经连续 ' + streak + ' 天了' };
        info.imageUrl = share.getPosterImage(stats);
        info.query = invite.timelineQuery('home_timeline');
        return info;
    },

    /* ---- 日历：点某天看当日明细 ---- */
    onDayTap(event) {
        const day = Number(event.currentTarget.dataset.day);
        const count = Number(event.currentTarget.dataset.count) || 0;
        if (!day) {
            return;
        }
        if (!count) {
            haptics.light();
            wx.showToast({ title: '这天没有记录', icon: 'none' });
            return;
        }
        haptics.tap();
        const cal = this.data.calendar;
        const target = cal.year + '-' + pad2(cal.monthIndex + 1) + '-' + pad2(day);
        const app = getApp();
        if (app && app.globalData) {
            app.globalData.historyTargetDay = target;
        }
        // 历史已改为二级页，必须 navigateTo；用 switchTab 会静默失败
        wx.navigateTo({
            url: '/pages/history/history',
            fail: function () {
                wx.showToast({ title: '打开历史失败', icon: 'none' });
            },
        });
    },

    /* ---- 日历：左右滑动切换月份 ---- */
    onCalTouchStart(event) {
        const t = event.touches && event.touches[0];
        if (!t) {
            return;
        }
        this._calX = t.clientX;
        this._calY = t.clientY;
    },

    onCalTouchEnd(event) {
        if (this._calX === undefined) {
            return;
        }
        const t = event.changedTouches && event.changedTouches[0];
        const x0 = this._calX;
        const y0 = this._calY;
        this._calX = undefined;
        if (!t) {
            return;
        }
        const dx = t.clientX - x0;
        const dy = t.clientY - y0;
        // 横向位移足够，且明显大于纵向（避免和页面滚动打架）
        if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.5) {
            return;
        }
        if (dx < 0) {
            this.stepMonth(1);
        } else {
            this.stepMonth(-1);
        }
    },

    onMonthPrev() {
        this.stepMonth(-1);
    },

    onMonthNext() {
        this.stepMonth(1);
    },

    stepMonth(delta) {
        const next = this.data.monthOffset + delta;
        if (next > 0) {
            haptics.light();
            return; // 不进入未来月份
        }
        haptics.light();
        this.setData({ monthOffset: next });
        this.renderCalendar();
    },

    renderCalendar() {
        const now = new Date();
        const base = new Date(now.getFullYear(), now.getMonth() + this.data.monthOffset, 1);
        this.setData({ calendar: monthCalendar(this._records || [], base.getTime()) });
    },

    /* ---- 庆祝动画 ---- */
    maybeCelebrate() {
        // 称号优先：刚达成「大屎官」时先放这一场
        const badgeFlag = wx.getStorageSync('laleme_badge_flag');
        if (badgeFlag && Date.now() - Number(badgeFlag) < 60000) {
            wx.removeStorageSync('laleme_badge_flag');
            haptics.strong();
            this.playCelebrate(
                '大屎官',
                '连喊三次，实至名归。\n从此你的大便，闪金光。',
                true,
                4600
            );
            return;
        }

        // 其次：连续天数晋段，比普通打卡值得单开一场
        if (this._rankUp) {
            const up = this._rankUp;
            this._rankUp = null;
            wx.removeStorageSync('laleme_celebrate_flag');
            // 分享按钮要用这条战报，点「确认」后才释放
            this._shareRank = up;
            haptics.strong();
            this.playCelebrate(
                (up.recovered ? '重回 ' : '晋升 ') + up.name,
                up.recovered
                    ? '断过一段，还是爬回来了。\n连续 ' + up.days + ' 天，接着守。'
                    : '连续 ' + up.days + ' 天。\n断了就会掉，别松手。',
                true,
                0,
                { persistent: true, icon: up.icon }
            );
            return;
        }

        // 再次：转发之后的致谢，比称号庆祝轻，一闪即走
        const thanksFlag = wx.getStorageSync('laleme_thanks_flag');
        if (thanksFlag && Date.now() - Number(thanksFlag) < 60000) {
            wx.removeStorageSync('laleme_thanks_flag');
            this.playThanks();
            return;
        }

        const flag = wx.getStorageSync('laleme_celebrate_flag');
        if (flag && Date.now() - Number(flag) < 10000) {
            wx.removeStorageSync('laleme_celebrate_flag');
            haptics.tap();
            if (this.data.goat) {
                this.playCelebrate('新年顺顺', '今天也轻松一点', false, GOAT_CELEBRATE_MS, { kind: 'goat' });
            } else {
                this.playCelebrate(
                    '打卡成功！',
                    CHEERS[Math.floor(Math.random() * CHEERS.length)],
                    false,
                    5000
                );
            }
        }
    },

    // 分享后的肯定反馈：一张轻卡片，2.4 秒后自己走
    playThanks() {
        const that = this;
        haptics.tap();
        if (this._thanksTimer) {
            clearTimeout(this._thanksTimer);
            this._thanksTimer = null;
        }
        this.setTabBarDim(true);
        this.setData({ showThanks: true, thanksConfetti: buildThanksConfetti() });
        this._thanksTimer = setTimeout(function () {
            that.setData({ showThanks: false });
            that.setTabBarDim(false);
            that._thanksTimer = null;
        }, 3200);
    },

    hideThanks() {
        if (this._thanksTimer) {
            clearTimeout(this._thanksTimer);
            this._thanksTimer = null;
        }
        this.setData({ showThanks: false });
        this.setTabBarDim(false);
    },

    // 首页纵向预算很紧，掉级横幅露 8 秒自己收走；点 ✕ 则当天不再出现
    autoHideRankNotice() {
        if (!this.data.rankNotice || this._noticeTimer) {
            return;
        }
        const that = this;
        this._noticeTimer = setTimeout(function () {
            that._noticeTimer = null;
            that.setData({ rankNotice: '' });
        }, 8000);
    },

    // 掉级横幅：点掉之后不再打扰，下次再掉才会重新出现
    dismissRankNotice() {
        haptics.light();
        rank.dismissNotice();
        this.setData({ rankNotice: '' });
    },

    // persistent：不自动退场，等用户点「确认」；用于晋级，让动画一直跑到用户看完
    // opts.kind：'goat' = 羊年普通打卡庆祝（独立全屏样式）；其余沿用现有庆祝形态
    playCelebrate(title, text, grand, duration, opts) {
        const that = this;
        const hold = !!(opts && opts.persistent);
        const kind = (opts && opts.kind) || '';
        const goat = kind === 'goat';
        const xmas = !goat && this.data.xmas;
        if (this._celebrateTimer) {
            clearTimeout(this._celebrateTimer);
            this._celebrateTimer = null;
        }
        this.setTabBarDim(true);
        this.setData({
            showCelebrate: true,
            celebrateKind: kind,
            celebrateTitle: goat ? '新年顺顺' : title,
            celebrateText: goat
                ? '今天也轻松一点'
                : (xmas && title === '打卡成功！' ? '圣诞快乐，万事顺顺' : text),
            celebrateGrand: goat ? false : !!grand,
            celebrateIcon: goat ? '' : ((opts && opts.icon) || (xmas ? this.data.rankIcon : '')),
            celebrateActions: hold,
            celebrateHold: hold,
            confetti: goat ? buildGoatParticles() : (xmas ? buildSnow() : buildConfetti()),
        });
        if (hold) {
            return;
        }
        this._celebrateTimer = setTimeout(function () {
            that._celebrateTimer = null;
            that.hideCelebrate();
        }, duration || 3200);
    },

    // 自定义 tabBar 是独立节点，页面里的遮罩盖不住它，得单独通知它压暗
    setTabBarDim(dim) {
        if (typeof this.getTabBar !== 'function') {
            return;
        }
        const tab = this.getTabBar();
        if (tab && tab.data && tab.data.dim !== dim) {
            tab.setData({ dim: dim });
        }
    },

    hideCelebrate() {
        if (this._celebrateTimer) {
            clearTimeout(this._celebrateTimer);
            this._celebrateTimer = null;
        }
        this._shareRank = null;
        this.setData({
            showCelebrate: false,
            celebrateActions: false,
            celebrateHold: false,
            celebrateIcon: '',
            celebrateKind: '',
        });
        this.setTabBarDim(false);
    },

    // 晋级庆祝常驻期间不响应空白处点击，只认右上角的关闭；
    // 其余一次性庆祝（打卡成功等）保持「点一下就走」
    onCelebrateMaskTap() {
        if (this.data.celebrateActions) {
            return;
        }
        this.hideCelebrate();
    },

    // 庆祝层里点分享：记一次分享行为，内容换成这条晋级战报
    onCelebrateShare() {
        haptics.tap();
        // 分享面板弹出期间留着庆祝层，等回到前台再收（与晋级庆祝同一套机制）
        // 计数在 onShareAppMessage 里统一处理，这里不重复记
        this._closeAfterShare = true;
    },

    /* ---- 隐私授权 ---- */
    checkPrivacy() {
        const that = this;
        if (wx.getStorageSync('laleme_privacy_agreed')) {
            this.resolvePendingPrivacy();
            return;
        }
        if (wx.getStorageSync('laleme_privacy_pending')) {
            wx.removeStorageSync('laleme_privacy_pending');
        }
        // 未同意时强制告知：不依赖平台 needAuthorization 开关，确保审核合规
        if (wx.getPrivacySetting) {
            wx.getPrivacySetting({
                success: function (res) {
                    that.setData({
                        showPrivacy: true,
                        privacyContractName: res.privacyContractName || '《小程序隐私保护指引》',
                    });
                },
                fail: function () {
                    that.setData({ showPrivacy: true });
                },
            });
        } else {
            this.setData({ showPrivacy: true });
        }
    },

    showPrivacyPopup() {
        this.setData({ showPrivacy: true });
    },

    onPrivacyAgree() {
        // bindagree（官方授权按钮回调）与 bindtap 双通道触发，这里做幂等保护
        if (!this.data.showPrivacy) return;
        haptics.tap();
        wx.setStorageSync('laleme_privacy_agreed', Date.now());
        this.setData({ showPrivacy: false });
        this.resolvePendingPrivacy();
        const that = this;
        setTimeout(function () {
            if (!that._visible || that.data.showPrivacy) {
                return;
            }
            const intro = that.selectComponent('#launchIntro');
            if (intro && typeof intro.maybeShow === 'function') {
                intro.maybeShow();
            }
        }, 320);
    },

    resolvePendingPrivacy() {
        require('../../utils/privacy-auth.js').agree(this);
    },

    onPrivacyDecline() {
        const that = this;
        haptics.light();
        wx.showModal({
            title: '需要你的同意',
            content: '不同意《隐私保护指引》将无法使用记录功能。确定退出吗？',
            confirmText: '退出',
            confirmColor: '#e24b4a',
            success: function (res) {
                if (res.confirm) {
                    require('../../utils/privacy-auth.js').disagree(that);
                    if (wx.exitMiniProgram) {
                        wx.exitMiniProgram({ fail: function () {} });
                    }
                } else {
                    that.setData({ showPrivacy: true });
                }
            },
        });
    },

    goPrivacyPage() {
        haptics.light();
        wx.navigateTo({ url: '/pages/privacy/privacy' });
    },

    /* ---- 其他 ---- */
    // 挑战横幅不再只是「看着」，直接把人送进 PK 榜；落地后自动弹出加入确认
    goPkFromChallenge() {
        haptics.tap();
        // PK 榜是底部 tab，switchTab 不能带参数，用一次性标记传递「要自动弹出加入」
        wx.setStorageSync('laleme_pk_join_pending', Date.now());
        wx.switchTab({ url: '/pages/friends/friends' });
    },

    dismissChallenge() {
        haptics.light();
        this.setData({ challenge: null });
    },

    // 按下瞬间：唯一使用强触感的入口（设备最长时间震动）
    // 按钮上再按一下：结束本次计时，按上次的性状与感受收下
    onFabTouchStart() {
        haptics.strong();
    },

    // 分享等次级主操作：与数据备份页一致的 standard 触感
    onShareTouch() {
        haptics.tap();
    },

    // 主按钮点击：抖动/涟漪动画后从底部拉起记录抽屉
    onFabTap() {
        if (this._fabLock) {
            return; // 防连点
        }
        if (this.data.sheetShow) {
            return;
        }
        this._fabLock = true;
        this.setData({ fabPressed: true });
        const that = this;
        this._fabTimer = setTimeout(function () {
            that._fabLock = false;
            that.setData({ fabPressed: false }, function () {
                that.openRecordSheet();
            });
        }, 190);
    },

    // 打开记录浮层（首页主按钮与浮条都走这里）
    openRecordSheet() {
        const that = this;
        // 原生 tabBar 会盖住抽屉底部：打开时隐藏，关闭路径上统一恢复
        this.setTabBarHidden(true);
        this.setData({ sheetShow: true }, function () {
            that.openSheetForm();
        });
    },

    setTabBarHidden(hidden) {
        if (typeof this.getTabBar !== 'function') {
            return;
        }
        const bar = this.getTabBar();
        if (bar && typeof bar.setData === 'function' && bar.data.hidden !== hidden) {
            bar.setData({ hidden: hidden });
        }
    },

    openSheetForm() {
        const form = this.selectComponent('#recordForm');
        if (form) {
            form.open();
            return;
        }
        const that = this;
        setTimeout(function () {
            const retry = that.selectComponent('#recordForm');
            if (retry) {
                retry.open();
            }
        }, 80);
    },

    closeSheet() {
        this.setData({ sheetShow: false });
    },

    onSheetLeave() {
        // 下滑或点遮罩收起抽屉
        const form = this.selectComponent('#recordForm');
        if (form) {
            form.close();
        }
        if (this.data.sheetShow) {
            this.setData({ sheetShow: false });
        }
        this.setTabBarHidden(false);
    },

    onSheetOverlay() {
        this.onSheetLeave();
    },

    onSheetSaved() {
        this.setData({ sheetShow: false });
        this.setTabBarHidden(false);
        const that = this;
        setTimeout(function () {
            // refresh 内部会结算段位并挑一场庆祝，这里不再重复调 maybeCelebrate
            that.refresh();
        }, 260);
    },

    onHide() {
        this._visible = false;
        if (typeof this.stopTick === 'function') {
            this.stopTick();
        }
        // 页面离开：普通庆祝（含羊年）立即收起并清理计时，避免底栏压暗残留；
        // 晋级常驻庆祝保留，由用户确认或右上角关闭
        if (this.data.showCelebrate && !this.data.celebrateHold) {
            this.hideCelebrate();
        }
        if (this._noticeTimer) {
            clearTimeout(this._noticeTimer);
            this._noticeTimer = null;
        }
        const form = this.selectComponent('#recordForm');
        if (form && typeof form.pause === 'function') {
            form.pause();
        }
        // 页面隐藏时清理动画状态与锁，避免返回后按钮卡住
        if (this._fabTimer) {
            clearTimeout(this._fabTimer);
            this._fabTimer = null;
        }
        this._fabLock = false;
        if (this.data.fabPressed) {
            this.setData({ fabPressed: false });
        }
    },

    onUnload() {
        this._visible = false;
        privacyPopup.onPageUnload(this);
        if (typeof this.stopTick === 'function') {
            this.stopTick();
        }
        if (this._celebrateTimer) {
            clearTimeout(this._celebrateTimer);
            this._celebrateTimer = null;
        }
        if (this._thanksTimer) {
            clearTimeout(this._thanksTimer);
            this._thanksTimer = null;
        }
        if (this._noticeTimer) {
            clearTimeout(this._noticeTimer);
            this._noticeTimer = null;
        }
        if (this._fabTimer) {
            clearTimeout(this._fabTimer);
            this._fabTimer = null;
        }
        this._fabLock = false;
        this.setTabBarDim(false);
    },

    goAnnualReport() {
        if (!this.data.annualEntry || this._annualNavLock) {
            return;
        }
        this._annualNavLock = true;
        haptics.light && haptics.light();
        const that = this;
        wx.navigateTo({
            url: '/pages/annual/annual',
            complete: function () {
                // 返回首页后解除短锁；跳转失败也允许再次点击
                that._annualNavLock = false;
            },
        });
    },

    goHistory() {
        haptics.light();
        const app = getApp();
        if (app && app.globalData) {
            app.globalData.historyTargetDay = '';
        }
        wx.navigateTo({ url: '/pages/history/history' });
    },
});

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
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
