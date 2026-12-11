#!/usr/bin/env python3
# 把《拉了么 · 设计与交互说明》排成一份自包含的单文件 HTML：
# 图片全部内嵌为 base64，表格强制自适应（不出现横向滚动），
# 视觉沿用产品本身的暖棕语言，方便直接发给外部设计 Agent。
import base64
import html as ht
import mimetypes
import os
import re

ROOT = "/Users/ghost/WorkBuddy/2026-11-09-16-58-52"
SRC = os.path.join(ROOT, "docs/拉了么_设计与交互说明.md")
OUT = os.path.join(ROOT, "docs/拉了么_设计与交互说明.html")
IMG_BASE = os.path.join(ROOT, "docs")


def inline(text):
    text = ht.escape(text, quote=False)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", r'<a href="\2">\1</a>', text)
    return text


def data_uri(rel):
    path = os.path.join(IMG_BASE, rel)
    if not os.path.exists(path):
        return ""
    mime = mimetypes.guess_type(path)[0] or "image/png"
    with open(path, "rb") as fh:
        blob = base64.b64encode(fh.read()).decode("ascii")
    return "data:%s;base64,%s" % (mime, blob)


IMG_CACHE = {}


def img_tag(rel, alt=""):
    if rel not in IMG_CACHE:
        IMG_CACHE[rel] = data_uri(rel)
    uri = IMG_CACHE[rel]
    if not uri:
        return '<p class="missing">[缺失图片：%s]</p>' % ht.escape(rel)
    return '<img src="%s" alt="%s" loading="lazy">' % (uri, ht.escape(alt))


def is_sep(line):
    return bool(re.match(r"^\s*\|[\s:\-|]+\|\s*$", line))


def cells(line):
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    return [c.strip() for c in line.split("|")]


raw = open(SRC, encoding="utf-8").read()
lines = raw.split("\n")

out = []
i = 0
n = len(lines)
toc = []
open_list = None


def close_list():
    global open_list
    if open_list:
        out.append("</%s>" % open_list)
        open_list = None


while i < n:
    line = lines[i]
    stripped = line.strip()

    if not stripped:
        close_list()
        i += 1
        continue

    if stripped.startswith("```"):
        close_list()
        i += 1
        buf = []
        while i < n and not lines[i].strip().startswith("```"):
            buf.append(lines[i])
            i += 1
        i += 1
        out.append("<pre><code>%s</code></pre>" % ht.escape("\n".join(buf)))
        continue

    if stripped == "---":
        close_list()
        out.append("<hr>")
        i += 1
        continue

    if stripped.startswith("#"):
        close_list()
        level = len(stripped) - len(stripped.lstrip("#"))
        text = stripped[level:].strip()
        if level == 1:
            out.append("<h1>%s</h1>" % inline(text))
        elif level == 2:
            anchor = "s%d" % (len(toc) + 1)
            toc.append((anchor, text))
            out.append('<h2 id="%s">%s</h2>' % (anchor, inline(text)))
        else:
            out.append("<h3>%s</h3>" % inline(text))
        i += 1
        continue

    if stripped.startswith("|") and i + 1 < n and is_sep(lines[i + 1]):
        close_list()
        head = cells(stripped)
        i += 2
        body = []
        while i < n and lines[i].strip().startswith("|"):
            body.append(cells(lines[i].strip()))
            i += 1
        cols = len(head)
        widths = [int(100 / cols)] * cols
        widths[-1] = 100 - sum(widths[:-1])
        colgroup = "".join('<col style="width:%d%%">' % w for w in widths)
        rows = []
        for r in body:
            r = (r + [""] * cols)[:cols]
            rows.append("<tr>%s</tr>" % "".join("<td>%s</td>" % inline(c) for c in r))
        out.append(
            '<div class="tw"><table><colgroup>%s</colgroup><thead><tr>%s</tr></thead><tbody>%s</tbody></table></div>'
            % (colgroup, "".join("<th>%s</th>" % inline(c) for c in head), "".join(rows))
        )
        continue

    m = re.match(r"^!\[([^\]]*)\]\(([^)]+)\)\s*$", stripped)
    if m:
        close_list()
        alt, rel = m.group(1), m.group(2)
        i += 1
        caption = ""
        if i < n and lines[i].strip().startswith(">"):
            cap_lines = []
            while i < n and lines[i].strip().startswith(">"):
                cap_lines.append(lines[i].strip()[1:].strip())
                i += 1
            caption = " ".join(cap_lines)
        out.append(
            '<figure>%s%s</figure>'
            % (img_tag(rel, alt), ('<figcaption>%s</figcaption>' % inline(caption)) if caption else "")
        )
        continue

    if stripped.startswith(">"):
        close_list()
        buf = []
        while i < n and lines[i].strip().startswith(">"):
            buf.append(lines[i].strip()[1:].strip())
            i += 1
        out.append('<blockquote>%s</blockquote>' % "<br>".join(inline(x) for x in buf))
        continue

    if re.match(r"^[-*]\s+", stripped):
        if open_list != "ul":
            close_list()
            out.append("<ul>")
            open_list = "ul"
        out.append("<li>%s</li>" % inline(re.sub(r"^[-*]\s+", "", stripped)))
        i += 1
        continue

    if re.match(r"^\d+\.\s+", stripped):
        if open_list != "ol":
            close_list()
            out.append("<ol>")
            open_list = "ol"
        out.append("<li>%s</li>" % inline(re.sub(r"^\d+\.\s+", "", stripped)))
        i += 1
        continue

    close_list()
    buf = [stripped]
    i += 1
    while i < n and lines[i].strip() and not re.match(r"^(#|>|\||```|!\[|[-*]\s|\d+\.\s|---)", lines[i].strip()):
        buf.append(lines[i].strip())
        i += 1
    out.append("<p>%s</p>" % "".join(inline(x) for x in buf))

