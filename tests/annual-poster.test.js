// 运行：node tests/annual-poster.test.js
// 「羊年顺顺 · 新年海报」布局与绘制测试（1080×1440，三套风格：顺风封面 / 顺顺寄语 / 新年盖章）
const assert = require('assert');
const path = require('path');
const annual = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-report.js'));
const poster = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-poster.js'));
const draw = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-poster-draw.js'));

let passed = 0;
function check(name, fn) {
    try {
        fn();
        passed += 1;
        console.log('  ✓ ' + name);
    } catch (err) {
        console.error('  ✗ ' + name + ': ' + err.message);
        process.exitCode = 1;
    }
}

const STYLES = ['morning', 'streak', 'month'];
const GOLD = { rankKey: 'gold' };

function modelOf(overrides) {
    return Object.assign({
        brand: annual.BRAND,
        cardYear: '2027',
        title: '晨间顺风羊',
        line: '新一天还没过半，我已经顺起来了。',
        greeting: annual.GREETING,
        question: annual.QUESTION,
    }, overrides || {});
}

function textByKey(layout) {
    const map = {};
    layout.texts.forEach(function (t) {
        map[t.key] = t;
    });
    return map;
}

// 每个风格一段样例公开模型（与 themesForReport 三称号对应）
function sampleModel(style) {
    const themes = annual.themesForReport({ peak: 1, count: 3, longest: { span: 2 }, peakName: '上午', peakMonth: 11, peakMonthDays: 3 });
    const theme = themes.filter(function (t) { return t.key === style; })[0];
    return { model: annual.buildShareModel({ count: 108 }, theme, false, 'gold'), theme: theme };
}

function layoutOf(style, overrides) {
    return poster.buildPosterLayout(modelOf(Object.assign({}, GOLD, overrides || {})), style);
}

// ---------------- 假 Canvas 2D（记录调用，可按字体估算字宽） ----------------
function makeFakeCtx(opts) {
    const o = opts || {};
    const calls = [];
    const stack = [];
    const state = {
        fillStyle: '#000', strokeStyle: '#000', font: '400 12px sans-serif', lineWidth: 1, textAlign: 'left',
        textBaseline: 'alphabetic', shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
        lineJoin: 'miter', lineCap: 'butt', globalAlpha: 1,
    };
    const ctx = {
        calls: calls,
        save() { stack.push(Object.assign({}, state)); },
        restore() { const s = stack.pop(); if (s) { Object.keys(s).forEach(function (k) { state[k] = s[k]; }); } },
        translate(x, y) { calls.push(['translate', x, y]); },
        scale(x, y) { calls.push(['scale', x, y]); },
        beginPath() { calls.push(['beginPath']); }, closePath() {}, moveTo(x, y) { calls.push(['moveTo', x, y]); },
        lineTo(x, y) { calls.push(['lineTo', x, y]); }, arc(x, y, r, a0, a1) { calls.push(['arc', x, y, r]); },
        rect(x, y, w, h) { calls.push(['rect', x, y, w, h]); },
        quadraticCurveTo() {}, bezierCurveTo() {},
        fill() { calls.push(['fill', state.fillStyle]); },
        stroke() { calls.push(['stroke', state.strokeStyle]); },
        clip() {},
        fillRect(x, y, w, h) { calls.push(['fillRect', x, y, w, h, state.fillStyle]); },
        strokeRect(x, y, w, h) { calls.push(['strokeRect', x, y, w, h, state.strokeStyle]); },
        clearRect() {},
        stackDepth() { return stack.length; },
        drawImage(img, x, y, w, h) {
            if (o.compositeThrows && img && typeof img.getContext === 'function') {
                throw new Error('composite failed');
            }
            calls.push(['drawImage', img, x, y, w, h]);
        },
        createRadialGradient(x0, y0, r0, x1, y1, r1) {
            const g = { type: 'radial', args: [x0, y0, r0, x1, y1, r1], stops: [] };
            calls.push(['radialGradient', g]);
            return { addColorStop(t, c) { g.stops.push([t, c]); } };
        },
        createLinearGradient(x0, y0, x1, y1) {
            const g = { type: 'linear', args: [x0, y0, x1, y1], stops: [] };
            calls.push(['linearGradient', g]);
            return { addColorStop(t, c) { g.stops.push([t, c]); } };
        },
        measureText(t) {
            const m = /([0-9.]+)px/.exec(state.font);
            const size = m ? parseFloat(m[1]) : 12;
            const ratio = o.charRatio || 1;
            let w = 0;
            const s = String(t);
            for (let i = 0; i < s.length; i += 1) {
                const ch = s[i];
                if (ch === ' ') w += 0.35 * size;
                else if (/[0-9A-Za-z·→]/.test(ch)) w += 0.6 * size;
                else w += 1.0 * size;
            }
            return { width: w * ratio };
        },
        fillText(t, x, y) { calls.push(['fillText', t, x, y, state.fillStyle, state.font]); },
    };
    if (!o.noEllipse) {
        ctx.ellipse = function (x, y, rx, ry) { calls.push(['ellipse', x, y, rx, ry]); };
    }
    Object.keys(state).forEach(function (k) {
        Object.defineProperty(ctx, k, {
            get() { return state[k]; },
            set(v) { state[k] = v; },
        });
    });
    return ctx;
}

// 离屏透明缓冲工厂：可按模式制造失败，并在缓冲里预置棕色 / 纸色 / 绿色像素检验筛选
function makeBuffer(mode) {
    const log = { created: [], draws: [], puts: [], data: null, size: null };
    function factory(w, h) {
        log.created.push([w, h]);
        if (mode === 'throwsCreate') throw new Error('create buffer failed');
        if (mode === 'null') return null;
        const data = new Uint8ClampedArray(w * h * 4);
        const idx = (200 * w + 100) * 4;
        data[idx] = 160; data[idx + 1] = 105; data[idx + 2] = 70; data[idx + 3] = 255; // 棕色主体
        const idx2 = (200 * w + 101) * 4;
        data[idx2] = 245; data[idx2 + 1] = 227; data[idx2 + 2] = 196; data[idx2 + 3] = 255; // 信笺纸色
        const idx3 = (200 * w + 102) * 4;
        data[idx3] = 50; data[idx3 + 1] = 120; data[idx3 + 2] = 60; data[idx3 + 3] = 255; // 绿色装饰
        log.data = data;
        log.size = [w, h];
        if (mode === 'getCtxThrows') {
            return { getContext() { throw new Error('getContext failed'); } };
        }
        const bctx = {
            clearRect() {},
            drawImage(img, x, y, dw, dh) { log.draws.push([img, x, y, dw, dh]); },
            getImageData(x, y, ww, hh) {
                if (mode === 'getThrows') throw new Error('getImageData failed');
                return { data: data, width: ww, height: hh };
            },
            putImageData(imgData, x, y) {
                if (mode === 'putThrows') throw new Error('putImageData failed');
                log.puts.push([x, y]);
            },
        };
        return { getContext() { return bctx; }, _log: log };
    }
    return { factory: factory, log: log };
}

console.log('annual-poster（三风格：顺风封面 / 顺顺寄语 / 新年盖章）');

/* ================= 基础契约 ================= */

