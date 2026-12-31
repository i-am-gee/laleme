// 「羊年顺顺 · 新年海报」Canvas 2D 绘制（三套风格共用的数据驱动管线）
// 所有坐标 / 文案 / 色值 / 矢量装饰原语都来自 utils/annual-poster.js 的 layout，
// 本模块只按 layout 画：背景 → 点阵 → 信笺 → 装饰原语（折线/朱印/盖章格）→ 边框 → 光圈 → 四角星
//   → 品牌栏 → 顶部文字 → 段位便便 → 表情与段位装饰 → 段位铭牌 → 祝福与次数 → 米纸卡片（CTA + 小程序码）。
// 便便按段位换色：在透明局部缓冲（离屏 canvas）里画入吉祥物并取像素，避免纸色 / 盖章格误入筛选，
// 再把换色结果整块合回主画布；缓冲不可用时降级为原色便便 + 同系铭牌 + 真实段位文字，不阻断出图。

const poster = require('./annual-poster.js');

const TAU = Math.PI * 2;

function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.max(0, Math.min(r || 0, w / 2, h / 2));
    ctx.beginPath();
    if (rr <= 0) {
        ctx.rect(x, y, w, h);
        return;
    }
    if (w === h && Math.abs(rr - w / 2) < 0.001) {
        ctx.arc(x + w / 2, y + h / 2, w / 2, 0, TAU);
        return;
    }
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, 0);
    ctx.lineTo(x + w, y + h - rr);
    ctx.arc(x + w - rr, y + h - rr, rr, 0, Math.PI / 2);
    ctx.lineTo(x + rr, y + h);
    ctx.arc(x + rr, y + h - rr, rr, Math.PI / 2, Math.PI);
    ctx.lineTo(x, y + rr);
    ctx.arc(x + rr, y + rr, rr, Math.PI, Math.PI * 1.5);
    ctx.closePath();
}

function buildEllipsePath(ctx, cx, cy, rx, ry, a0, a1) {
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
        ctx.ellipse(cx, cy, rx, ry, 0, a0, a1);
        return;
    }
    // 兜底：无 ellipse 的基础库用缩放圆弧构造路径（路径在构造时即落在设备坐标，恢复变换后描边线宽仍均匀）
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.arc(0, 0, rx, a0, a1);
    ctx.restore();
}

function fillRing(ctx, cx, cy, rInner, rOuter, fill) {
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, 0, TAU, false);
    ctx.arc(cx, cy, rInner, 0, TAU, true);
    ctx.fillStyle = fill;
    ctx.fill();
}

function rgb(c) {
    return 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';
}

function rgba(c, a) {
    return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')';
}

function mixColor(c1, c2, t) {
    return [
        Math.round(c1[0] * (1 - t) + c2[0] * t),
        Math.round(c1[1] * (1 - t) + c2[1] * t),
        Math.round(c1[2] * (1 - t) + c2[2] * t),
    ];
}

/* ---------------- 背景与承托层 ---------------- */

// 背景由 layout.background 提供：cover（纵向渐变 + 两侧压暗 + 中央暖光）或 solid（纯色平涂）
function drawBackground(ctx, layout) {
    const bg = layout.background || { kind: 'solid', color: '#FFF9F1' };
    const W = layout.width;
    const H = layout.height;
    if (bg.kind === 'cover' && bg.stops && bg.stops.length) {
        const vg = ctx.createLinearGradient(0, 0, 0, H);
        bg.stops.forEach(function (s) {
            vg.addColorStop(s[0], s[1]);
        });
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, W, H);

        if (bg.side) {
            // 左右两侧压暗（钟形柔光柱）
            const sg = ctx.createLinearGradient(0, 0, W, 0);
            const sideStops = [
                [0, 0.56], [0.08, 0.50], [0.16, 0.40], [0.24, 0.25], [0.31, 0.12], [0.39, 0.04],
                [0.5, 0], [0.61, 0.04], [0.69, 0.12], [0.76, 0.25], [0.84, 0.40], [0.92, 0.50], [1, 0.56],
            ];
            sideStops.forEach(function (st) {
                sg.addColorStop(st[0], 'rgba(' + bg.side + ',' + st[1] + ')');
            });
            ctx.fillStyle = sg;
            ctx.fillRect(0, 0, W, H);
        }
        if (bg.glow) {
            // 中央暖光（托住光圈）
            const glow = ctx.createRadialGradient(bg.glow.cx, bg.glow.cy, 0, bg.glow.cx, bg.glow.cy, bg.glow.r);
            glow.addColorStop(0, bg.glow.inner);
            glow.addColorStop(1, bg.glow.outer);
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, W, H);
        }
        return;
    }
    ctx.fillStyle = bg.color || '#FFF9F1';
    ctx.fillRect(0, 0, W, H);
}

