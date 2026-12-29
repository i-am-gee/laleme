#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
羊年顺顺 · 段位便便朋友圈海报（1080×1440）生成脚本

以设计基准海报（羊年顺顺-朋友圈海报.png）为版式与视觉风格蓝本：
  顶部品牌栏 → 眉题 → 大标题 → 副标题 → 光圈里的羊角便便 → 段位铭牌
  → 祝福语 → 底部米纸卡片（CTA + 小程序码）

本轮改造的唯一核心：
  光圈里的羊角便便不再是固定棕色，而是按 utils/rank.js 的段位体系换色，
  并与 gen-rank-icons.py 的 PALETTE 保持同一套色值（top / bottom / ink），
  装饰物（底线环 / 镜面 / 四角星 / 双环 / 切面 / 星轨 / 皇冠）与段位图标一一对应，
  海报下方新增同色「段位铭牌」，让「段位 ↔ 颜色」的对应关系在版面上显式、统一。

用法：
  python3 gen-annual-rank-posters.py            # 生成 8 个段位海报 + 总览图
  python3 gen-annual-rank-posters.py diamond    # 只生成指定段位
"""
import os
import sys
import math
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52"
MP_ASSETS = os.path.join(ROOT, "laleme-miniprogram", "assets")
OUT_DIR = os.path.join(ROOT, "docs", "annual-rank-posters")

SONG = "/System/Library/Fonts/Supplemental/Songti.ttc"
PINGFANG = (
    "/System/Library/AssetsV2/com_apple_MobileAsset_Font8/"
    "86ba2c91f017a3749571a82f2c6d890ac7ffb2fb.asset/AssetData/PingFang.ttc"
)
SONG_BLACK, SONG_BOLD = 0, 1
PF_REGULAR, PF_MEDIUM, PF_SEMIBOLD = 3, 7, 11

W, H = 1080, 1440

# ---------------------------------------------------------------------------
# 段位表：色值与装饰严格对齐 gen-rank-icons.py 的 PALETTE 与 utils/rank.js 的 TIERS
# ---------------------------------------------------------------------------
TIERS = [
    dict(key="none", name="未定级", days=0,
         top=(216, 196, 172), bottom=(158, 124, 94), ink=(122, 92, 68),
         rule=None,
         badge="段位 · 未定级 · 记满 3 天晋级青铜"),
    dict(key="bronze", name="倔强青铜大屎", days=3,
         top=(206, 158, 118), bottom=(128, 84, 52), ink=(112, 71, 43),
         rule="ring",
         badge="段位 · 倔强青铜大屎 · 连续 3 天"),
    dict(key="silver", name="秩序白银大屎", days=7,
         top=(233, 237, 240), bottom=(150, 156, 163), ink=(133, 139, 146),
         rule="ring+shine",
         badge="段位 · 秩序白银大屎 · 连续 7 天"),
    dict(key="gold", name="荣耀黄金大屎", days=10,
         top=(246, 214, 140), bottom=(172, 121, 40), ink=(155, 108, 33),
         rule="sparkle",
         badge="段位 · 荣耀黄金大屎 · 连续 10 天"),
    dict(key="platinum", name="尊贵铂金大屎", days=14,
         top=(242, 247, 248), bottom=(158, 172, 178), ink=(141, 155, 162),
         rule="ring2+shine",
         badge="段位 · 尊贵铂金大屎 · 连续 14 天"),
    dict(key="diamond", name="永恒钻石大屎", days=21,
         top=(223, 244, 253), bottom=(124, 180, 208), ink=(108, 163, 190),
         rule="facet",
         badge="段位 · 永恒钻石大屎 · 连续 21 天"),
    dict(key="star", name="至尊星耀大屎", days=30,
         top=(215, 196, 246), bottom=(133, 104, 194), ink=(118, 90, 176),
         rule="orbit",
         badge="段位 · 至尊星耀大屎 · 连续 30 天"),
    dict(key="king", name="最强王者大屎", days=60,
         top=(250, 226, 168), bottom=(186, 133, 40), ink=(165, 116, 31),
         rule="crown",
         badge="段位 · 最强王者大屎 · 连续 60 天"),
]

# 基准海报文案（与设计基准逐字一致）
COPY = dict(
    brand="拉了么 · 羊年顺顺",
    year="2026 打卡年报",
    kicker="我的羊年称号",
    title="晨间顺风羊",
    subtitle="新一天还没过半，我已经顺起来了。",
    greeting="愿你新年，事事顺顺！",
    card_title="你是哪只顺顺羊？",
    card_line="来「拉了么」记下每一次。",
    cta="微信长按识别",
    logo_text="拉了么",
    symbol_text="羊年顺顺",
)

# 基准色板（取自设计基准海报）
C_TITLE = (255, 241, 212, 255)
C_SUBTITLE = (255, 224, 189, 255)
C_KICKER = (255, 205, 145, 255)
C_GREET = (255, 219, 172, 255)
C_HEAD = (255, 225, 177, 255)
C_CARD = (255, 241, 217)
C_CARD_TITLE = (109, 45, 35, 255)
C_CARD_LINE = (105, 55, 41, 255)
C_CARD_CTA = (139, 54, 40, 255)
C_CREAM = (255, 248, 236, 255)
C_GOLD_HI = (250, 232, 192)
C_HALO = (255, 150, 100)
C_STAR = (246, 195, 131)


# ---------------------------------------------------------------------------
# 基础工具
# ---------------------------------------------------------------------------
def clamp(v, lo=0.0, hi=1.0):
    return np.clip(v, lo, hi)


def smoothstep(e0, e1, x):
    t = clamp((x - e0) / (e1 - e0))
    return t * t * (3 - 2 * t)


def lerp_color(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def mix(c1, c2, t):
    return tuple(int(round(c1[i] * (1 - t) + c2[i] * t)) for i in range(3))


def hexc(c):
    return "#%02X%02X%02X" % (c[0], c[1], c[2])


def load_font(path, index, size):
    return ImageFont.truetype(path, size, index=index)


def text_sprite(text, font, fill, tracking=0.0):
    """把带字距的文字渲染成紧贴墨迹的 RGBA 精灵，返回 (sprite, w, h)。"""
    chars = list(text)
    advances = [font.getlength(ch) for ch in chars]
    total = sum(advances) + tracking * (len(chars) - 1)
    pad = 24
    asc, desc = font.getmetrics()
    lh = asc + desc
    img = Image.new("RGBA", (int(math.ceil(total)) + pad * 2, lh + pad * 2), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    x = pad
    for ch, adv in zip(chars, advances):
        d.text((x, pad + asc), ch, font=font, fill=fill, anchor="ls")
        x += adv + tracking
    bb = img.getchannel("A").getbbox()
    if bb is None:
        return Image.new("RGBA", (1, 1), (0, 0, 0, 0)), 0, 0
    bb = (max(0, bb[0] - 1), max(0, bb[1] - 1), min(img.width, bb[2] + 1), min(img.height, bb[3] + 1))
    return img.crop(bb), bb[2] - bb[0], bb[3] - bb[1]


def paste_sprite(canvas, sprite, left=None, top=None, right=None, bottom=None,
                 center_x=None, center_y=None, shadow=None):
    """按锚点把精灵贴到画布。shadow=(dx,dy,blur,color) 时先投一层柔和阴影。"""
    w, h = sprite.size
    if left is not None:
        x = left
    elif right is not None:
        x = right - w
    elif center_x is not None:
        x = center_x - w / 2.0
    else:
        x = 0
    if top is not None:
        y = top
    elif bottom is not None:
        y = bottom - h
    elif center_y is not None:
        y = center_y - h / 2.0
    else:
        y = 0
    x, y = int(round(x)), int(round(y))
    if shadow:
        dx, dy, blur, sc = shadow
        alpha = sprite.getchannel("A").filter(ImageFilter.GaussianBlur(blur))
        alpha = alpha.point(lambda a: int(a * sc[3] / 255.0))
        sh = Image.new("RGBA", sprite.size, (0, 0, 0, 0))
        sh.putalpha(alpha)
        col = Image.new("RGBA", sprite.size, sc[:3] + (255,))
        sh = Image.composite(col, Image.new("RGBA", sprite.size, (0, 0, 0, 0)), sh.getchannel("A"))
        canvas.alpha_composite(sh, (x + dx, y + dy))
    canvas.alpha_composite(sprite, (x, y))
    return x, y


def rounded_mask(w, h, r, ss=4):
    """4x 超采样圆角矩形蒙版（1x 尺寸返回）。"""
    big = Image.new("L", (w * ss, h * ss), 0)
    ImageDraw.Draw(big).rounded_rectangle([0, 0, w * ss - 1, h * ss - 1], radius=r * ss, fill=255)
    return big.resize((w, h), Image.LANCZOS)


def rounded_layer(w, h, r, fill, ss=4):
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    col = Image.new("RGBA", (w, h), fill + (255,))
    layer.paste(col, (0, 0), rounded_mask(w, h, r, ss))
    return layer


def vgrad_layer(w, h, mask, top, bottom):
    """竖向渐变 RGBA 图层，按 mask 裁切。"""
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    ys = np.linspace(0.0, 1.0, h)
    for c in range(3):
        arr[:, :, c] = np.round(top[c] + (bottom[c] - top[c]) * ys)[:, None]
    arr[:, :, 3] = np.asarray(mask)
    return Image.fromarray(arr, "RGBA")


# ---------------------------------------------------------------------------
# 背景、点阵、设计基准的小图形
# ---------------------------------------------------------------------------
def build_background():
    """深枣红底：左右对称的柔光柱（余弦钟形）× 中段提亮，24px 点阵，22px 细边框。"""
    # y 采样点与色值（取自设计基准海报的边缘列与中轴列）
    ys = np.array([0, 40, 120, 200, 260, 350, 600, 800, 1000, 1050, 1100, 1300, 1400, 1440], dtype=np.float32)
    edge = np.array([
        [130.8, 42.7, 37.9], [132.4, 43.6, 38.3], [135.2, 45.4, 38.7], [137.4, 46.5, 39.3],
        [138.6, 47.3, 39.6], [140.1, 48.2, 39.7], [144.4, 50.6, 40.4], [143.8, 50.4, 40.4],
        [140.6, 48.4, 39.6], [139.7, 47.9, 39.8], [137.8, 46.7, 39.1], [131.3, 43.1, 37.8],
        [128.2, 41.4, 37.4], [126.7, 40.2, 37.0],
    ], dtype=np.float32)
    center = np.array([
        [150.0, 54.0, 41.0], [152.0, 55.0, 42.0], [156.0, 57.0, 42.0], [160.0, 60.0, 44.0],
        [163.0, 62.0, 45.0], [166.0, 64.0, 46.0], [169.0, 66.0, 47.0], [168.0, 65.0, 47.0],
        [163.0, 62.0, 45.0], [158.0, 59.0, 43.0], [154.0, 56.0, 42.0], [146.0, 50.0, 40.0],
        [138.0, 46.0, 38.0], [142.0, 49.0, 39.0],
    ], dtype=np.float32)

    yy = np.arange(H, dtype=np.float32)[:, None]
    xx = np.arange(W, dtype=np.float32)[None, :]
    ec = np.stack([np.interp(yy[:, 0], ys, edge[:, c]) for c in range(3)], axis=-1)[:, None, :]
    cc = np.stack([np.interp(yy[:, 0], ys, center[:, c]) for c in range(3)], axis=-1)[:, None, :]
    bell = np.exp(-(np.abs(xx - 540.0) / 357.0) ** 2.6)[..., None]
    arr = ec + (cc - ec) * bell
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")

    # 点阵：24px 网格上的 2×2 小方点
    dots = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dd = ImageDraw.Draw(dots)
    for gy in range(11, H, 24):
        for gx in range(12, W, 24):
            dd.rectangle([gx, gy, gx + 1, gy + 1], fill=(255, 196, 152, 66))
    img.alpha_composite(dots)

    # 22px 内缩细边框
    frame = Image.new("RGBA", (W * 2, H * 2), (0, 0, 0, 0))
    fd = ImageDraw.Draw(frame)
    fd.rectangle([22 * 2, 22 * 2, (W - 22) * 2 - 1, (H - 22) * 2 - 1], outline=(255, 205, 160, 78), width=2)
    img.alpha_composite(frame.resize((W, H), Image.LANCZOS))
    return img


def draw_halo(img, cx=540.0, cy=662.0):
    """光圈：与基准海报同结构的柔光 + 双层环带 + 细线环 + 虚线环。"""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    r = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)

    a = np.zeros_like(r)
    # 内部柔光
    a += 0.085 * clamp(1.0 - r / 190.0) ** 1.5
    # 内圈细线环（r≈189）
    a += 0.30 * np.exp(-((r - 189.0) / 1.35) ** 2)
    # 环带一 204–227
    a += 0.185 * smoothstep(202.5, 205.0, r) * (1.0 - smoothstep(226.0, 228.5, r))
    # 环带二 228–249
    a += 0.260 * smoothstep(227.0, 229.5, r) * (1.0 - smoothstep(248.0, 250.5, r))
    # 环带三 250–275
    a += 0.200 * smoothstep(249.5, 252.0, r) * (1.0 - smoothstep(273.5, 276.0, r))
    # 外围柔光 276–356
    a += 0.150 * clamp(1.0 - (r - 276.0) / 70.0) ** 1.2 * (r >= 276.0)

    arr = np.asarray(img).astype(np.float32)
    col = np.array(C_HALO, dtype=np.float32)
    for c in range(3):
        arr[..., c] = arr[..., c] * (1 - a) + col[c] * a
    out = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")

    # 虚线环 r≈167
    ss = 4
    size = 380
    layer = Image.new("RGBA", (size * ss, size * ss), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    c = size * ss / 2.0
    rr = 167.0 * ss
    for k in range(48):
        ang = 2 * math.pi * k / 48
        px, py = c + math.cos(ang) * rr, c + math.sin(ang) * rr
        dr = 1.7 * ss
        ld.ellipse([px - dr, py - dr, px + dr, py + dr], fill=(255, 222, 184, 118))
    dots = layer.resize((size, size), Image.LANCZOS)
    out.alpha_composite(dots, (int(cx - size / 2), int(cy - size / 2)))
    return out


def star_points(cx, cy, R, waist=0.17, n=22):
    """四角星：4 个尖角之间用二次贝塞尔内凹弧连接（经典 sparkle 造型）。"""
    tips = [(0.0, -1.0), (1.0, 0.0), (0.0, 1.0), (-1.0, 0.0)]
    pts = []
    for i in range(4):
        p0 = tips[i]
        p1 = tips[(i + 1) % 4]
        # 控制点略越过中心，使 45° 处腰宽约 0.25R，尖角更锐
        c = (-waist * (p0[0] + p1[0]), -waist * (p0[1] + p1[1]))
        for k in range(n):
            t = k / n
            bx = (1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0]
            by = (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1]
            pts.append((cx + bx * R, cy + by * R))
    return pts


def draw_star(img, cx, cy, R, alpha=255, color=C_STAR):
    ss = 4
    box = int(R * 2.6)
    layer = Image.new("RGBA", (box * ss, box * ss), (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    c = box * ss / 2.0
    pts = star_points(c, c, R * ss)
    ld.polygon(pts, fill=color + (alpha,))
    star = layer.resize((box, box), Image.LANCZOS)
    # 柔光
    glow = Image.new("RGBA", (box, box), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.polygon(star_points(box / 2.0, box / 2.0, R * 1.02), fill=color + (70,))
    glow = glow.filter(ImageFilter.GaussianBlur(5))
    img.alpha_composite(glow, (int(cx - box / 2), int(cy - box / 2)))
    img.alpha_composite(star, (int(cx - box / 2), int(cy - box / 2)))


# ---------------------------------------------------------------------------
# 段位便便：重着色 + 表情 + 段位装饰
# ---------------------------------------------------------------------------
def _hsv(rgb):
    mx = rgb.max(axis=-1)
    mn = rgb.min(axis=-1)
    d = np.maximum(mx - mn, 1e-6)
    s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.zeros_like(mx)
    m = mx == r
    h[m] = ((g[m] - b[m]) / d[m]) % 6
    m2 = (mx == g) & ~m
    h[m2] = ((b[m2] - r[m2]) / d[m2]) + 2
    m3 = (mx == b) & ~m & ~m2
    h[m3] = ((r[m3] - g[m3]) / d[m3]) + 4
    return h * 60.0, s, mx


def _mascot_body_mask(a):
    rgb = a[..., :3] / 255.0
    h, s, v = _hsv(rgb)
    return (a[..., 3] > 0) & (h >= 14) & (h < 27) & (s > 0.22)


def recolor_mascot(tier):
    """读入棕色羊角便便，把棕色主体按段位 top→bottom 重着色，金羊角与奶白描边保留。

    着色公式：t = 0.94 - 0.88*纵向位置 + 0.16*(原图明暗-0.5)
    纵向负责「上亮下沉」的金属渐变（与段位图标 gradient() 同向），
    原图明暗只保留轻微体块阴影；先对明暗做 2.5px 模糊，避免把原素材的纸纹放大成噪点。
    """
    src = Image.open(os.path.join(MP_ASSETS, "goat-new-year", "poop-horns-home.png")).convert("RGBA")
    a = np.asarray(src).astype(np.float32)
    rgb = a[..., :3] / 255.0
    body = _mascot_body_mask(a)
    ys, xs = np.where(body)
    y0, y1 = float(ys.min()), float(ys.max())

    lum = Image.fromarray(np.clip(rgb.mean(axis=-1) * 255.0, 0, 255).astype(np.uint8), "L")
    lum = np.asarray(lum.filter(ImageFilter.GaussianBlur(2.5))).astype(np.float32) / 255.0
    lo, hi = np.percentile(lum[body], 5), np.percentile(lum[body], 95)
    l = clamp((lum - lo) / max(hi - lo, 1e-4))
    yfrac = clamp((np.arange(a.shape[0], dtype=np.float32)[:, None] - y0) / max(y1 - y0, 1e-4))
    t = clamp(0.84 - 0.76 * yfrac + 0.18 * (l - 0.5))

    top = np.array(tier["top"], dtype=np.float32) / 255.0
    bottom = np.array(tier["bottom"], dtype=np.float32) / 255.0
    out = bottom[None, None, :] + (top - bottom)[None, None, :] * t[..., None]
    res = rgb.copy()
    res[body] = out[body]
    arr = np.concatenate([res * 255.0, a[..., 3:4]], axis=-1)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA"), body


def draw_mascot_face(mascot, tier):
    """表情：两只眼睛 + 一道上扬的微笑，颜色取段位 ink 压深（与基准海报同位置、同比例）。"""
    ss = 4
    w, h = mascot.size
    layer = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    face = mix(tier["ink"], (52, 30, 22), 0.42)
    fc = face + (255,)
    # 眼睛（左低右高，随便便造型略微倾斜）
    for ex, ey, er in ((202.5, 290.5, 14.4), (309.5, 279.0, 13.8)):
        d.ellipse([(ex - er) * ss, (ey - er) * ss, (ex + er) * ss, (ey + er) * ss], fill=fc)
    # 微笑：粗弧（平口收尾），右端与右眼相接
    cx, cy, rx, ry, sw = 268.8, 306.4, 26.0, 13.5, 12.8
    d.arc([(cx - rx) * ss, (cy - ry) * ss, (cx + rx) * ss, (cy + ry) * ss],
          start=3, end=177, fill=fc, width=int(round(sw * ss)))
    face_layer = layer.resize((w, h), Image.LANCZOS)
    out = mascot.copy()
    out.alpha_composite(face_layer)
    return out


def _icon_mapper(body):
    """把段位图标的 160 网格坐标映射到 512 素材坐标（按便便主体包围盒对齐）。"""
    ys, xs = np.where(body)
    bx0, bx1 = float(xs.min()), float(xs.max())
    by0, by1 = float(ys.min()), float(ys.max())
    sx = (bx1 - bx0) / 116.0
    sy = (by1 - by0) / 116.0

    def M(ix, iy):
        return (bx0 + (ix - 22.0) * sx, by0 + (iy - 26.0) * sy)

    def L(v):
        return v * (sx + sy) / 2.0

    return M, L


def _sparkle_poly(cx, cy, r):
    pts = []
    for i, (fx, fy) in enumerate(((0, -1), (0.28, -0.28), (1, 0), (0.28, 0.28), (0, 1), (-0.28, 0.28), (-1, 0), (-0.28, -0.28))):
        pts.append((cx + fx * r, cy + fy * r))
    return pts


def _star5_poly(cx, cy, R):
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        rr = R if i % 2 == 0 else R * 0.44
        pts.append((cx + math.cos(ang) * rr, cy + math.sin(ang) * rr))
    return pts


def draw_mascot_decor(mascot, tier, body):
    """按段位叠加装饰，位置/形状与 gen-rank-icons.py 对齐。"""
    rule = tier["rule"]
    if not rule:
        return mascot
    M, L = _icon_mapper(body)
    ss = 4
    w, h = mascot.size
    layer = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    ink = tier["ink"]
    white = (255, 255, 255)

    def S(pt):
        return (pt[0] * ss, pt[1] * ss)

    def ring(ix, iy, rx, ry, color, lw, alpha=255):
        cx, cy = M(ix, iy)
        rxs, rys = L(rx), L(ry)
        d.ellipse([(cx - rxs) * ss, (cy - rys) * ss, (cx + rxs) * ss, (cy + rys) * ss],
                  outline=color + (alpha,), width=max(1, int(round(L(lw) * ss))))

    def arc(ix0, iy0, ix1, iy1, color, lw, start, end, alpha=255):
        x0, y0 = M(ix0, iy0)
        x1, y1 = M(ix1, iy1)
        d.arc([x0 * ss, y0 * ss, x1 * ss, y1 * ss], start=start, end=end,
              fill=color + (alpha,), width=max(1, int(round(L(lw) * ss))))

    def asset_arc(box, color, lw, start, end, alpha=255):
        x0, y0, x1, y1 = box
        d.arc([x0 * ss, y0 * ss, x1 * ss, y1 * ss], start=start, end=end,
              fill=color + (alpha,), width=max(1, int(round(lw * ss))))

    def asset_line(p0, p1, color, lw, alpha=255):
        d.line([p0[0] * ss, p0[1] * ss, p1[0] * ss, p1[1] * ss], fill=color + (alpha,),
               width=max(1, int(round(lw * ss))))

    def sparkle(ix, iy, r, color=(255, 250, 226), alpha=255):
        cx, cy = M(ix, iy)
        rr = L(r)
        d.polygon([(x * ss, y * ss) for x, y in _sparkle_poly(cx, cy, rr)], fill=color + (alpha,))

    def star5(ix, iy, r, color=(255, 250, 226), alpha=255):
        cx, cy = M(ix, iy)
        rr = L(r)
        d.polygon([(x * ss, y * ss) for x, y in _star5_poly(cx, cy, rr)], fill=color + (alpha,))

    def line(p0, p1, color, lw, alpha=255):
        a = M(*p0)
        b = M(*p1)
        d.line([a[0] * ss, a[1] * ss, b[0] * ss, b[1] * ss], fill=color + (alpha,),
               width=max(1, int(round(L(lw) * ss))))

    if rule == "ring":
        ring(80, 134.5, 47, 7.5, ink, 1.9, 125)
    elif rule == "ring+shine":
        ring(80, 132, 50, 10, ink, 3.0, 190)
        # 镜面高光：落在左上腮帮上（素材坐标，避开表情）
        asset_arc((150, 245, 240, 320), white, 10.0, 170, 255, 205)
    elif rule == "sparkle":
        sparkle(118, 84, 12)
        sparkle(38, 92, 9, alpha=235)
        sparkle(116, 108, 6.5, alpha=215)
    elif rule == "ring2+shine":
        ring(80, 132, 52, 11, ink, 3.2, 215)
        ring(80, 132, 42, 8, white, 2.4, 225)
        asset_arc((140, 200, 240, 300), white, 12.0, 180, 268, 235)
    elif rule == "facet":
        # 切面棱线：落在底座（素材坐标，避开表情）
        asset_line((198, 386), (270, 354), white, 7.0, 210)
        asset_line((270, 354), (340, 386), white, 7.0, 210)
        asset_line((270, 354), (262, 414), white, 5.5, 145)
        asset_line((270, 354), (232, 408), white, 4.5, 110)
        sparkle(110, 68, 12, white, 250)
        sparkle(34, 84, 7, white, 200)
    elif rule == "orbit":
        # 星轨：绕底座一圈，两端探出轮廓，像行星环
        ring(80, 118, 70, 16, (255, 252, 235), 3.0, 130)
        star5(126, 42, 12)
        star5(38, 62, 8, alpha=220)
    elif rule == "crown":
        crown = [(52, 24), (62, 38), (72, 20), (80, 38), (88, 20), (98, 38), (108, 24), (104, 44), (56, 44)]
        pts = [S(M(x, y)) for x, y in crown]
        d.polygon(pts, fill=(250, 228, 168, 255))
        d.line(pts + [pts[0]], fill=(165, 116, 31, 255), width=max(1, int(round(L(2.0) * ss))))
        # 宝石
        gx, gy = M(80, 35)
        gr = L(5.0)
        d.ellipse([(gx - gr) * ss, (gy - gr) * ss, (gx + gr) * ss, (gy + gr) * ss], fill=(226, 179, 74, 255))
        # 光点
        for ix, iy, r, a in ((28, 46, 4, 200), (132, 72, 5, 180), (24, 116, 3.4, 160), (136, 118, 3.4, 160)):
            cx, cy = M(ix, iy)
            rr = L(r)
            d.ellipse([(cx - rr) * ss, (cy - rr) * ss, (cx + rr) * ss, (cy + rr) * ss], fill=(255, 250, 226, a))
        ring(80, 132, 52, 11, ink, 3.0)

    decor = layer.resize((w, h), Image.LANCZOS)
    out = mascot.copy()
    out.alpha_composite(decor)
    return out


def build_mascot(tier):
    mascot, body = recolor_mascot(tier)
    mascot = draw_mascot_face(mascot, tier)
    mascot = draw_mascot_decor(mascot, tier, body)
    return mascot


# ---------------------------------------------------------------------------
# 各区块绘制
# ---------------------------------------------------------------------------
def draw_header(img):
    # 品牌标志：奶油圆角方块 + 官方 App 图标
    logo = rounded_layer(44, 44, 13, (255, 224, 204), 4)
    img.alpha_composite(logo, (56, 50))
    mark = Image.open(os.path.join(MP_ASSETS, "brand", "app-mark.png")).convert("RGBA")
    mh = 32
    mw = int(round(mark.width * mh / mark.height))
    mark = mark.resize((mw, mh), Image.LANCZOS)
    img.alpha_composite(mark, (int(round(56 + (44 - mw) / 2.0)), int(round(50 + (44 - mh) / 2.0)) + 1))

    # 品牌名
    f = load_font(PINGFANG, PF_SEMIBOLD, 28)
    sp, w, h = text_sprite(COPY["brand"], f, C_HEAD, tracking=2.5)
    paste_sprite(img, sp, left=113, top=58)
    # 右侧年份
    sp2, w2, h2 = text_sprite(COPY["year"], f, C_HEAD, tracking=2.5)
    paste_sprite(img, sp2, right=1021, top=60)

    # 分隔线（1px，半透明暖奶白）
    line = Image.new("RGBA", (W, 3), (0, 0, 0, 0))
    ImageDraw.Draw(line).line([(56, 1), (1024, 1)], fill=(255, 205, 155, 118), width=1)
    img.alpha_composite(line, (0, 122))


def draw_titles(img):
    # 眉题
    f = load_font(PINGFANG, PF_SEMIBOLD, 24)
    sp, w, h = text_sprite(COPY["kicker"], f, C_KICKER, tracking=7.4)
    paste_sprite(img, sp, center_x=540, top=174)

    # 大标题：宋体 Black，带下沉投影
    f = load_font(SONG, SONG_BLACK, 136)
    sp, w, h = text_sprite(COPY["title"], f, C_TITLE, tracking=-1.5)
    paste_sprite(img, sp, center_x=540, top=233, shadow=(0, 6, 3, (92, 28, 24, 150)))

    # 副标题
    f = load_font(PINGFANG, PF_REGULAR, 32)
    sp, w, h = text_sprite(COPY["subtitle"], f, C_SUBTITLE, tracking=0.6)
    paste_sprite(img, sp, center_x=540, top=382)


def draw_mascot_on_poster(img, tier):
    mascot = build_mascot(tier)
    scale = 0.90
    mw = int(round(mascot.width * scale))
    mh = int(round(mascot.height * scale))
    small = mascot.resize((mw, mh), Image.LANCZOS)
    px = int(round(371 - 63 * scale))
    py = int(round(478 - 57 * scale))

    # 落影
    alpha = small.getchannel("A").filter(ImageFilter.GaussianBlur(15))
    alpha = alpha.point(lambda v: int(v * 0.46))
    sh = Image.new("RGBA", (mw, mh), (0, 0, 0, 0))
    sh.putalpha(alpha)
    shade = Image.new("RGBA", (mw, mh), (60, 14, 12, 255))
    shade.putalpha(alpha)
    img.alpha_composite(shade, (px, py + 20))

    # 便便自己还有一圈柔和红光衬托（沿轮廓的暖色外发光）
    halo = Image.new("RGBA", (mw, mh), (0, 0, 0, 0))
    halo.putalpha(small.getchannel("A").filter(ImageFilter.GaussianBlur(18)).point(lambda v: int(v * 0.20)))
    warm = Image.new("RGBA", (mw, mh), (255, 210, 160, 255))
    warm.putalpha(halo.getchannel("A"))
    img.alpha_composite(warm, (px, py))
    img.alpha_composite(small, (px, py))


def draw_badge(img, tier):
    """段位铭牌：段位渐变底 + 奶白描边 + 段位名称与连续天数。"""
    text = tier["badge"]
    f = load_font(PINGFANG, PF_SEMIBOLD, 24)
    sp, tw, th = text_sprite(text, f, (255, 255, 255, 255), tracking=1.6)
    h = 52
    w = int(tw + 2 * 30)
    x0 = int(round(540 - w / 2.0))
    y0 = 866

    ss = 4
    # 阴影
    sh = Image.new("RGBA", ((w + 24) * ss, (h + 24) * ss), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([12 * ss, 12 * ss, (w + 12) * ss, (h + 12) * ss], radius=(h / 2 + 2) * ss, fill=(50, 12, 10, 120))
    sh = sh.resize((w + 24, h + 24), Image.LANCZOS).filter(ImageFilter.GaussianBlur(4))
    img.alpha_composite(sh, (x0 - 12, y0 - 12 + 5))

    # 奶白描边 + 渐变填充
    big = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    bd = ImageDraw.Draw(big)
    bd.rounded_rectangle([0, 0, w * ss - 1, h * ss - 1], radius=h / 2 * ss, fill=(255, 246, 232, 255))
    big = big.resize((w, h), Image.LANCZOS)
    img.alpha_composite(big, (x0, y0))

    inset = 3
    iw, ih = w - inset * 2, h - inset * 2
    mask = rounded_mask(iw, ih, (h - inset * 2) / 2.0, 4)
    top = mix(tier["top"], (255, 255, 255), 0.14)
    bottom = tier["bottom"]
    fill = vgrad_layer(iw, ih, mask, top, bottom)
    # 顶部一道细高光，增加「金属牌」质感
    gloss = Image.new("RGBA", (iw, ih), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gloss)
    gd.ellipse([-iw * 0.2, -ih * 1.25, iw * 1.2, ih * 0.45], fill=(255, 255, 255, 26))
    gloss.putalpha(Image.composite(gloss.getchannel("A"), Image.new("L", (iw, ih), 0), mask))
    fill.alpha_composite(gloss)
    img.alpha_composite(fill, (x0 + inset, y0 + inset))

    tcolor = mix(tier["ink"], (40, 24, 18), 0.46)
    tsp, tw2, th2 = text_sprite(text, f, tcolor + (255,), tracking=1.6)
    paste_sprite(img, tsp, center_x=540, center_y=y0 + h / 2.0)


def draw_greeting(img):
    f = load_font(SONG, SONG_BLACK, 36)
    sp, w, h = text_sprite(COPY["greeting"], f, C_GREET, tracking=3.2)
    paste_sprite(img, sp, center_x=540, top=968, shadow=(0, 3, 2, (95, 30, 24, 110)))


def draw_card(img):
    # 米纸圆角卡
    card = rounded_layer(968, 332, 24, C_CARD, 4)
    img.alpha_composite(card, (56, 1054))

    # 卡内主标题
    f = load_font(SONG, SONG_BLACK, 58)
    sp, w, h = text_sprite(COPY["card_title"], f, C_CARD_TITLE, tracking=-0.8)
    paste_sprite(img, sp, left=100, top=1128)

    # 卡内说明
    f = load_font(PINGFANG, PF_REGULAR, 28)
    sp, w, h = text_sprite(COPY["card_line"], f, C_CARD_LINE, tracking=0.9)
    paste_sprite(img, sp, left=100, top=1213)

    # 卡内分隔线
    line = Image.new("RGBA", (W, 3), (0, 0, 0, 0))
    ImageDraw.Draw(line).line([(100, 1), (700, 1)], fill=(109, 45, 35, 88), width=1)
    img.alpha_composite(line, (0, 1264))

    # CTA 文字 + 手绘箭头
    f = load_font(PINGFANG, PF_SEMIBOLD, 24)
    sp, w, h = text_sprite(COPY["cta"], f, C_CARD_CTA, tracking=2.4)
    x, y = paste_sprite(img, sp, left=100, top=1290)
    ax0 = x + w + 10
    ax1 = ax0 + 25
    ay = y + h / 2.0
    s4 = 4
    bx, by, bw, bh = int(ax0 - 6), int(ay - 14), 44, 28
    al = Image.new("RGBA", (bw * s4, bh * s4), (0, 0, 0, 0))
    ad = ImageDraw.Draw(al)
    lw = int(round(3.2 * s4))
    cyy = (ay - by) * s4
    ad.line([((ax0 - bx) * s4, cyy), ((ax1 - bx) * s4, cyy)], fill=C_CARD_CTA, width=lw)
    for sgn in (-1, 1):
        ad.line([((ax1 - 10 - bx) * s4, (ay - by + sgn * 7) * s4), ((ax1 - bx) * s4, cyy)],
                fill=C_CARD_CTA, width=lw)
    img.alpha_composite(al.resize((bw, bh), Image.LANCZOS), (bx, by))

    # 小程序码：白色圆角块 + 官方码
    qr_block = rounded_layer(260, 260, 8, (255, 255, 255), 4)
    img.alpha_composite(qr_block, (728, 1090))
    code = Image.open(os.path.join(MP_ASSETS, "annual", "miniprogram-code.png")).convert("RGB")
    code = code.resize((222, 222), Image.LANCZOS).convert("RGBA")
    img.alpha_composite(code, (747, 1109))


# ---------------------------------------------------------------------------
# 组装
# ---------------------------------------------------------------------------
def render_poster(tier):
    img = build_background()
    img = draw_halo(img)
    draw_header(img)
    draw_titles(img)
    # 星星（围绕光圈）
    draw_star(img, 250, 513, 29, 250)
    draw_star(img, 860, 454, 16.5, 245)
    draw_star(img, 824, 743, 24, 250)
    draw_star(img, 291, 803, 10.5, 215, (238, 176, 124))
    draw_mascot_on_poster(img, tier)
    draw_badge(img, tier)
    draw_greeting(img)
    draw_card(img)
    return img.convert("RGB")


def pick_font_width():
    return None


# ---------------------------------------------------------------------------
# 总览图：4×2 展示 8 个段位的「段位 ↔ 颜色 ↔ 便便」对应关系
# ---------------------------------------------------------------------------
def render_overview(posters):
    cols, rows = 4, 2
    tw, th = 468, 624
    gap_x, gap_y = 26, 40
    pad = 56
    head_h = 176
    label_h = 102
    cw = pad * 2 + cols * tw + (cols - 1) * gap_x
    ch = head_h + rows * (th + label_h) + (rows - 1) * gap_y + pad

    # 背景
    yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
    r = np.sqrt((xx - cw / 2.0) ** 2 + (yy - ch * 0.42) ** 2)
    arr = np.zeros((ch, cw, 3), dtype=np.float32)
    for c, (c0, c1, c2) in enumerate(((150, 54, 42), (120, 38, 35), (92, 27, 27))):
        arr[..., c] = np.interp(r, [0, 520, 1700], [c0, c1, c2])
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB").convert("RGBA")

    # 标题
    f = load_font(SONG, SONG_BLACK, 64)
    sp, w, h = text_sprite("羊年顺顺 · 段位便便配色总览", f, C_TITLE, tracking=3.0)
    paste_sprite(img, sp, center_x=cw / 2.0, top=48, shadow=(0, 4, 3, (60, 16, 14, 130)))
    f2 = load_font(PINGFANG, PF_REGULAR, 25)
    sp2, w2, h2 = text_sprite("同一套段位色值（亮面 · 沉面 · 墨色）贯穿段位图标、便便主体与海报铭牌", f2, (255, 216, 170, 240), tracking=2.0)
    paste_sprite(img, sp2, center_x=cw / 2.0, top=128)

    for i, (tier, poster) in enumerate(posters):
        col, row = i % cols, i // cols
        x = pad + col * (tw + gap_x)
        y = head_h + row * (th + label_h + gap_y)
        # 卡片阴影 + 海报缩略图
        sh = Image.new("RGBA", (tw + 40, th + 40), (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle([20, 20, tw + 20, th + 20], radius=14, fill=(40, 10, 10, 150))
        sh = sh.filter(ImageFilter.GaussianBlur(9))
        img.alpha_composite(sh, (x - 20, y - 20 + 8))
        thumb = poster.resize((tw, th), Image.LANCZOS).convert("RGBA")
        mask = rounded_mask(tw, th, 10, 4)
        thumb.putalpha(mask)
        img.alpha_composite(thumb, (x, y))

        # 铭牌：名称 + 天数 + 三色色值
        fname = load_font(PINGFANG, PF_SEMIBOLD, 28)
        spn, wn, hn = text_sprite(tier["name"], fname, (255, 240, 218, 255), tracking=1.6)
        paste_sprite(img, spn, left=x + 4, top=y + th + 12)
        fday = load_font(PINGFANG, PF_MEDIUM, 21)
        daytxt = "未定级 · 记满 3 天晋级青铜" if tier["key"] == "none" else "连续记录 %d 天" % tier["days"]
        spd, wd, hd = text_sprite(daytxt, fday, (255, 205, 158, 235), tracking=1.0)
        paste_sprite(img, spd, right=x + tw - 4, top=y + th + 17)

        # 色卡：亮面 / 沉面 / 墨色
        sw_w, sw_h, sw_gap = 54, 26, 8
        sx = x + 4
        sy = y + th + 62
        for colr in (tier["top"], tier["bottom"], tier["ink"]):
            chip = rounded_layer(sw_w, sw_h, 7, colr, 4)
            img.alpha_composite(chip, (sx, sy))
            sx += sw_w + sw_gap
        # 色值文字
        fhex = load_font(PINGFANG, PF_REGULAR, 16)
        hexs = "%s · %s · %s" % (hexc(tier["top"]), hexc(tier["bottom"]), hexc(tier["ink"]))
        sph, wph, hph = text_sprite(hexs, fhex, (255, 226, 196, 210), tracking=0.3)
        paste_sprite(img, sph, right=x + tw - 4, center_y=sy + sw_h / 2.0)

    return img.convert("RGB")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    want = [a for a in sys.argv[1:] if not a.startswith("-")]
    tiers = TIERS if not want else [t for t in TIERS if t["key"] in want]
    posters = []
    for tier in tiers:
        poster = render_poster(tier)
        path = os.path.join(OUT_DIR, "poster-%s.png" % tier["key"])
        poster.save(path, optimize=True)
        print("wrote", path, poster.size)
        posters.append((tier, poster))
    if not want:
        ov = render_overview(posters)
        ov_path = os.path.join(OUT_DIR, "overview-ranks.png")
        ov.save(ov_path, optimize=True)
        print("wrote", ov_path, ov.size)


if __name__ == "__main__":
    main()