check('画布：1080×1440（3:4）、版本 3、三风格配置与默认回退 morning', () => {
    assert.strictEqual(poster.WIDTH, 1080);
    assert.strictEqual(poster.HEIGHT, 1440);
    assert.deepStrictEqual(poster.POSTER_STYLES.map(function (s) { return s.key; }), STYLES);
    assert.deepStrictEqual(poster.POSTER_STYLES.map(function (s) { return s.label; }), ['顺风封面', '顺顺寄语', '新年盖章']);
    assert.deepStrictEqual(poster.POSTER_STYLES.map(function (s) { return s.scene; }), ['朋友圈', '送好友', '家庭群']);
    assert.deepStrictEqual(poster.POSTER_STYLES.map(function (s) { return s.icon; }), ['halo', 'letter', 'stamp']);
    assert.deepStrictEqual(poster.POSTER_STYLES.map(function (s) { return s.swatch; }), ['#963B31', '#FFF9F1', '#F5E3C4']);
    const l = layoutOf('morning');
    assert.strictEqual(l.width, 1080);
    assert.strictEqual(l.height, 1440);
    assert.strictEqual(l.previewWidthRpx, 686);
    assert.strictEqual(l.previewHeightRpx, 915);
    assert.strictEqual(l.version, 3);
    assert.strictEqual(l.themeKey, 'morning');
    assert.strictEqual(l.styleKey, 'morning');
    assert.strictEqual(l.style.label, '顺风封面');
    // 未知主题回退 morning
    const fb = poster.buildPosterLayout(modelOf(GOLD), 'unknown-style');
    assert.strictEqual(fb.themeKey, 'morning');
    assert.strictEqual(fb.styleKey, 'morning');
    assert.deepStrictEqual(fb.background.stops[0], [0, '#792A21']);
    assert.deepStrictEqual(fb.background.stops[3], [1, '#963B31']);
});

check('主题与段位入参：只从公开模型取值（rankKey），非法值/旧第三参不生效', () => {
    STYLES.forEach(function (style) {
        const a = poster.buildPosterLayout(modelOf({ rankKey: 'gold' }), style);
        assert.strictEqual(a.themeKey, style);
        assert.strictEqual(a.styleKey, style);
        assert.strictEqual(a.rankKey, 'gold');
        // 旧调用方式传 rankInput 第三参被忽略：不能绕过公开白名单
        const b = poster.buildPosterLayout(modelOf({ rankKey: 'diamond' }), style, { level: 6, days: 60 });
        assert.strictEqual(b.rankKey, 'diamond');
        const c = poster.buildPosterLayout(modelOf(), style, { level: 6, days: 60 });
        assert.strictEqual(c.rankKey, 'none');
        // 非法 rankKey 回退未定级
        const d = poster.buildPosterLayout(modelOf({ rankKey: 'supreme' }), style);
        assert.strictEqual(d.rankKey, 'none');
    });
});

check('三风格固定文案逐字：品牌 / 眉题 / 祝福 / 码卡标题与引导 / CTA', () => {
    const m = textByKey(layoutOf('morning'));
    assert.strictEqual(m.brand.value, '拉了么 · 羊年顺顺');
    assert.strictEqual(m.kicker.value, '2026 · 我的顺风年报');
    assert.strictEqual(m.greeting.value, '2027，愿你一路顺风。');
    assert.strictEqual(m.cardTitle.value, '你是哪只顺顺羊？');
    assert.strictEqual(m.cardLine.value, '来「拉了么」记下每一次。');
    assert.strictEqual(m.cta.value, '微信长按识别');
    assert.ok(!m.year, '不再有右上角年份角标（年份进入眉题/祝福/盖章格）');

    const s = textByKey(layoutOf('streak'));
    assert.strictEqual(s.brand.value, '拉了么 · 羊年顺顺');
    assert.strictEqual(s.kicker.value, '从 2026 寄给你');
    assert.strictEqual(s.greeting1.value, '2027，愿你每天');
    assert.strictEqual(s.greeting2.value, '都顺一点。');
    assert.strictEqual(s.seal.value, '顺');
    assert.strictEqual(s.cardTitle.value, '把顺顺带回家');
    assert.strictEqual(s.cardLine.value, '来「拉了么」记录日常。');
    assert.strictEqual(s.cta.value, '微信长按识别');

    const t = textByKey(layoutOf('month'));
    assert.strictEqual(t.kicker.value, '给 2026 盖个章');
    assert.strictEqual(t.stamp.value, '顺');
    assert.strictEqual(t.stampYear.value, '2026 → 2027');
    assert.strictEqual(t.greeting.value, '2027，愿日子顺顺当当。');
    assert.strictEqual(t.cardTitle.value, '一起盖个顺顺章');
    assert.strictEqual(t.cardLine.value, '来「拉了么」记下日常。');
    assert.strictEqual(t.cta.value, '微信长按识别');

    STYLES.forEach(function (style) {
        const all = layoutOf(style).texts.map(function (x) { return x.value; }).join('|');
        assert.ok(all.indexOf('九宫格') < 0 && all.indexOf('已盖章') < 0 && all.indexOf('咩，顺啦') < 0, style);
        assert.ok(all.indexOf('愿你新年，事事顺顺！') < 0, '旧统一祝福不再出现在海报里');
    });
});

check('称号与宣言来自公开模型：三风格 × 三称号（含四种顺风称号）文案随报告切换', () => {
    const themes = annual.themesForReport({ peak: 1, count: 3, longest: { span: 2 }, peakName: '上午', peakMonth: 11, peakMonthDays: 3 });
    const expectedTitles = ['晨间顺风羊', '稳稳连签羊', '日历盖章羊'];
    themes.forEach(function (theme, i) {
        const model = annual.buildShareModel({ count: 108 }, theme, false, 'diamond');
        const lt = textByKey(poster.buildPosterLayout(model, theme.key));
        assert.strictEqual(lt.title.value, theme.title);
        assert.strictEqual(lt.title.value, expectedTitles[i]);
        assert.strictEqual(lt.subtitle.value, theme.line);
        assert.strictEqual(lt.badge.value, '段位 · 永恒钻石大屎');
    });
    // 顺风封面的称号随实际峰时段变化（清晨 / 晨间 / 下午 / 晚上）
    ['清晨', '晨间', '下午', '晚上'].forEach(function (name) {
        const lt = textByKey(poster.buildPosterLayout(modelOf(Object.assign({ title: name + '顺风羊' }, GOLD)), 'morning'));
        assert.strictEqual(lt.title.value, name + '顺风羊');
        assert.strictEqual(lt.kicker.value, '2026 · 我的顺风年报');
    });
    // 宣言 always 取自模型：主题 key 与风格 key 一致
    const streak = textByKey(poster.buildPosterLayout(sampleModel('streak').model, 'streak'));
    assert.strictEqual(streak.title.value, '稳稳连签羊');
    assert.strictEqual(streak.subtitle.value, '小事天天记，顺利慢慢攒。');
});

check('段位色表：8 档顺序与色值（与 gen-rank-icons.py PALETTE 一致）', () => {
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.key; }),
        ['none', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'star', 'king']);
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.top; }),
        ['#D8C4AC', '#CE9E76', '#E9EDF0', '#F6D68C', '#F2F7F8', '#DFF4FD', '#D7C4F6', '#FAE2A8']);
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.bottom; }),
        ['#9E7C5E', '#805434', '#969CA3', '#AC7928', '#9EACB2', '#7CB4D0', '#8568C2', '#BA8528']);
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.ink; }),
        ['#7A5C44', '#70472B', '#858B92', '#9B6C21', '#8D9BA2', '#6CA3BE', '#765AB0', '#A5741F']);
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.days; }), [0, 3, 7, 10, 14, 21, 30, 60]);
    assert.deepStrictEqual(poster.RANK_TIERS.map(function (x) { return x.name; }),
        ['未定级', '倔强青铜大屎', '秩序白银大屎', '荣耀黄金大屎', '尊贵铂金大屎', '永恒钻石大屎', '至尊星耀大屎', '最强王者大屎']);
});

