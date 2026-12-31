// 「羊年顺顺 · 新年海报」布局（1080×1440 设计坐标）
// 三套风格共用一套绘制管线，本模块只产出纯数据（文案 + 坐标 + 色值 + 矢量装饰原语），不依赖 wx / canvas。
//   morning 顺风封面：深枣红满版 + 中轴构图 + 光圈里的羊角便便，适合发朋友圈
//   streak  顺顺寄语：暖白信笺 + 左右分栏 + 信封折线与朱印「顺」，适合送给好友
//   month   新年盖章：暖杏平涂 + 横排标题 + 静态盖章格，适合发家庭群 / 同事小群
// 三款都保留段位换色（8 档段位色与装饰）、可选的「年度记录次数」行，以及共用的扫码区（小程序码）。

const WIDTH = 1080;
const HEIGHT = 1440;
const PREVIEW_WIDTH_RPX = 686; // 兼容旧预览换算（分享页实显尺寸由窗口预算决定）
const PREVIEW_HEIGHT_RPX = 915;

const FONT_SANS = '"PingFang SC", "Microsoft YaHei", sans-serif';
const FONT_SERIF = '"Songti SC", "Noto Serif CJK SC", STSong, SimSun, serif';

const MASCOT_SRC = '/assets/goat-new-year/poop-horns-home.png';
const QR_SRC = '/assets/annual/miniprogram-code.png';
const LOGO_SRC = '/assets/brand/app-mark.png';

const MASCOT_ASSET_W = 512;
const MASCOT_ASSET_H = 505;

// 文字垂直中心 → 字母基线 的经验比例（与 resolveText 的 cy + centerK × 字号一致）
const CENTER_K = 0.357;

// 海报固定文案（与个人数据无关的部分；称号 / 宣言 / 次数来自 buildShareModel 公开模型）
const POSTER_COPY = {
    brandLine: '拉了么 · 羊年顺顺',
    cta: '微信长按识别',
};

// 三种风格的共用配置：页面风格卡与海报布局读同一份，避免标签与版式分支漂移
const POSTER_STYLES = [
    {
        key: 'morning', label: '顺风封面', scene: '朋友圈', icon: 'halo', swatch: '#963B31',
        desc: '红金年报封面，适合发朋友圈',
    },
    {
        key: 'streak', label: '顺顺寄语', scene: '送好友', icon: 'letter', swatch: '#FFF9F1',
        desc: '暖白祝福信笺，适合送给好友',
    },
    {
        key: 'month', label: '新年盖章', scene: '家庭群', icon: 'stamp', swatch: '#F5E3C4',
        desc: '暖杏盖章纪念卡，适合发家庭群',
    },
];

function styleByKey(key) {
    for (let i = 0; i < POSTER_STYLES.length; i += 1) {
        if (POSTER_STYLES[i].key === key) {
            return POSTER_STYLES[i];
        }
    }
    return POSTER_STYLES[0];
}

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

// 段位图标 160 网格 → 便便素材主体（素材包围盒 74..425 × 69..423 对应网格 22..138 × 26..142）
const GRID = { bx0: 74, by0: 69, sx: 351 / 116, sy: 354 / 116 };
// 主体亮度 5% / 95% 分位（与设计脚本重着色公式同一常数）
const LUM_LO = 0.35686;
const LUM_HI = 0.44706;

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

function tierByKey(key) {
    for (let i = 0; i < RANK_TIERS.length; i += 1) {
        if (RANK_TIERS[i].key === key) {
            return { idx: i, tier: RANK_TIERS[i] };
        }
    }
    return { idx: 0, tier: RANK_TIERS[0] };
}

