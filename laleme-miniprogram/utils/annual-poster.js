// 「羊年顺顺 · 朋友圈海报」布局（1080×1440 设计坐标）
// 版式以设计基准海报为蓝本：品牌栏 → 眉题 → 宋体大标题 → 副标题 → 光圈 + 羊角便便 → 段位铭牌
//   → 祝福语 → 米纸卡片（CTA + 官方小程序码）。
// 本轮核心：光圈里的羊角便便不再固定棕色，而是按用户当前段位换色（与 utils/rank.js / gen-rank-icons.py
//   的段位色值一一对应），并在便便下方加一枚同色段位铭牌，让「段位 ↔ 颜色」在版面上显式对应。
// 本模块只产出纯数据（文案 + 坐标 + 色值 + 矢量装饰原语），不依赖 wx / canvas，便于单测。

const WIDTH = 1080;
const HEIGHT = 1440;
const PREVIEW_WIDTH_RPX = 686; // 预览宽 = 686rpx（与旧九宫格预览同宽）
const PREVIEW_HEIGHT_RPX = 915; // 686 × 1440 / 1080 = 914.67

const FONT_SANS = '"PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_SERIF = '"Songti SC", "Noto Serif CJK SC", STSong, SimSun, serif';

const MASCOT_SRC = '/assets/goat-new-year/poop-horns-home.png';
const QR_SRC = '/assets/annual/miniprogram-code.png';
const LOGO_SRC = '/assets/brand/app-mark.png';

// 海报固定文案（与个人数据无关的部分；称号 / 宣言 / 祝福 / 次数来自 buildShareModel）
const POSTER_COPY = {
    brandLine: '拉了么 · 羊年顺顺',
    yearCaption: '2026 打卡年报',
    titleKicker: '我的羊年称号',
    greeting: '愿你新年，事事顺顺！',
    cardTitle: '你是哪只顺顺羊？',
    cardLine: '来「拉了么」记下每一次。',
    cta: '微信长按识别',
};

// 段位色值：与 gen-rank-icons.py 的 PALETTE、utils/rank.js 的 TIERS 一一对应（level = 下标 - 1）
// level: -1 未定级 / 0 青铜 / 1 白银 / 2 黄金 / 3 铂金 / 4 钻石 / 5 星耀 / 6 王者
const RANK_TIERS = [
    { key: 'none', name: '未定级', days: 0, top: '#D8C4AC', bottom: '#9E7C5E', ink: '#7A5C44' },
    { key: 'bronze', name: '倔强青铜大屎', days: 3, top: '#CE9E76', bottom: '#805434', ink: '#70472B' },
    { key: 'silver', name: '秩序白银大屎', days: 7, top: '#E9EDF0', bottom: '#969CA3', ink: '#858B92' },
    { key: 'gold', name: '荣耀黄金大屎', days: 10, top: '#F6D68C', bottom: '#AC7928', ink: '#9B6C21' },
    { key: 'platinum', name: '尊贵铂金大屎', days: 14, top: '#F2F7F8', bottom: '#9EACB2', ink: '#8D9BA2' },
    { key: 'diamond', name: '永恒钻石大屎', days: 21, top: '#DFF4FD', bottom: '#7CB4D0', ink: '#6CA3BE' },
    { key: 'star', name: '至尊星耀大屎', days: 30, top: '#D7C4F6', bottom: '#8568C2', ink: '#765AB0' },
    { key: 'king', name: '最强王者大屎', days: 60, top: '#FAE2A8', bottom: '#BA8528', ink: '#A5741F' },
];

// 便便在海报上的摆放：素材 512×505，按 0.90 缩放，使主体包围盒（素材 63..438 × 57..435）落在 (371..709 × 478..818)
const MASCOT_BOX = { x: 314, y: 427, w: 461, h: 455, ax0: 314.3, ay0: 426.7, s: 0.9, assetW: 512, assetH: 505 };
const BODY_Y0 = 426.7 + 69 * 0.9; // 便便主体在素材中的纵向范围（69..423）映射到海报坐标
const BODY_Y1 = 426.7 + 423 * 0.9;
const LUM_LO = 0.35686; // 主体亮度 5% / 95% 分位（与设计脚本重着色公式同一常数）
const LUM_HI = 0.44706;
// 段位图标 160 网格 → 便便素材主体（素材包围盒 74..425 × 69..423 对应网格 22..138 × 26..142）
const GRID = { bx0: 74, by0: 69, sx: 351 / 116, sy: 354 / 116 };
const UNIT = (GRID.sx + GRID.sy) / 2 * MASCOT_BOX.s;

