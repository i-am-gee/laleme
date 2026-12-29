// 运行：node tests/annual-poster.test.js
// 「羊年顺顺 · 朋友圈海报」布局纯函数测试（1080×1440）
const assert = require('assert');
const path = require('path');
const annual = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-report.js'));
const poster = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-poster.js'));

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

const RANK = { level: 2, days: 12 }; // 荣耀黄金大屎

console.log('annual-poster');

check('画布：1080×1440（3:4）、预览 686×915rpx、版本号与底图色', () => {
    const layout = poster.buildPosterLayout(modelOf(), 'morning', RANK);
    assert.strictEqual(layout.width, 1080);
    assert.strictEqual(layout.height, 1440);
    assert.strictEqual(layout.previewWidthRpx, 686);
    assert.strictEqual(layout.previewHeightRpx, 915);
    assert.strictEqual(layout.version, 2);
    assert.strictEqual(layout.background, '#963B31');
    assert.strictEqual(poster.WIDTH, 1080);
    assert.strictEqual(poster.HEIGHT, 1440);
});

check('主题与段位入参：themeKey / rankKey 进入布局，未传 rank 回退未定级', () => {
    const a = poster.buildPosterLayout(modelOf(), 'month', RANK);
    assert.strictEqual(a.themeKey, 'month');
    assert.strictEqual(a.rankKey, 'gold');
    const b = poster.buildPosterLayout(modelOf(), 'streak');
    assert.strictEqual(b.rankKey, 'none');
    assert.strictEqual(b.rank.level, -1);
    assert.strictEqual(textByKey(b).badge.value, '段位 · 未定级 · 记满 3 天晋级青铜');
});

check('固定文案逐字：品牌栏 / 眉题 / 卡片标题 / 说明 / CTA', () => {
    const t = textByKey(poster.buildPosterLayout(modelOf(), 'morning', RANK));
    assert.strictEqual(t.brand.value, '拉了么 · 羊年顺顺');
    assert.strictEqual(t.year.value, '2026 打卡年报');
    assert.strictEqual(t.kicker.value, '我的羊年称号');
    assert.strictEqual(t.cardTitle.value, '你是哪只顺顺羊？');
    assert.strictEqual(t.cardLine.value, '来「拉了么」记下每一次。');
    assert.strictEqual(t.cta.value, '微信长按识别');
    assert.strictEqual(t.greeting.value, '愿你新年，事事顺顺！');
    // 旧九宫格专属文案不得残留
    const all = Object.keys(t).map(function (k) { return t[k].value; }).join('|');
    assert.ok(all.indexOf('九宫格') < 0 && all.indexOf('已盖章') < 0 && all.indexOf('咩，顺啦') < 0);
});

