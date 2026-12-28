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
            pageIntro: '一格接一格，这是上线以来最长的一串。',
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

const FONT_SANS = '"PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_SERIF = '"Songti SC", STSong, SimSun, serif';

// 与导出画布共用的断行规则：先按中文逗号/感叹号切短句，避免预览与画布断行不一致
function splitShareLines(text) {
    const s = String(text || '');
    const parts = [];
    let cur = '';
    for (let i = 0; i < s.length; i += 1) {
        cur += s[i];
        if (s[i] === '，' || s[i] === '！') {
            parts.push(cur);
            cur = '';
        }
    }
    if (cur) {
        parts.push(cur);
    }
    return parts.length ? parts : [''];
}

function canvasFont(size, weight, serif) {
    return (weight || 500) + ' ' + size + 'px ' + (serif ? FONT_SERIF : FONT_SANS);
}

function measureLine(ctx, str, size, weight, serif) {
    ctx.font = canvasFont(size, weight, serif);
    return ctx.measureText(str).width;
}

function fitFontSize(ctx, str, maxWidth, size, weight, serif) {
    let s = size;
    while (s > 12 && measureLine(ctx, str, s, weight, serif) > maxWidth) {
        s -= 1;
    }
    return s;
}

function wrapByWidth(ctx, text, maxWidth, size, weight, serif) {
    const lines = [];
    let cur = '';
    for (let i = 0; i < text.length; i += 1) {
        const next = cur + text[i];
        if (cur && measureLine(ctx, next, size, weight, serif) > maxWidth) {
            lines.push(cur);
            cur = text[i];
        } else {
            cur = next;
        }
    }
    if (cur) {
        lines.push(cur);
    }
    return lines;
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
        shareCopy: annual.SHARE_COPY,
        reportLineLines: [],
        reportGreetLines: [],
        shareLineLines: [],
        shareGreetLines: [],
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
        const firstModel = annual.buildShareModel(report, first, false);
        this._shareModel = firstModel;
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
            reportLineLines: splitShareLines(firstModel.line),
            reportGreetLines: splitShareLines(firstModel.greeting),
            shareLineLines: splitShareLines(firstModel.line),
            shareGreetLines: splitShareLines(firstModel.greeting),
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
            shareLineLines: splitShareLines(model.line),
            shareGreetLines: splitShareLines(model.greeting),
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
            shareLineLines: splitShareLines(model.line),
            shareGreetLines: splitShareLines(model.greeting),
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

    _drawCard(canvas, model, themeBg, img, qrImg) {
        const ctx = canvas.getContext('2d');
        const W = 960;
        const H = 960;
        canvas.width = W;
        canvas.height = H;
        ctx.clearRect(0, 0, W, H);

        const copy = annual.SHARE_COPY;
        const C = {
            paper: '#f7ecdc',
            ink: '#35251d',
            cream: '#fff8ee',
            gold: '#f3c482',
            apricot: '#f4d3ad',
            rust: '#9d3e31',
            white: '#fffdf9',
            soft: '#ffe2c4',
            muted: '#8a6b58',
            deepRust: '#6f2a1f',
        };
        const pad = 21;
        const gap = 12;
        const tile = 298;
        const radius = 26;
        const accent = themeBg || C.rust;

        // 背景 = 九宫格的纸底留白
        ctx.fillStyle = C.paper;
        ctx.fillRect(0, 0, W, H);

        function drawTile(col, row, bg) {
            const x = pad + col * (tile + gap);
            const y = pad + row * (tile + gap);
            ctx.fillStyle = bg;
            roundRectPath(ctx, x, y, tile, tile, radius);
            ctx.fill();
            return { x: x, y: y, cx: x + tile / 2 };
        }
        function text(value, x, y, size, weight, color, align, serif) {
            ctx.textAlign = align || 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.fillStyle = color;
            ctx.font = canvasFont(size, weight, serif);
            ctx.fillText(value, x, y);
        }
        function circle(cx, cy, r, color) {
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
        }
        function bar(x, y, w, h, color) {
            ctx.fillStyle = color;
            roundRectPath(ctx, x, y, w, h, h / 2);
            ctx.fill();
        }

        // 1. 品牌
        let t = drawTile(0, 0, C.ink);
        text(copy.brandKicker, t.x + 26, t.y + 53, 21, 700, C.gold, 'left');
        text(copy.brandName, t.x + 23, t.y + 149, 64, 700, C.cream, 'left', true);
        text(copy.brandSub1, t.x + 26, t.y + 207, 23, 500, '#ffe9cf', 'left');
        text(copy.brandSub2, t.x + 26, t.y + 237, 23, 500, '#ffe9cf', 'left');
        bar(t.x + 26, t.y + 257, 42, 6, C.gold);

        // 2. 年份 + 可选次数（默认隐藏，仅在用户主动开启时出现）
        t = drawTile(1, 0, C.cream);
        text('2026', t.cx, t.y + 105, 84, 700, '#8f3a2c', 'center', true);
        text(copy.yearLabel, t.cx, t.y + 149, 25, 700, C.ink, 'center');
        if (model.countText) {
            let fs = 22;
            let tw = measureLine(ctx, model.countText, fs, 700, false);
            while (fs > 15 && tw > 222) {
                fs -= 1;
                tw = measureLine(ctx, model.countText, fs, 700, false);
            }
            const pillW = Math.max(120, tw + 30);
            ctx.fillStyle = C.rust;
            roundRectPath(ctx, t.cx - pillW / 2, t.y + 177, pillW, 44, 22);
            ctx.fill();
            text(model.countText, t.cx, t.y + 207, fs, 700, '#fff7ec', 'center');
        } else {
            circle(t.cx - 22, t.y + 199, 5, C.rust);
            circle(t.cx, t.y + 199, 5, C.gold);
            circle(t.cx + 22, t.y + 199, 5, '#e0a66c');
        }
        text(copy.yearFoot, t.cx, t.y + 257, 21, 500, C.muted, 'center');

        // 3. 羊角便便
        t = drawTile(2, 0, C.gold);
        const mcx = t.cx;
        const mcy = t.y + 149;
        circle(mcx, mcy, 92, 'rgba(255, 248, 238, 0.55)');
        if (img) {
            const mw = 196;
            const mh = 196 * 505 / 512;
            ctx.drawImage(img, mcx - mw / 2, mcy - mh / 2, mw, mh);
        }
        text('羊年顺顺', mcx, t.y + 267, 20, 700, '#6b3b1f', 'center');

        // 4. 称号（随所选称号换底色）
        t = drawTile(0, 1, accent);
        text(copy.titleKicker, t.x + 26, t.y + 60, 22, 700, C.soft, 'left');
        const titleSize = fitFontSize(ctx, model.title, 250, 48, 700, true);
        text(model.title, t.x + 24, t.y + 155, titleSize, 700, '#fff6e8', 'left', true);
        bar(t.x + 26, t.y + 196, 36, 5, 'rgba(255, 222, 170, 0.78)');
        text(copy.titleFoot, t.x + 26, t.y + 259, 18, 600, 'rgba(255, 240, 220, 0.78)', 'left');

        // 5. 称号短句
        t = drawTile(1, 1, C.cream);
        text('“', t.x + 22, t.y + 92, 86, 700, '#e7b98f', 'left', true);
        const lineSize = 27;
        const lineH = 44;
        const lineLines = [];
        splitShareLines(model.line).forEach(function (seg) {
            wrapByWidth(ctx, seg, 250, lineSize, 600, false).forEach(function (one) {
                if (lineLines.length < 4) {
                    lineLines.push(one);
                }
            });
        });
        let lineY = t.y + 151;
        lineLines.forEach(function (one) {
            text(one, t.x + 26, lineY, lineSize, 600, C.ink, 'left');
            lineY += lineH;
        });
        const signY = Math.min(t.y + tile - 30, Math.max(t.y + 253, lineY - lineH + 46));
        text(copy.lineSign, t.x + tile - 26, signY, 19, 500, C.muted, 'right');

        // 6. 新年祝福
        t = drawTile(2, 1, C.apricot);
        text(copy.greetKicker, t.x + 26, t.y + 55, 21, 700, '#8a4a2d', 'left');
        let greetY = t.y + 135;
        splitShareLines(model.greeting).forEach(function (one) {
            text(one, t.x + 24, greetY, 36, 700, C.deepRust, 'left', true);
            greetY += 50;
        });
        text(copy.greetFoot, t.x + 26, t.y + 253, 22, 700, '#8a4a2d', 'left');

        // 7. 用户利益点
        t = drawTile(0, 2, C.ink);
        text(copy.benefitKicker, t.x + 26, t.y + 83, 40, 700, C.gold, 'left');
        text(copy.benefitMain, t.x + 26, t.y + 139, 31, 700, C.cream, 'left');
        text(copy.benefitSub, t.x + 26, t.y + 181, 23, 500, C.soft, 'left');
        bar(t.x + 26, t.y + 215, 42, 6, C.gold);

        // 8. 互动钩子
        t = drawTile(1, 2, C.gold);
        text(copy.questionKicker, t.x + 26, t.y + 63, 21, 700, '#8a4a2d', 'left');
        const qSize = fitFontSize(ctx, model.question, 250, 40, 700, true);
        text(model.question, t.x + 24, t.y + 131, qSize, 700, '#4a2417', 'left', true);
        text(copy.questionSub1, t.x + 26, t.y + 189, 24, 600, '#5e3520', 'left');
        text(copy.questionSub2, t.x + 26, t.y + 223, 24, 600, '#5e3520', 'left');

        // 9. 小程序码（作为九宫格的一格，而不是贴在角落）
        t = drawTile(2, 2, C.white);
        text(copy.qrCaption, t.cx, t.y + 44, 22, 700, C.ink, 'center');
        if (qrImg) {
            const qs = 176;
            ctx.drawImage(qrImg, t.cx - qs / 2, t.y + 59, qs, qs);
        } else {
            ctx.strokeStyle = '#d9bfa6';
            ctx.lineWidth = 2;
            roundRectPath(ctx, t.cx - 88, t.y + 59, 176, 176, 14);
            ctx.stroke();
        }
        text(copy.qrSub, t.cx, t.y + 267, 19, 500, C.muted, 'center');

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
                        height: 960,
                        destWidth: 960,
                        destHeight: 960,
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
        this.setData({ saving: true, saveFeedback: '正在生成九宫格贺卡…', saveFeedbackError: false });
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
                saveFeedback: '九宫格贺卡已保存到相册，可以发朋友圈或发给朋友啦。',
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
                    content: '保存九宫格贺卡需要「添加到相册」权限，开启后回来点保存即可重试。',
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
