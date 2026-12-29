const { createRecordStore } = require('../../utils/record-store.js');
const annual = require('../../utils/annual-report.js');
const poster = require('../../utils/annual-poster.js');
const posterDraw = require('../../utils/annual-poster-draw.js');
const rank = require('../../utils/rank.js');
const privacyPopup = require('../../utils/privacy-popup.js');
const { getNavTop } = require('../../utils/nav.js');
const haptics = require('../../utils/haptics.js');

const store = createRecordStore();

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
        pageIntro: '挑一只最像你的羊，把这份新年祝福带走。',
        nextLabel: '生成朋友圈海报',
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
        saving: false,
        saveFeedback: '',
        saveFeedbackError: false,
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
        this._albumTimer = null;
        this._themeBg = '#963b31';
        this._saving = false;
        this._saveToken = 0;
        this._lastExportPath = '';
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
        this._hideNativeShare();
        this.setData({ navTop: getNavTop(0), view: 'consent', backLabel: '返回' });
    },

    onShow() {
        this._hideNativeShare();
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
        this._saveToken = (this._saveToken || 0) + 1;
        this._saving = false;
        this._releaseAlbumTimer();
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
        if (this._saving) {
            return;
        }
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
        if (this._saving) {
            return;
        }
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
        this._saving = false;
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
            saving: false,
            saveFeedback: '',
            saveFeedbackError: false,
        });
    },

    /* ================= 年报四屏 ================= */

    _showStage(stage) {
        if (!this._report) {
            return;
        }
        const meta = stageMeta(stage, this._report);
        this.setData({
            view: 'report',
            stage: stage,
            backLabel: stage === 0 ? '首页' : '返回',
            overline: meta.overline,
            pageTitle: meta.pageTitle,
            pageIntro: meta.pageIntro,
            nextLabel: meta.nextLabel,
        });
        this._previewWanted.share = '';
        if (stage === 3 && this._reportLayout) {
            this._renderPreview('report', this._reportLayout);
        } else {
            this._previewWanted.report = '';
        }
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
        this._shareModel = model;
        this._reportLayout = reportLayout;
        this._shareLayout = shareLayout;
        this._themeBg = theme.color;
        this._sharePreviewKey = '';
        this._sharePreviewPath = '';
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
            saveFeedback: '',
            saveFeedbackError: false,
            saving: false,
            reportPreview: '',
            reportPreviewError: '',
            reportPreviewReady: false,
            sharePreview: '',
            sharePreviewError: '',
            sharePreviewReady: false,
        });
        this._renderPreview('share', shareLayout);
    },

    onPickTheme(e) {
        if (this.data.view !== 'share' || !this._report || this._saving) {
            return;
        }
        const key = e && e.currentTarget && e.currentTarget.dataset ? e.currentTarget.dataset.key : '';
        const theme = themeByKey(this._themes, key);
        if (!theme) {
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
            saveFeedback: '',
            saveFeedbackError: false,
        });
        this._renderPreview('share', shareLayout);
    },

    onToggleCount() {
        if (this.data.view !== 'share' || !this._report || this._saving) {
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
            saveFeedback: '',
            saveFeedbackError: false,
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
        patch[slot + 'PreviewReady'] = false; // 等 <image bindload> 确认解码成功后才允许保存
        this.setData(patch);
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
        }
        this.setData(patch);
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
            that.setData(failPatch);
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
        this.setData(patch);
    },

    // <image> 成功解码后才把对应槽位标记为可保存；失败/迟到事件按 slot + src 校验身份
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
        this.setData(patch);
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
        posterDraw.drawPoster(ctx, layout, images);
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

    // 相册计时：从真正调用写入开始计时；等待微信隐私授权弹窗期间暂停，授权后继续剩余时长
    _releaseAlbumTimer() {
        const st = this._albumTimer;
        if (st && st.timer) {
            clearTimeout(st.timer);
            st.timer = null;
        }
        this._albumTimer = null;
    },

    _pauseAlbumTimer() {
        const st = this._albumTimer;
        if (!st || !st.timer) {
            return;
        }
        clearTimeout(st.timer);
        st.timer = null;
        st.remaining = Math.max(0, st.remaining - (Date.now() - st.startedAt));
        st.paused = true;
    },

    _resumeAlbumTimer() {
        const st = this._albumTimer;
        if (!st || st.timer) {
            return;
        }
        st.paused = false;
        st.startedAt = Date.now();
        st.timer = setTimeout(function () {
            st.timer = null;
            if (typeof st.onExpire === 'function') {
                st.onExpire();
            }
        }, Math.max(1, st.remaining));
    },

    _saveToAlbum(filePath) {
        const that = this;
        return new Promise(function (resolve, reject) {
            if (!wx.saveImageToPhotosAlbum) {
                reject(new Error('album unsupported'));
                return;
            }
            let done = false;
            function finish(err) {
                if (done) {
                    return;
                }
                done = true;
                that._releaseAlbumTimer();
                if (err) {
                    reject(err);
                } else {
                    resolve();
                }
            }
            that._albumTimer = {
                remaining: 10000,
                startedAt: Date.now(),
                timer: null,
                paused: false,
                onExpire: function () {
                    const err = new Error('album write timeout');
                    err.code = 'album_timeout';
                    finish(err);
                },
            };
            that._resumeAlbumTimer();
            wx.saveImageToPhotosAlbum({
                filePath: filePath,
                success: function () { finish(null); },
                fail: function (err) { finish(err || new Error('save failed')); },
            });
        });
    },

    // 微信隐私授权：触发页就地弹窗；等待授权期间相册计时暂停
    showPrivacyPopup() {
        privacyPopup.methods.showPrivacyPopup.call(this);
        this._pauseAlbumTimer();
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
    afterPrivacyAgree() {
        this._resumeAlbumTimer();
    },
    afterPrivacyDecline() {
        this._resumeAlbumTimer();
    },

    // 分享页主按钮随状态切换：失败态即「重新生成预览」（与占位图共用同一重试入口），就绪才保存
    onMainAction() {
        if (this._saving) {
            return;
        }
        if (this.data.sharePreviewError) {
            this.onRetryPreview({ currentTarget: { dataset: { slot: 'share' } } });
            return;
        }
        this.onSaveCard();
    },

    onSaveCard() {
        if (this._saving || this.data.view !== 'share' || !this._shareModel) {
            return;
        }
        const layout = this._shareLayout;
        const filePath = this._sharePreviewPath;
        if (!layout || !filePath || this._sharePreviewKey !== this._layoutKey(layout) || this.data.sharePreviewReady !== true) {
            return; // 预览尚未生成或图片尚未解码成功（按钮显示「正在生成预览… / 正在加载预览…」）
        }
        this._saving = true;
        const token = ++this._saveToken;
        const that = this;
        haptics.tap && haptics.tap();
        this._lastExportPath = filePath;
        this.setData({ saving: true, saveFeedback: '正在保存海报…', saveFeedbackError: false });
        // 保存复用当前预览对应的 Canvas PNG；写入期间禁止切称号、次数开关、返回与回首页
        this._saveToAlbum(filePath).then(function () {
            if (that._destroyed || token !== that._saveToken) {
                return;
            }
            that._saving = false;
            that.setData({
                saving: false,
                saveFeedback: '已保存到相册，可以发朋友圈或发给朋友啦。',
                saveFeedbackError: false,
            });
        }).catch(function (err) {
            if (that._destroyed || token !== that._saveToken) {
                return;
            }
            that._saving = false;
            const code = err && err.code;
            const raw = String(err && (err.errMsg || err.message) || '');
            // errno 112：小程序隐私协议未声明相册（仅写入）权限，属于平台配置问题而非用户拒绝
            const scopeNotDeclared = !!(err && (Number(err.errno) === 112 || /privacy agreement/i.test(raw)));
            const denied = !scopeNotDeclared && /auth|authorize|permission|deny|refuse|privacy/i.test(raw);
            const missing = !scopeNotDeclared && !denied && /not exist|no such file|file not found|ENOENT|fail file/i.test(raw);
            if (missing) {
                // 临时文件已失效：这就是「文件失效时回到重试预览」的路径
                that._saving = false;
                that.setData({ saving: false, saveFeedback: '海报预览已失效，请重新生成。', saveFeedbackError: true });
                that._failPreview('share', filePath, '海报预览已失效，请点击重试。');
                return;
            }
            let message = '海报保存失败，请再试一次。';
            if (code === 'album_timeout') {
                message = '相册写入结果未知，请先到相册确认后再试。';
            } else if (denied) {
                message = '没有相册权限，请在设置中允许后重试。';
            } else if (scopeNotDeclared) {
                message = '相册保存暂不可用，请稍后再试。';
            }
            that.setData({
                saving: false,
                saveFeedback: message,
                saveFeedbackError: true,
            });
            if (denied) {
                wx.showModal({
                    title: '需要相册权限',
                    content: '保存海报需要「添加到相册」权限，开启后回来点保存即可重试。',
                    confirmText: '去设置',
                    cancelText: '稍后',
                    success: function (res) {
                        // 页面已卸载或新一轮保存已开始：丢弃迟到的弹窗回调
                        if (that._destroyed || token !== that._saveToken) {
                            return;
                        }
                        if (res.confirm) {
                            wx.openSetting({});
                        }
                    },
                });
            }
        });
    },
});