function drawDots(ctx, W, H) {
    ctx.fillStyle = 'rgba(255,196,152,0.26)';
    for (let gy = 11; gy < H; gy += 24) {
        for (let gx = 12; gx < W; gx += 24) {
            ctx.fillRect(gx, gy, 2, 2);
        }
    }
}

// 信笺纸：圆角矩形 + 柔和投影（streak 使用；其余风格 paper 为 null）
function drawPaper(ctx, paper) {
    if (!paper) {
        return;
    }
    ctx.save();
    if (paper.shadow) {
        ctx.shadowColor = paper.shadow.color;
        ctx.shadowBlur = paper.shadow.blur;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = paper.shadow.dy || 0;
    }
    ctx.fillStyle = paper.fill;
    roundRectPath(ctx, paper.x, paper.y, paper.w, paper.h, paper.r);
    ctx.fill();
    ctx.restore();
}

function drawFrame(ctx, f) {
    ctx.strokeStyle = f.color;
    ctx.lineWidth = 1;
    ctx.strokeRect(f.x + 0.5, f.y + 0.5, f.w - 1, f.h - 1);
}

/* ---------------- 光圈与四角星 ---------------- */

function drawHalo(ctx, h) {
    const cx = h.cx;
    const cy = h.cy;
    const innerR = h.innerRing + 12;

    // 内部柔光
    const inner = ctx.createRadialGradient(cx, cy, 0, cx, cy, innerR);
    inner.addColorStop(0, 'rgba(255,150,100,0.085)');
    inner.addColorStop(1, 'rgba(255,150,100,0)');
    ctx.fillStyle = inner;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, TAU);
    ctx.fill();

    // 三层环带
    h.bands.forEach(function (b) {
        fillRing(ctx, cx, cy, b[0], b[1], 'rgba(255,150,100,' + b[2] + ')');
    });

    // 外围柔光
    const outer = ctx.createRadialGradient(cx, cy, h.glow[0], cx, cy, h.glow[1]);
    outer.addColorStop(0, 'rgba(255,150,100,' + h.glow[2] + ')');
    outer.addColorStop(1, 'rgba(255,150,100,0)');
    ctx.fillStyle = outer;
    ctx.beginPath();
    ctx.arc(cx, cy, h.glow[1], 0, TAU);
    ctx.fill();

    // 内圈细线环
    ctx.strokeStyle = 'rgba(255,150,100,0.30)';
    ctx.lineWidth = 2.7;
    ctx.beginPath();
    ctx.arc(cx, cy, h.innerRing, 0, TAU);
    ctx.stroke();

    // 虚线环（小圆点）
    ctx.fillStyle = 'rgba(255,222,184,0.46)';
    for (let k = 0; k < h.dots; k += 1) {
        const ang = TAU * k / h.dots;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * h.dotsRing, cy + Math.sin(ang) * h.dotsRing, 1.7, 0, TAU);
        ctx.fill();
    }
}

function sparklePoints(cx, cy, R, waist) {
    const w = waist == null ? 0.17 : waist;
    const tips = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    const pts = [];
    const n = 22;
    for (let i = 0; i < 4; i += 1) {
        const p0 = tips[i];
        const p1 = tips[(i + 1) % 4];
        const c0 = -w * (p0[0] + p1[0]);
        const c1 = -w * (p0[1] + p1[1]);
        for (let k = 0; k < n; k += 1) {
            const t = k / n;
            const u = 1 - t;
            const bx = u * u * p0[0] + 2 * u * t * c0 + t * t * p1[0];
            const by = u * u * p0[1] + 2 * u * t * c1 + t * t * p1[1];
            pts.push([cx + bx * R, cy + by * R]);
        }
    }
    return pts;
}

function star5Points(cx, cy, R) {
    const pts = [];
    for (let i = 0; i < 10; i += 1) {
        const ang = -Math.PI / 2 + i * Math.PI / 5;
        const rr = i % 2 === 0 ? R : R * 0.44;
        pts.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
    }
    return pts;
}

function tracePoly(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i += 1) {
        ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
}