check('段位标识映射：8 个 key 一一对应，未知回退未定级；未定级铭牌简化为「段位 · 未定级」', () => {
    const keys = ['none', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'star', 'king'];
    for (let i = 0; i < keys.length; i += 1) {
        const info = poster.buildRankInfo(keys[i]);
        assert.strictEqual(info.key, keys[i]);
        assert.strictEqual(info.name, poster.RANK_TIERS[i].name);
    }
    assert.strictEqual(poster.buildRankInfo(undefined).key, 'none');
    assert.strictEqual(poster.buildRankInfo('unknown').key, 'none');
    assert.strictEqual(poster.buildRankInfo(null).key, 'none');
    assert.strictEqual(poster.buildRankInfo('none').badge, '段位 · 未定级');
    assert.strictEqual(poster.buildRankInfo('bronze').badge, '段位 · 倔强青铜大屎');
    assert.strictEqual(poster.buildRankInfo('gold').badge, '段位 · 荣耀黄金大屎');
    assert.strictEqual(poster.buildRankInfo('king').badge, '段位 · 最强王者大屎');
    STYLES.forEach(function (style) {
        const t = textByKey(poster.buildPosterLayout(modelOf(), style));
        assert.strictEqual(t.badge.value, '段位 · 未定级');
        assert.strictEqual(t.badge.maxW, style === 'morning' ? 820 : (style === 'streak' ? 360 : 380));
        // 模型里混入实时天数/连续天数不会出现在任何文案里
        const leak = poster.buildPosterLayout(modelOf({ rankKey: 'gold', days: 123, streak: 456, countYear: 2026, records: [{ ts: 1 }] }), style);
        const values = leak.texts.map(function (s) { return s.value; }).join('|');
        assert.ok(values.indexOf('123') < 0 && values.indexOf('456') < 0, style);
        assert.ok(!textByKey(leak).count, '未提供公开 countText 时不得出现次数行');
    });
});

/* ================= 三套版式坐标 ================= */

check('风格一 顺风封面：红金满版中轴（坐标 / 字号 / 光圈 / 两颗四角星 / 细金框）', () => {
    const l = layoutOf('morning');
    const t = textByKey(l);
    assert.strictEqual(l.background.kind, 'cover');
    assert.strictEqual(l.pattern, 'dots');
    assert.strictEqual(l.paper, null);
    assert.strictEqual(l.decorBack.length, 0);
    assert.deepStrictEqual([l.frame.x, l.frame.y, l.frame.w, l.frame.h], [22, 22, 1036, 1396]);
    assert.deepStrictEqual(l.divider, { x1: 56, y: 122, x2: 1024, color: 'rgba(255,205,155,0.46)' });
    assert.strictEqual(l.halo.cx, 540);
    assert.strictEqual(l.halo.cy, 645);
    assert.deepStrictEqual(l.halo.bands.map(function (b) { return b[0]; }), [192, 214, 235]);
    assert.strictEqual(l.halo.dots, 44);
    assert.deepStrictEqual(l.stars.map(function (s) { return [s.cx, s.cy, s.r]; }), [[214, 540, 26], [870, 486, 16]]);
    assert.strictEqual(t.brand.x, 113);
    assert.strictEqual(t.brand.y, 84);
    assert.strictEqual(t.kicker.x, 540);
    assert.strictEqual(t.kicker.y, 188);
    assert.strictEqual(t.kicker.align, 'center');
    assert.strictEqual(t.title.x, 540);
    assert.strictEqual(t.title.y, 330);
    assert.strictEqual(t.title.size, 122);
    assert.strictEqual(t.title.weight, 900);
    assert.strictEqual(t.title.serif, true);
    assert.strictEqual(t.title.align, 'center');
    assert.strictEqual(t.title.tracking, -1);
    assert.strictEqual(t.title.maxW, 888);
    assert.strictEqual(t.title.minSize, 76);
    assert.strictEqual(t.title.shadow.dy, 6);
    assert.strictEqual(t.subtitle.x, 540);
    assert.strictEqual(t.subtitle.y, 408);
    assert.strictEqual(t.subtitle.maxW, 864);
    assert.strictEqual(t.greeting.x, 540);
    assert.strictEqual(t.greeting.y, 974);
    assert.strictEqual(t.greeting.size, 52);
    assert.strictEqual(t.greeting.serif, true);
    assert.strictEqual(t.greeting.align, 'center');
    assert.strictEqual(t.badge.x, 540);
    assert.strictEqual(t.badge.y, 903.42);
    assert.strictEqual(t.badge.cy, 892);
    assert.deepStrictEqual([l.mascot.x, l.mascot.y, l.mascot.w, l.mascot.h], [324, 432, 432, 427]);
    assert.deepStrictEqual([l.mascot.drawX, l.mascot.drawY, l.mascot.drawW, l.mascot.drawH], [324, 432, 432, 426.09]);
    assert.ok(l.mascot.glow && l.mascot.glow.cx === 540);
    assert.strictEqual(l.badgeBox.cx, 540);
    assert.strictEqual(l.badgeBox.y, 864);
    assert.strictEqual(l.badgeBox.h, 56);
    assert.strictEqual(l.badgeBox.r, 28);
    assert.strictEqual(l.badgeBox.padX, 24);
    assert.strictEqual(l.badgeBox.border, 3);
    assert.strictEqual(l.palette.background[0], '#792A21');
    assert.strictEqual(l.palette.background[1], '#963B31');
    assert.strictEqual(l.palette.main, '#FFF1D4');
    assert.strictEqual(l.palette.aux, '#FFE0BD');
    assert.strictEqual(l.palette.decor, '#F6C383');
    assert.strictEqual(l.palette.card, '#FFF1D9');
    assert.strictEqual(l.palette.cardText, '#6D2D23');
    assert.deepStrictEqual([l.logo.x, l.logo.y, l.logo.w, l.logo.h], [56, 50, 44, 44]);
});

