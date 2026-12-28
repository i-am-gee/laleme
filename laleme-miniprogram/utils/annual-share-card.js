// 「我的顺顺盖章卡」九宫格分享图布局（960×960 设计坐标）
// 预览（WXML）与导出（Canvas 2D）共用同一份节点树：tiles → shapes → images → texts 的
// 绘制顺序、坐标、文案与断行唯一；节点同时带 686/960 换算后的 rpx css，避免两端各自排版。

const { SHARE_COPY } = require('./annual-report.js');

const WIDTH = 960;
const HEIGHT = 960;
const PREVIEW_WIDTH_RPX = 686;
const SCALE = PREVIEW_WIDTH_RPX / WIDTH;

const PAPER = '#F7ECDC';
const INK = '#35251D';
const CREAM = '#FFF8EE';
const GOLD = '#F3C482';
const APRICOT = '#F4D3AD';
const WHITE = '#FFFFFF';
const RUST = '#963B31';
const DEEP = '#653C37';
const BROWN = '#805026';
const SOFT = '#FFE2C4';
const BAR_APRICOT = '#E8B983';
const MASCOT_SHADE = 'rgba(255, 248, 238, 0.55)';

const THEME_COLORS = {
    morning: RUST,
    streak: DEEP,
    month: BROWN,
};

const GRID = {
    pad: 21,
    gap: 12,
    tile: 298,
    radius: 26,
    cols: [21, 331, 641],
    rows: [21, 331, 641],
};

const TEXT_X = 24;
const TEXT_W = 250;

// 两端共用同一组字体回退与基线规则：WXSS 的 .annual-grid-card / .is-serif 必须与此完全一致
const FONT_SANS = '"PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_SERIF = '"Songti SC", "Noto Serif CJK SC", STSong, SimSun, serif';
const BASELINE_RATIO = 0.36; // 行盒内 CJK 基线：top + h/2 + size × 0.36

const MASCOT_SRC = '/assets/goat-new-year/poop-horns-home.png';
const SPARK_SRC = '/assets/goat-new-year/spark-gold.png';
const QR_SRC = '/assets/annual/miniprogram-code.png';

function rpx(n) {
    return Number((n * SCALE).toFixed(2));
}

// 按中文逗号/感叹号切短句并保留标点：布局生成时即完成断行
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

function themeKeyOf(themeKey) {
    return Object.prototype.hasOwnProperty.call(THEME_COLORS, themeKey) ? themeKey : 'morning';
}

function themeColor(themeKey) {
    return THEME_COLORS[themeKeyOf(themeKey)];
}

function baselineY(node) {
    return node.y + node.h / 2 + node.size * BASELINE_RATIO;
}

function boxCss(x, y, w, h, extra) {
    return 'left:' + rpx(x) + 'rpx;top:' + rpx(y) + 'rpx;width:' + rpx(w) + 'rpx;height:' + rpx(h) + 'rpx;' + (extra || '');
}

