#!/usr/bin/env python3
# 「辅助工具」四档图标：与现有形状图标同源的扁平风格（纯棕、圆头、无描边）
import os
from PIL import Image, ImageDraw

OUT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52/laleme-miniprogram/assets/aux"
os.makedirs(OUT, exist_ok=True)

BROWN = (139, 94, 60, 255)
LIGHT = (222, 205, 190, 255)
S = 4
N = 96


def canvas():
    return Image.new("RGBA", (N * S, N * S), (0, 0, 0, 0))


def finish(im, name):
    im.resize((N, N), Image.LANCZOS).save(os.path.join(OUT, name))
    return os.path.getsize(os.path.join(OUT, name))


def s(v):
    return int(v * S)


# 1 · 没用到：圆环加一横，表示「不适用」
def none():
    im = canvas()
    d = ImageDraw.Draw(im)
    d.ellipse([s(18), s(18), s(78), s(78)], outline=BROWN, width=s(6))
    d.line([s(28), s(68), s(68), s(28)], fill=BROWN, width=s(6))
    return finish(im, "none.png")


# 2 · 开塞露：细长瓶身 + 锥形嘴
def enema():
    im = canvas()
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([s(34), s(40), s(62), s(80)], radius=s(12), fill=BROWN)
    d.polygon([(s(42), s(42)), (s(54), s(42)), (s(48), s(14))], fill=BROWN)
    d.ellipse([s(44), s(10), s(52), s(18)], fill=BROWN)
    d.line([s(40), s(56), s(56), s(56)], fill=LIGHT, width=s(4))
    return finish(im, "enema.png")


# 3 · 湿巾：抽纸方盒，顶部露出一角
def wipe():
    im = canvas()
    d = ImageDraw.Draw(im)
    # 抽纸口：两条向外翻的纸角，比尖顶更像湿巾
    d.polygon([(s(36), s(40)), (s(46), s(20)), (s(50), s(40))], fill=BROWN)
    d.polygon([(s(60), s(40)), (s(52), s(24)), (s(48), s(40))], fill=LIGHT)
    d.rounded_rectangle([s(18), s(38), s(78), s(80)], radius=s(10), fill=BROWN)
    d.rounded_rectangle([s(28), s(46), s(68), s(72)], radius=s(6), fill=LIGHT)
    return finish(im, "wipe.png")


# 4 · 其他：三个点
def other():
    im = canvas()
    d = ImageDraw.Draw(im)
    for cx in (26, 48, 70):
        d.ellipse([s(cx - 7), s(41), s(cx + 7), s(55)], fill=BROWN)
    return finish(im, "other.png")


print("none", none())
print("enema", enema())
print("wipe", wipe())
print("other", other())