check('风格二 顺顺寄语：暖白信笺左右分栏（信笺 / 折线 / 朱印 / 两行祝福）', () => {
    const l = layoutOf('streak');
    const t = textByKey(l);
    assert.strictEqual(l.background.kind, 'solid');
    assert.strictEqual(l.background.color, '#F3E6D8');
    assert.strictEqual(l.pattern, '');
    assert.strictEqual(l.frame, null);
    assert.strictEqual(l.halo, null);
    assert.deepStrictEqual(l.stars, []);
    assert.strictEqual(l.divider, null);
    assert.strictEqual(l.palette.background[0], '#F3E6D8');
    assert.strictEqual(l.palette.background[1], '#FFF9F1');
    assert.strictEqual(l.palette.main, '#4C3127');
    assert.strictEqual(l.palette.aux, '#6D5044');
    assert.strictEqual(l.palette.decor, '#A24E3C');
    assert.strictEqual(l.palette.decor2, '#D6AE74');
    assert.strictEqual(l.palette.card, '#F8EBDD');
    assert.deepStrictEqual([l.paper.x, l.paper.y, l.paper.w, l.paper.h], [56, 148, 968, 870]);
    assert.strictEqual(l.paper.fill, '#FFF9F1');
    assert.strictEqual(l.decorBack.length, 3);
    assert.strictEqual(l.decorBack[0].k, 'polyline');
    assert.deepStrictEqual(l.decorBack[0].points, [[104, 288], [275, 398], [446, 288]]);
    assert.strictEqual(l.decorBack[1].k, 'roundRect');
    assert.strictEqual(l.decorBack[1].fill, '#A24E3C');
    assert.deepStrictEqual([l.decorBack[1].x, l.decorBack[1].y, l.decorBack[1].w, l.decorBack[1].h], [902, 186, 84, 84]);
    assert.strictEqual(l.decorBack[2].stroke, 'rgba(255,249,241,0.58)');
    assert.strictEqual(t.brand.y, 84);
    assert.strictEqual(t.kicker.x, 104);
    assert.strictEqual(t.kicker.y, 236);
    assert.strictEqual(t.kicker.align, 'left');
    assert.strictEqual(t.title.x, 486);
    assert.strictEqual(t.title.y, 426);
    assert.strictEqual(t.title.size, 76);
    assert.strictEqual(t.title.weight, 700);
    assert.strictEqual(t.title.serif, true);
    assert.strictEqual(t.title.align, 'left');
    assert.strictEqual(t.title.maxW, 478);
    assert.strictEqual(t.title.tracking, 0);
    assert.strictEqual(t.subtitle.x, 486);
    assert.strictEqual(t.subtitle.y, 510);
    assert.strictEqual(t.subtitle.maxW, 478);
    assert.strictEqual(t.seal.x, 944);
    assert.strictEqual(t.seal.cy, 228);
    assert.strictEqual(t.seal.align, 'center');
    assert.strictEqual(t.greeting1.x, 486);
    assert.strictEqual(t.greeting1.y, 642);
    assert.strictEqual(t.greeting2.x, 486);
    assert.strictEqual(t.greeting2.y, 708);
    assert.strictEqual(t.greeting1.size, 50);
    assert.strictEqual(t.greeting1.maxW, 478);
    assert.strictEqual(t.greeting2.maxW, 478);
    assert.strictEqual(t.badge.x, 275);
    assert.strictEqual(t.badge.y, 871.42);
    assert.strictEqual(t.badge.cy, 860);
    assert.deepStrictEqual([l.mascot.x, l.mascot.y, l.mascot.w, l.mascot.h], [92, 462, 366, 361]);
    assert.deepStrictEqual([l.mascot.drawX, l.mascot.drawY, l.mascot.drawW, l.mascot.drawH], [92, 462, 366, 361]);
    assert.strictEqual(l.mascot.glow, null);
    assert.strictEqual(l.badgeBox.cx, 275);
    assert.strictEqual(l.badgeBox.y, 832);
    assert.strictEqual(l.badgeBox.h, 56);
});

check('风格三 新年盖章：暖杏平涂 + 横排黑体标题 + 静态盖章格（与个人记录无关）', () => {
    const l = layoutOf('month');
    const t = textByKey(l);
    assert.strictEqual(l.background.kind, 'solid');
    assert.strictEqual(l.background.color, '#F5E3C4');
    assert.strictEqual(l.pattern, '');
    assert.strictEqual(l.frame, null);
    assert.strictEqual(l.halo, null);
    assert.deepStrictEqual(l.stars, []);
    assert.strictEqual(l.paper, null);
    assert.strictEqual(l.palette.background[0], '#F5E3C4');
    assert.strictEqual(l.palette.main, '#462B1D');
    assert.strictEqual(l.palette.aux, '#694B35');
    assert.strictEqual(l.palette.decor, '#9D3E31');
    assert.strictEqual(l.palette.decor2, '#B78851');
    assert.strictEqual(l.palette.card, '#FFF6E8');
    assert.strictEqual(t.brand.y, 84);
    assert.strictEqual(t.kicker.x, 92);
    assert.strictEqual(t.kicker.y, 182);
    assert.strictEqual(t.title.x, 92);
    assert.strictEqual(t.title.y, 318);
    assert.strictEqual(t.title.size, 104);
    assert.strictEqual(t.title.weight, 800);
    assert.strictEqual(t.title.serif, false);
    assert.strictEqual(t.title.align, 'left');
    assert.strictEqual(t.title.maxW, 896);
    assert.strictEqual(t.subtitle.x, 92);
    assert.strictEqual(t.subtitle.y, 390);
    assert.strictEqual(t.subtitle.maxW, 896);
    assert.strictEqual(t.greeting.x, 92);
    assert.strictEqual(t.greeting.y, 960);
    assert.strictEqual(t.greeting.size, 50);
    assert.strictEqual(t.greeting.maxW, 896);
    assert.strictEqual(t.stampYear.x, 92);
    assert.strictEqual(t.stampYear.y, 736);
    assert.strictEqual(t.stampYear.maxW, 438);
    assert.strictEqual(t.badge.x, 780);
    assert.strictEqual(t.badge.y, 871.42);
    assert.strictEqual(t.badge.cy, 860);
    assert.deepStrictEqual([l.mascot.x, l.mascot.y, l.mascot.w, l.mascot.h], [585, 432, 390, 385]);
    assert.deepStrictEqual([l.mascot.drawX, l.mascot.drawY, l.mascot.drawW, l.mascot.drawH], [585, 432, 390, 384.67]);
    assert.strictEqual(l.badgeBox.cx, 780);
    assert.strictEqual(l.badgeBox.y, 832);
    // 盖章格：7 × 4 = 28 个静态格子，全部落在 (92,482,438,260) 区块内；恰有 1 个朱红「顺」章格
    assert.strictEqual(l.decorBack.length, 28);
    const block = { x: 92, y: 482, w: 438, h: 260 };
    let stampCell = null;
    l.decorBack.forEach(function (p) {
        assert.strictEqual(p.k, 'roundRect');
        assert.ok(p.x >= block.x && p.x + p.w <= block.x + block.w, '格子横向越界');
        assert.ok(p.y >= block.y && p.y + p.h <= block.y + block.h, '格子纵向越界');
        if (p.fill === '#9D3E31') stampCell = p;
    });
    assert.ok(stampCell, '存在朱红章格');
    assert.strictEqual(l.decorBack.filter(function (p) { return p.fill === '#9D3E31'; }).length, 1);
    // 章格内的「顺」字正中对齐章格中心
    assert.strictEqual(t.stamp.x, stampCell.x + stampCell.w / 2);
    assert.strictEqual(t.stamp.cy, stampCell.y + stampCell.h / 2);
    // 静态：换段位 / 换称号 / 开次数都不改变盖章格
    const other = poster.buildPosterLayout(modelOf({ rankKey: 'king', title: '其他称号', countText: '2026 年记录了 9999 次' }), 'month');
    assert.deepStrictEqual(other.decorBack, l.decorBack);
    const streakA = layoutOf('streak', { rankKey: 'king' });
    assert.deepStrictEqual(streakA.decorBack, layoutOf('streak').decorBack);
});

