#!/usr/bin/env python3
# 圣诞「圣诞顺顺」主题资源：圣诞帽、雪花、星光，以及墨绿版 tabBar 图标
# 风格与现有图标同源：纯扁平色块、无渐变、无描边、4x 超采样
import os
from PIL import Image, ImageDraw

ROOT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52/laleme-miniprogram/assets"
TAB = os.path.join(ROOT, "tabbar")
XMAS = os.path.join(ROOT, "xmas")
os.makedirs(XMAS, exist_ok=True)

GREEN = (40, 85, 72, 255)      # #285548
RED = (167, 71, 66, 255)       # #A74742
WHITE = (250, 248, 242, 255)   # #FAF8F2
SHADE = (222, 213, 202, 255)
GOLD = (232, 200, 122, 255)    # 星光

SEL = (40, 85, 72, 255)        # tabBar 选中：墨绿
UNSEL = (154, 167, 158, 255)   # 未选：灰绿


def hat():
    S = 4
    W, H = 200, 220
    im = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)

    def s(v):
        return v * S

    # 帽身中心线 + 逐点半径：短帽檐、长帽身、小绒球，比例才像帽子
    spine = [
        (64, 158, 26),
        (68, 136, 24),
        (76, 114, 20),
        (88, 94, 15),
        (100, 78, 9),
        (110, 66, 4),
    ]
    pts = [(x, y) for x, y, _ in spine]
    left, right = [], []
    for i, (x, y, r) in enumerate(spine):
        if i == 0:
            dx, dy = pts[1][0] - x, pts[1][1] - y
        elif i == len(pts) - 1:
            dx, dy = x - pts[i - 1][0], y - pts[i - 1][1]
        else:
            dx, dy = pts[i + 1][0] - pts[i - 1][0], pts[i + 1][1] - pts[i - 1][1]
        ln = (dx * dx + dy * dy) ** 0.5 or 1
        nx, ny = -dy / ln, dx / ln
        left.append((s(x + nx * r), s(y + ny * r)))
        right.append((s(x - nx * r), s(y - ny * r)))

    d.polygon(left + right[::-1], fill=RED)

    # 帽檐：窄白带，宽度略大于帽身基部
    d.ellipse([s(28), s(146), s(104), s(176)], fill=WHITE)

    # 帽尖绒球
    d.ellipse([s(96), s(40), s(134), s(78)], fill=WHITE)

    out = os.path.join(XMAS, "hat.png")
    im.resize((W, H), Image.LANCZOS).save(out)
    return os.path.getsize(out)


def snow():
    S = 4
    N = 96
    arm = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(arm)

    def s(v):
        return v * S

    cx = N * S // 2
    d.line([cx, cx, cx, s(7)], fill=WHITE, width=s(3))
    for tip, branch in [(s(30), s(12)), (s(17), s(8))]:
        d.line([cx, tip, cx - branch, tip - branch], fill=WHITE, width=s(2))
        d.line([cx, tip, cx + branch, tip - branch], fill=WHITE, width=s(2))
    d.ellipse([cx - s(4), cx - s(4), cx + s(4), cx + s(4)], fill=WHITE)

    full = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    for i in range(6):
        full.alpha_composite(arm.rotate(i * 60, resample=Image.BICUBIC, center=(cx, cx)))

    out = os.path.join(XMAS, "snow.png")
    full.resize((N, N), Image.LANCZOS).save(out)
    return os.path.getsize(out)


def snow_soft():
    # 页面装饰用：暖白底上白雪花看不见，改淡棕才显得出来
    S = 4
    N = 96
    arm = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(arm)
    soft = (205, 187, 164, 255)

    def s(v):
        return v * S

    cx = N * S // 2
    d.line([cx, cx, cx, s(7)], fill=soft, width=s(3))
    for tip, branch in [(s(30), s(12)), (s(17), s(8))]:
        d.line([cx, tip, cx - branch, tip - branch], fill=soft, width=s(2))
        d.line([cx, tip, cx + branch, tip - branch], fill=soft, width=s(2))
    d.ellipse([cx - s(4), cx - s(4), cx + s(4), cx + s(4)], fill=soft)

    full = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    for i in range(6):
        full.alpha_composite(arm.rotate(i * 60, resample=Image.BICUBIC, center=(cx, cx)))

    out = os.path.join(XMAS, "snow-soft.png")
    full.resize((N, N), Image.LANCZOS).save(out)
    return os.path.getsize(out)


def star():
    S = 4
    N = 64
    im = Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    c = N * S // 2

    def s(v):
        return int(v * S)

    # 四角星：两个细长菱形交叉，腰身收得很细，才不像十字架
    long_r, waist = s(30), s(5)
    d.polygon([(c, c - long_r), (c + waist, c), (c, c + long_r), (c - waist, c)], fill=GOLD)
    d.polygon([(c - long_r, c), (c, c + waist), (c + long_r, c), (c, c - waist)], fill=GOLD)

    out = os.path.join(XMAS, "star.png")
    im.resize((N, N), Image.LANCZOS).save(out)
    return os.path.getsize(out)


def recolor(src, dst, color):
    im = Image.open(src).convert("RGBA")
    px = im.load()
    w, h = im.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a > 0:
                px[x, y] = (color[0], color[1], color[2], a)
    im.save(dst)
    return os.path.getsize(dst)


# hat.png 改为从设计稿抠图（assets/xmas/poop-hat.png），脚本不再生成
print("snow.png", snow(), "bytes")
print("snow-soft.png", snow_soft(), "bytes")
print("star.png", star(), "bytes")

for name in ["home", "rank", "pk", "me"]:
    for suffix, color in [("", UNSEL), ("-active", SEL)]:
        src = os.path.join(TAB, name + suffix + ".png")
        dst = os.path.join(TAB, name + "-xmas" + suffix + ".png")
        print(os.path.basename(dst), recolor(src, dst, color), "bytes")
