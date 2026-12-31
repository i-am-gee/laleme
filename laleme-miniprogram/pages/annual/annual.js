const { createRecordStore } = require('../../utils/record-store.js');
const annual = require('../../utils/annual-report.js');
const poster = require('../../utils/annual-poster.js');
const posterDraw = require('../../utils/annual-poster-draw.js');
const rank = require('../../utils/rank.js');
const privacyPopup = require('../../utils/privacy-popup.js');
const { getNavTop } = require('../../utils/nav.js');
const haptics = require('../../utils/haptics.js');

const store = createRecordStore();
// 一屏固定展示允许的最小海报高度（px）：低于此值切换为可滚动页，保证海报可读且内容不被裁切
const POSTER_MIN_FIT_H = 140;

function stageMeta(stage, report) {
    if (stage === 0) {
        return {
            overline: '年度报告 · 1 / 4',
            pageTitle: '顺顺这件小事，你记了多久？',
            pageIntro: '同一天再忙，记过一次就能给日历盖个章。',
            nextLabel: '看看我的顺风时段',
        };
    }
    if (stage === 1) {
        return {
            overline: '年度报告 · 2 / 4',
            pageTitle: '你的顺风时段',
            pageIntro: '有人等咖啡续命，你的记录高峰在这里。',
            nextLabel: '看看最长连签',
        };
    }
    if (stage === 2) {
        return {
            overline: '年度报告 · 3 / 4',
            pageTitle: '连续 ' + report.longest.span + ' 天，稳稳跟上羊队',
            pageIntro: '一格接一格，这是上线以来最长的一串。',
            nextLabel: '揭晓羊年称号',
        };
    }
    return {
        overline: '年度报告 · 4 / 4',
        pageTitle: '你的羊年称号揭晓',
        pageIntro: '选一张海报，把新年祝福送出去。',
        nextLabel: '选风格并分享',
    };
}

function themeByKey(themes, key) {
    return themes.filter(function (t) { return t.key === key; })[0] || themes[0];
}

function themeOptions(themes, selectedKey) {
    return themes.map(function (t) {
        return { key: t.key, title: t.title, selected: t.key === selectedKey };
    });
}

// 分享页三张风格卡：标签 / 场景 / 图标 / 色块读海报布局模块的共用配置，避免页面与版式分支漂移
function styleOptions(selectedKey) {
    return poster.POSTER_STYLES.map(function (s) {
        const sel = s.key === selectedKey;
        return {
            key: s.key,
            label: s.label,
            scene: s.scene,
            icon: s.icon,
            swatch: s.swatch,
            desc: s.desc,
            selected: sel,
            aria: s.label + '，适合' + s.scene + (sel ? '，已选中' : ''),
        };
    });
}

// 年报计算只接收 2026 年内的时间戳投影（不携带其他字段，读取范围与同意页声明一致）
function yearProjection(records) {
    const win = annual.reportWindow();
    const out = [];
    (records || []).forEach(function (r) {
        if (r && typeof r.timestamp === 'number' && isFinite(r.timestamp) && r.timestamp >= win.start && r.timestamp < win.end) {
            out.push({ timestamp: r.timestamp });
        }
    });
    return out;
}