check('共用扫码区与底栏卡片：三风格位置一致，码块方形、留白 20px、完全落在卡片内', () => {
    STYLES.forEach(function (style) {
        const l = layoutOf(style);
        assert.deepStrictEqual([l.card.x, l.card.y, l.card.w, l.card.h, l.card.r], [56, 1056, 968, 328, 24]);
        assert.strictEqual(l.card.line, undefined);
        const q = l.qr;
        assert.deepStrictEqual([q.block.x, q.block.y, q.block.w, q.block.h, q.block.r], [716, 1076, 288, 288, 12]);
        assert.strictEqual(q.block.fill, '#FFFFFF');
        assert.deepStrictEqual([q.img.x, q.img.y, q.img.w, q.img.h], [736, 1096, 248, 248]);
        assert.strictEqual(q.img.w, q.img.h, '二维码始终为正方形');
        // 四周各留 20px 白边
        assert.strictEqual(q.img.x - q.block.x, 20);
        assert.strictEqual(q.img.y - q.block.y, 20);
        assert.strictEqual(q.block.x + q.block.w - (q.img.x + q.img.w), 20);
        assert.strictEqual(q.block.y + q.block.h - (q.img.y + q.img.h), 20);
        assert.ok(q.block.x >= l.card.x && q.block.x + q.block.w <= l.card.x + l.card.w);
        assert.ok(q.block.y >= l.card.y && q.block.y + q.block.h <= l.card.y + l.card.h);
        const t = textByKey(l);
        assert.strictEqual(t.cardTitle.x, 96);
        assert.strictEqual(t.cardTitle.y, 1166);
        assert.strictEqual(t.cardTitle.size, 48);
        assert.strictEqual(t.cardTitle.serif, true);
        assert.strictEqual(t.cardTitle.maxW, 580);
        assert.strictEqual(t.cardLine.x, 96);
        assert.strictEqual(t.cardLine.y, 1226);
        assert.strictEqual(t.cardLine.size, 32);
        assert.strictEqual(t.cardLine.maxW, 580);
        assert.strictEqual(t.cta.x, 96);
        assert.strictEqual(t.cta.y, 1300);
        assert.strictEqual(t.cta.size, 32);
        assert.strictEqual(t.cta.maxW, 500);
        assert.ok(t.cardTitle.y < t.cardLine.y && t.cardLine.y < t.cta.y);
        assert.strictEqual(l.ctaArrow.gap, 12);
        assert.strictEqual(l.ctaArrow.len, 30);
        assert.strictEqual(l.ctaArrow.cy, 1290);
        assert.strictEqual(l.images.length, 3);
        assert.deepStrictEqual(l.images.map(function (i) { return i.key; }), ['mascot', 'logo', 'qr']);
        assert.strictEqual(l.images[0].src, poster.MASCOT_SRC);
        assert.strictEqual(l.images[2].src, '/assets/annual/miniprogram-code.png');
        assert.strictEqual(l.images[1].src, '/assets/brand/app-mark.png');
    });
});

/* ================= 段位换色、几何与降级 ================= */

check('便便换色与装饰一一对应：8 个段位 × 3 风格（装饰类型 + 素材盒缩放同步）', () => {
    const expect = {
        none: [],
        bronze: ['ellipse'],
        silver: ['ellipse', 'arc'],
        gold: ['sparkle', 'sparkle', 'sparkle'],
        platinum: ['ellipse', 'ellipse', 'arc'],
        diamond: ['line', 'line', 'line', 'line', 'sparkle', 'sparkle'],
        star: ['ellipse', 'star5', 'star5'],
        king: ['poly', 'ellipse', 'ellipse', 'ellipse', 'ellipse', 'ellipse', 'ellipse'],
    };
    STYLES.forEach(function (style) {
        for (let i = 0; i < poster.RANK_TIERS.length; i += 1) {
            const key = poster.RANK_TIERS[i].key;
            const info = poster.buildRankInfo(key);
            const layout = poster.buildPosterLayout(modelOf({ rankKey: key }), style);
            const m = layout.mascot;
            assert.strictEqual(m.tier.key, info.key);
            assert.deepStrictEqual(m.tier.top, poster.hexToRgb(info.top));
            assert.deepStrictEqual(m.tier.bottom, poster.hexToRgb(info.bottom));
            assert.deepStrictEqual(m.tier.ink, poster.hexToRgb(info.ink));
            assert.deepStrictEqual(m.decor.map(function (d) { return d.k; }), expect[key], style + '/' + key);
        }
    });
    // 表情与装饰跟随素材盒缩放：眼睛位置 = drawX + 202.5×s，尺寸随 s 变化
    STYLES.forEach(function (style) {
        const l = layoutOf(style);
        const m = l.mascot;
        const s = m.drawW / 512;
        assert.ok(Math.abs(m.face[0].cx - (m.drawX + 202.5 * s)) < 0.02, style);
        assert.ok(Math.abs(m.face[0].rx - 14.4 * s) < 0.02, style);
        assert.ok(Math.abs(m.face[2].lw - 12.8 * s) < 0.02, style);
        // 头像区域（取像素范围）必须完整覆盖素材绘制矩形
        assert.ok(m.x <= m.drawX && m.y <= m.drawY, style);
        assert.ok(m.x + m.w >= m.drawX + m.drawW && m.y + m.h >= m.drawY + m.drawH, style);
        // 主体纵向范围随素材盒同步
        assert.ok(Math.abs(m.bodyY0 - (m.drawY + 69 * s)) < 0.02, style);
        assert.ok(Math.abs(m.bodyY1 - (m.drawY + 423 * s)) < 0.02, style);
    });
    // 同一段位下，金黄色便便在三风格的素材盒位置不同但装饰色一致
    const gm = layoutOf('morning', { rankKey: 'gold' }).mascot;
    const gs = layoutOf('streak', { rankKey: 'gold' }).mascot;
    assert.strictEqual(gm.decor[0].color, gs.decor[0].color);
    assert.notStrictEqual(gm.decor[0].cx, gs.decor[0].cx);
});

check('便便几何：位置 / 缩放 / 表情 / 素材与图片清单（顺风封面基线）', () => {
    const layout = layoutOf('morning');
    const m = layout.mascot;
    assert.strictEqual(m.face.length, 3);
    assert.strictEqual(m.face[0].k, 'ellipse');
    assert.strictEqual(m.face[2].k, 'arc');
    assert.strictEqual(m.face[0].color, 'rgb(112,75,28)'); // gold ink #9B6C21 与 (52,30,22) 混合 42%
    assert.strictEqual(m.lumLo, 0.35686);
    assert.strictEqual(m.lumHi, 0.44706);
    assert.strictEqual(layout.images[2].src, '/assets/annual/miniprogram-code.png');
});

check('次数开关：默认不含 count；开启后写入三种风格各自位置，且不移动祝福 / 铭牌 / 码区', () => {
    STYLES.forEach(function (style) {
        const off = layoutOf(style);
        assert.ok(!textByKey(off).count, style);
        const on = poster.buildPosterLayout(modelOf(Object.assign({ countYear: 2026, countText: '2026 年记录了 108 次' }, GOLD)), style);
        const t = textByKey(on);
        assert.strictEqual(t.count.value, '2026 年记录了 108 次');
        assert.strictEqual(on.texts.length, off.texts.length + 1);
        if (style === 'morning') {
            assert.strictEqual(t.count.x, 540);
            assert.strictEqual(t.count.y, 1024);
            assert.strictEqual(t.count.align, 'center');
            assert.strictEqual(t.count.maxW, 880);
        } else if (style === 'streak') {
            assert.strictEqual(t.count.x, 486);
            assert.strictEqual(t.count.y, 774);
            assert.strictEqual(t.count.align, 'left');
            assert.strictEqual(t.count.maxW, 478);
        } else {
            assert.strictEqual(t.count.x, 92);
            assert.strictEqual(t.count.y, 1016);
            assert.strictEqual(t.count.align, 'left');
            assert.strictEqual(t.count.maxW, 700);
        }
        const offAll = textByKey(off);
        Object.keys(offAll).forEach(function (k) {
            assert.deepStrictEqual(t[k], offAll[k], style + '/' + k + ' 位置不应随次数开关变化');
        });
        assert.deepStrictEqual(on.mascot, off.mascot);
        assert.deepStrictEqual(on.badgeBox, off.badgeBox);
        assert.deepStrictEqual(on.qr, off.qr);
        assert.deepStrictEqual(on.card, off.card);
    });
});

check('隐私：模型里混入非白名单字段不会进入海报文案（三风格）', () => {
    STYLES.forEach(function (style) {
        const m = modelOf({ rankKey: 'silver', records: [{ timestamp: 1 }], peakHours: '06:00–11:59', openid: 'secret', count: 99, dates: '2026-05-01' });
        const layout = poster.buildPosterLayout(m, style);
        const all = layout.texts.map(function (s) { return s.value; }).join('|');
        assert.ok(all.indexOf('secret') < 0 && all.indexOf('99') < 0 && all.indexOf('108') < 0, style);
        assert.ok(all.indexOf('06:00') < 0 && all.indexOf('2026-05') < 0, style);
        // 公开图片不含具体日期 / 连续天数 / 个人标识
        assert.ok(all.indexOf('连续') < 0 && !/\d+\s*天/.test(all) && !/2026-\d\d/.test(all), style);
    });
});