function drawStars(ctx, stars) {
    (stars || []).forEach(function (s) {
        const pts = sparklePoints(s.cx, s.cy, s.r);
        ctx.save();
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 8;
        tracePoly(ctx, pts);
        ctx.fillStyle = s.color;
        ctx.fill();
        ctx.restore();
    });
}

/* ---------------- 文字 ---------------- */

function setFont(ctx, spec, size) {
    ctx.font = spec.weight + ' ' + (size || spec.size) + 'px ' + (spec.serif ? poster.FONT_SERIF : poster.FONT_SANS);
}

// 解析一段带字距的文字：必要时按 maxW 逐步缩小字号（不低于 minSize）；
// 降到 minSize 仍超宽时给出横向压缩比例 scale（最终限宽保障），保证不越过码区与画面边界。
function resolveText(ctx, spec) {
    const chars = spec.value.split('');
    let size = spec.size;
    const minSize = spec.minSize || size;
    let widths = [];
    let total = 0;
    let scale = 1;
    for (;;) {
        setFont(ctx, spec, size);
        widths = [];
        total = 0;
        for (let i = 0; i < chars.length; i += 1) {
            const w = ctx.measureText(chars[i]).width;
            widths.push(w);
            total += w;
        }
        total += spec.tracking * Math.max(0, chars.length - 1);
        if (spec.maxW && total > spec.maxW) {
            if (size > minSize) {
                size = Math.max(minSize, size - 2);
                continue;
            }
            scale = spec.maxW / total;
        }
        break;
    }
    const baseline = (spec.cy !== undefined && spec.centerK !== undefined)
        ? spec.cy + spec.centerK * size
        : spec.y;
    return { size: size, widths: widths, total: total, scale: scale, drawnWidth: total * scale, baseline: baseline, chars: chars };
}

function measureTracked(ctx, spec) {
    const r = resolveText(ctx, spec);
    return Math.min(r.total, spec.maxW || r.total);
}

function drawText(ctx, spec) {
    if (!spec || !spec.value) {
        return 0;
    }
    const res = resolveText(ctx, spec);
    ctx.save();
    setFont(ctx, spec, res.size);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = spec.color;
    if (spec.shadow) {
        ctx.shadowColor = spec.shadow.color;
        ctx.shadowBlur = spec.shadow.blur;
        ctx.shadowOffsetX = spec.shadow.dx || 0;
        ctx.shadowOffsetY = spec.shadow.dy || 0;
    }
    const anchor = spec.x;
    let offset = 0;
    if (spec.align === 'center') {
        offset = -res.total / 2;
    } else if (spec.align === 'right') {
        offset = -res.total;
    }
    if (res.scale < 1) {
        // 最小字号仍超宽：以对齐锚点为中心横向压缩绘制（字形保持完整，右侧不侵占码区）
        ctx.translate(anchor, res.baseline);
        ctx.scale(res.scale, 1);
        let pen = offset;
        for (let i = 0; i < res.chars.length; i += 1) {
            ctx.fillText(res.chars[i], pen, 0);
            pen += res.widths[i] + spec.tracking;
        }
    } else {
        let pen = anchor + offset;
        for (let i = 0; i < res.chars.length; i += 1) {
            ctx.fillText(res.chars[i], pen, res.baseline);
            pen += res.widths[i] + spec.tracking;
        }
    }
    ctx.restore();
    return res.drawnWidth;
}

function drawTextsByGroup(ctx, texts, group) {
    (texts || []).forEach(function (t) {
        if ((t.group || 'top') === group) {
            drawText(ctx, t);
        }
    });
}

// 像素重着色不可用/失败时的统一降级：主体保留原色、铭牌与表情改用同一套中性暖棕配色，不画段位装饰
function pickPaint(layout, recolorOk) {
    if (recolorOk) {
        return { fallback: false, tier: layout.mascot.tier, face: layout.mascot.face, decor: layout.mascot.decor };
    }
    const fb = layout.fallbackTier;
    return {
        fallback: true,
        tier: { key: fb.key, top: fb.top, bottom: fb.bottom, ink: fb.ink },
        face: fb.face,
        decor: [],
    };
}

/* ---------------- 段位便便 ---------------- */