// 段位铭牌文案：只公开段位名（未定级简化，给信笺版与小图预览留出字宽）；不展示实时连续天数等个人数据
function buildRankInfo(rankKey) {
    const hit = typeof rankKey === 'string' ? tierByKey(rankKey) : { idx: 0, tier: RANK_TIERS[0] };
    const tier = hit.tier;
    const badge = hit.idx === 0 ? '段位 · 未定级' : '段位 · ' + tier.name;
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

// 铭牌文字与内芯：文字取段位 ink 再压深（与深棕混合 78%），内芯渐变向白色提亮（top 60% / bottom 40%），
// 使 8 档段位与降级配色的铭牌在文字覆盖区域（含渐变最深处）WCAG 对比度均 ≥ 4.5:1（实测最低 ≈5.7:1）。
const BADGE_TEXT_DARK = [34, 20, 14];
const BADGE_TEXT_MIX = 0.78;
const BADGE_TOP_TINT = 0.60;
const BADGE_BOTTOM_TINT = 0.40;

function badgeInk(inkRgb) {
    return rgbStr(mix(inkRgb, BADGE_TEXT_DARK, BADGE_TEXT_MIX));
}

/* ---------------- 素材坐标变换（按每个版式的素材盒缩放） ---------------- */

// ax0/ay0：素材左上角在海报上的位置；s：素材缩放（海报宽 / 512）
function makeXf(ax0, ay0, s) {
    const gridScale = (GRID.sx + GRID.sy) / 2;
    return {
        ax0: ax0,
        ay0: ay0,
        s: s,
        map: function (ax, ay) {
            return [ax0 + ax * s, ay0 + ay * s];
        },
        gridPoint: function (ix, iy) {
            return [
                ax0 + (GRID.bx0 + (ix - 22) * GRID.sx) * s,
                ay0 + (GRID.by0 + (iy - 26) * GRID.sy) * s,
            ];
        },
        gridLen: function (v) {
            return v * gridScale * s;
        },
    };
}

/* ---------------- 便便矢量装饰原语（按 xf 换算到海报坐标） ---------------- */

function ringPrim(xf, ix, iy, rx, ry, color, lw, alpha) {
    const p = xf.gridPoint(ix, iy);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(xf.gridLen(rx)), ry: r2(xf.gridLen(ry)), stroke: true, color: rgba(color, alpha), lw: r2(xf.gridLen(lw)) };
}

function dotPrim(xf, ix, iy, r, color, alpha) {
    const p = xf.gridPoint(ix, iy);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(xf.gridLen(r)), ry: r2(xf.gridLen(r)), stroke: false, color: rgba(color, alpha) };
}

function assetDotPrim(xf, ax, ay, r, color, alpha) {
    const p = xf.map(ax, ay);
    return { k: 'ellipse', cx: r2(p[0]), cy: r2(p[1]), rx: r2(r * xf.s), ry: r2(r * xf.s), stroke: false, color: rgba(color, alpha) };
}

function assetArcPrim(xf, box, startDeg, endDeg, color, lw, alpha) {
    const cx = (box[0] + box[2]) / 2;
    const cy = (box[1] + box[3]) / 2;
    const p = xf.map(cx, cy);
    return {
        k: 'arc',
        cx: r2(p[0]),
        cy: r2(p[1]),
        rx: r2((box[2] - box[0]) / 2 * xf.s),
        ry: r2((box[3] - box[1]) / 2 * xf.s),
        a0: deg(startDeg),
        a1: deg(endDeg),
        color: rgba(color, alpha),
        lw: r2(lw * xf.s),
    };
}

function assetLinePrim(xf, p0, p1, color, lw, alpha) {
    const a = xf.map(p0[0], p0[1]);
    const b = xf.map(p1[0], p1[1]);
    return { k: 'line', x1: r2(a[0]), y1: r2(a[1]), x2: r2(b[0]), y2: r2(b[1]), color: rgba(color, alpha), lw: r2(lw * xf.s) };
}

function sparklePrim(xf, ix, iy, r, color, alpha) {
    const p = xf.gridPoint(ix, iy);
    return { k: 'sparkle', cx: r2(p[0]), cy: r2(p[1]), r: r2(xf.gridLen(r)), color: rgba(color, alpha) };
}

function star5Prim(xf, ix, iy, r, color, alpha) {
    const p = xf.gridPoint(ix, iy);
    return { k: 'star5', cx: r2(p[0]), cy: r2(p[1]), r: r2(xf.gridLen(r)), color: rgba(color, alpha) };
}

const CREAM_GLOW = [255, 250, 226];
const WHITE = [255, 255, 255];