Page({
    data: {
        navTop: 72,
        view: 'consent',
        backLabel: '返回',
        stage: 0,
        overline: '',
        pageTitle: '',
        pageIntro: '',
        nextLabel: '',

        /* ---------- 年报数据（授权并生成后才有值） ---------- */
        count: 0,
        activeDays: 0,
        months: [],
        timeBars: [],
        peakName: '',
        peakHours: '',
        peakPct: 0,
        longestSpan: 0,
        longestStart: '',
        longestEnd: '',
        streakDots: [],
        peakMonthLine: '',
        themeOptions: [],
        reportCard: {},
        shareModel: {},
        reportPreview: '',
        reportPreviewError: '',
        reportPreviewReady: false,
        sharePreview: '',
        sharePreviewError: '',
        sharePreviewReady: false,
        selectedThemeKey: '',
        cardBg: '#963b31',
        includeCount: false,
        showPrivacy: privacyPopup.data.showPrivacy,
        privacySummary: privacyPopup.data.privacySummary,
        privacyContractName: privacyPopup.data.privacyContractName,
        sharePosterW: 320,
        sharePosterH: 427,
        reportPosterW: 300,
        reportPosterH: 400,
        styleOptions: styleOptions(poster.POSTER_STYLES[0].key),
        shareStyleLabel: poster.POSTER_STYLES[0].label,
        shareTitle: '',
        shareLongPress: false,
        shareCompact: false,
        shareScroll: false,
        reportScroll: false,
    },

    onLoad() {
        this._destroyed = false;
        this._generating = false;
        this._genToken = 0;
        this._genTimer = null;
        this._report = null;
        this._themes = [];
        this._themeKey = '';
        this._includeCount = false;
        this._shareModel = null;
        this._rankKey = 'none';
        this._consented = false;
        this._themeBg = '#963b31';
        this._reportLayout = null;
        this._shareLayout = null;
        this._exportQueue = Promise.resolve();
        this._previewCache = {};
        this._previewPending = {};
        this._previewWanted = { report: '', share: '' };
        this._previewShownKey = { report: '', share: '' };
        this._previewLoadTimers = { report: null, share: null };
        this._previewToken_report = 0;
        this._previewToken_share = 0;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        this._shareCompact = false;
        this._layingShare = false;
        this._shareLayoutAgain = false;
        this._shareSizeToken = 0;
        this._reportSizeToken = 0;
        this._hideNativeShare();
        const shareSize = this._fallbackPosterSize('share');
        const reportSize = this._fallbackPosterSize('report');
        this.setData({
            navTop: getNavTop(0),
            view: 'consent',
            backLabel: '返回',
            sharePosterW: shareSize.w,
            sharePosterH: shareSize.h,
            reportPosterW: reportSize.w,
            reportPosterH: reportSize.h,
        });
    },

    /* ================= 一屏尺寸预算（实测高度） ================= */

    _windowInfo() {
        let ww = 375;
        let wh = 812;
        let screenH = 812;
        let safeBottom = 0;
        try {
            const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
            ww = Number(info.windowWidth) || 375;
            wh = Number(info.windowHeight) || 812;
            screenH = Number(info.screenHeight) || wh;
            if (info.safeArea && typeof info.safeArea.bottom === 'number') {
                // safeArea.bottom 以屏幕坐标系计；页面 100vh 对应 windowHeight
                safeBottom = Math.max(0, screenH - info.safeArea.bottom);
            }
        } catch (e) { /* 使用默认值 */ }
        return { ww: ww, wh: wh, safeBottom: Math.min(safeBottom, 80), k: ww / 375 };
    },

    // 兜底（节点测量不可用时）：保留可滚动布局，给可读的全宽海报，不假设一屏能放下
    _fallbackPosterSize(kind) {
        const win = this._windowInfo();
        const w = Math.max(1, Math.floor(Math.min(Math.max(80, win.ww - 32), 370)));
        return { w: w, h: Math.floor((w * 4) / 3), scroll: true };
    },

    // 统一海报尺寸解算：一屏放得下时用实际剩余高度约束 W（H=floor(W×4/3) 必不超过剩余高）；
    // 空间不足（剩高 < POSTER_MIN_FIT_H）时返回 scroll:true，由页面切换为可滚动布局，不靠裁切掩盖溢出
    _fitPosterBox(availH, contentW) {
        const cw = Math.max(80, Math.floor(contentW));
        if (availH >= POSTER_MIN_FIT_H) {
            const w = Math.max(1, Math.floor(Math.min(cw, 370, (availH * 3) / 4)));
            return { w: w, h: Math.floor((w * 4) / 3), scroll: false };
        }
        const w = Math.max(1, Math.floor(Math.min(cw, 370)));
        return { w: w, h: Math.floor((w * 4) / 3), scroll: true };
    },

    // 导航占用高度使用页面坐标（navTop + 实测 appbar 高度），与页面滚动位置无关；
    // boundingClientRect 的 top/bottom 是视口坐标，滚动后会变小，不能直接用于预算
    _navBottom(bar) {
        if (!bar || !(bar.height > 0)) {
            return 0;
        }
        const navTop = Number(this.data.navTop);
        return (isFinite(navTop) && navTop >= 0 ? navTop : getNavTop(0)) + bar.height;
    },

    // 所有参与预算的节点都必须返回有限正高度；任一缺失/零高度/非数值都视为测量不可用（走可滚动兜底）
    _heightsOk(rects, count) {
        if (!rects || rects.length < count) {
            return false;
        }
        for (let i = 0; i < count; i += 1) {
            const r = rects[i];
            if (!r || typeof r.height !== 'number' || !isFinite(r.height) || r.height <= 0) {
                return false;
            }
        }
        return true;
    },

    // 分享页：可用高 = 窗口高 − 页面坐标导航底 − 底部安全区 − 实测固定区块 − 间距内边距；W = floor(min(内容宽, 370, 可用高×3/4))
    _layoutShare(afterCompact) {
        const that = this;
        if (this._destroyed || this.data.view !== 'share') {
            return;
        }
        if (this._layingShare) {
            this._shareLayoutAgain = true;
            return;
        }
        this._layingShare = true;
        const token = (this._shareSizeToken || 0) + 1;
        this._shareSizeToken = token;
        this._measure(['#shareHead', '#shareHint', '#shareStyles', '#shareFoot', '#annualAppbar']).then(function (res) {
            that._layingShare = false;
            if (that._destroyed || token !== that._shareSizeToken || that.data.view !== 'share') {
                if (that._shareLayoutAgain && !that._destroyed && that.data.view === 'share') {
                    that._shareLayoutAgain = false;
                    that._layoutShare();
                }
                return;
            }
            const head = res[0];
            const hint = res[1];
            const styles = res[2];
            const foot = res[3];
            const bar = res[4];
            const win = that._windowInfo();
            const compact = !!that._shareCompact;
            const gap = compact ? 6 : 8;
            const pad = 8;
            const apply = function (box) {
                const patch = {};
                if (box.w !== that.data.sharePosterW) {
                    patch.sharePosterW = box.w;
                }
                if (box.h !== that.data.sharePosterH) {
                    patch.sharePosterH = box.h;
                }
                if (!!that.data.shareScroll !== box.scroll) {
                    patch.shareScroll = box.scroll;
                }
                if (box.scroll && that._shareCompact) {
                    // 滚动兜底时空间不再受一屏限制，恢复完整风格卡
                    that._shareCompact = false;
                    patch.shareCompact = false;
                }
                const again = function () {
                    if (that._shareLayoutAgain && !that._destroyed && that.data.view === 'share') {
                        that._shareLayoutAgain = false;
                        that._layoutShare();
                    }
                };
                if (Object.keys(patch).length) {
                    that.setData(patch, again);
                } else {
                    again();
                }
            };

            const barBottom = that._navBottom(bar);
            const measured = that._heightsOk(res, 5) && isFinite(win.wh) && win.wh > 0;
            if (!measured) {
                // 任一节点缺失/零高度或窗口无效：保留可滚动布局，避免误判一屏导致裁切
                apply(that._fallbackPosterSize('share'));
                return;
            }
            const fixed = barBottom + pad * 2 + win.safeBottom + head.height + hint.height + styles.height + foot.height + gap * 4 + 4;
            const box = that._fitPosterBox(win.wh - fixed, win.ww - 32);

            // 常规布局剩余空间不足（哪怕已低于一屏阈值）先尝试紧凑态并实测一次；紧凑后仍不足才滚动
            if (!compact && !afterCompact && (box.scroll || box.w < 260)) {
                that._shareCompact = true;
                that.setData({ shareCompact: true }, function () {
                    that._shareLayoutAgain = false;
                    that._layoutShare(true);
                });
                return;
            }
            // 窗口恢复宽敞时退出紧凑态，恢复装饰图标与常规间隔
            if (compact && !afterCompact && !box.scroll && box.w >= 300) {
                that._shareCompact = false;
                that.setData({ shareCompact: false }, function () {
                    that._shareLayoutAgain = false;
                    that._layoutShare(true);
                });
                return;
            }
            apply(box);
        });
    },

    // 第 4 屏：同一原则，实测进度条 / 标题 / 称号条 / 按钮后的剩余高度；空间不足或测量不可用时切换为可滚动布局
    _layoutReportFinal() {
        const that = this;
        if (this._destroyed || !(this.data.view === 'report' && this.data.stage === 3)) {
            return;
        }
        const token = (this._reportSizeToken || 0) + 1;
        this._reportSizeToken = token;
        this._measure(['#reportProgress', '#reportHead', '#reportChips', '#reportActions', '#annualAppbar']).then(function (res) {
            if (that._destroyed || token !== that._reportSizeToken || !(that.data.view === 'report' && that.data.stage === 3)) {
                return;
            }
            const p = res[0];
            const h = res[1];
            const c = res[2];
            const a = res[3];
            const bar = res[4];
            const win = that._windowInfo();
            const barBottom = that._navBottom(bar);
            const measured = that._heightsOk(res, 5) && isFinite(win.wh) && win.wh > 0;
            let box = null;
            if (!measured) {
                // 任一节点缺失/零高度或窗口无效：保留可滚动布局
                box = that._fallbackPosterSize('report');
            } else {
                const gap = 14 * (win.ww / 750);
                const fixed = barBottom + 8 * 2 + win.safeBottom + p.height + h.height + c.height + a.height + gap * 4 + 4;
                box = that._fitPosterBox(win.wh - fixed, win.ww - 32);
            }
            const patch = {};
            if (box.w !== that.data.reportPosterW) {
                patch.reportPosterW = box.w;
            }
            if (box.h !== that.data.reportPosterH) {
                patch.reportPosterH = box.h;
            }
            if (!!that.data.reportScroll !== box.scroll) {
                patch.reportScroll = box.scroll;
            }
            if (Object.keys(patch).length) {
                that.setData(patch);
            }
        });
    },

    // 按槽位触发重测：生成/解码/就绪/失败/重试等任何状态切换后都调用（分享页与第 4 屏都覆盖）
    _relayoutForSlot(slot) {
        if (this._destroyed) {
            return;
        }
        if (slot === 'share') {
            if (this.data.view === 'share') {
                this._layoutShare();
            }
        } else if (slot === 'report') {
            if (this.data.view === 'report' && this.data.stage === 3) {
                this._layoutReportFinal();
            }
        }
    },

    // 所有会影响固定区块高度的变化（进入页面、字体缩放后回到前台、窗口变化）统一重测
    _relayoutFixed() {
        if (this.data.view === 'share') {
            this._layoutShare();
        } else if (this.data.view === 'report' && this.data.stage === 3) {
            this._layoutReportFinal();
        }
    },

    onResize() {
        this._relayoutFixed();
    },

    onShow() {
        this._hideNativeShare();
        this._relayoutFixed();
    },

    _measure(selectors) {
        const that = this;
        return new Promise(function (resolve) {
            try {
                const query = wx.createSelectorQuery().in(that);
                selectors.forEach(function (sel) {
                    query.select(sel).boundingClientRect();
                });
                query.exec(function (res) {
                    resolve(res || []);
                });
            } catch (e) {
                resolve([]);
            }
        });
    },

    // 年报页包含私人统计，统一隐藏原生转发入口；分享只走「保存朋友圈海报」后的公开图片
    _hideNativeShare() {
        if (typeof wx.hideShareMenu === 'function') {
            wx.hideShareMenu({
                menus: ['shareAppMessage', 'shareTimeline'],
                fail: function () {},
            });
        }
    },

    onUnload() {
        this._destroyed = true;
        privacyPopup.onPageUnload(this);
        this._previewWanted = { report: '', share: '' };
        this._clearPreviewLoadTimer('report');
        this._clearPreviewLoadTimer('share');
        this._cancelGeneration();
    },

    _cancelGeneration() {
        this._genToken = (this._genToken || 0) + 1;
        this._generating = false;
        if (this._genTimer) {
            clearTimeout(this._genTimer);
            this._genTimer = null;
        }
    },

    _setSimpleView(view) {
        if (view === 'loading') {
            this.setData({ view: 'loading', backLabel: '返回' });
        } else {
            this.setData({ view: view, backLabel: '返回' });
        }
    },

    goHome() {
        this._cancelGeneration();
        // 统一回到普通首页链路（Tab 页）：不依赖上一页来源；switchTab 会关闭年报页并恢复底栏
        const fallback = function () {
            wx.reLaunch({ url: '/pages/index/index' });
        };
        if (typeof wx.switchTab === 'function') {
            wx.switchTab({ url: '/pages/index/index', fail: fallback });
        } else {
            fallback();
        }
    },

    onBack() {
        const view = this.data.view;
        if (view === 'share') {
            this._showStage(3);
            return;
        }
        if (view === 'report') {
            if (this.data.stage > 0) {
                this._showStage(this.data.stage - 1);
            } else {
                this.goHome();
            }
            return;
        }
        this.goHome();
    },

    /* ================= 授权 ================= */

    onDecline() {
        if (this._generating) {
            return;
        }
        haptics.light && haptics.light();
        this.setData({ view: 'declined', backLabel: '返回' });
    },

    onAgree() {
        // 同步锁：重复点击/连点只放行第一次；加载期间离开页面会作废 token，结果不落盘
        if (this._generating || this.data.view !== 'consent') {
            return;
        }
        this._generating = true;
        this._consented = true;
        const token = ++this._genToken;
        const that = this;
        haptics.tap && haptics.tap();
        this._setSimpleView('loading');
        this._genTimer = setTimeout(function () {
            that._genTimer = null;
            if (that._destroyed || token !== that._genToken) {
                return;
            }
            // 直到这里（用户明确点下「同意并生成」之后）才读取记录
            store.list().then(function (res) {
                if (that._destroyed || token !== that._genToken) {
                    return;
                }
                if (!res || res.error) {
                    that._generating = false;
                    that._setSimpleView('error');
                    return;
                }
                let report = null;
                try {
                    // 年报只接收 2026 年内的时间戳投影；不读其他字段，也不改写段位状态
                    report = annual.buildReport(yearProjection(res.data));
                } catch (e) {
                    report = null;
                }
                if (!report) {
                    that._generating = false;
                    that._setSimpleView('empty');
                    return;
                }
                // 段位取已结算的只读快照（不重放记录、不写 storage、不触发晋级动画）
                that._rankKey = rank.settledTier().key;
                that._applyReport(report);
            }).catch(function () {
                if (that._destroyed || token !== that._genToken) {
                    return;
                }
                that._generating = false;
                that._setSimpleView('error');
            });
        }, 240);
    },

    onRetry() {
        if (this._generating) {
            return;
        }
        // 只复用本次页面已经获得的同意：未同意过就回到同意页，不绕过授权读取记录
        if (!this._consented) {
            this.setData({ view: 'consent', backLabel: '返回' });
            return;
        }
        // 已经点过同意后读失败的重试：重新进入加载态，不重新要求授权
        this._generating = true;
        const token = ++this._genToken;
        const that = this;
        this._setSimpleView('loading');
        this._genTimer = setTimeout(function () {
            that._genTimer = null;
            if (that._destroyed || token !== that._genToken) {
                return;
            }
            store.list().then(function (res) {
                if (that._destroyed || token !== that._genToken) {
                    return;
                }
                if (!res || res.error) {
                    that._generating = false;
                    that._setSimpleView('error');
                    return;
                }
                let report = null;
                try {
                    report = annual.buildReport(yearProjection(res.data));
                } catch (e) {
                    report = null;
                }
                if (!report) {
                    that._generating = false;
                    that._setSimpleView('empty');
                    return;
                }
                that._rankKey = rank.settledTier().key;
                that._applyReport(report);
            }).catch(function () {
                if (that._destroyed || token !== that._genToken) {
                    return;
                }
                that._generating = false;
                that._setSimpleView('error');
            });
        }, 160);
    },

    _applyReport(report) {
        this._report = report;
        this._themes = report.themes || [];
        const first = this._themes[0];
        this._themeKey = first.key;
        this._themeBg = first.color;
        // 每次新生成报告：分享卡次数开关默认关闭
        this._includeCount = false;
        const firstModel = annual.buildShareModel(report, first, false, this._rankKey);
        const firstLayout = poster.buildPosterLayout(firstModel, first.key);
        this._shareModel = firstModel;
        this._reportLayout = firstLayout;
        this._shareLayout = firstLayout;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        this._previewToken_report += 1;
        this._previewToken_share += 1;
        this._previewPending = {};
        this._previewWanted = { report: '', share: '' };
        this._previewShownKey = { report: '', share: '' };
        this._clearPreviewLoadTimer('report');
        this._clearPreviewLoadTimer('share');
        this._generating = false;
        const meta = stageMeta(0, report);
        this.setData({
            view: 'report',
            backLabel: '首页',
            stage: 0,
            overline: meta.overline,
            pageTitle: meta.pageTitle,
            pageIntro: meta.pageIntro,
            nextLabel: meta.nextLabel,
            count: report.count,
            activeDays: report.activeDays,
            months: report.months,
            timeBars: report.timesText,
            peakName: report.peakName,
            peakHours: report.peakHours,
            peakPct: report.peakPct,
            longestSpan: report.longest.span,
            longestStart: report.longestStart,
            longestEnd: report.longestEnd,
            streakDots: report.streakDots,
            peakMonthLine: (report.peakMonth + 1) + ' 月是记录最多的一个月，共点亮 ' + report.peakMonthDays + ' 天。',
            themeOptions: themeOptions(this._themes, first.key),
            reportCard: firstModel,
            shareModel: firstModel,
            reportPreview: '',
            reportPreviewError: '',
            reportPreviewReady: false,
            sharePreview: '',
            sharePreviewError: '',
            sharePreviewReady: false,
            selectedThemeKey: first.key,
            cardBg: first.color,
            includeCount: false,
            styleOptions: styleOptions(first.key),
            shareStyleLabel: poster.styleByKey(first.key).label,
            shareTitle: firstModel.title || '',
            shareLongPress: false,
            shareCompact: false,
        });
        this._shareCompact = false;
    },

    /* ================= 年报四屏 ================= */

    _showStage(stage) {
        if (!this._report) {
            return;
        }
        const meta = stageMeta(stage, this._report);
        const that = this;
        this._previewWanted.share = '';
        this._previewToken_share += 1;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        if (stage !== 3) {
            this._previewWanted.report = '';
        }
        this.setData({
            view: 'report',
            stage: stage,
            backLabel: stage === 0 ? '首页' : '返回',
            overline: meta.overline,
            pageTitle: meta.pageTitle,
            pageIntro: meta.pageIntro,
            nextLabel: meta.nextLabel,
            shareLongPress: false,
            reportScroll: false,
        }, function () {
            if (that._destroyed || that.data.view !== 'report' || that.data.stage !== stage) {
                return;
            }
            if (stage === 3 && that._reportLayout) {
                that._layoutReportFinal();
                that._renderPreview('report', that._reportLayout);
            }
        });
    },

    onNext() {
        if (this.data.view !== 'report' || !this._report) {
            return;
        }
        if (this.data.stage < 3) {
            this._showStage(this.data.stage + 1);
        } else {
            this._openShare();
        }
    },

    /* ================= 分享卡预览与导出 ================= */

    _openShare() {
        if (!this._report) {
            return;
        }
        const theme = themeByKey(this._themes, this._themeKey);
        const model = annual.buildShareModel(this._report, theme, this._includeCount, this._rankKey);
        const reportModel = annual.buildShareModel(this._report, theme, false, this._rankKey);
        const reportLayout = poster.buildPosterLayout(reportModel, theme.key);
        const shareLayout = poster.buildPosterLayout(model, theme.key);
        const that = this;
        this._shareModel = model;
        this._reportLayout = reportLayout;
        this._shareLayout = shareLayout;
        this._themeBg = theme.color;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        this._shareCompact = false;
        this._shareLayoutAgain = false;
        this._previewWanted.report = '';
        this.setData({
            view: 'share',
            backLabel: '返回',
            shareModel: model,
            reportCard: reportModel,
            selectedThemeKey: theme.key,
            cardBg: theme.color,
            includeCount: this._includeCount,
            themeOptions: themeOptions(this._themes, theme.key),
            styleOptions: styleOptions(theme.key),
            shareStyleLabel: poster.styleByKey(theme.key).label,
            shareTitle: model.title || '',
            shareLongPress: false,
            shareCompact: false,
            shareScroll: false,
            reportPreview: '',
            reportPreviewError: '',
            reportPreviewReady: false,
            sharePreview: '',
            sharePreviewError: '',
            sharePreviewReady: false,
        }, function () {
            if (that._destroyed || that.data.view !== 'share') {
                return;
            }
            that._layoutShare();
            that._renderPreview('share', that._shareLayout);
        });
    },

    onPickTheme(e) {
        if (this.data.view !== 'share' || !this._report) {
            return;
        }
        const key = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.key : '';
        const theme = themeByKey(this._themes, key);
        if (!theme) {
            return;
        }
        // 重复点已选风格：保持现有图片与加载计时，不重挂载；失败态走显式「重试生成」
        if (theme.key === this._themeKey) {
            return;
        }
        this._themeKey = theme.key;
        this._themeBg = theme.color;
        const model = annual.buildShareModel(this._report, theme, this._includeCount, this._rankKey);
        const reportModel = annual.buildShareModel(this._report, theme, false, this._rankKey);
        const reportLayout = poster.buildPosterLayout(reportModel, theme.key);
        const shareLayout = poster.buildPosterLayout(model, theme.key);
        this._shareModel = model;
        this._reportLayout = reportLayout;
        this._shareLayout = shareLayout;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        this.setData({
            shareModel: model,
            reportCard: reportModel,
            selectedThemeKey: theme.key,
            cardBg: theme.color,
            themeOptions: themeOptions(this._themes, theme.key),
            styleOptions: styleOptions(theme.key),
            shareStyleLabel: poster.styleByKey(theme.key).label,
            shareTitle: model.title || '',
            shareLongPress: false,
        });
        this._renderPreview('share', shareLayout);
    },

    onToggleCount() {
        if (this.data.view !== 'share' || !this._report) {
            return;
        }
        const theme = themeByKey(this._themes, this._themeKey);
        this._includeCount = !this._includeCount;
        const model = annual.buildShareModel(this._report, theme, this._includeCount, this._rankKey);
        const shareLayout = poster.buildPosterLayout(model, theme.key);
        this._shareModel = model;
        this._shareLayout = shareLayout;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
        this.setData({
            includeCount: this._includeCount,
            shareModel: model,
            shareLongPress: false,
        });
        this._renderPreview('share', shareLayout);
    },

    _layoutKey(layout) {
        return 'v' + (layout.version || 0) + '|' + (layout.themeKey || '') + '|' + (layout.rankKey || '') + '|' + (layout.texts || []).map(function (t) {
            return t.key + '=' + t.value;
        }).join('|');
    },

    // 所有画布导出串行执行；进入 Canvas 前跳过已无人需要（过期）的请求
    _renderCard(layout, key) {
        const that = this;
        const task = this._exportQueue.then(function () {
            if (that._destroyed) {
                const err = new Error('page destroyed');
                err.code = 'destroyed';
                throw err;
            }
            if (key && that._previewWanted.report !== key && that._previewWanted.share !== key) {
                const err = new Error('stale preview request');
                err.code = 'stale';
                throw err;
            }
            return that._exportCard(layout);
        });
        this._exportQueue = task.catch(function () {});
        return task;
    },

    _previewErrorMessage(err) {
        const code = err && err.code;
        if (code === 'asset_qr') {
            return '小程序码未加载，请重试。';
        }
        if (code === 'asset_card') {
            return '海报素材加载失败，请重试。';
        }
        if (code === 'canvas_timeout' || code === 'export_timeout') {
            return '海报生成超时，请重试。';
        }
        return '海报预览生成失败，请重试。';
    },

    _clearPreviewLoadTimer(slot) {
        const t = this._previewLoadTimers && this._previewLoadTimers[slot];
        if (t) {
            clearTimeout(t);
        }
        if (this._previewLoadTimers) {
            this._previewLoadTimers[slot] = null;
        }
    },

    _armPreviewLoadTimer(slot, src) {
        const that = this;
        this._clearPreviewLoadTimer(slot);
        this._previewLoadTimers[slot] = setTimeout(function () {
            that._previewLoadTimers[slot] = null;
            if (that._destroyed || src !== that.data[slot + 'Preview'] || that.data[slot + 'PreviewReady']) {
                return;
            }
            that._failPreview(slot, src, '海报预览加载超时，请点击重试。');
        }, 4000);
    },

    _applyPreview(slot, key, token, path, layout) {
        if (this._destroyed || token !== this['_previewToken_' + slot]) {
            return;
        }
        if (slot === 'share') {
            if (layout !== this._shareLayout) {
                return;
            }
            this._sharePreviewKey = key;
            this._sharePreviewPath = path;
        } else if (layout !== this._reportLayout) {
            return;
        }
        const patch = {};
        patch[slot + 'Preview'] = path;
        patch[slot + 'PreviewError'] = '';
        patch[slot + 'PreviewReady'] = false; // 等 <image bindload> 确认解码成功后才允许长按分享
        if (slot === 'share') {
            patch.shareLongPress = false;
        }
        const that = this;
        this.setData(patch, function () {
            that._relayoutForSlot(slot);
        });
        this._armPreviewLoadTimer(slot, path);
    },

    // 预览与保存复用同一张 Canvas PNG：不再用 WXML 文字另排一份，彻底消除字形/字宽差异
    _renderPreview(slot, layout) {
        if (!layout || !layout.width) {
            return;
        }
        const key = this._layoutKey(layout);
        // 同一布局已经在显示或加载中（如重复点当前称号）：保持现有图片与计时，不重挂载，避免同 src 不触发 bindload
        if (this._previewShownKey[slot] === key && this.data[slot + 'Preview'] && !this.data[slot + 'PreviewError']) {
            this._previewWanted[slot] = key;
            if (slot === 'share') {
                this._sharePreviewKey = key;
                this._sharePreviewPath = this.data.sharePreview;
            }
            return;
        }
        this._previewWanted[slot] = key;
        this._previewShownKey[slot] = key;
        this._clearPreviewLoadTimer(slot);
        const token = (this['_previewToken_' + slot] || 0) + 1;
        this['_previewToken_' + slot] = token;
        const that = this;
        const patch = {};
        patch[slot + 'Preview'] = '';
        patch[slot + 'PreviewError'] = '';
        patch[slot + 'PreviewReady'] = false;
        if (slot === 'share') {
            this._sharePreviewKey = '';
            this._sharePreviewPath = '';
            patch.shareLongPress = false;
        }
        this.setData(patch, function () {
            // 生成/失败/重试切换都会改变提示块内容高度：重新实测并约束海报尺寸
            that._relayoutForSlot(slot);
        });
        const cached = this._previewCache[key];
        if (cached) {
            this._applyPreview(slot, key, token, cached, layout);
            return;
        }
        // 同一布局的在途请求合并：只排一次导出，所有等待方共享结果
        let task = this._previewPending[key];
        if (!task) {
            task = this._renderCard(layout, key);
            this._previewPending[key] = task;
            const clearPending = function () {
                if (that._previewPending[key] === task) {
                    delete that._previewPending[key];
                }
            };
            task.then(clearPending, clearPending);
        }
        task.then(function (path) {
            if (!that._previewCache[key]) {
                that._previewCache[key] = path;
            }
            that._applyPreview(slot, key, token, path, layout);
        }).catch(function (err) {
            if (that._destroyed || token !== that['_previewToken_' + slot]) {
                return;
            }
            const failPatch = {};
            failPatch[slot + 'PreviewError'] = that._previewErrorMessage(err);
            failPatch[slot + 'PreviewReady'] = false;
            if (that._previewShownKey[slot] === key) {
                that._previewShownKey[slot] = '';
            }
            if (slot === 'share') {
                failPatch.shareLongPress = false;
            }
            that.setData(failPatch, function () {
                that._relayoutForSlot(slot);
            });
        });
    },

    // 图片组件解码失败或超时：失效缓存、清路径、进入可重试失败态
    _failPreview(slot, src, message) {
        if (!src || src !== this.data[slot + 'Preview']) {
            return;
        }
        const layout = slot === 'share' ? this._shareLayout : this._reportLayout;
        if (layout) {
            const key = this._layoutKey(layout);
            if (this._previewCache[key] === src) {
                delete this._previewCache[key];
            }
        }
        if (slot === 'share') {
            this._sharePreviewKey = '';
            this._sharePreviewPath = '';
        }
        this['_previewToken_' + slot] += 1; // 作废该槽位可能仍在途的迟到回包
        this._previewShownKey[slot] = '';
        this._clearPreviewLoadTimer(slot);
        const patch = {};
        patch[slot + 'Preview'] = '';
        patch[slot + 'PreviewReady'] = false;
        patch[slot + 'PreviewError'] = message;
        if (slot === 'share') {
            patch.shareLongPress = false;
        }
        const that = this;
        this.setData(patch, function () {
            // 失败态提示区出现重试按钮，重新实测并约束海报显示尺寸，保证不溢出
            that._relayoutForSlot(slot);
        });
    },

    // <image> 成功解码后才开放长按分享；失败/迟到事件按 slot + src + 布局身份校验
    onPreviewImageLoad(e) {
        const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {};
        const slot = ds.slot;
        if (slot !== 'report' && slot !== 'share') {
            return;
        }
        if (!ds.src || ds.src !== this.data[slot + 'Preview']) {
            return;
        }
        this._clearPreviewLoadTimer(slot);
        const patch = {};
        patch[slot + 'PreviewReady'] = true;
        patch[slot + 'PreviewError'] = '';
        if (slot === 'share') {
            // 长按门控：槽位为 share + 当前路径与请求身份一致 + 已解码成功，三者同时满足才开放微信图片菜单
            const key = this._shareLayout ? this._layoutKey(this._shareLayout) : '';
            patch.shareLongPress = !!(key && this._sharePreviewPath === ds.src && this._sharePreviewKey === key && this._previewWanted.share === key);
        }
        const that = this;
        this.setData(patch, function () {
            // 就绪后再核对一次固定区块高度（字体/图片晚到导致换行时重算）
            that._relayoutForSlot(slot);
        });
    },

    onPreviewImageError(e) {
        const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {};
        const slot = ds.slot;
        if (slot !== 'report' && slot !== 'share') {
            return;
        }
        if (!ds.src || ds.src !== this.data[slot + 'Preview']) {
            return; // 旧图或旧槽位的迟到错误事件，忽略
        }
        this._failPreview(slot, ds.src, '海报预览加载失败，请点击重试。');
    },

    onRetryPreview(e) {
        const ds = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset : {};
        const slot = ds.slot;
        if (slot === 'share') {
            if (this.data.view !== 'share' || !this.data.sharePreviewError || !this._shareLayout) {
                return; // 仅失败态允许点占位重试
            }
            const key = this._layoutKey(this._shareLayout);
            if (this._previewCache[key]) {
                delete this._previewCache[key];
            }
            this._renderPreview('share', this._shareLayout);
            return;
        }
        if (slot === 'report') {
            if (!(this.data.view === 'report' && this.data.stage === 3) || !this.data.reportPreviewError || !this._reportLayout) {
                return;
            }
            const key = this._layoutKey(this._reportLayout);
            if (this._previewCache[key]) {
                delete this._previewCache[key];
            }
            this._renderPreview('report', this._reportLayout);
        }
    },

    _queryCanvas() {
        const that = this;
        return new Promise(function (resolve, reject) {
            let done = false;
            let timer = null;
            function fail(err) {
                if (done) {
                    return;
                }
                done = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                reject(err);
            }
            timer = setTimeout(function () {
                const err = new Error('canvas query timeout');
                err.code = 'canvas_timeout';
                fail(err);
            }, 5000);
            const query = wx.createSelectorQuery().in(that);
            query.select('#annualCardCanvas').fields({ node: true, size: true }).exec(function (res) {
                const node = res && res[0] && res[0].node;
                if (!node) {
                    const err = new Error('canvas not ready');
                    err.code = 'canvas_not_ready';
                    fail(err);
                    return;
                }
                if (done) {
                    return;
                }
                done = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                resolve(node);
            });
        });
    },

    _loadCanvasImage(canvas, src, assetKey) {
        return new Promise(function (resolve, reject) {
            const code = assetKey === 'qr' ? 'asset_qr' : 'asset_card';
            let done = false;
            let timer = null;
            function finishError() {
                if (done) {
                    return;
                }
                done = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                const err = new Error(assetKey === 'qr' ? 'qr image failed' : 'asset image failed');
                err.code = code;
                reject(err);
            }
            function ok(image) {
                if (done) {
                    return;
                }
                done = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
                resolve(image);
            }
            // 超时兜底：图片既不成功也不失败时也留在预览并提示重试
            timer = setTimeout(finishError, 8000);
            const img = canvas.createImage();
            img.onload = function () { ok(img); };
            img.onerror = function () {
                if (done) {
                    return;
                }
                // 某些基础库对包内绝对路径的 createImage 支持不一致：先经 getImageInfo 取本地路径再试一次
                wx.getImageInfo({
                    src: src,
                    success: function (info) {
                        if (done) {
                            return;
                        }
                        const retry = canvas.createImage();
                        retry.onload = function () { ok(retry); };
                        retry.onerror = finishError;
                        retry.src = info.path;
                    },
                    fail: finishError,
                });
            };
            img.src = src;
        });
    },

    // 透明局部缓冲：在离屏 canvas 里对吉祥物取样换色，避免信笺纸色/盖章格被误筛；
    // 基础库无离屏能力时返回 null，绘制层自动走原色便便 + 同系铭牌降级路径
    _createPosterBuffer(w, h) {
        if (typeof wx.createOffscreenCanvas !== 'function') {
            return null;
        }
        try {
            const off = wx.createOffscreenCanvas({ type: '2d', width: w, height: h });
            if (!off || typeof off.getContext !== 'function') {
                return null;
            }
            return off;
        } catch (e) {
            return null;
        }
    },

    _drawCard(canvas, layout, images) {
        const ctx = canvas.getContext('2d');
        const W = layout.width;
        const H = layout.height;
        canvas.width = W;
        canvas.height = H;
        if (ctx.setTransform) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
        }
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, W, H);
        const that = this;
        posterDraw.drawPoster(ctx, layout, images, {
            createBuffer: function (w, h) {
                return that._createPosterBuffer(w, h);
            },
        });
        return ctx;
    },

    _exportCard(layout) {
        const that = this;
        return this._queryCanvas().then(function (canvas) {
            return Promise.all(layout.images.map(function (im) {
                return that._loadCanvasImage(canvas, im.src, im.key);
            })).then(function (loaded) {
                const images = {};
                loaded.forEach(function (img, i) {
                    images[layout.images[i].key] = img;
                });
                that._drawCard(canvas, layout, images);
                return new Promise(function (resolve, reject) {
                    let done = false;
                    let timer = null;
                    function finish(err, path) {
                        if (done) {
                            return;
                        }
                        done = true;
                        if (timer) {
                            clearTimeout(timer);
                            timer = null;
                        }
                        if (err) {
                            reject(err);
                        } else {
                            resolve(path);
                        }
                    }
                    timer = setTimeout(function () {
                        const err = new Error('export timeout');
                        err.code = 'export_timeout';
                        finish(err);
                    }, 10000);
                    wx.canvasToTempFilePath({
                        canvas: canvas,
                        x: 0,
                        y: 0,
                        width: layout.width,
                        height: layout.height,
                        destWidth: layout.width,
                        destHeight: layout.height,
                        fileType: 'png',
                        quality: 1,
                        success: function (res) { finish(null, res.tempFilePath); },
                        fail: function (err) {
                            const e = err || new Error('export failed');
                            if (!e.code) {
                                e.code = 'export_failed';
                            }
                            finish(e);
                        },
                    }, that);
                });
            });
        });
    },

    // 微信隐私授权：触发页就地弹窗（相册写入已移除，保留通用弹窗能力）
    showPrivacyPopup() {
        privacyPopup.methods.showPrivacyPopup.call(this);
    },
    onPrivacyAgree() {
        privacyPopup.methods.onPrivacyAgree.call(this);
    },
    onPrivacyDecline() {
        privacyPopup.methods.onPrivacyDecline.call(this);
    },
    goPrivacyPage() {
        privacyPopup.methods.goPrivacyPage.call(this);
    },

});