check('降级路径 pickPaint：缓冲不可用时表情与铭牌用同一套中性暖棕，无段位装饰（三风格各自素材盒）', () => {
    STYLES.forEach(function (style) {
        const layout = poster.buildPosterLayout(modelOf({ rankKey: 'king' }), style);
        const ok = draw.pickPaint(layout, true);
        assert.strictEqual(ok.fallback, false);
        assert.strictEqual(ok.tier.key, 'king');
        assert.ok(ok.decor.length > 0);
        const fb = draw.pickPaint(layout, false);
        assert.strictEqual(fb.fallback, true);
        assert.strictEqual(fb.tier.key, 'none');
        assert.deepStrictEqual(fb.tier.top, poster.FALLBACK_TIER.top);
        assert.deepStrictEqual(fb.tier.bottom, poster.FALLBACK_TIER.bottom);
        assert.deepStrictEqual(fb.tier.ink, poster.FALLBACK_TIER.ink);
        assert.deepStrictEqual(fb.face, layout.fallbackTier.face);
        assert.deepStrictEqual(fb.decor, []);
        assert.ok(layout.fallbackTier.badgeText.indexOf('rgb(') === 0);
        assert.deepStrictEqual([150, 98, 69], poster.FALLBACK_TIER.top);
        // 降级表情坐标按该风格素材盒换算
        const m = layout.mascot;
        assert.ok(Math.abs(fb.face[0].cx - (m.drawX + 202.5 * (m.drawW / 512))) < 0.02, style);
    });
});

check('确定性：同输入重复构建完全一致（三风格）', () => {
    STYLES.forEach(function (style) {
        const a = poster.buildPosterLayout(modelOf({ rankKey: 'star' }), style);
        const b = poster.buildPosterLayout(modelOf({ rankKey: 'star' }), style);
        assert.deepStrictEqual(a, b, style);
        const c = poster.buildPosterLayout(modelOf({ rankKey: 'diamond' }), style);
        assert.notStrictEqual(a.rankKey, c.rankKey);
        assert.notDeepStrictEqual(a.mascot.tier.top, c.mascot.tier.top);
    });
});

/* ================= 绘制层：背景 / 限宽 / 码区 / 重着色 ================= */

check('背景实际生效：顺风封面用纵向渐变 + 两侧压暗 + 中央暖光；信笺 / 盖章用纯色平涂', () => {
    // morning
    const cm = makeFakeCtx({});
    const lm = layoutOf('morning');
    draw.drawPoster(cm, lm, {});
    const grads = cm.calls.filter(function (c) { return c[0] === 'linearGradient'; }).map(function (c) { return c[1]; });
    const vg = grads.filter(function (g) { return g.args[0] === 0 && g.args[1] === 0 && g.args[2] === 0 && g.args[3] === 1440; })[0];
    assert.ok(vg, '存在纵向全幅渐变');
    assert.deepStrictEqual(vg.stops.map(function (s) { return s[1]; }), ['#792A21', '#852F27', '#8F352C', '#963B31']);
    const sg = grads.filter(function (g) { return g.args[0] === 0 && g.args[1] === 0 && g.args[2] === 1080 && g.args[3] === 0; })[0];
    assert.ok(sg, '存在横向两侧压暗渐变');
    assert.ok(sg.stops.some(function (s) { return s[1].indexOf('rgba(128,41,37,') === 0; }));
    const rg = cm.calls.filter(function (c) { return c[0] === 'radialGradient'; }).map(function (c) { return c[1]; });
    assert.ok(rg.some(function (g) { return g.stops.some(function (s) { return s[1] === 'rgba(196,84,58,0.20)'; }); }), '存在中央暖光');
    // 先画满幅背景，再画点阵 / 边框（调用顺序：首次 fillRect 为全幅）
    const firstFill = cm.calls.filter(function (c) { return c[0] === 'fillRect'; })[0];
    assert.deepStrictEqual(firstFill.slice(1, 5), [0, 0, 1080, 1440]);

    // streak：纯色平涂 #F3E6D8 + 信笺纸 #FFF9F1（带投影）+ 折线
    const cs = makeFakeCtx({});
    const ls = layoutOf('streak');
    draw.drawPoster(cs, ls, {});
    const fills = cs.calls.filter(function (c) { return c[0] === 'fillRect'; });
    assert.deepStrictEqual(fills[0].slice(1, 6), [0, 0, 1080, 1440, '#F3E6D8']);
    assert.ok(cs.calls.some(function (c) { return c[0] === 'fill' && c[1] === '#FFF9F1'; }), '信笺纸底色已绘制');
    assert.ok(cs.calls.some(function (c) { return c[0] === 'fill' && c[1] === '#A24E3C'; }), '朱印已绘制');
    assert.ok(cs.calls.some(function (c) { return c[0] === 'stroke' && c[1] === 'rgba(162,78,60,0.22)'; }), '信封折线已绘制');

    // month：纯色 #F5E3C4 + 盖章格（含朱红章格）
    const ct = makeFakeCtx({});
    const lt = layoutOf('month');
    draw.drawPoster(ct, lt, {});
    const fillsT = ct.calls.filter(function (c) { return c[0] === 'fillRect'; });
    assert.deepStrictEqual(fillsT[0].slice(1, 6), [0, 0, 1080, 1440, '#F5E3C4']);
    assert.strictEqual(ct.calls.filter(function (c) { return c[0] === 'fill' && c[1] === '#9D3E31'; }).length, 1, '唯一朱红章格已绘制');
    assert.ok(ct.calls.some(function (c) { return c[0] === 'fillText' && c[1] === '顺' && c[4] === '#FFF6E8'; }), '章格「顺」字已绘制');
});

check('限宽最终保障与码区不侵占：宽字形下所有文字留在安全边距内、卡片文字不进入码区', () => {
    STYLES.forEach(function (style) {
        // 真实字形估算（1.0 比例）：正式文案无需缩小或横向压缩
        const normal = makeFakeCtx({});
        const base = sampleModel(style).model;
        const ln = poster.buildPosterLayout(Object.assign({}, base, { rankKey: 'gold', countYear: 2026, countText: '2026 年记录了 9999 次' }), style);
        ln.texts.forEach(function (t) {
            const res = draw.resolveText(normal, t);
            assert.strictEqual(res.scale, 1, style + '/' + t.key + ' 不应触发横向压缩');
            assert.strictEqual(res.size, t.size, style + '/' + t.key + ' 不应缩小字号');
        });
        // 宽字形回退（1.8 倍字宽）：仍满足 maxW 与边距，卡片三行不进入码区
        const wide = makeFakeCtx({ charRatio: 1.8 });
        ln.texts.forEach(function (t) {
            const res = draw.resolveText(wide, t);
            const w = res.drawnWidth;
            let left;
            let right;
            if (t.align === 'center') { left = t.x - w / 2; right = t.x + w / 2; }
            else if (t.align === 'right') { left = t.x - w; right = t.x; }
            else { left = t.x; right = t.x + w; }
            assert.ok(left >= 56 - 1e-6, style + '/' + t.key + ' 左越界 ' + left);
            assert.ok(right <= 1024 + 1e-6, style + '/' + t.key + ' 右越界 ' + right);
            if (t.maxW) assert.ok(w <= t.maxW + 1e-6, style + '/' + t.key + ' 超出 maxW');
            if (t.group === 'card') {
                assert.ok(right <= ln.qr.block.x - 20 + 1e-6, style + '/' + t.key + ' 侵入码区');
            }
        });
        const t = textByKey(ln);
        const ctaRes = draw.resolveText(wide, t.cta);
        const arrowEnd = t.cta.x + ctaRes.drawnWidth + ln.ctaArrow.gap + ln.ctaArrow.len;
        assert.ok(arrowEnd <= ln.qr.block.x - 20 + 1e-6, style + ' CTA 箭头侵入码区');
        const b = ln.badgeBox;
        const badgeSpec = t.badge;
        const bres = draw.resolveText(wide, badgeSpec);
        const bw = Math.round(Math.min(bres.total, badgeSpec.maxW) + b.padX * 2);
        assert.ok(b.cx - bw / 2 >= 56 - 1e-6 && b.cx + bw / 2 <= 1024 + 1e-6, style + ' 铭牌越界');
        // 绘制一次不抛错且执行了横向/字号限宽后的全部文案
        assert.doesNotThrow(function () { draw.drawPoster(wide, ln, {}); });
        assert.ok(wide.calls.some(function (c) { return c[0] === 'fillText' && c[1] === '微'; }), style + ' 卡片 CTA 已绘制到结尾');
    });
});