const TAU = Math.PI * 2;

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function r2(v) {
    return Math.round(v * 100) / 100;
}

function deg(d) {
    return d * Math.PI / 180;
}

function hexToRgb(hex) {
    const s = String(hex || '').replace('#', '');
    return [
        parseInt(s.slice(0, 2), 16) || 0,
        parseInt(s.slice(2, 4), 16) || 0,
        parseInt(s.slice(4, 6), 16) || 0,
    ];
}

function mix(c1, c2, t) {
    return [
        Math.round(c1[0] * (1 - t) + c2[0] * t),
        Math.round(c1[1] * (1 - t) + c2[1] * t),
        Math.round(c1[2] * (1 - t) + c2[2] * t),
    ];
}

function rgbStr(c) {
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
}

function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + r2(a) + ')';
}

function mapAsset(ax, ay) {
    return [MASCOT_BOX.ax0 + ax * MASCOT_BOX.s, MASCOT_BOX.ay0 + ay * MASCOT_BOX.s];
}

// 段位图标网格坐标 → 海报坐标
function gridPoint(ix, iy) {
    return mapAsset(GRID.bx0 + (ix - 22) * GRID.sx, GRID.by0 + (iy - 26) * GRID.sy);
}

function gridLen(v) {
    return v * UNIT;
}

function tierByKey(key) {
    for (let i = 0; i < RANK_TIERS.length; i += 1) {
        if (RANK_TIERS[i].key === key) {
            return { idx: i, tier: RANK_TIERS[i] };
        }
    }
    return { idx: 0, tier: RANK_TIERS[0] };
}

// 段位铭牌文案：只公开段位名（未定级给晋级指引）；不展示实时连续天数等个人数据
function buildRankInfo(rankKey) {
    const hit = typeof rankKey === 'string' ? tierByKey(rankKey) : { idx: 0, tier: RANK_TIERS[0] };
    const tier = hit.tier;
    const badge = hit.idx === 0
        ? '段位 · 未定级 · 记满 ' + RANK_TIERS[1].days + ' 天晋级青铜'
        : '段位 · ' + tier.name;
    return {
        key: tier.key,
        name: tier.name,
        top: tier.top,
        bottom: tier.bottom,
        ink: tier.ink,
        badge: badge,
    };
}

// 像素重着色不可用时的统一降级配色：与原始棕色羊角便便主体同色系，铭牌同步使用，避免「便便原色 + 段位色铭牌」
const FALLBACK_TIER = { top: [150, 98, 69], bottom: [129, 83, 60], ink: [112, 71, 43] };

/* ---------------- 便便矢量装饰原语（海报坐标） ---------------- */

function ringPrim(ix, iy, rx, ry, color, lw, alpha) {
    const p = gridPoint(ix, iy);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(gridLen(rx)), ry: r2(gridLen(ry)), stroke: true, color: rgba(color, alpha), lw: r2(gridLen(lw)) };
}

function dotPrim(ix, iy, r, color, alpha) {
    const p = gridPoint(ix, iy);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(gridLen(r)), ry: r2(gridLen(r)), stroke: false, color: rgba(color, alpha) };
}

function assetDotPrim(ax, ay, r, color, alpha) {
    const p = mapAsset(ax, ay);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(r * MASCOT_BOX.s), ry: r2(r * MASCOT_BOX.s), stroke: false, color: rgba(color, alpha) };
}

function assetArcPrim(box, startDeg, endDeg, color, lw, alpha) {
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    const p = mapAsset(cx, cy);
    return {
        k: 'arc',
        cx: r2(p[0]),
        cy: r2(p[1]),
        rx: r2((box[2] - box[0]) / 2 * MASCOT_BOX.s),
        ry: r2((box[3] - box[1]) / 2 * MASCOT_BOX.s),
        a0: deg(startDeg),
        a1: deg(endDeg),
        color: rgba(color, alpha),
        lw: r2(lw * MASCOT_BOX.s),
    };
}

function assetLinePrim(p0, p1, color, lw, alpha) {
    const a = mapAsset(p0[0], p0[1]);
    const b = mapAsset(p1[0], p1[1]);
    return { k: 'line', x1: r2(a[0]), y1: r2(a[1]), x2: r2(b[0]), y2: r2(b[1]), color: rgba(color, alpha), lw: r2(lw * MASCOT_BOX.s) };
}

function sparklePrim(ix, iy, r, color, alpha) {
    const p = gridPoint(ix, iy);
    return { k: 'sparkle', cx: r2(p[0]), cy: r2(p[1]), r: r2(gridLen(r)), color: rgba(color, alpha) };
}