// 各段位的便便装饰：与 gen-rank-icons.py 的段位图标造型一一对应（位置按图标网格换算，避开表情）
function buildDecor(tierKey, inkRgb, xf) {
    if (tierKey === 'bronze') {
        return [ringPrim(xf, 80, 134.5, 47, 7.5, inkRgb, 1.9, 125 / 255)];
    }
    if (tierKey === 'silver') {
        return [
            ringPrim(xf, 80, 132, 50, 10, inkRgb, 3.0, 190 / 255),
            assetArcPrim(xf, [150, 245, 240, 320], 170, 255, WHITE, 10, 205 / 255),
        ];
    }
    if (tierKey === 'gold') {
        return [
            sparklePrim(xf, 118, 84, 12, CREAM_GLOW, 1),
            sparklePrim(xf, 38, 92, 9, CREAM_GLOW, 0.92),
            sparklePrim(xf, 116, 108, 6.5, CREAM_GLOW, 0.84),
        ];
    }
    if (tierKey === 'platinum') {
        return [
            ringPrim(xf, 80, 132, 52, 11, inkRgb, 3.2, 215 / 255),
            ringPrim(xf, 80, 132, 42, 8, WHITE, 2.4, 225 / 255),
            assetArcPrim(xf, [140, 200, 240, 300], 180, 268, WHITE, 12, 235 / 255),
        ];
    }
    if (tierKey === 'diamond') {
        return [
            assetLinePrim(xf, [198, 386], [270, 354], WHITE, 7.0, 210 / 255),
            assetLinePrim(xf, [270, 354], [340, 386], WHITE, 7.0, 210 / 255),
            assetLinePrim(xf, [270, 354], [262, 414], WHITE, 5.5, 145 / 255),
            assetLinePrim(xf, [270, 354], [232, 408], WHITE, 4.5, 110 / 255),
            sparklePrim(xf, 110, 68, 12, WHITE, 250 / 255),
            sparklePrim(xf, 34, 84, 7, WHITE, 200 / 255),
        ];
    }
    if (tierKey === 'star') {
        return [
            ringPrim(xf, 80, 118, 70, 16, [255, 252, 235], 3.0, 130 / 255),
            star5Prim(xf, 126, 42, 12, CREAM_GLOW, 1),
            star5Prim(xf, 38, 62, 8, CREAM_GLOW, 220 / 255),
        ];
    }
    if (tierKey === 'king') {
        const crown = [[52, 24], [62, 38], [72, 20], [80, 38], [88, 20], [98, 38], [108, 24], [104, 44], [56, 44]];
        const points = crown.map(function (pt) {
            const p = xf.gridPoint(pt[0], pt[1]);
            return [r2(p[0]), r2(p[1])];
        });
        return [
            { k: 'poly', points: points, fill: rgbStr([250, 228, 168]), stroke: rgbStr([165, 116, 31]), lw: r2(xf.gridLen(2.0)) },
            dotPrim(xf, 80, 35, 5.0, [226, 179, 74], 1),
            dotPrim(xf, 28, 46, 4, CREAM_GLOW, 200 / 255),
            dotPrim(xf, 132, 72, 5, CREAM_GLOW, 180 / 255),
            dotPrim(xf, 24, 116, 3.4, CREAM_GLOW, 160 / 255),
            dotPrim(xf, 136, 118, 3.4, CREAM_GLOW, 160 / 255),
            ringPrim(xf, 80, 132, 52, 11, inkRgb, 3.0, 1),
        ];
    }
    return [];
}

// 表情：两只眼睛 + 上扬微笑（素材坐标换到海报坐标），颜色取段位 ink 压深
function buildFace(inkRgb, xf) {
    const face = mix(inkRgb, [52, 30, 22], 0.42);
    const fc = rgbStr(face);
    const eye1 = xf.map(202.5, 290.5);
    const eye2 = xf.map(309.5, 279.0);
    const smile = xf.map(268.8, 306.4);
    return [
        { k: 'ellipse', cx: r2(eye1[0]), cy: r2(eye1[1]), rx: r2(14.4 * xf.s), ry: r2(14.4 * xf.s), stroke: false, color: fc },
        { k: 'ellipse', cx: r2(eye2[0]), cy: r2(eye2[1]), rx: r2(13.8 * xf.s), ry: r2(13.8 * xf.s), stroke: false, color: fc },
        { k: 'arc', cx: r2(smile[0]), cy: r2(smile[1]), rx: r2(26 * xf.s), ry: r2(13.5 * xf.s), a0: deg(3), a1: deg(177), color: fc, lw: r2(12.8 * xf.s) },
    ];
}

/* ---------------- 公共区块 ---------------- */

const QR_SPEC = {
    block: { x: 716, y: 1076, w: 288, h: 288, r: 12, fill: '#FFFFFF' },
    img: { x: 736, y: 1096, w: 248, h: 248, key: 'qr' },
};

function badgeBoxAt(cx, y, shadowColor) {
    return {
        cx: cx, y: y, h: 56, padX: 24, border: 3, r: 28,
        borderColor: '#FFF6E8', textKey: 'badge',
        topTint: BADGE_TOP_TINT, bottomTint: BADGE_BOTTOM_TINT, glossAlpha: 0.10,
        shadow: { color: shadowColor, blur: 8, dy: 5 },
    };
}