close_list()

# 附录：第一版圣诞主题的反例。设计说明本身只讲规范，这一节讲「别这么做」。
appendix = [
    '<h2 id="appendix">附录 · 第一版圣诞主题（已废弃）</h2>',
    "<p>2026-12 曾做过一版圣诞主题，路线是<b>全站换肤</b>：把品牌暖棕整体换成松针绿，"
    "并在主按钮右上挂一枚程序生成的圣诞帽。方案确认后完成开发，但视觉不成立，已整体回滚。"
    "下列截图仅作反面参考，代码未保留。</p>",
    "<figure>%s<figcaption><b>图 A</b>　第一版首页。帽子像贴纸浮在按钮上，帽檐白边与绿底形成生硬弧线；"
    "便便图标是暖棕，压在冷绿上失去了整个产品最核心的温度。</figcaption></figure>"
    % img_tag("images/screens/xmas-v1-index.png", "第一版圣诞首页"),
    "<h3>五条失败原因</h3>",
    "<ol>"
    "<li><b>主色替换破坏了识别。</b>便便图标、段位奖牌、金色称号全是棕金体系，按钮变绿后彼此失联。</li>"
    "<li><b>装饰与图标不同源。</b>现有图标是扁平几何 + 圆头描边的矢量风格；帽子是位图插画，质感不在同一体系。</li>"
    "<li><b>帽檐与按钮的接触关系生硬。</b>白描边压在实色圆上，出现一道硬弧线，没有「戴上去」的贴合感。</li>"
    "<li><b>金色没有成体系。</b>只在帽子、日历星点、雪花上零星出现，既没形成节奏，也没承担信息作用。</li>"
    "<li><b>全站换肤成本远高于收益。</b>8 个页面、3 个组件都要跟着改，漏改任何一处都会露出棕色。</li>"
    "</ol>",
    "<figure>%s<figcaption><b>图 B</b>　第一版欢迎卡。版式结构可用（标题 / 副文案 / 主按钮 / 次要出口），"
    "问题在配色：绿色按钮、棕色标题、暖白卡片三者不同源。下一版若沿用此版式，配色需整体重做。</figcaption></figure>"
    % img_tag("images/screens/xmas-v1-welcome.png", "第一版欢迎卡"),
    "<blockquote><b>给设计的结论</b>：主色建议不动。节日感靠装饰、图形与动效承载，"
    "而不是换掉那层让产品成立的暖棕。</blockquote>",
]
out.extend(appendix)
toc.append(("appendix", "附录 · 第一版反例（已废弃）"))

toc_html = "".join('<a href="#%s">%s</a>' % (a, ht.escape(t)) for a, t in toc)