function star5Prim(ix, iy, r, color, alpha) {
    const p = gridPoint(ix, iy);
    return { k: 'star5', cx: r2(p[0]), cy: r2(p[1]), r: r2(gridLen(r)), color: rgba(color, alpha) };
}

const CREAM_GLOW = [255, 250, 226];
const WHITE = [255, 255, 255];

// 各段位的便便装饰：与 gen-rank-icons.py 的段位图标造型一一对应（位置按图标网格换算，避开表情）
function buildDecor(tierKey, inkRgb) {
    if (tierKey === 'bronze') {
        return [ringPrim(80, 134.5, 47, 7.5, inkRgb, 1.9, 125 / 255)];
    }
    if (tierKey === 'silver') {
        return [
            ringPrim(80, 132, 50, 10, inkRgb, 3.0, 190 / 255),
            assetArcPrim([150, 245, 240, 320], 170, 255, WHITE, 10, 205 / 255),
        ];
    }
    if (tierKey === 'gold') {
        return [
            sparklePrim(118, 84, 12, CREAM_GLOW, 1),
            sparklePrim(38, 92, 9, CREAM_GLOW, 0.92),
            sparklePrim(116, 108, 6.5, CREAM_GLOW, 0.84),
        ];
    }
    if (tierKey === 'platinum') {
        return [
            ringPrim(80, 132, 52, 11, inkRgb, 3.2, 215 / 255),
            ringPrim(80, 132, 42, 8, WHITE, 2.4, 225 / 255),
            assetArcPrim([140, 200, 240, 300], 180, 268, WHITE, 12, 235 / 255),
        ];
    }
    if (tierKey === 'diamond') {
        return [
            assetLinePrim([198, 386], [270, 354], WHITE, 7.0, 210 / 255),
            assetLinePrim([270, 354], [340, 386], WHITE, 7.0, 210 / 255),
            assetLinePrim([270, 354], [262, 414], WHITE, 5.5, 145 / 255),
            assetLinePrim([270, 354], [232, 408], WHITE, 4.5, 110 / 255),
            sparklePrim(110, 68, 12, WHITE, 250 / 255),
            sparklePrim(34, 84, 7, WHITE, 200 / 255),
        ];
    }
    if (tierKey === 'star') {
        return [
            ringPrim(80, 118, 70, 16, [255, 252, 235], 3.0, 130 / 255),
            star5Prim(126, 42, 12, CREAM_GLOW, 1),
            star5Prim(38, 62, 8, CREAM_GLOW, 220 / 255),
        ];
    }
    if (tierKey === 'king') {
        const crown = [[52, 24], [62, 38], [72, 20], [80, 38], [88, 20], [98, 38], [108, 24], [104, 44], [56, 44]];
        const points = crown.map(function (pt) {
            const p = gridPoint(pt[0], pt[1]);
            return [r2(p[0]), r2(p[1])];
        });
        return [
            { k: 'poly', points: points, fill: rgbStr([250, 228, 168]), stroke: rgbStr([165, 116, 31]), lw: r2(gridLen(2.0)) },
            dotPrim(80, 35, 5.0, [226, 179, 74], 1),
            dotPrim(28, 46, 4, CREAM_GLOW, 200 / 255),
            dotPrim(132, 72, 5, CREAM_GLOW, 180 / 255),
            dotPrim(24, 116, 3.4, CREAM_GLOW, 160 / 255),
            dotPrim(136, 118, 3.4, CREAM_GLOW, 160 / 255),
            ringPrim(80, 132, 52, 11, inkRgb, 3.0, 1),
        ];
    }
    return [];
}

// 表情：两只眼睛 + 上扬微笑（素材坐标换到海报坐标），颜色取段位 ink 压深
function buildFace(inkRgb) {
    const face = mix(inkRgb, [52, 30, 22], 0.42);
    const fc = rgbStr(face);
    const eye1 = mapAsset(202.5, 290.5);
    const eye2 = mapAsset(309.5, 279.0);
    const smile = mapAsset(268.8, 306.4);
    return [
        { k: 'ellipse', cx: r2(eye1[0]), cy: r2(eye1[1]), rx: r2(14.4 * MASCOT_BOX.s), ry: r2(14.4 * MASCOT_BOX.s), stroke: false, color: fc },
        { k: 'ellipse', cx: r2(eye2[0]), cy: r2(eye2[1]), rx: r2(13.8 * MASCOT_BOX.s), ry: r2(13.8 * MASCOT_BOX.s), stroke: false, color: fc },
        { k: 'arc', cx: r2(smile[0]), cy: r2(smile[1]), rx: r2(26 * MASCOT_BOX.s), ry: r2(13.5 * MASCOT_BOX.s), a0: deg(3), a1: deg(177), color: fc, lw: r2(12.8 * MASCOT_BOX.s) },
    ];
}