function badgeTextSpec(key, value, box, o) {
    const size = o.size || 32;
    const centerY = box.y + box.h / 2;
    return textSpec(key, value, Object.assign({}, o, {
        size: size,
        x: box.cx,
        y: r2(centerY + CENTER_K * size),
        cy: r2(centerY),
        align: 'center',
    }));
}

function cardFor(fill) {
    return { x: 56, y: 1056, w: 968, h: 328, r: 24, fill: fill };
}

function cardTextSpecs(copy, colors, serifTitle) {
    return [
        textSpec('cardTitle', copy.title, {
            x: 96, y: 1166, size: 48, weight: 900, serif: serifTitle, color: colors.title,
            tracking: -0.3, align: 'left', maxW: 580, minSize: 34, group: 'card',
        }),
        textSpec('cardLine', copy.line, {
            x: 96, y: 1226, size: 32, weight: 400, color: colors.line,
            tracking: 0.6, align: 'left', maxW: 580, minSize: 24, group: 'card',
        }),
        textSpec('cta', POSTER_COPY.cta, {
            x: 96, y: 1300, size: 32, weight: 600, color: colors.cta,
            tracking: 2.2, align: 'left', maxW: 500, minSize: 24, group: 'card',
        }),
    ];
}

function ctaArrowFor(color) {
    return { gap: 12, len: 30, head: 11, spread: 8, lw: 3.6, color: color, cy: 1290 };
}

function logoFor(fill) {
    return { x: 56, y: 50, w: 44, h: 44, r: 13, fill: fill, img: { x: 62, y: 57, w: 32, h: 32, key: 'logo' } };
}

function brandText(color) {
    return textSpec('brand', POSTER_COPY.brandLine, { x: 113, y: 84, size: 28, weight: 600, color: color, tracking: 2.5, align: 'left', group: 'header' });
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
        group: o.group || 'top',
    };
    if (o.shadow) {
        spec.shadow = o.shadow;
    }
    if (o.maxW !== undefined) {
        // 限宽缩字：字体回退导致更宽时按 maxW 逐步缩小，并以 cy + centerK×字号 维持垂直中心
        spec.maxW = o.maxW;
        spec.minSize = o.minSize || Math.round(o.size * 0.6);
        spec.cy = o.cy !== undefined ? o.cy : r2(o.y - CENTER_K * o.size);
        spec.centerK = CENTER_K;
    } else if (o.cy !== undefined) {
        spec.cy = o.cy;
        spec.centerK = CENTER_K;
    }
    return spec;
}

// 便便素材盒（x, y 为素材左上角；宽按素材 512 等比换算高）
function buildMascot(rank, box, glow) {
    const s = box.w / MASCOT_ASSET_W;
    const drawW = box.w;
    const drawH = r2(MASCOT_ASSET_H * s);
    const rx = Math.floor(box.x);
    const ry = Math.floor(box.y);
    const rw = Math.ceil(box.x + drawW) - rx;
    const rh = Math.ceil(box.y + drawH) - ry;
    const xf = makeXf(box.x, box.y, s);
    const inkRgb = hexToRgb(rank.ink);
    const topRgb = hexToRgb(rank.top);
    const bottomRgb = hexToRgb(rank.bottom);
    const tier = tierByKey(rank.key).tier;
    return {
        src: MASCOT_SRC,
        // x/y/w/h：取像素与合成区域（整数，覆盖素材绘制范围）
        x: rx, y: ry, w: rw, h: rh,
        drawX: box.x, drawY: box.y, drawW: drawW, drawH: drawH,
        bodyY0: r2(box.y + 69 * s),
        bodyY1: r2(box.y + 423 * s),
        lumLo: LUM_LO,
        lumHi: LUM_HI,
        tier: {
            key: rank.key,
            top: topRgb, bottom: bottomRgb, ink: inkRgb,
            face: mix(inkRgb, [52, 30, 22], 0.42),
        },
        face: buildFace(inkRgb, xf),
        decor: buildDecor(tier.key, inkRgb, xf),
        glow: glow || null,
    };
}