function drawMascotBase(ctx, layout, img, options) {
    const m = layout.mascot;
    const opts = options || {};

    // 便便后的暖色衬托光（仅顺风封面提供；其余风格为 null）
    if (m.glow) {
        const gl = m.glow;
        const g = ctx.createRadialGradient(gl.cx, gl.cy, gl.r0, gl.cx, gl.cy, gl.r1);
        g.addColorStop(0, gl.inner);
        g.addColorStop(1, gl.outer);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(gl.cx, gl.cy, gl.r1, 0, TAU);
        ctx.fill();
    }

    const drawOriginal = function () {
        ctx.save();
        ctx.shadowColor = 'rgba(60,14,12,0.46)';
        ctx.shadowBlur = 15;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 20;
        ctx.drawImage(img, m.drawX, m.drawY, m.drawW, m.drawH);
        ctx.restore();
    };

    // 段位换色：在透明局部缓冲里画入吉祥物并取像素，只改棕色主体，金羊角与奶白描边保留；
    // 纸色 / 盖章格不进缓冲，不会被误筛。缓冲创建、取像素或合回失败时降级为原色便便并返回 false。
    let recolorOk = false;
    if (typeof opts.createBuffer === 'function') {
        let buf = null;
        let bctx = null;
        try {
            buf = opts.createBuffer(m.w, m.h);
        } catch (e) {
            buf = null;
        }
        if (buf) {
            try {
                bctx = typeof buf.getContext === 'function' ? buf.getContext('2d') : buf;
            } catch (e) {
                bctx = null;
            }
        }
        if (bctx && typeof bctx.drawImage === 'function' && typeof bctx.getImageData === 'function' && typeof bctx.putImageData === 'function') {
            try {
                if (typeof bctx.clearRect === 'function') {
                    bctx.clearRect(0, 0, m.w, m.h);
                }
                bctx.drawImage(img, m.drawX - m.x, m.drawY - m.y, m.drawW, m.drawH);
                const imgData = bctx.getImageData(0, 0, m.w, m.h);
                recolorBody(imgData.data, m);
                bctx.putImageData(imgData, 0, 0);
                const bcanvas = buf.canvas || buf;
                ctx.save();
                try {
                    ctx.shadowColor = 'rgba(60,14,12,0.46)';
                    ctx.shadowBlur = 15;
                    ctx.shadowOffsetX = 0;
                    ctx.shadowOffsetY = 20;
                    ctx.drawImage(bcanvas, m.x, m.y, m.w, m.h);
                    recolorOk = true;
                } finally {
                    // 合回失败也会恢复主画布状态，避免投影样式泄漏给降级重画与后续卡片
                    ctx.restore();
                }
            } catch (e) {
                recolorOk = false;
            }
        }
    }
    if (!recolorOk) {
        drawOriginal();
    }
    return recolorOk;
}

// data 的每一行对应海报纵向 m.y + row（与局部缓冲像素 1:1），按主体范围映射段位渐变
function recolorBody(data, m) {
    const top = m.tier.top;
    const bottom = m.tier.bottom;
    const lo = m.lumLo;
    const hi = m.lumHi;
    const y0 = m.bodyY0;
    const span = m.bodyY1 - m.bodyY0;
    const W = m.w;
    const H = m.h;
    for (let y = 0; y < H; y += 1) {
        const py = m.y + y + 0.5;
        let yfrac = (py - y0) / span;
        if (yfrac < 0) {
            yfrac = 0;
        } else if (yfrac > 1) {
            yfrac = 1;
        }
        const base = 0.84 - 0.76 * yfrac;
        for (let x = 0; x < W; x += 1) {
            const i = (y * W + x) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
            if (max === 0) {
                continue;
            }
            const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
            const delta = max - min;
            if (delta / max <= 0.22) {
                continue;
            }
            let hue;
            if (max === r) {
                hue = ((g - b) / delta + 6) % 6 * 60;
            } else if (max === g) {
                hue = ((b - r) / delta + 2) * 60;
            } else {
                hue = ((r - g) / delta + 4) * 60;
            }
            if (hue < 14 || hue >= 27) {
                continue;
            }
            const lum = (r + g + b) / 765;
            let l = (lum - lo) / (hi - lo);
            if (l < 0) {
                l = 0;
            } else if (l > 1) {
                l = 1;
            }
            let t = base + 0.18 * (l - 0.5);
            if (t < 0) {
                t = 0;
            } else if (t > 1) {
                t = 1;
            }
            data[i] = Math.round(bottom[0] + (top[0] - bottom[0]) * t);
            data[i + 1] = Math.round(bottom[1] + (top[1] - bottom[1]) * t);
            data[i + 2] = Math.round(bottom[2] + (top[2] - bottom[2]) * t);
        }
    }
}

