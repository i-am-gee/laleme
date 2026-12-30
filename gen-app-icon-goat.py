#!/usr/bin/env python3
# 生成「拉了么」羊年顺顺小程序图标（更新小程序 icon 用）
# 视觉基准：羊年首页主按钮（品牌棕圆钮 + 奶白描边的金羊角便便）+ 羊年深枣红/金色节庆点缀
# 输出：laleme-icon/laleme-icon-1024-goat.png、laleme-icon-144-goat.png、preview-goat.png
import math
import os

from PIL import Image, ImageDraw, ImageFilter, ImageChops

ROOT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52"
OUT = os.path.join(ROOT, "laleme-icon")
SRC = os.path.join(ROOT, "laleme-miniprogram/assets/goat-new-year/poop-horns-success.png")
os.makedirs(OUT, exist_ok=True)

SIZE = 1024
SS = 2  # 绘制装饰用超采样


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def radial_bg(size=SIZE):
    """米纸底径向柔光：中心暖白，四角微沉，带极轻纸纹噪点"""
    im = Image.new("RGB", (size, size))
    px = im.load()
    c = (size - 1) / 2.0
    inner = (255, 250, 241)
    outer = (240, 223, 202)
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - c, y - c) / (c * 1.16)
            t = min(1.0, max(0.0, d))
            t = t * t * (3 - 2 * t)
            r, g, b = lerp(inner, outer, t * 0.92)
            # 轻微纸纹
            n = ((x * 7349 + y * 9151) ^ (x * y * 31)) % 7 - 3
            px[x, y] = (
                max(0, min(255, r + n)),
                max(0, min(255, g + n)),
                max(0, min(255, b + n)),
            )
    return im.convert("RGBA")


def soft_shadow_circle(size, cx, cy, r, dx, dy, blur, alpha, color=(60, 32, 16)):
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([cx + dx - r, cy + dy - r, cx + dx + r, cy + dy + r], fill=(color[0], color[1], color[2], alpha))
    return layer.filter(ImageFilter.GaussianBlur(blur))


def brand_button(size, cx, cy, r):
    """品牌棕圆钮：竖向渐变 + 顶部柔光 + 底部压暗，贴近首页 .fab"""
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    px = layer.load()
    top = (160, 112, 74)      # #A0704A
    bottom = (116, 72, 44)    # #74482C
    x0, y0, x1, y1 = cx - r, cy - r, cx + r, cy + r
    for y in range(int(y0), int(y1) + 1):
        ty = (y - y0) / max(1.0, (y1 - y0))
        base = lerp(top, bottom, ty ** 1.25)
        ry = (y - cy) / r
        half = math.sqrt(max(0.0, 1.0 - ry * ry)) * r if abs(ry) <= 1 else 0.0
        if half <= 0:
            continue
        xa = int(max(x0, cx - half))
        xb = int(min(x1, cx + half))
        for x in range(xa, xb + 1):
            rx = (x - cx) / r
            rr = math.hypot(rx, ry)
            t = 0.0
            if rr <= 1.0:
                t = 1.0
                edge = min(1.0, (1.0 - rr) / 0.012)
                t *= edge
            # 左上柔光
            hl = max(0.0, 1.0 - math.hypot((x - (cx - r * 0.32)) / (r * 0.78), (y - (cy - r * 0.42)) / (r * 0.62)))
            c = base
            add = 0.16 * hl * hl
            c = (min(255, int(c[0] + 60 * add)), min(255, int(c[1] + 48 * add)), min(255, int(c[2] + 38 * add)))
            # 底部内阴影
            low = max(0.0, (y - (cy + r * 0.25)) / (r * 0.75))
            c = (int(c[0] * (1 - 0.16 * low)), int(c[1] * (1 - 0.16 * low)), int(c[2] * (1 - 0.16 * low)))
            a = int(255 * t)
            if a > 0:
                px[x, y] = (c[0], c[1], c[2], a)
    return layer


def gold_ring(size, cx, cy, r, width, color=(233, 193, 123)):
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for i in range(width * 4):
        rr = r + (i - width * 2) / 4.0
        a = int(150 * (1 - abs((i - width * 2 + 0.5) / (width * 2))) ** 0.8)
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=(color[0], color[1], color[2], a), width=1)
    return layer.filter(ImageFilter.GaussianBlur(0.5))


def star_points(cx, cy, R, inner=0.26):
    pts = []
    for i in range(8):
        ang = math.radians(-90 + i * 45)
        rr = R if i % 2 == 0 else R * inner
        pts.append((cx + rr * math.cos(ang), cy + rr * math.sin(ang)))
    return pts


def sparkle_layer(size, items):
    """items: [(cx, cy, R, color, alpha)] 四角星"""
    big = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    for cx, cy, R, color, alpha in items:
        pts = star_points(cx * SS, cy * SS, R * SS)
        d.polygon(pts, fill=(color[0], color[1], color[2], alpha))
        # 中心亮点
        r2 = R * SS * 0.22
        d.ellipse([cx * SS - r2, cy * SS - r2, cx * SS + r2, cy * SS + r2], fill=(255, 246, 225, min(255, alpha + 20)))
    return big.resize((size, size), Image.LANCZOS)