function assemble(style, rank, xf, parts) {
    return Object.assign({
        version: 3,
        width: WIDTH,
        height: HEIGHT,
        previewWidthRpx: PREVIEW_WIDTH_RPX,
        previewHeightRpx: PREVIEW_HEIGHT_RPX,
        themeKey: style.key,
        styleKey: style.key,
        style: { key: style.key, label: style.label, scene: style.scene, swatch: style.swatch, icon: style.icon },
        rankKey: rank.key,
        rank: rank,
        fallbackTier: {
            key: 'none',
            top: FALLBACK_TIER.top,
            bottom: FALLBACK_TIER.bottom,
            ink: FALLBACK_TIER.ink,
            face: buildFace(FALLBACK_TIER.ink, xf),
            badgeText: badgeInk(FALLBACK_TIER.ink),
        },
        images: [
            { key: 'mascot', src: MASCOT_SRC },
            { key: 'logo', src: LOGO_SRC },
            { key: 'qr', src: QR_SRC },
        ],
    }, parts);
}

/* ---------------- 一、顺风封面（朋友圈 · 红金满版中轴） ---------------- */

function buildMorning(ctx) {
    const m = ctx.m;
    const rank = ctx.rank;
    const palette = {
        background: ['#792A21', '#963B31'],
        main: '#FFF1D4', aux: '#FFE0BD', decor: '#F6C383', decor2: '#FFCD91',
        card: '#FFF1D9', cardText: '#6D2D23',
    };
    const box = { x: 324, y: 432, w: 432 };
    const xf = makeXf(box.x, box.y, box.w / MASCOT_ASSET_W);
    const badgeBox = badgeBoxAt(540, 864, 'rgba(50,12,10,0.47)');
    const texts = [
        brandText('#FFE1B1'),
        textSpec('kicker', '2026 · 我的顺风年报', {
            x: 540, y: 188, size: 30, weight: 600, color: '#FFCD91', tracking: 6.4, align: 'center',
            maxW: 760, minSize: 24, group: 'top',
        }),
        textSpec('title', ctx.title, {
            x: 540, y: 330, size: 122, weight: 900, serif: true, color: '#FFF1D4', tracking: -1, align: 'center',
            shadow: { color: 'rgba(92,28,24,0.59)', blur: 3, dx: 0, dy: 6 },
            maxW: 888, minSize: 76, group: 'top',
        }),
        textSpec('subtitle', ctx.line, {
            x: 540, y: 408, size: 34, weight: 400, color: '#FFE0BD', tracking: 0.6, align: 'center',
            maxW: 864, minSize: 24, group: 'top',
        }),
        badgeTextSpec('badge', rank.badge, badgeBox, { weight: 600, color: ctx.badgeTextColor, tracking: 1.4, maxW: 820, minSize: 22, group: 'badge' }),
        textSpec('greeting', '2027，愿你一路顺风。', {
            x: 540, y: 974, size: 52, weight: 900, serif: true, color: '#FFDBAC', tracking: 2.4, align: 'center',
            shadow: { color: 'rgba(95,30,24,0.43)', blur: 2, dx: 0, dy: 3 },
            maxW: 900, minSize: 38, group: 'post',
        }),
    ];
    if (ctx.hasCount) {
        texts.push(textSpec('count', ctx.countText, {
            x: 540, y: 1024, size: 32, weight: 500, color: 'rgba(255,226,190,0.90)', tracking: 1, align: 'center',
            maxW: 880, minSize: 24, group: 'post',
        }));
    }
    texts.push.apply(texts, cardTextSpecs(
        { title: '你是哪只顺顺羊？', line: '来「拉了么」记下每一次。' },
        { title: '#6D2D23', line: 'rgba(109,45,35,0.86)', cta: '#8B3628' },
        true
    ));

    return assemble(ctx.style, rank, xf, {
        palette: palette,
        background: {
            kind: 'cover',
            stops: [[0, '#792A21'], [0.34, '#852F27'], [0.62, '#8F352C'], [1, '#963B31']],
            side: '128,41,37',
            glow: { cx: 540, cy: 645, r: 540, inner: 'rgba(196,84,58,0.20)', outer: 'rgba(196,84,58,0)' },
        },
        pattern: 'dots',
        paper: null,
        decorBack: [],
        frame: { x: 22, y: 22, w: 1036, h: 1396, color: 'rgba(255,205,160,0.31)' },
        divider: { x1: 56, y: 122, x2: 1024, color: 'rgba(255,205,155,0.46)' },
        halo: {
            cx: 540, cy: 645, innerRing: 178, dotsRing: 157, dots: 44,
            bands: [[192, 214, 0.185], [214, 235, 0.26], [235, 259, 0.20]],
            glow: [259, 325, 0.15],
        },
        stars: [
            { cx: 214, cy: 540, r: 26, color: rgba([246, 195, 131], 250 / 255) },
            { cx: 870, cy: 486, r: 16, color: rgba([246, 195, 131], 245 / 255) },
        ],
        logo: logoFor('#FFE0CC'),
        texts: texts,
        card: cardFor('#FFF1D9'),
        qr: QR_SPEC,
        ctaArrow: ctaArrowFor('#8B3628'),
        badgeBox: badgeBox,
        mascot: buildMascot(rank, box, {
            cx: 540, cy: 646, r0: 40, r1: 236,
            inner: 'rgba(255,214,168,0.22)', outer: 'rgba(255,214,168,0)',
        }),
    });
}