check('ellipse 缺失兜底：无 ctx.ellipse 时用缩放圆弧构造路径，三风格仍完整出图', () => {
    STYLES.forEach(function (style) {
        const ctx = makeFakeCtx({ noEllipse: true });
        const buf = makeBuffer('ok');
        const layout = poster.buildPosterLayout(modelOf({ rankKey: 'king' }), style);
        assert.strictEqual(typeof ctx.ellipse, 'undefined');
        assert.doesNotThrow(function () { draw.drawPoster(ctx, layout, { mascot: {} }, { createBuffer: buf.factory }); });
        assert.ok(ctx.calls.some(function (c) { return c[0] === 'scale' && c[1] === 1 && c[2] !== 1; }), style + ' 使用缩放圆弧兜底');
        assert.ok(ctx.calls.some(function (c) { return c[0] === 'fillText' && c[1] === '微'; }), style + ' 完整出图');
        // 国王皇冠（poly）路径照常铺点
        assert.ok(ctx.calls.filter(function (c) { return c[0] === 'moveTo'; }).length > 0);
    });
});

check('离屏缓冲重着色：透明局部缓冲取样，棕色主体映射到段位渐变，纸色 / 其他色不动', () => {
    STYLES.forEach(function (style) {
        const ctx = makeFakeCtx({});
        const b = makeBuffer('ok');
        const layout = poster.buildPosterLayout(modelOf({ rankKey: 'gold' }), style);
        const m = layout.mascot;
        const img = { tag: 'mascot' };
        draw.drawPoster(ctx, layout, { mascot: img }, { createBuffer: b.factory });
        // 缓冲按素材像素范围创建，并在局部坐标 0 起画入吉祥物
        assert.deepStrictEqual(b.log.created, [[m.w, m.h]], style);
        assert.strictEqual(b.log.draws.length, 1, style);
        const d = b.log.draws[0];
        assert.strictEqual(d[0], img);
        assert.ok(Math.abs(d[1] - (m.drawX - m.x)) < 1e-6 && Math.abs(d[2] - (m.drawY - m.y)) < 1e-6, style);
        assert.strictEqual(d[3], m.drawW);
        assert.strictEqual(d[4], m.drawH);
        assert.deepStrictEqual(b.log.puts, [[0, 0]], style);
        // 棕色像素被换成黄金段位色（介于 bottom 与 top 之间），其余像素保持不变
        const w = b.log.size[0];
        const idx = (200 * w + 100) * 4;
        const top = poster.RANK_TIERS[3]; // gold
        assert.notDeepStrictEqual([b.log.data[idx], b.log.data[idx + 1], b.log.data[idx + 2]], [160, 105, 70], style);
        if (style === 'morning') {
            assert.deepStrictEqual([b.log.data[idx], b.log.data[idx + 1], b.log.data[idx + 2]], [213, 172, 95], style);
        }
        assert.ok(b.log.data[idx] >= 172 && b.log.data[idx] <= 246, style + ' r 在段位渐变内');
        assert.ok(b.log.data[idx + 1] >= 121 && b.log.data[idx + 1] <= 214, style + ' g 在段位渐变内');
        assert.ok(b.log.data[idx + 2] >= 40 && b.log.data[idx + 2] <= 140, style + ' b 在段位渐变内');
        const idx2 = (200 * w + 101) * 4;
        assert.deepStrictEqual([b.log.data[idx2], b.log.data[idx2 + 1], b.log.data[idx2 + 2]], [245, 227, 196], style + ' 纸色不应被重着色');
        const idx3 = (200 * w + 102) * 4;
        assert.deepStrictEqual([b.log.data[idx3], b.log.data[idx3 + 1], b.log.data[idx3 + 2]], [50, 120, 60], style + ' 绿色不应被重着色');
        assert.ok(top.top.length === 7);
        // 合回主画布：以缓冲 canvas 为源、按整数区域绘制一次
        const mainDraws = ctx.calls.filter(function (c) { return c[0] === 'drawImage'; });
        const comp = mainDraws.filter(function (c) { return c[1] !== img && c[2] === m.x && c[3] === m.y; })[0];
        assert.ok(comp, style + ' 缓冲已合回主画布');
        assert.deepStrictEqual(comp.slice(2, 6), [m.x, m.y, m.w, m.h]);
        // 铭牌使用真实段位色（非降级色）
        const badge = textByKey(layout).badge;
        const stylesUsed = ctx.calls.filter(function (c) { return c[0] === 'fillText' && badge.value.split('').indexOf(c[1]) !== -1; }).map(function (c) { return c[4]; });
        assert.ok(stylesUsed.indexOf(badge.color) !== -1, style + ' 铭牌用段位本色');
        assert.ok(stylesUsed.indexOf(layout.fallbackTier.badgeText) === -1, style + ' 不应出现降级色');
        // 降级表情不绘制（使用段位表情）
        assert.ok(b.log.data[idx] !== 160);
    });
});

['missing', 'null', 'throwsCreate', 'getCtxThrows', 'getThrows', 'putThrows'].forEach(function (mode) {
    check('缓冲降级 ' + mode + '：仍完整出图，原色便便 + 同系铭牌 + 真实段位文字（三风格）', () => {
        STYLES.forEach(function (style) {
            const ctx = makeFakeCtx({});
            const img = { tag: 'mascot' };
            const layout = poster.buildPosterLayout(modelOf({ rankKey: 'diamond' }), style);
            const m = layout.mascot;
            const opts = {};
            if (mode !== 'missing') {
                opts.createBuffer = makeBuffer(mode).factory;
            }
            assert.doesNotThrow(function () { draw.drawPoster(ctx, layout, { mascot: img }, opts); }, style);
            // 主画布直接绘制原色吉祥物（带投影）
            const mainDraws = ctx.calls.filter(function (c) { return c[0] === 'drawImage' && c[1] === img; });
            assert.ok(mainDraws.length >= 1, style + ' 原色便便已绘制');
            const d = mainDraws[mainDraws.length - 1];
            assert.ok(Math.abs(d[2] - m.drawX) < 1e-6 && Math.abs(d[3] - m.drawY) < 1e-6 && d[4] === m.drawW && d[5] === m.drawH, style);
            // 铭牌使用统一降级文本色，且真实段位名文案仍在
            const badge = textByKey(layout).badge;
            assert.strictEqual(badge.value, '段位 · 永恒钻石大屎');
            const used = ctx.calls.filter(function (c) { return c[0] === 'fillText' && badge.value.split('').indexOf(c[1]) !== -1; }).map(function (c) { return c[4]; });
            assert.ok(used.indexOf(layout.fallbackTier.badgeText) !== -1, style + ' 铭牌使用统一降级文本色');
            // 段位装饰（钻石的线/星）不绘制：检查无 sparkle 填充色
            assert.ok(!ctx.calls.some(function (c) { return c[0] === 'fill' && c[1] === 'rgba(255,255,255,0.98)'; }), style + ' 降级时不画段位装饰');
            // 完整走到卡片与 CTA
            assert.ok(ctx.calls.some(function (c) { return c[0] === 'fillText' && c[1] === '微'; }), style + ' 卡片文案已绘制到结尾');
        });
    });
});