CSS = """
:root{
  --bg:#f2f1ee; --card:#ffffff; --ink:#1c1c1e; --ink2:rgba(60,58,55,.66); --ink3:rgba(60,58,55,.42);
  --tint:#8b5e3c; --tint-strong:#6f4b30; --tint-soft:rgba(139,94,60,.10); --sep:rgba(60,58,55,.12);
}
*{box-sizing:border-box}
body{
  margin:0; background:var(--bg); color:var(--ink);
  font:400 16px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
}
.wrap{max-width:900px; margin:0 auto; padding:40px 20px 80px}
.hero{
  background:linear-gradient(180deg,#fffdf8 0%,#fff 100%);
  border:.5px solid var(--sep); border-radius:24px; padding:36px 32px; margin-bottom:28px;
}
.kicker{font-size:12px; letter-spacing:2px; text-transform:uppercase; color:var(--tint); font-weight:600}
.hero h1{font-size:34px; line-height:1.25; margin:12px 0 8px; letter-spacing:-.5px}
.hero p{margin:0; color:var(--ink2); font-size:15px}
.meta{margin-top:18px; display:flex; flex-wrap:wrap; gap:8px}
.pill{font-size:12.5px; color:var(--tint-strong); background:var(--tint-soft); border-radius:999px; padding:5px 12px}
.toc{background:var(--card); border:.5px solid var(--sep); border-radius:18px; padding:20px 24px; margin-bottom:28px}
.toc h2{font-size:13px; margin:0 0 10px; color:var(--ink3); font-weight:600; letter-spacing:1px}
.toc nav{display:grid; grid-template-columns:repeat(auto-fit,minmax(300px,1fr)); gap:2px 18px}
.toc a{color:var(--ink2); text-decoration:none; font-size:14px; padding:4px 0; display:block}
.toc a:hover{color:var(--tint-strong)}
main{background:var(--card); border:.5px solid var(--sep); border-radius:24px; padding:8px 40px 48px}
main h1{display:none}
h2{font-size:22px; line-height:1.35; margin:44px 0 14px; padding-top:8px; border-top:1px solid var(--sep)}
h2:first-of-type{border-top:none; margin-top:24px}
h3{font-size:17px; margin:30px 0 10px; color:var(--tint-strong)}
p{margin:12px 0}
strong{font-weight:600}
code{background:rgba(139,94,60,.09); color:#6f4b30; border-radius:5px; padding:1px 5px; font-size:13.5px;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace; word-break:break-word}
pre{background:#faf7f2; border:.5px solid var(--sep); border-radius:12px; padding:14px 16px; overflow-x:auto}
pre code{background:none; padding:0; color:#4a3a2c; font-size:13px; line-height:1.6}
ul,ol{margin:12px 0; padding-left:22px}
li{margin:6px 0}
blockquote{margin:14px 0; padding:12px 16px; background:rgba(139,94,60,.06); border-left:3px solid var(--tint); border-radius:0 10px 10px 0; color:var(--ink2); font-size:14.5px}
hr{border:none; border-top:1px solid var(--sep); margin:36px 0}
a{color:var(--tint-strong)}
figure{margin:20px 0 26px; text-align:center}
figure img{max-width:330px; width:100%; height:auto; border-radius:16px; border:.5px solid var(--sep); background:#fff; box-shadow:0 10px 30px rgba(60,45,30,.10)}
figcaption{margin-top:10px; font-size:13px; line-height:1.7; color:var(--ink3); text-align:left; background:rgba(139,94,60,.05); border-radius:10px; padding:10px 14px}
.tw{width:100%; overflow:hidden; margin:16px 0 22px; border:.5px solid var(--sep); border-radius:14px}
table{width:100%; table-layout:fixed; border-collapse:collapse; font-size:13.5px}
th,td{padding:10px 12px; text-align:left; vertical-align:top; word-break:break-word; overflow-wrap:anywhere}
td code,th code{overflow-wrap:anywhere; word-break:break-all}
thead th{background:#faf7f2; color:var(--ink2); font-weight:600; font-size:12.5px; border-bottom:1px solid var(--sep)}
tbody tr+tr td{border-top:1px solid var(--sep)}
.missing{padding:16px; background:#fff3f2; color:#a33; border-radius:10px}
footer{margin-top:28px; text-align:center; color:var(--ink3); font-size:12.5px}
@media (max-width:640px){
  .wrap{padding:20px 12px 60px}
  .hero{padding:24px 20px; border-radius:20px}
  .hero h1{font-size:26px}
  main{padding:4px 18px 32px; border-radius:20px}
  h2{font-size:19px; margin-top:34px}
  table{font-size:12.5px}
  th,td{padding:8px 9px}
}
"""

html_doc = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>拉了么 · 设计与交互说明</title>
<style>%s</style>
</head>
<body>
<div class="wrap">
  <section class="hero">
    <div class="kicker">LALEME · Design Spec</div>
    <h1>拉了么 · 设计与交互说明</h1>
    <p>给外部设计 Agent 的输入文档：产品是什么、每页长什么样、能改什么、不能改什么。</p>
    <div class="meta">
      <span class="pill">版本 v1.22.2</span>
      <span class="pill">8 个页面 · 4 个 tab</span>
      <span class="pill">单位 rpx（1pt = 2rpx）</span>
      <span class="pill">截图均为常态版本</span>
    </div>
  </section>

  <section class="toc">
    <h2>目录</h2>
    <nav>%s</nav>
  </section>

  <main>
%s
  </main>

  <footer>拉了么 · 设计与交互说明 · 由代码 v1.22.2 生成，尺寸与色值均取自实际实现</footer>
</div>
</body>
</html>
""" % (CSS, toc_html, "\n".join(out))

open(OUT, "w", encoding="utf-8").write(html_doc)
print("saved", OUT, os.path.getsize(OUT), "bytes,", len(toc), "sections,", len(IMG_CACHE), "images")