/* ---------------- 二、顺顺寄语（送好友 · 暖白信笺左右分栏） ---------------- */

function buildStreak(ctx) {
    const m = ctx.m;
    const rank = ctx.rank;
    const palette = {
        background: ['#F3E6D8', '#FFF9F1'],
        main: '#4C3127', aux: '#6D5044', decor: '#A24E3C', decor2: '#D6AE74',
        card: '#F8EBDD', cardText: '#4C3127',
    };
    const box = { x: 92, y: 462, w: 366 };
    const xf = makeXf(box.x, box.y, box.w / MASCOT_ASSET_W);
    const badgeBox = badgeBoxAt(275, 832, 'rgba(96,60,40,0.30)');
    const seal = { x: 902, y: 186, w: 84, h: 84 };
    const sealCx = seal.x + seal.w / 2;
    const sealCy = seal.y + seal.h / 2;
    const texts = [
        brandText('#6D5044'),
        textSpec('kicker', '从 2026 寄给你', {
            x: 104, y: 236, size: 30, weight: 600, color: '#A24E3C', tracking: 3.6, align: 'left',
            maxW: 400, minSize: 24, group: 'top',
        }),
        textSpec('title', ctx.title, {
            x: 486, y: 426, size: 76, weight: 700, serif: true, color: '#4C3127', tracking: 0, align: 'left',
            maxW: 478, minSize: 50, group: 'top',
        }),
        textSpec('subtitle', ctx.line, {
            x: 486, y: 510, size: 32, weight: 400, color: '#6D5044', tracking: 0.4, align: 'left',
            maxW: 478, minSize: 24, group: 'top',
        }),
        textSpec('seal', '顺', {
            x: r2(sealCx), y: r2(sealCy + CENTER_K * 44), cy: r2(sealCy), size: 44, weight: 900, serif: true,
            color: '#FFF9F1', tracking: 0, align: 'center', group: 'decor',
        }),
        badgeTextSpec('badge', rank.badge, badgeBox, { weight: 600, color: ctx.badgeTextColor, tracking: 1.4, maxW: 360, minSize: 22, group: 'badge' }),
        textSpec('greeting1', '2027，愿你每天', {
            x: 486, y: 642, size: 50, weight: 900, serif: true, color: '#A24E3C', tracking: 1.5, align: 'left',
            maxW: 478, minSize: 36, group: 'post',
        }),
        textSpec('greeting2', '都顺一点。', {
            x: 486, y: 708, size: 50, weight: 900, serif: true, color: '#A24E3C', tracking: 1.5, align: 'left',
            maxW: 478, minSize: 36, group: 'post',
        }),
    ];
    if (ctx.hasCount) {
        texts.push(textSpec('count', ctx.countText, {
            x: 486, y: 774, size: 32, weight: 500, color: '#6D5044', tracking: 0.8, align: 'left',
            maxW: 478, minSize: 24, group: 'post',
        }));
    }
    texts.push.apply(texts, cardTextSpecs(
        { title: '把顺顺带回家', line: '来「拉了么」记录日常。' },
        { title: '#4C3127', line: '#6D5044', cta: '#A24E3C' },
        true
    ));

    return assemble(ctx.style, rank, xf, {
        palette: palette,
        background: { kind: 'solid', color: '#F3E6D8' },
        pattern: '',
        paper: { x: 56, y: 148, w: 968, h: 870, r: 28, fill: '#FFF9F1', shadow: { color: 'rgba(96,60,40,0.16)', blur: 24, dy: 10 } },
        decorBack: [
            // 信封折线（落在信笺左上留白，写法如一个开口向下的信封盖）
            { k: 'polyline', points: [[104, 288], [275, 398], [446, 288]], color: 'rgba(162,78,60,0.22)', lw: 3, cap: 'round' },
            // 小朱印「顺」（字在 texts 的 seal 节点）
            { k: 'roundRect', x: seal.x, y: seal.y, w: seal.w, h: seal.h, r: 16, fill: '#A24E3C' },
            { k: 'roundRect', x: seal.x + 9, y: seal.y + 9, w: seal.w - 18, h: seal.h - 18, r: 10, stroke: 'rgba(255,249,241,0.58)', lw: 2.4 },
        ],
        frame: null,
        divider: null,
        halo: null,
        stars: [],
        logo: logoFor('#FFF9F1'),
        texts: texts,
        card: cardFor('#F8EBDD'),
        qr: QR_SPEC,
        ctaArrow: ctaArrowFor('#A24E3C'),
        badgeBox: badgeBox,
        mascot: buildMascot(rank, box, null),
    });
}