function drawPrimitives(ctx, list) {
    (list || []).forEach(function (p) {
        if (p.k === 'ellipse') {
            buildEllipsePath(ctx, p.cx, p.cy, p.rx, p.ry, 0, TAU);
            if (p.stroke) {
                ctx.strokeStyle = p.color;
                ctx.lineWidth = p.lw;
                ctx.stroke();
            } else {
                ctx.fillStyle = p.color;
                ctx.fill();
            }
        } else if (p.k === 'arc') {
            buildEllipsePath(ctx, p.cx, p.cy, p.rx, p.ry, p.a0, p.a1);
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.lw;
            ctx.stroke();
        } else if (p.k === 'line') {
            ctx.beginPath();
            ctx.moveTo(p.x1, p.y1);
            ctx.lineTo(p.x2, p.y2);
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.lw;
            ctx.stroke();
        } else if (p.k === 'polyline') {
            ctx.beginPath();
            ctx.moveTo(p.points[0][0], p.points[0][1]);
            for (let i = 1; i < p.points.length; i += 1) {
                ctx.lineTo(p.points[i][0], p.points[i][1]);
            }
            ctx.strokeStyle = p.color;
            ctx.lineWidth = p.lw;
            if (p.cap) {
                ctx.lineCap = p.cap;
            }
            ctx.lineJoin = 'round';
            ctx.stroke();
        } else if (p.k === 'roundRect') {
            ctx.save();
            if (p.shadow) {
                ctx.shadowColor = p.shadow.color;
                ctx.shadowBlur = p.shadow.blur;
                ctx.shadowOffsetX = 0;
                ctx.shadowOffsetY = p.shadow.dy || 0;
            }
            roundRectPath(ctx, p.x, p.y, p.w, p.h, p.r);
            if (p.fill) {
                ctx.fillStyle = p.fill;
                ctx.fill();
            }
            if (p.stroke) {
                ctx.strokeStyle = p.stroke;
                ctx.lineWidth = p.lw || 1;
                ctx.stroke();
            }
            ctx.restore();
        } else if (p.k === 'sparkle') {
            tracePoly(ctx, sparklePoints(p.cx, p.cy, p.r));
            ctx.fillStyle = p.color;
            ctx.fill();
        } else if (p.k === 'star5') {
            tracePoly(ctx, star5Points(p.cx, p.cy, p.r));
            ctx.fillStyle = p.color;
            ctx.fill();
        } else if (p.k === 'poly') {
            tracePoly(ctx, p.points);
            ctx.fillStyle = p.fill;
            ctx.fill();
            if (p.stroke) {
                ctx.strokeStyle = p.stroke;
                ctx.lineWidth = p.lw;
                ctx.lineJoin = 'round';
                ctx.stroke();
            }
        }
    });
}

/* ---------------- 各区块 ---------------- */

function drawHeader(ctx, layout, images, textByKey) {
    const l = layout.logo;
    // 奶油圆角方块 + 官方品牌标识
    ctx.fillStyle = l.fill;
    roundRectPath(ctx, l.x, l.y, l.w, l.h, l.r);
    ctx.fill();
    const logoImg = images.logo;
    if (logoImg) {
        ctx.drawImage(logoImg, l.img.x, l.img.y, l.img.w, l.img.h);
    }
    drawText(ctx, textByKey.brand);
    const d = layout.divider;
    if (d) {
        ctx.beginPath();
        ctx.moveTo(d.x1, d.y);
        ctx.lineTo(d.x2, d.y);
        ctx.strokeStyle = d.color;
        ctx.lineWidth = 1;
        ctx.stroke();
    }
}