check('recolorBody：只改棕色主体（色相 14–27、饱和度 > 0.22），非主体像素原样保留', () => {
    const layout = layoutOf('morning');
    const m = layout.mascot;
    const w = m.w;
    const h = m.h;
    const data = new Uint8ClampedArray(w * h * 4);
    function seed(col, row, rgb, alpha) {
        const i = (row * w + col) * 4;
        data[i] = rgb[0]; data[i + 1] = rgb[1]; data[i + 2] = rgb[2]; data[i + 3] = alpha == null ? 255 : alpha;
        return i;
    }
    const brown = seed(100, 200, [160, 105, 70]);
    const darkBrown = seed(100, 250, [120, 82, 55]);
    const paper = seed(101, 200, [245, 227, 196]);
    const green = seed(102, 200, [50, 120, 60]);
    const gold = seed(103, 200, [240, 200, 120]);
    const white = seed(104, 200, [255, 250, 226]);
    const transparent = seed(105, 200, [0, 0, 0], 0);
    draw.recolorBody(data, m);
    assert.notDeepStrictEqual([data[brown], data[brown + 1], data[brown + 2]], [160, 105, 70]);
    assert.notDeepStrictEqual([data[darkBrown], data[darkBrown + 1], data[darkBrown + 2]], [120, 82, 55]);
    assert.deepStrictEqual([data[paper], data[paper + 1], data[paper + 2]], [245, 227, 196]);
    assert.deepStrictEqual([data[green], data[green + 1], data[green + 2]], [50, 120, 60]);
    assert.deepStrictEqual([data[gold], data[gold + 1], data[gold + 2]], [240, 200, 120]);
    assert.deepStrictEqual([data[white], data[white + 1], data[white + 2]], [255, 250, 226]);
    assert.deepStrictEqual([data[transparent], data[transparent + 1], data[transparent + 2]], [0, 0, 0]);
    // 重着色结果落在段位渐变色域内（gold：bottom #AC7928 → top #F6D68C）
    assert.ok(data[brown] >= 172 && data[brown] <= 246, 'r 在段位渐变内');
    assert.ok(data[brown + 1] >= 121 && data[brown + 1] <= 214, 'g 在段位渐变内');
    assert.ok(data[brown + 2] >= 40 && data[brown + 2] <= 140, 'b 在段位渐变内');
});

check('铭牌对比度：8 档段位与降级配色在文字覆盖区（渐变全程）均 ≥ 4.5:1', () => {
    function srgb(v) {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    function lum(c) { return 0.2126 * srgb(c[0]) + 0.7152 * srgb(c[1]) + 0.0722 * srgb(c[2]); }
    function contrast(a, b) {
        const l1 = lum(a); const l2 = lum(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    function mix(a, b, t) { return a.map(function (v, i) { return v * (1 - t) + b[i] * t; }); }
    function parseRgb(str) {
        const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(str);
        assert.ok(m, '无法解析颜色 ' + str);
        return [Number(m[1]), Number(m[2]), Number(m[3])];
    }
    const WHITE = [255, 255, 255];
    STYLES.forEach(function (style) {
        poster.RANK_TIERS.forEach(function (tier) {
            const l = poster.buildPosterLayout(modelOf({ rankKey: tier.key }), style);
            const b = l.badgeBox;
            const spec = textByKey(l).badge;
            const text = parseRgb(spec.color);
            const top = mix(poster.hexToRgb(tier.top), WHITE, b.topTint);
            const bottom = mix(poster.hexToRgb(tier.bottom), WHITE, b.bottomTint);
            assert.ok(b.topTint > 0 && b.bottomTint > 0, '内芯已向白色提亮');
            let minC = 99;
            for (let f = 0; f <= 1.0001; f += 0.05) {
                const c = contrast(text, mix(top, bottom, f));
                if (c < minC) minC = c;
            }
            assert.ok(minC >= 4.5, style + '/' + tier.key + ' 铭牌最低对比度 ' + minC.toFixed(2));
        });
        // 降级配色（原色便便 + 同系铭牌）
        const lf = poster.buildPosterLayout(modelOf({ rankKey: 'king' }), style);
        const bf = lf.badgeBox;
        const fbText = parseRgb(lf.fallbackTier.badgeText);
        const fbTop = mix(poster.FALLBACK_TIER.top, WHITE, bf.topTint);
        const fbBottom = mix(poster.FALLBACK_TIER.bottom, WHITE, bf.bottomTint);
        let minFb = 99;
        for (let f = 0; f <= 1.0001; f += 0.05) {
            const c = contrast(fbText, mix(fbTop, fbBottom, f));
            if (c < minFb) minFb = c;
        }
        assert.ok(minFb >= 4.5, style + ' 降级铭牌最低对比度 ' + minFb.toFixed(2));
    });
});

check('离屏合成抛错：主画布 save/restore 配平，降级重画原色便便 + 真实段位文字，继续绘制码区', () => {
    STYLES.forEach(function (style) {
        const ctx = makeFakeCtx({ compositeThrows: true });
        const b = makeBuffer('ok');
        const img = { tag: 'mascot' };
        const layout = poster.buildPosterLayout(modelOf({ rankKey: 'diamond' }), style);
        const m = layout.mascot;
        assert.doesNotThrow(function () {
            draw.drawPoster(ctx, layout, { mascot: img }, { createBuffer: b.factory });
        }, style);
        assert.strictEqual(ctx.stackDepth(), 0, style + ' save/restore 必须配平');
        // 主画布上至少有一次原色便便绘制（合回失败后的降级重画）
        const draws = ctx.calls.filter(function (c) { return c[0] === 'drawImage' && c[1] === img; });
        assert.ok(draws.length >= 1, style + ' 未降级重画原色便便');
        const d = draws[draws.length - 1];
        assert.ok(Math.abs(d[2] - m.drawX) < 1e-6 && Math.abs(d[3] - m.drawY) < 1e-6 && d[4] === m.drawW && d[5] === m.drawH, style);
        // 铭牌使用降级配色，真实段位名文案仍在
        const badge = textByKey(layout).badge;
        assert.strictEqual(badge.value, '段位 · 永恒钻石大屎');
        const used = ctx.calls.filter(function (c) {
            return c[0] === 'fillText' && badge.value.split('').indexOf(c[1]) !== -1;
        }).map(function (c) { return c[4]; });
        assert.ok(used.indexOf(layout.fallbackTier.badgeText) !== -1, style + ' 铭牌应使用降级文本色');
        // 降级后仍画完卡片（CTA）与小程序码块
        assert.ok(ctx.calls.some(function (c) { return c[0] === 'fillText' && c[1] === '微'; }), style + ' 码卡未绘制到结尾');
        assert.ok(ctx.calls.some(function (c) { return c[0] === 'fill' && c[1] === '#FFFFFF'; }), style + ' 小程序码白底块未绘制');
    });
});

console.log('结果：' + passed + ' 通过' + (process.exitCode ? '（有失败）' : '，0 失败'));