/* ---------------- 三、新年盖章（家庭群 · 暖杏平涂 + 静态盖章格） ---------------- */

// 静态盖章格：7 列 × 4 行，固定图案（'S' 为朱红「顺」章格），格子数量/位置/深浅与个人记录无关
const STAMP_PATTERN = [1, 0, 1, 0, 2, 0, 1, 0, 2, 1, 1, 0, 1, 'S', 1, 1, 0, 2, 1, 0, 2, 2, 0, 1, 0, 1, 2, 1];
const STAMP_GRID = { x: 92, y: 482, cell: 46, gap: 12, cols: 7 };

function buildStampGrid() {
    const list = [];
    for (let i = 0; i < STAMP_PATTERN.length; i += 1) {
        const col = i % STAMP_GRID.cols;
        const row = Math.floor(i / STAMP_GRID.cols);
        const x = STAMP_GRID.x + col * (STAMP_GRID.cell + STAMP_GRID.gap);
        const y = STAMP_GRID.y + row * (STAMP_GRID.cell + STAMP_GRID.gap);
        const v = STAMP_PATTERN[i];
        if (v === 'S') {
            list.push({ k: 'roundRect', x: x, y: y, w: STAMP_GRID.cell, h: STAMP_GRID.cell, r: 12, fill: '#9D3E31' });
        } else if (v === 0) {
            list.push({ k: 'roundRect', x: x, y: y, w: STAMP_GRID.cell, h: STAMP_GRID.cell, r: 10, fill: 'rgba(255,246,232,0.55)', stroke: 'rgba(183,136,81,0.42)', lw: 2 });
        } else if (v === 1) {
            list.push({ k: 'roundRect', x: x, y: y, w: STAMP_GRID.cell, h: STAMP_GRID.cell, r: 10, fill: 'rgba(183,136,81,0.22)', stroke: 'rgba(183,136,81,0.38)', lw: 2 });
        } else {
            list.push({ k: 'roundRect', x: x, y: y, w: STAMP_GRID.cell, h: STAMP_GRID.cell, r: 10, fill: 'rgba(183,136,81,0.48)' });
        }
    }
    return list;
}