function drawBadge(ctx, layout, textByKey, paint) {
    const b = layout.badgeBox;
    const baseSpec = textByKey[b.textKey];
    if (!baseSpec) {
        return;
    }
    const tier = paint ? paint.tier : layout.mascot.tier;
    const spec = (paint && paint.fallback)
        ? Object.assign({}, baseSpec, { color: layout.fallbackTier.badgeText })
        : baseSpec;
    const tw = measureTracked(ctx, spec);
    const w = Math.round(tw + b.padX * 2);
    const x0 = Math.round(b.cx - w / 2);
    const y0 = b.y;
    const h = b.h;

    // 投影 + 奶白外描边
    ctx.save();
    ctx.shadowColor = b.shadow.color;
    ctx.shadowBlur = b.shadow.blur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = b.shadow.dy;
    ctx.fillStyle = b.borderColor;
    roundRectPath(ctx, x0, y0, w, h, h / 2);
    ctx.fill();
    ctx.restore();

    // 段位渐变内芯
    const inset = b.border;
    const ix = x0 + inset;
    const iy = y0 + inset;
    const iw = w - inset * 2;
    const ih = h - inset * 2;
    const ir = ih / 2;
    const topTint = mixColor(tier.top, [255, 255, 255], b.topTint || 0);
    const bottomTint = mixColor(tier.bottom, [255, 255, 255], b.bottomTint || 0);
    const grad = ctx.createLinearGradient(0, iy, 0, iy + ih);
    grad.addColorStop(0, rgb(topTint));
    grad.addColorStop(1, rgb(bottomTint));
    ctx.fillStyle = grad;
    roundRectPath(ctx, ix, iy, iw, ih, ir);
    ctx.fill();

    // 顶部一道细高光（金属牌质感），裁在内芯里
    ctx.save();
    roundRectPath(ctx, ix, iy, iw, ih, ir);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,' + b.glossAlpha + ')';
    buildEllipsePath(ctx, ix + iw * 0.5, iy - ih * 0.4, iw * 0.7, ih * 0.85, 0, TAU);
    ctx.fill();
    ctx.restore();

    drawText(ctx, spec);
}

function drawCard(ctx, layout, images, textByKey) {
    const c = layout.card;
    ctx.fillStyle = c.fill;
    roundRectPath(ctx, c.x, c.y, c.w, c.h, c.r);
    ctx.fill();

    drawText(ctx, textByKey.cardTitle);
    drawText(ctx, textByKey.cardLine);

    if (c.line) {
        ctx.beginPath();
        ctx.moveTo(c.line.x1, c.line.y);
        ctx.lineTo(c.line.x2, c.line.y);
        ctx.strokeStyle = c.line.color;
        ctx.lineWidth = 1;
        ctx.stroke();
    }

    // CTA 文案 + 手绘箭头
    const ctaW = drawText(ctx, textByKey.cta);
    const a = layout.ctaArrow;
    const ax0 = textByKey.cta.x + ctaW + a.gap;
    const ax1 = ax0 + a.len;
    ctx.save();
    ctx.strokeStyle = a.color;
    ctx.lineWidth = a.lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(ax0, a.cy);
    ctx.lineTo(ax1, a.cy);
    ctx.moveTo(ax1 - a.head, a.cy - a.spread);
    ctx.lineTo(ax1, a.cy);
    ctx.lineTo(ax1 - a.head, a.cy + a.spread);
    ctx.stroke();
    ctx.restore();

    // 小程序码：白色圆角块 + 官方码（等比、留白 20px）
    const q = layout.qr;
    ctx.fillStyle = q.block.fill;
    roundRectPath(ctx, q.block.x, q.block.y, q.block.w, q.block.h, q.block.r);
    ctx.fill();
    if (images.qr) {
        ctx.drawImage(images.qr, q.img.x, q.img.y, q.img.w, q.img.h);
    }
}

function drawPoster(ctx, layout, images, options) {
    const imgs = images || {};
    const textByKey = {};
    (layout.texts || []).forEach(function (t) {
        textByKey[t.key] = t;
    });

    drawBackground(ctx, layout);
    if (layout.pattern === 'dots') {
        drawDots(ctx, layout.width, layout.height);
    }
    drawPaper(ctx, layout.paper);
    drawPrimitives(ctx, layout.decorBack);
    if (layout.frame) {
        drawFrame(ctx, layout.frame);
    }
    if (layout.halo) {
        drawHalo(ctx, layout.halo);
    }
    drawStars(ctx, layout.stars);
    drawHeader(ctx, layout, imgs, textByKey);

    drawTextsByGroup(ctx, layout.texts, 'top');
    drawTextsByGroup(ctx, layout.texts, 'decor');

    const recolorOk = imgs.mascot ? drawMascotBase(ctx, layout, imgs.mascot, options) : false;
    const paint = pickPaint(layout, recolorOk);
    drawPrimitives(ctx, paint.face);
    drawPrimitives(ctx, paint.decor);

    drawBadge(ctx, layout, textByKey, paint);
    drawTextsByGroup(ctx, layout.texts, 'post');
    drawCard(ctx, layout, imgs, textByKey);
}

module.exports = {
    drawPoster: drawPoster,
    resolveText: resolveText,
    pickPaint: pickPaint,
    recolorBody: recolorBody,
    sparklePoints: sparklePoints,
    buildEllipsePath: buildEllipsePath,
    roundRectPath: roundRectPath,
};