check('称号数据来自公开模型：title / line / greeting 随主题切换', () => {
    const themes = annual.themesForReport({
        peak: 1, count: 3, longest: { span: 2 }, peakName: '上午', peakMonth: 11, peakMonthDays: 3,
    });
    const picked = themes[2];
    const m = annual.buildShareModel({
        count: 108,
    }, picked, false);
    const t = textByKey(poster.buildPosterLayout(m, picked.key, RANK));
    assert.strictEqual(t.title.value, picked.title);
    assert.strictEqual(t.subtitle.value, picked.line);
    assert.strictEqual(t.title.value, '日历盖章羊');
    assert.strictEqual(t.subtitle.value, '给平平常常的日子，盖个顺顺的章。');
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

check('段位等级映射：level -1..6 一一对应，越界夹取', () => {
    const keys = ['none', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'star', 'king'];
    for (let lv = -1; lv <= 6; lv += 1) {
        const info = poster.buildRankInfo(lv, 5);
        assert.strictEqual(info.key, keys[lv + 1]);
        assert.strictEqual(info.level, lv);
        assert.strictEqual(info.name, poster.RANK_TIERS[lv + 1].name);
    }
    assert.strictEqual(poster.buildRankInfo(-9, 0).key, 'none');
    assert.strictEqual(poster.buildRankInfo(99, 0).key, 'king');
    assert.strictEqual(poster.buildRankInfo('x', 0).key, 'none');
});

check('段位铭牌文案：未定级给晋级指引，已定级带段位名与连续天数，0 天省略天数', () => {
    assert.strictEqual(poster.buildRankInfo(-1, 2).badge, '段位 · 未定级 · 记满 3 天晋级青铜');
    assert.strictEqual(poster.buildRankInfo(0, 3).badge, '段位 · 倔强青铜大屎 · 连续 3 天');
    assert.strictEqual(poster.buildRankInfo(2, 12).badge, '段位 · 荣耀黄金大屎 · 连续 12 天');
    assert.strictEqual(poster.buildRankInfo(6, 60).badge, '段位 · 最强王者大屎 · 连续 60 天');
    assert.strictEqual(poster.buildRankInfo(2, 0).badge, '段位 · 荣耀黄金大屎');
    const t = textByKey(poster.buildPosterLayout(modelOf(), 'morning', { level: 2, days: 12 }));
    assert.strictEqual(t.badge.value, '段位 · 荣耀黄金大屎 · 连续 12 天');
    assert.strictEqual(t.badge.y, 900.5);
});

check('便便换色与装饰一一对应：8 个段位的色值 + 装饰类型', () => {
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
    for (let lv = -1; lv <= 6; lv += 1) {
        const info = poster.buildRankInfo(lv, 10);
        const layout = poster.buildPosterLayout(modelOf(), 'morning', { level: lv, days: 10 });
        const m = layout.mascot;
        assert.strictEqual(m.tier.key, info.key);
        assert.deepStrictEqual(m.tier.top, poster.hexToRgb(info.top));
        assert.deepStrictEqual(m.tier.bottom, poster.hexToRgb(info.bottom));
        assert.deepStrictEqual(m.tier.ink, poster.hexToRgb(info.ink));
        assert.deepStrictEqual(m.decor.map(function (d) { return d.k; }), expect[info.key], info.key);
    }
});

check('便便几何：位置 / 缩放 / 表情 / 素材与图片清单', () => {
    const layout = poster.buildPosterLayout(modelOf(), 'morning', RANK);
    const m = layout.mascot;
    assert.deepStrictEqual([m.x, m.y, m.w, m.h], [314, 427, 461, 455]);
    assert.deepStrictEqual([m.drawX, m.drawY, m.drawW, m.drawH], [314.3, 426.7, 460.8, 454.5]);
    assert.strictEqual(m.bodyY0, 488.8);
    assert.strictEqual(m.bodyY1, 807.4);
    assert.strictEqual(m.face.length, 3);
    assert.strictEqual(m.face[0].k, 'ellipse');
    assert.strictEqual(m.face[2].k, 'arc');
    assert.strictEqual(m.face[0].color, 'rgb(112,75,28)'); // gold ink #9B6C21 与 (52,30,22) 混合 42%
    assert.deepStrictEqual(layout.images.map(function (i) { return i.key; }), ['mascot', 'logo', 'qr']);
    assert.strictEqual(layout.images[0].src, poster.MASCOT_SRC);
    assert.strictEqual(layout.images[2].src, '/assets/annual/miniprogram-code.png');
    assert.strictEqual(layout.images[1].src, '/assets/brand/app-mark.png');
});

check('文字块位置在画布内且互不压叠（卡片标题/说明/CTA/码区）', () => {
    const layout = poster.buildPosterLayout(modelOf(), 'morning', RANK);
    const t = textByKey(layout);
    assert.strictEqual(t.brand.x, 113);
    assert.strictEqual(t.brand.y, 82);
    assert.strictEqual(t.year.align, 'right');
    assert.strictEqual(t.year.x, 1021);
    assert.strictEqual(t.kicker.align, 'center');
    assert.strictEqual(t.kicker.x, 540);
    assert.strictEqual(t.title.serif, true);
    assert.strictEqual(t.title.size, 136);
    assert.strictEqual(t.title.y, 348);
    assert.strictEqual(t.subtitle.y, 409);
    assert.strictEqual(t.greeting.y, 999);
    assert.strictEqual(t.title.shadow.dy, 6);
    assert.strictEqual(t.cardTitle.x, 100);
    assert.strictEqual(t.cardTitle.serif, true);
    assert.strictEqual(t.cardTitle.y, 1177);
    assert.strictEqual(t.cardLine.y, 1237);
    assert.strictEqual(t.cta.y, 1310);
    layout.texts.forEach(function (s) {
        assert.ok(s.size >= 24 && s.size <= 136, s.key);
        assert.ok(s.x >= 0 && s.x <= 1080, s.key);
        assert.ok(s.y > 0 && s.y < 1440, s.key);
    });
    // 卡片 (56,1054,968,332) 内文字基线递增
    assert.ok(t.cardTitle.y < t.cardLine.y && t.cardLine.y < t.cta.y);
    assert.ok(t.cardLine.y < layout.card.line.y && layout.card.line.y < t.cta.y - 20);
    // 小程序码白块完全落在卡片内
    const q = layout.qr.block;
    assert.ok(q.x >= layout.card.x && q.x + q.w <= layout.card.x + layout.card.w);
    assert.ok(q.y >= layout.card.y && q.y + q.h <= layout.card.y + layout.card.h);
    assert.deepStrictEqual([layout.qr.img.x, layout.qr.img.y, layout.qr.img.w, layout.qr.img.h], [747, 1109, 222, 222]);
});

check('次数开关：默认不含 count；开启才出现并参与布局', () => {
    const off = poster.buildPosterLayout(modelOf(), 'morning', RANK);
    assert.ok(!textByKey(off).count);
    assert.strictEqual(off.texts.length, 10);
    const on = poster.buildPosterLayout(modelOf({ countYear: 2026, countText: '2026 年记录了 108 次' }), 'morning', RANK);
    const t = textByKey(on);
    assert.strictEqual(t.count.value, '2026 年记录了 108 次');
    assert.strictEqual(t.count.x, 540);
    assert.strictEqual(t.count.y, 1036);
    assert.strictEqual(t.count.align, 'center');
    assert.strictEqual(on.texts.length, 11);
});

check('隐私：模型里混入非白名单字段不会进入海报文案', () => {
    const m = modelOf({ records: [{ timestamp: 1 }], peakHours: '06:00–11:59', openid: 'secret', count: 99 });
    const layout = poster.buildPosterLayout(m, 'morning', RANK);
    const all = layout.texts.map(function (s) { return s.value; }).join('|');
    assert.ok(all.indexOf('secret') < 0 && all.indexOf('99') < 0 && all.indexOf('108') < 0);
    assert.ok(all.indexOf('06:00') < 0);
});

check('光圈 / 星星 / 品牌栏 / 卡片几何常量', () => {
    const layout = poster.buildPosterLayout(modelOf(), 'morning', RANK);
    assert.deepStrictEqual(layout.stars.map(function (s) { return [s.cx, s.cy, s.r]; }),
        [[250, 513, 29], [860, 454, 16.5], [824, 743, 24], [291, 803, 10.5]]);
    assert.strictEqual(layout.halo.cx, 540);
    assert.strictEqual(layout.halo.cy, 662);
    assert.deepStrictEqual(layout.halo.bands.map(function (b) { return b[0]; }), [204, 228, 250]);
    assert.deepStrictEqual([layout.logo.x, layout.logo.y, layout.logo.w, layout.logo.h], [56, 50, 44, 44]);
    assert.deepStrictEqual([layout.card.x, layout.card.y, layout.card.w, layout.card.h, layout.card.r], [56, 1054, 968, 332, 24]);
    assert.strictEqual(layout.badgeBox.y, 866);
    assert.strictEqual(layout.badgeBox.h, 52);
    assert.deepStrictEqual([layout.frame.x, layout.frame.y, layout.frame.w, layout.frame.h], [22, 22, 1036, 1396]);
});

check('确定性：同输入重复构建完全一致', () => {
    const a = poster.buildPosterLayout(modelOf(), 'streak', { level: 5, days: 40 });
    const b = poster.buildPosterLayout(modelOf(), 'streak', { level: 5, days: 40 });
    assert.deepStrictEqual(a, b);
    const c = poster.buildPosterLayout(modelOf(), 'streak', { level: 4, days: 40 });
    assert.notStrictEqual(a.rankKey, c.rankKey);
    assert.notDeepStrictEqual(a.mascot.tier.top, c.mascot.tier.top);
});

console.log('结果：' + passed + ' 通过，' + (process.exitCode ? '有失败' : '0 失败'));
