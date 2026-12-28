const { createRecordStore } = require('../../utils/record-store.js');
const annual = require('../../utils/annual-report.js');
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
            pageIntro: '一格接一格，这是你全年最长的一串。',
            nextLabel: '揭晓羊年称号',
        };
    }
    return {
        overline: '年度报告 · 4 / 4',
        pageTitle: '你的羊年称号揭晓',
        pageIntro: '挑一只最像你的羊，把这份新年祝福带走。',
        nextLabel: '选一张拜年贺卡',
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


function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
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
        selectedThemeKey: '',
        cardBg: '#963b31',
        includeCount: false,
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
        this._themeBg = '#963b31';
        this._saving = false;
        this._lastExportPath = '';
        this.setData({ navTop: getNavTop(0), view: 'consent', backLabel: '返回' });
    },

    onUnload() {
        this._destroyed = true;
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
                    report = annual.buildReport(res.data);
                } catch (e) {
                    report = null;
                }
                if (!report) {
                    that._generating = false;
                    that._setSimpleView('empty');
                    return;
                }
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
                    report = annual.buildReport(res.data);
                } catch (e) {
                    report = null;
                }
                if (!report) {
                    that._generating = false;
                    that._setSimpleView('empty');
                    return;
                }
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
        this._shareModel = annual.buildShareModel(report, first, false);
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
            reportCard: annual.buildShareModel(report, first, false),
            shareModel: this._shareModel,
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
        const model = annual.buildShareModel(this._report, theme, this._includeCount);
        this._shareModel = model;
        this._themeBg = theme.color;
        this.setData({
            view: 'share',
            backLabel: '返回',
            shareModel: model,
            selectedThemeKey: theme.key,
            cardBg: theme.color,
            includeCount: this._includeCount,
            themeOptions: themeOptions(this._themes, theme.key),
            saveFeedback: '',
            saveFeedbackError: false,
            saving: false,
        });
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
        const model = annual.buildShareModel(this._report, theme, this._includeCount);
        this._shareModel = model;
        this.setData({
            shareModel: model,
            selectedThemeKey: theme.key,
            cardBg: theme.color,
            themeOptions: themeOptions(this._themes, theme.key),
            saveFeedback: '',
            saveFeedbackError: false,
        });
    },

    onToggleCount() {
        if (this.data.view !== 'share' || !this._report || this._saving) {
            return;
        }
        const theme = themeByKey(this._themes, this._themeKey);
        this._includeCount = !this._includeCount;
        const model = annual.buildShareModel(this._report, theme, this._includeCount);
        this._shareModel = model;
        this.setData({
            includeCount: this._includeCount,
            shareModel: model,
            saveFeedback: '',
            saveFeedbackError: false,
        });
    },

    _queryCanvas() {
        const that = this;
        return new Promise(function (resolve, reject) {
            const query = wx.createSelectorQuery().in(that);
            query.select('#annualCardCanvas').fields({ node: true, size: true }).exec(function (res) {
                const node = res && res[0] && res[0].node;
                if (!node) {
                    reject(new Error('canvas not ready'));
                    return;
                }
                resolve(node);
            });
        });
    },

    _loadCanvasImage(canvas, src) {
        return new Promise(function (resolve, reject) {
            const img = canvas.createImage();
            let done = false;
            function ok(image) {
                if (done) {
                    return;
                }
                done = true;
                resolve(image);
            }
            function fail() {
                if (done) {
                    return;
                }
                done = true;
                reject(new Error('mascot image failed'));
            }
            img.onload = function () { ok(img); };
            img.onerror = function () {
                // 某些基础库对包内绝对路径的 createImage 支持不一致：先经 getImageInfo 取本地路径再试一次
                wx.getImageInfo({
                    src: src,
                    success: function (info) {
                        const retry = canvas.createImage();
                        retry.onload = function () { ok(retry); };
                        retry.onerror = fail;
                        retry.src = info.path;
                    },
                    fail: fail,
                });
            };
            img.src = src;
        });
    },

    _drawCard(canvas, model, bg, img, qrImg) {
        const ctx = canvas.getContext('2d');
        const W = 960;
        const H = 672;
        canvas.width = W;
        canvas.height = H;
        ctx.clearRect(0, 0, W, H);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, W, H);

        // 右侧同心圆环
        ctx.strokeStyle = 'rgba(242, 180, 129, 0.22)';
        ctx.lineWidth = 17;
        [145, 172, 199, 226].forEach(function (radius) {
            ctx.beginPath();
            ctx.arc(858, 337, radius, 0, Math.PI * 2);
            ctx.stroke();
        });
        // 上下两条分隔线
        ctx.strokeStyle = 'rgba(255, 229, 201, 0.38)';
        ctx.lineWidth = 2;
        [111, 566].forEach(function (y) {
            ctx.beginPath();
            ctx.moveTo(54, y);
            ctx.lineTo(906, y);
            ctx.stroke();
        });
        if (img) {
            ctx.drawImage(img, 688, 196, 208, 208 * 505 / 512);
        }
        // 小程序码白底圆角块（放在卡片右下、底部分隔线上方，和预览使用同一布局）
        ctx.fillStyle = '#ffffff';
        roundRectPath(ctx, 786, 414, 120, 120, 18);
        ctx.fill();
        if (qrImg) {
            ctx.drawImage(qrImg, 792, 420, 108, 108);
        }

        ctx.fillStyle = '#fff0d9';
        ctx.textBaseline = 'alphabetic';
        const sans = '"PingFang SC", "Microsoft YaHei", sans-serif';
        const serif = '"Songti SC", STSong, SimSun, serif';
        function text(value, x, y, size, weight, useSerif, align) {
            ctx.textAlign = align || 'left';
            ctx.font = (weight || 500) + ' ' + size + 'px ' + (useSerif ? serif : sans);
            ctx.fillText(value, x, y);
        }
        text(model.brand, 54, 81, 29, 500, false, 'left');
        text(model.cardYear, 906, 81, 29, 600, false, 'right');
        text(model.title, 54, 317, 87, 700, true, 'left');
        text(model.line, 56, 387, 29, 500, false, 'left');
        if (model.countText) {
            text(model.countText, 56, 450, 31, 700, false, 'left');
        }
        text(model.greeting, 54, 623, 33, 700, false, 'left');
        text(model.question, 906, 623, 30, 500, false, 'right');
        // 小程序码引导文案
        text('扫码一起', 770, 460, 27, 700, false, 'right');
        text('顺顺每一天', 770, 496, 23, 500, false, 'right');
        return ctx;
    },

    _exportCard(model, bg) {
        const that = this;
        return this._queryCanvas().then(function (canvas) {
            return Promise.all([
                that._loadCanvasImage(canvas, '/assets/goat-new-year/poop-horns-home.png'),
                that._loadCanvasImage(canvas, '/assets/annual/miniprogram-code.png').catch(function () { return null; }),
            ]).then(function (imgs) {
                that._drawCard(canvas, model, bg, imgs[0], imgs[1]);
                return new Promise(function (resolve, reject) {
                    wx.canvasToTempFilePath({
                        canvas: canvas,
                        x: 0,
                        y: 0,
                        width: 960,
                        height: 672,
                        destWidth: 960,
                        destHeight: 672,
                        fileType: 'png',
                        quality: 1,
                        success: function (res) { resolve(res.tempFilePath); },
                        fail: function (err) { reject(err || new Error('export failed')); },
                    }, that);
                });
            });
        });
    },

    _saveToAlbum(filePath) {
        return new Promise(function (resolve, reject) {
            if (!wx.saveImageToPhotosAlbum) {
                reject(new Error('album unsupported'));
                return;
            }
            wx.saveImageToPhotosAlbum({
                filePath: filePath,
                success: function () { resolve(); },
                fail: function (err) { reject(err || new Error('save failed')); },
            });
        });
    },

    onSaveCard() {
        if (this._saving || this.data.view !== 'share' || !this._shareModel) {
            return;
        }
        this._saving = true;
        const that = this;
        const model = this._shareModel;
        const bg = this._themeBg;
        haptics.tap && haptics.tap();
        this.setData({ saving: true, saveFeedback: '正在生成贺卡…', saveFeedbackError: false });
        this._exportCard(model, bg).then(function (filePath) {
            that._lastExportPath = filePath;
            return that._saveToAlbum(filePath);
        }).then(function () {
            if (that._destroyed) {
                return;
            }
            that._saving = false;
            that.setData({
                saving: false,
                saveFeedback: '贺卡已保存到相册，可以发给朋友拜年。',
                saveFeedbackError: false,
            });
        }).catch(function (err) {
            if (that._destroyed) {
                return;
            }
            that._saving = false;
            const raw = String(err && (err.errMsg || err.message) || '');
            // errno 112：小程序隐私协议未声明相册（仅写入）权限，属于平台配置问题而非用户拒绝
            const scopeNotDeclared = !!(err && (Number(err.errno) === 112 || /privacy agreement/i.test(raw)));
            const denied = !scopeNotDeclared && /auth|authorize|permission|deny|refuse|privacy/i.test(raw);
            that.setData({
                saving: false,
                saveFeedback: denied
                    ? '没有相册权限，请在设置中允许后重试。'
                    : (scopeNotDeclared ? '相册保存暂不可用，请稍后再试。' : '贺卡保存失败，请再试一次。'),
                saveFeedbackError: true,
            });
            if (denied) {
                wx.showModal({
                    title: '需要相册权限',
                    content: '保存拜年贺卡需要「添加到相册」权限，开启后回来点保存即可重试。',
                    confirmText: '去设置',
                    cancelText: '稍后',
                    success: function (res) {
                        if (res.confirm) {
                            wx.openSetting({});
                        }
                    },
                });
            }
        });
    },

    onShareAppMessage() {
        if (this.data.view === 'share' && this._shareModel) {
            const m = this._shareModel;
            return {
                title: m.title + '｜' + m.greeting + (m.countText ? '｜' + m.countText : ''),
                path: '/pages/index/index',
            };
        }
        return { title: '拉了么 · 羊年顺顺', path: '/pages/index/index' };
    },

    onShareTimeline() {
        if (this.data.view === 'share' && this._shareModel) {
            const m = this._shareModel;
            return { title: m.title + '｜' + m.greeting + (m.countText ? '｜' + m.countText : '') };
        }
        return { title: '拉了么 · 羊年顺顺' };
    },
});
