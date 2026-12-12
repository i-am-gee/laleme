#!/usr/bin/env python3
# 淡圣诞树：扁平塔形，三层逐渐外扩，作背景氛围
import os
from PIL import Image, ImageDraw

OUT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52/laleme-miniprogram/assets/xmas"
GREEN = (40, 85, 72, 255)
TRUNK = (139, 94, 60, 255)
S = 4
W, H = 200, 260


def s(v):
    return int(v * S)


im = Image.new("RGBA", (W * S, H * S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)

# (顶 y, 底 y, 半宽)：逐层加宽，形成杉树轮廓
layers = [
    (14, 96, 46),
    (62, 156, 60),
    (112, 206, 74),
]
for top, bottom, half in layers:
    d.polygon(
        [(s(100), s(top)), (s(100 + half), s(bottom)), (s(100 - half), s(bottom))],
        fill=GREEN,
    )

d.rounded_rectangle([s(89), s(198), s(111), s(236)], radius=s(5), fill=TRUNK)

im.resize((W, H), Image.LANCZOS).save(os.path.join(OUT, "tree.png"))
print("tree.png", os.path.getsize(os.path.join(OUT, "tree.png")))