function buildStars() {
    return [
        { cx: 250, cy: 513, r: 29, color: rgba([246, 195, 131], 250 / 255) },
        { cx: 860, cy: 454, r: 16.5, color: rgba([246, 195, 131], 245 / 255) },
        { cx: 824, cy: 743, r: 24, color: rgba([246, 195, 131], 250 / 255) },
        { cx: 291, cy: 803, r: 10.5, color: rgba([238, 176, 124], 215 / 255) },
    ];
}

function textSpec(key, value, o) {
    const spec = {
        key: key,
        value: String(value == null ? '' : value),
        x: o.x,
        y: o.y,
        size: o.size,
        weight: o.weight,
        serif: !!o.serif,
        color: o.color,
        tracking: o.tracking || 0,
        align: o.align || 'left',
    };
    if (o.shadow) {
        spec.shadow = o.shadow;
    }
    if (o.maxW !== undefined) {
        // 限宽缩字：字体回退导致更宽时按 maxW 逐步缩小，并以 cy + centerK×字号 维持垂直中心
        spec.maxW = o.maxW;
        spec.minSize = o.minSize || Math.round(o.size * 0.6);
        spec.cy = o.cy;
        spec.centerK = o.centerK;
    }
    return spec;
}

// publicModel 来自 buildShareModel（公开字段白名单，含 rankKey）；themeKey 为 morning / streak / month
function buildPosterLayout(publicModel, themeKey, rankInput) {
    const m = publicModel || {};
    // 布局只从公开模型取值；保留第三参仅为兼容旧调用（忽略，不再接受绕过白名单的实时段位数据）
    const rank = buildRankInfo(m.rankKey);
    const tier = { tier: tierByKey(rank.key).tier };
    const inkRgb = hexToRgb(rank.ink);
    const topRgb = hexToRgb(rank.top);
    const bottomRgb = hexToRgb(rank.bottom);
    const badgeColor = rgbStr(mix(inkRgb, [40, 24, 18], 0.46));
    const hasCount = typeof m.countText === 'string' && m.countText.length > 0;

    const texts = [
        textSpec('brand', POSTER_COPY.brandLine, { x: 113, y: 82, size: 28, weight: 600, color: '#FFE1B1', tracking: 2.5, align: 'left' }),
        textSpec('year', POSTER_COPY.yearCaption, { x: 1021, y: 84, size: 28, weight: 600, color: '#FFE1B1', tracking: 2.5, align: 'right' }),
        textSpec('kicker', POSTER_COPY.titleKicker, { x: 540, y: 194, size: 24, weight: 600, color: '#FFCD91', tracking: 7.4, align: 'center' }),
        textSpec('title', m.title, {
            x: 540, y: 348, size: 136, weight: 900, serif: true, color: '#FFF1D4', tracking: -1.5, align: 'center',
            shadow: { color: 'rgba(92,28,24,0.59)', blur: 3, dx: 0, dy: 6 },
            maxW: 704, minSize: 84, cy: 299.5, centerK: 0.357,
        }),
        textSpec('subtitle', m.line, { x: 540, y: 409, size: 32, weight: 400, color: '#FFE0BD', tracking: 0.6, align: 'center' }),
        textSpec('badge', rank.badge, { x: 540, y: 900.5, size: 24, weight: 600, color: badgeColor, tracking: 1.6, align: 'center', maxW: 720, minSize: 17, cy: 892, centerK: 0.354 }),
        textSpec('greeting', m.greeting || POSTER_COPY.greeting, {
            x: 540, y: 999, size: 36, weight: 900, serif: true, color: '#FFDBAC', tracking: 3.2, align: 'center',
            shadow: { color: 'rgba(95,30,24,0.43)', blur: 2, dx: 0, dy: 3 },
        }),
    ];
    if (hasCount) {
        texts.push(textSpec('count', m.countText, { x: 540, y: 1036, size: 24, weight: 500, color: 'rgba(255,226,190,0.88)', tracking: 1.0, align: 'center' }));
    }
    texts.push(
        textSpec('cardTitle', POSTER_COPY.cardTitle, { x: 100, y: 1177, size: 58, weight: 900, serif: true, color: '#6D2D23', tracking: -0.8, align: 'left' }),
        textSpec('cardLine', POSTER_COPY.cardLine, { x: 100, y: 1237, size: 28, weight: 400, color: '#693729', tracking: 0.9, align: 'left' }),
        textSpec('cta', POSTER_COPY.cta, { x: 100, y: 1310, size: 24, weight: 600, color: '#8B3628', tracking: 2.4, align: 'left' })
    );

    return {
        version: 2,
        width: WIDTH,
        height: HEIGHT,
        previewWidthRpx: PREVIEW_WIDTH_RPX,
        previewHeightRpx: PREVIEW_HEIGHT_RPX,
        themeKey: themeKey || 'morning',
        rankKey: rank.key,
        background: '#963B31',
        rank: rank,
        texts: texts,
        stars: buildStars(),
        halo: { cx: 540, cy: 662, innerRing: 189, dotsRing: 167, dots: 48, bands: [[204, 228, 0.185], [228, 250, 0.26], [250, 276, 0.20]], glow: [276, 346, 0.15] },
        frame: { x: 22, y: 22, w: 1036, h: 1396, color: 'rgba(255,205,160,0.31)' },
        divider: { x1: 56, y: 123, x2: 1024, color: 'rgba(255,205,155,0.46)' },
        card: { x: 56, y: 1054, w: 968, h: 332, r: 24, fill: '#FFF1D9', line: { x1: 100, y: 1265, x2: 700, color: 'rgba(109,45,35,0.345)' } },
        logo: { x: 56, y: 50, w: 44, h: 44, r: 13, fill: '#FFE0CC', img: { x: 62, y: 57, w: 32, h: 32, key: 'logo' } },
        fallbackTier: {
            key: 'none',
            top: FALLBACK_TIER.top,
            bottom: FALLBACK_TIER.bottom,
            ink: FALLBACK_TIER.ink,
            face: buildFace(FALLBACK_TIER.ink),
            badgeText: rgbStr(mix(FALLBACK_TIER.ink, [40, 24, 18], 0.46)),
        },
        qr: { block: { x: 728, y: 1090, w: 260, h: 260, r: 8, fill: '#FFFFFF' }, img: { x: 747, y: 1109, w: 222, h: 222, key: 'qr' } },
        badgeBox: {
            y: 866, h: 52, padX: 30, border: 3, r: 26,
            borderColor: '#FFF6E8', textKey: 'badge',
            topTint: 0.14, glossAlpha: 0.10,
            shadow: { color: 'rgba(50,12,10,0.47)', blur: 8, dy: 5 },
        },
        ctaArrow: { gap: 10, len: 25, head: 10, spread: 7, lw: 3.2, color: '#8B3628', cy: 1301.5 },
        mascot: {
            src: MASCOT_SRC,
            x: MASCOT_BOX.x, y: MASCOT_BOX.y, w: MASCOT_BOX.w, h: MASCOT_BOX.h,
            drawX: MASCOT_BOX.ax0, drawY: MASCOT_BOX.ay0, drawW: r2(MASCOT_BOX.assetW * MASCOT_BOX.s), drawH: r2(MASCOT_BOX.assetH * MASCOT_BOX.s),
            bodyY0: r2(BODY_Y0), bodyY1: r2(BODY_Y1), lumLo: LUM_LO, lumHi: LUM_HI,
            tier: {
                key: rank.key,
                top: topRgb, bottom: bottomRgb, ink: inkRgb,
                face: mix(inkRgb, [52, 30, 22], 0.42),
            },
            face: buildFace(inkRgb),
            decor: buildDecor(tier.tier.key, inkRgb),
        },
        images: [
            { key: 'mascot', src: MASCOT_SRC },
            { key: 'logo', src: LOGO_SRC },
            { key: 'qr', src: QR_SRC },
        ],
    };
}

module.exports = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    PREVIEW_WIDTH_RPX: PREVIEW_WIDTH_RPX,
    PREVIEW_HEIGHT_RPX: PREVIEW_HEIGHT_RPX,
    FONT_SANS: FONT_SANS,
    FONT_SERIF: FONT_SERIF,
    POSTER_COPY: POSTER_COPY,
    RANK_TIERS: RANK_TIERS,
    MASCOT_SRC: MASCOT_SRC,
    QR_SRC: QR_SRC,
    LOGO_SRC: LOGO_SRC,
    TAU: TAU,
    hexToRgb: hexToRgb,
    FALLBACK_TIER: FALLBACK_TIER,
    buildRankInfo: buildRankInfo,
    buildPosterLayout: buildPosterLayout,
};