function buildMonth(ctx) {
    const m = ctx.m;
    const rank = ctx.rank;
    const palette = {
        background: ['#F5E3C4', '#F5E3C4'],
        main: '#462B1D', aux: '#694B35', decor: '#9D3E31', decor2: '#B78851',
        card: '#FFF6E8', cardText: '#462B1D',
    };
    const box = { x: 585, y: 432, w: 390 };
    const xf = makeXf(box.x, box.y, box.w / MASCOT_ASSET_W);
    const badgeBox = badgeBoxAt(780, 832, 'rgba(70,43,29,0.32)');
    const textSpecs = [
        brandText('#694B35'),
        textSpec('kicker', '给 2026 盖个章', {
            x: 92, y: 182, size: 30, weight: 600, color: '#9D3E31', tracking: 3.6, align: 'left',
            maxW: 500, minSize: 24, group: 'top',
        }),
        textSpec('title', ctx.title, {
            x: 92, y: 318, size: 104, weight: 800, serif: false, color: '#462B1D', tracking: 0, align: 'left',
            maxW: 896, minSize: 64, group: 'top',
        }),
        textSpec('subtitle', ctx.line, {
            x: 92, y: 390, size: 34, weight: 400, color: '#694B35', tracking: 0.4, align: 'left',
            maxW: 896, minSize: 26, group: 'top',
        }),
        textSpec('stamp', '顺', {
            x: r2(STAMP_GRID.x + 6 * (STAMP_GRID.cell + STAMP_GRID.gap) + STAMP_GRID.cell / 2),
            y: r2(STAMP_GRID.y + (STAMP_GRID.cell + STAMP_GRID.gap) + STAMP_GRID.cell / 2 + CENTER_K * 30),
            cy: r2(STAMP_GRID.y + (STAMP_GRID.cell + STAMP_GRID.gap) + STAMP_GRID.cell / 2),
            size: 30, weight: 900, serif: true, color: '#FFF6E8', tracking: 0, align: 'center', group: 'decor',
        }),
        textSpec('stampYear', '2026 → 2027', {
            x: 92, y: 736, size: 28, weight: 600, color: '#694B35', tracking: 2.4, align: 'left',
            maxW: 438, minSize: 22, group: 'decor',
        }),
        badgeTextSpec('badge', rank.badge, badgeBox, { weight: 600, color: ctx.badgeTextColor, tracking: 1.4, maxW: 380, minSize: 22, group: 'badge' }),
        textSpec('greeting', '2027，愿日子顺顺当当。', {
            x: 92, y: 960, size: 50, weight: 900, serif: true, color: '#9D3E31', tracking: 1.2, align: 'left',
            maxW: 896, minSize: 36, group: 'post',
        }),
    ];
    if (ctx.hasCount) {
        textSpecs.push(textSpec('count', ctx.countText, {
            x: 92, y: 1016, size: 32, weight: 500, color: '#694B35', tracking: 0.8, align: 'left',
            maxW: 700, minSize: 24, group: 'post',
        }));
    }
    textSpecs.push.apply(textSpecs, cardTextSpecs(
        { title: '一起盖个顺顺章', line: '来「拉了么」记下日常。' },
        { title: '#462B1D', line: '#694B35', cta: '#9D3E31' },
        true
    ));

    return assemble(ctx.style, rank, xf, {
        palette: palette,
        background: { kind: 'solid', color: '#F5E3C4' },
        pattern: '',
        paper: null,
        decorBack: buildStampGrid(),
        frame: null,
        divider: null,
        halo: null,
        stars: [],
        logo: logoFor('#FFF6E8'),
        texts: textSpecs,
        card: cardFor('#FFF6E8'),
        qr: QR_SPEC,
        ctaArrow: ctaArrowFor('#9D3E31'),
        badgeBox: badgeBox,
        mascot: buildMascot(rank, box, null),
    });
}

// publicModel 来自 buildShareModel（公开字段白名单，含 rankKey）；themeKey 为 morning / streak / month
// 保留第三参仅为兼容旧调用（忽略，不再接受绕过白名单的实时段位数据）；未知主题回退 morning
function buildPosterLayout(publicModel, themeKey, rankInput) {
    const m = publicModel || {};
    const style = styleByKey(themeKey);
    const rank = buildRankInfo(m.rankKey);
    const inkRgb = hexToRgb(rank.ink);
    const countText = typeof m.countText === 'string' && m.countText.length > 0 ? m.countText : '';
    const ctx = {
        m: m,
        style: style,
        rank: rank,
        inkRgb: inkRgb,
        badgeTextColor: badgeInk(inkRgb),
        title: typeof m.title === 'string' ? m.title : '',
        line: typeof m.line === 'string' ? m.line : '',
        hasCount: countText.length > 0,
        countText: countText,
    };
    if (style.key === 'streak') {
        return buildStreak(ctx);
    }
    if (style.key === 'month') {
        return buildMonth(ctx);
    }
    return buildMorning(ctx);
}

module.exports = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    PREVIEW_WIDTH_RPX: PREVIEW_WIDTH_RPX,
    PREVIEW_HEIGHT_RPX: PREVIEW_HEIGHT_RPX,
    FONT_SANS: FONT_SANS,
    FONT_SERIF: FONT_SERIF,
    POSTER_COPY: POSTER_COPY,
    POSTER_STYLES: POSTER_STYLES,
    RANK_TIERS: RANK_TIERS,
    MASCOT_SRC: MASCOT_SRC,
    QR_SRC: QR_SRC,
    LOGO_SRC: LOGO_SRC,
    TAU: TAU,
    hexToRgb: hexToRgb,
    styleByKey: styleByKey,
    FALLBACK_TIER: FALLBACK_TIER,
    buildRankInfo: buildRankInfo,
    buildPosterLayout: buildPosterLayout,
};