// publicModel 来自 buildShareModel；themeKey 为 morning / streak / month 白名单
function buildCardLayout(publicModel, themeKey) {
    const m = publicModel || {};
    const copy = SHARE_COPY;
    const key = themeKeyOf(themeKey);
    const accent = THEME_COLORS[key];
    const hasCount = typeof m.countText === 'string' && m.countText.length > 0;

    const tiles = [];
    const shapes = [];
    const images = [];
    const texts = [];

    function addTile(col, row, tileKey, fill) {
        const x = GRID.cols[col];
        const y = GRID.rows[row];
        const w = GRID.tile;
        const h = GRID.tile;
        const r = GRID.radius;
        const node = { key: tileKey, x: x, y: y, w: w, h: h, r: r, fill: fill };
        node.css = boxCss(x, y, w, h, 'border-radius:' + rpx(r) + 'rpx;background:' + fill + ';');
        tiles.push(node);
        return node;
    }

    function addShape(node) {
        const r = node.r || 0;
        let extra = 'border-radius:' + rpx(r) + 'rpx;';
        if (node.kind === 'frame') {
            extra += 'box-shadow:inset 0 0 0 ' + rpx(node.lineWidth) + 'rpx ' + node.stroke + ';';
        } else {
            extra += 'background:' + node.fill + ';';
        }
        if (node.rot) {
            extra += 'transform:rotate(' + node.rot + 'deg);';
        }
        node.css = boxCss(node.x, node.y, node.w, node.h, extra);
        shapes.push(node);
        return node;
    }

    function addText(tile, textKey, value, localY, opts) {
        const size = opts.size;
        const weight = opts.weight || 500;
        const lineHeight = opts.lineHeight;
        const x = tile.x + TEXT_X;
        const y = tile.y + localY;
        const node = {
            key: textKey,
            value: String(value == null ? '' : value),
            x: x,
            y: y,
            w: TEXT_W,
            h: lineHeight,
            size: size,
            weight: weight,
            lineHeight: lineHeight,
            color: opts.color || INK,
            align: opts.align || 'left',
            serif: !!opts.serif,
        };
        node.css = boxCss(
            x,
            y,
            TEXT_W,
            lineHeight,
            'line-height:' + rpx(lineHeight) + 'rpx;font-size:' + rpx(size) + 'rpx;font-weight:' + weight
                + ';color:' + node.color + ';text-align:' + node.align + ';'
        );
        texts.push(node);
        return node;
    }

    function addImage(tile, imgKey, src, localX, localY, w, h, ratio) {
        const x = tile.x + localX;
        const y = tile.y + localY;
        const node = {
            key: imgKey,
            src: src,
            x: x,
            y: y,
            w: w,
            h: h,
            ratio: ratio,
        };
        node.css = boxCss(x, y, w, h, '');
        images.push(node);
        return node;
    }

    // 九格（行优先）：第一排看懂 / 第二排值得晒 / 第三排愿意试
    const t1 = addTile(0, 0, 'brand', INK);
    const t2 = addTile(1, 0, 'year', CREAM);
    const t3 = addTile(2, 0, 'mascot', GOLD);
    const t4 = addTile(0, 1, 'line', CREAM);
    const t5 = addTile(1, 1, 'title', accent);
    const t6 = addTile(2, 1, 'greet', APRICOT);
    const t7 = addTile(0, 2, 'benefit', INK);
    const t8 = addTile(1, 2, 'invite', GOLD);
    const t9 = addTile(2, 2, 'qr', WHITE);

    // 1 品牌：拉了么 + 肠道记录小程序
    addText(t1, 'brand-name', copy.brandName, 64, { size: 64, weight: 700, lineHeight: 80, color: CREAM, align: 'left', serif: true });
    addText(t1, 'brand-tagline', copy.brandTagline, 161, { size: 29, weight: 600, lineHeight: 40, color: SOFT, align: 'left' });
    addShape({ key: 'brand-bar', kind: 'round', x: t1.x + 24, y: t1.y + 225, w: 48, h: 6, r: 3, fill: GOLD });

    // 2 年报章：年份 + 固定胶囊；关闭次数时显示「已盖章」，开启时显示次数
    addText(t2, 'year-number', copy.yearNumber, 33, { size: 78, weight: 700, lineHeight: 90, color: RUST, align: 'center', serif: true });
    addText(t2, 'year-label', copy.yearLabel, 133, { size: 28, weight: 700, lineHeight: 40, color: INK, align: 'center' });
    addShape({ key: 'year-pill', kind: 'round', x: t2.x + 23, y: t2.y + 204, w: 252, h: 44, r: 22, fill: hasCount ? RUST : APRICOT });
    addText(t2, 'year-pill-text', hasCount ? m.countText : copy.stampDefault, 204, {
        size: 22,
        weight: 700,
        lineHeight: 44,
        color: hasCount ? CREAM : DEEP,
        align: 'center',
    });

    // 3 羊角贴纸：米白圆 + 羊角便便 + 金星 + 咩，顺啦！
    addShape({ key: 'mascot-disc', kind: 'round', x: t3.x + 149 - 93, y: t3.y + 123 - 93, w: 186, h: 186, r: 93, fill: MASCOT_SHADE });
    addImage(t3, 'mascot', MASCOT_SRC, 41, 15, 216, 216, 512 / 505);
    addImage(t3, 'spark', SPARK_SRC, 244, 34, 25, 25, 1);
    addText(t3, 'mascot-cheer', copy.mascotCheer, 239, { size: 32, weight: 700, lineHeight: 42, color: DEEP, align: 'center' });

    // 4 我的顺顺宣言：按原句标点断行，最多两行
    addText(t4, 'line-kicker', copy.lineKicker, 43, { size: 25, weight: 700, lineHeight: 36, color: DEEP, align: 'left' });
    splitShareLines(m.line).slice(0, 2).forEach(function (part, i) {
        addText(t4, 'line-' + i, part, 111 + i * 42, { size: 26, weight: 600, lineHeight: 42, color: INK, align: 'left' });
    });
    addShape({ key: 'line-bar', kind: 'round', x: t4.x + 24, y: t4.y + 222, w: 36, h: 5, r: 2.5, fill: BAR_APRICOT });

    // 5 称号章：全卡视觉中心，唯一随称号换底色的格
    addShape({ key: 'title-frame', kind: 'frame', x: t5.x + 14, y: t5.y + 14, w: 270, h: 270, r: 18, fill: '', stroke: GOLD, lineWidth: 2 });
    addText(t5, 'title-kicker', copy.titleKicker, 44, { size: 26, weight: 700, lineHeight: 36, color: SOFT, align: 'center' });
    addText(t5, 'title-text', m.title, 116, { size: 48, weight: 700, lineHeight: 64, color: CREAM, align: 'center', serif: true });

    // 6 拜年祝福：保留原标点
    splitShareLines(m.greeting).slice(0, 2).forEach(function (part, i) {
        addText(t6, 'greet-' + i, part, 79 + i * 54, { size: 42, weight: 700, lineHeight: 54, color: DEEP, align: 'left', serif: true });
    });
    addShape({ key: 'greet-bar', kind: 'round', x: t6.x + 24, y: t6.y + 220, w: 48, h: 6, r: 3, fill: RUST });

    // 7 使用利益：记录成本 + 记录用途
    addText(t7, 'benefit-kicker', copy.benefitKicker, 55, { size: 40, weight: 700, lineHeight: 54, color: GOLD, align: 'left' });
    addText(t7, 'benefit-main', copy.benefitMain, 135, { size: 28, weight: 700, lineHeight: 40, color: CREAM, align: 'left' });
    addText(t7, 'benefit-sub', copy.benefitSub, 180, { size: 26, weight: 500, lineHeight: 38, color: SOFT, align: 'left' });
    addShape({ key: 'benefit-bar', kind: 'round', x: t7.x + 24, y: t7.y + 244, w: 48, h: 6, r: 3, fill: GOLD });

    // 8 邀请格：你是哪只羊？→ 先记一笔 + 指向格 9 的实心右箭头（x224 y150 w44 h18 区域）
    addText(t8, 'invite-question', m.question, 56, { size: 38, weight: 700, lineHeight: 52, color: INK, align: 'left' });
    addText(t8, 'invite-primary', copy.invitePrimary, 138, { size: 33, weight: 700, lineHeight: 44, color: DEEP, align: 'left' });
    addText(t8, 'invite-sub', copy.inviteSub, 192, { size: 26, weight: 600, lineHeight: 36, color: DEEP, align: 'left' });
    addShape({ key: 'invite-arrow-shaft', kind: 'round', x: t8.x + 224, y: t8.y + 157, w: 34, h: 4, r: 2, fill: DEEP });
    addShape({ key: 'invite-arrow-top', kind: 'round', x: t8.x + 251.5, y: t8.y + 154.2, w: 16, h: 4, r: 2, fill: DEEP, rot: 33.7 });
    addShape({ key: 'invite-arrow-bottom', kind: 'round', x: t8.x + 251.5, y: t8.y + 159.8, w: 16, h: 4, r: 2, fill: DEEP, rot: -33.7 });

    // 9 小程序码：198×198 官方码，上下文案与码之间留白
    addText(t9, 'qr-caption', copy.qrCaption, 12, { size: 27, weight: 700, lineHeight: 30, color: INK, align: 'center' });
    addImage(t9, 'qr', QR_SRC, 50, 54, 198, 198, 1);
    addText(t9, 'qr-sub', copy.qrSub, 264, { size: 24, weight: 700, lineHeight: 24, color: DEEP, align: 'center' });

    return {
        width: WIDTH,
        height: HEIGHT,
        background: PAPER,
        themeKey: key,
        accent: accent,
        tiles: tiles,
        shapes: shapes,
        images: images,
        texts: texts,
    };
}

module.exports = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    PAPER: PAPER,
    GRID: GRID,
    THEME_COLORS: THEME_COLORS,
    FONT_SANS: FONT_SANS,
    FONT_SERIF: FONT_SERIF,
    BASELINE_RATIO: BASELINE_RATIO,
    baselineY: baselineY,
    splitShareLines: splitShareLines,
    themeColor: themeColor,
    buildCardLayout: buildCardLayout,
};