def blossom_layer(size, items):
    """items: [(cx, cy, petal_r, color, alpha)] 五瓣梅花 + 金蕊"""
    big = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(big)
    for cx, cy, pr, color, alpha in items:
        c = (color[0], color[1], color[2], alpha)
        for k in range(5):
            ang = math.radians(-90 + k * 72)
            px = (cx + math.cos(ang) * pr * 1.18) * SS
            py = (cy + math.sin(ang) * pr * 1.18) * SS
            rr = pr * SS
            d.ellipse([px - rr, py - rr, px + rr, py + rr], fill=c)
        # 花心
        rc = pr * 0.42 * SS
        d.ellipse([cx * SS - rc, cy * SS - rc, cx * SS + rc, cy * SS + rc], fill=(246, 208, 141, min(255, alpha + 10)))
    return big.resize((size, size), Image.LANCZOS)


def main():
    # 1) 背景
    im = radial_bg(SIZE)

    # 2) 背景淡金细环（增加层次，不抢主体）
    ring_soft = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    dr = ImageDraw.Draw(ring_soft)
    dr.ellipse([512 - 438, 512 - 438, 512 + 438, 512 + 438], outline=(226, 190, 138, 100), width=3)
    dr.ellipse([512 - 458, 512 - 458, 512 + 458, 512 + 458], outline=(226, 190, 138, 55), width=2)
    im.alpha_composite(ring_soft)

    # 3) 圆钮阴影 + 圆钮 + 金环
    shadow = soft_shadow_circle(SIZE, 512, 512, 386, 0, 24, 34, 78)
    im.alpha_composite(shadow)
    im.alpha_composite(brand_button(SIZE, 512, 512, 386))
    im.alpha_composite(gold_ring(SIZE, 512, 512, 392, 6))
    # 圆钮顶部高光细弧
    hl = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    dh = ImageDraw.Draw(hl)
    dh.arc([512 - 362, 512 - 362, 512 + 362, 512 + 362], start=208, end=332, fill=(255, 232, 200, 70), width=5)
    im.alpha_composite(hl.filter(ImageFilter.GaussianBlur(1.2)))

    # 4) 羊年吉祥物：金羊角便便（奶白描边自带）
    mascot = Image.open(SRC).convert("RGBA")
    bbox = mascot.getchannel("A").getbbox()
    mascot = mascot.crop(bbox)
    scale = 1.36
    mw = int(round(mascot.width * scale))
    mh = int(round(mascot.height * scale))
    mascot = mascot.resize((mw, mh), Image.LANCZOS)
    # 轻度锐化恢复边缘清晰度（仅处理 RGB，alpha 保持干净）
    rgb = mascot.convert("RGB").filter(ImageFilter.UnsharpMask(radius=1.4, percent=90, threshold=2))
    rgb.putalpha(mascot.getchannel("A"))
    mascot = rgb
    mx = 512 - mw // 2
    my = 520 - mh // 2

    # 吉祥物投影（剪影模糊）
    sil = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    alpha = mascot.getchannel("A")
    dark = Image.new("RGBA", mascot.size, (44, 22, 12, 150))
    dark.putalpha(alpha.point(lambda v: int(v * 0.42)))
    sil.alpha_composite(dark, (mx, my + 16))
    im.alpha_composite(sil.filter(ImageFilter.GaussianBlur(16)))

    im.alpha_composite(mascot, (mx, my))

    # 5) 节庆点缀：金色四角星 + 梅红五瓣花，全部落在圆钮外的米纸角上，避免压住主体
    sparks = [
        (300, 110, 24, (243, 197, 122), 235),
        (824, 130, 32, (255, 224, 168), 235),
        (902, 636, 26, (243, 197, 122), 225),
        (122, 648, 22, (255, 224, 168), 220),
        (514, 66, 16, (243, 197, 122), 190),
    ]
    im.alpha_composite(sparkle_layer(SIZE, sparks))

    plums = [
        (152, 158, 30, (196, 68, 56), 228),
        (878, 162, 26, (196, 68, 56), 222),
        (884, 874, 30, (196, 68, 56), 225),
        (140, 886, 24, (196, 68, 56), 215),
    ]
    im.alpha_composite(blossom_layer(SIZE, plums))

    # 6) 输出
    final = im.convert("RGB")
    p1024 = os.path.join(OUT, "laleme-icon-1024-goat.png")
    final.save(p1024, optimize=True)

    p144 = os.path.join(OUT, "laleme-icon-144-goat.png")
    final.resize((144, 144), Image.LANCZOS).save(p144, optimize=True)

    # 预览：圆角效果 + 常用小尺寸
    sheet = Image.new("RGB", (920, 420), (255, 255, 255))
    ds = ImageDraw.Draw(sheet)

    def rounded(im_src, size, radius):
        im2 = im_src.resize((size, size), Image.LANCZOS).convert("RGBA")
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
        im2.putalpha(mask)
        return im2

    preview = rounded(final, 300, 68)
    sheet.paste(preview, (40, 60), preview)
    for i, sz in enumerate((144, 96, 64, 48)):
        x = 400 + (i % 2) * 240
        y = 60 + (i // 2) * 170
        rr = rounded(final, sz, int(sz * 0.225))
        sheet.paste(rr, (x, y), rr)
        ds.text((x + sz + 12, y + sz // 2 - 6), f"{sz}px", fill=(120, 90, 60))
    psheet = os.path.join(OUT, "preview-goat.png")
    sheet.save(psheet, optimize=True)
    print("saved", p1024, p144, psheet, "sizes", os.path.getsize(p1024), os.path.getsize(p144))


if __name__ == "__main__":
    main()
