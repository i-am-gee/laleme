// 分享公共模块：5:4 分享卡片海报绘制（适配微信缩略图，不裁切）+ 三页统一分享内容
// 海报内容 = 单张九宫格（品牌 / 本月打卡 / 成就徽章 / 日历 / 利益点 / 连续记录 / 小程序码）
// 缓存于模块级变量：同统计数据只绘制一次，index/stats/me 共用

const { SHARE_TITLES, BADGES, monthCalendar, streakDays, achievements } = require('./constants.js');
const invite = require('./invite.js');

let cachedPath = '';
let cachedKey = '';
let latestKey = '';
let pendingDrawing = {};
let drawSeq = 0; // 每次发起绘制任务的唯一身份；清空/重开/替换后旧任务回调一律忽略
const POSTER_VERSION = 6; // 视觉改版或缓存键口径变化时递增（6：键含逐格日历与年月，按当前快照取图）
// 固定通用分享图：自定义海报尚未就绪 / 快照已变化时使用，避免把旧日历或旧数据配给当前分享
const SHARE_FALLBACK_IMAGE = '/assets/share/cover-5x4.png';

// 分享用的统计数据：一次算好，三页共用
function makeStats(records) {
    const list = records || [];
    const calendar = monthCalendar(list);
    const got = achievements(list);
    return {
        streak: streakDays(list),
        monthDays: calendar.activeDays,
        calendar: calendar,
        badges: BADGES.map(function (b) {
            return { id: b.id, on: !!got[b.id] };
        }),
    };
}

// 缓存键覆盖海报实际绘制用到的全部输入：年月、逐格绘制状态、今日、连续天数、本月天数、徽章。
// 逐格状态与绘制一一对应：空白格 '_'、无记录 '0'、今日无记录 't'、有记录 '1'、多次记录 '2'（会画金点）。
function posterKey(stats) {
    const s = stats || {};
    const cal = s.calendar || {};
    const badges = (s.badges || []).map(function (b) { return b.on ? '1' : '0'; }).join('');
    const marks = (cal.cells || []).map(function (c) {
        if (!c) {
            return '-';
        }
        if (c.blank) {
            return '_';
        }
        if (c.count > 1) {
            return '2';
        }
        if (c.count > 0) {
            return '1';
        }
        return c.today ? 't' : '0';
    }).join('');
    return [
        POSTER_VERSION,
        s.streak || 0,
        s.monthDays || 0,
        cal.year || 0,
        cal.monthIndex === undefined ? '' : cal.monthIndex,
        cal.today === undefined ? '' : cal.today,
        marks,
        badges,
    ].join('|');
}

function makeTitle(streak, month) {
    if (streak <= 0 && month <= 0) {
        return '今天拉了么？我们一起开始记吧';
    }
    const tpl = SHARE_TITLES[Math.floor(Math.random() * SHARE_TITLES.length)];
    return tpl.replace('{s}', String(streak)).replace('{m}', String(month));
}

// 统一的分享信息：任何页面发出，好友看到的都是同一张卡片（标题 + 挑战落地页 + 海报图）
// 路径统一经 invite.withRef 追加邀请码 ref 与分享入口 ch，落地页据此记录来源
function makeShareInfo(stats, channel) {
    const streak = (stats && stats.streak) || 0;
    const month = (stats && stats.monthDays) || 0;
    const info = {
        title: makeTitle(streak, month),
        path: invite.withRef('/pages/index/index?challenge=1&streak=' + streak + '&month=' + month, channel || 'home'),
        imageUrl: getPosterImage(stats),
    };
    return info;
}

// ---------------- 分享计数与「大屎官」称号 ----------------
// 按「拉起分享的次数」计数（微信不回调发送结果，只能以拉起为准），满 3 次发称号
const SHARE_COUNT_KEY = 'laleme_share_count';
const SHARE_BADGE_KEY = 'laleme_share_badge';
const GOLD_OFF_KEY = 'laleme_gold_off';
const SHARE_BADGE_TARGET = 3;

function shareCount() {
    const n = parseInt(wx.getStorageSync(SHARE_COUNT_KEY), 10);
    return isNaN(n) || n < 0 ? 0 : n;
}

function shareBadge() {
    return wx.getStorageSync(SHARE_BADGE_KEY) === 1;
}

// 每次拉起分享调用一次；返回本次之后的进度，earned 标记是否「刚好达成」
// 分享面板当时正盖着页面，所以只留标记，等回到首页再播动效
function trackShare() {
    if (shareBadge()) {
        // 已解锁后继续分享，同样给一次致谢
        wx.setStorageSync('laleme_thanks_flag', Date.now());
        return { count: shareCount(), earned: false, badge: true };
    }
    const next = shareCount() + 1;
    wx.setStorageSync(SHARE_COUNT_KEY, next);
    if (next >= SHARE_BADGE_TARGET) {
        wx.setStorageSync(SHARE_BADGE_KEY, 1);
        wx.setStorageSync('laleme_badge_flag', Date.now());
        // 称号庆祝更隆重，别让致谢跟在后面再来一场
        wx.removeStorageSync('laleme_thanks_flag');
        return { count: next, earned: true, badge: true };
    }
    wx.setStorageSync('laleme_thanks_flag', Date.now());
    return { count: next, earned: false, badge: false };
}

// 导出备份时带上，导入时再写回，保证「整份数据」可迁移
function shareMeta() {
    return { shareCount: shareCount(), shareBadge: shareBadge() };
}

// 「黄金大屎官」的显示开关：解锁后可手动切回普通外观，纯视觉，不影响称号本身
function shareGold() {
    return shareBadge() && !wx.getStorageSync(GOLD_OFF_KEY);
}

// 返回切换后的新状态；未解锁时不给切
function toggleGold() {
    if (!shareBadge()) {
        return false;
    }
    const off = !wx.getStorageSync(GOLD_OFF_KEY);
    if (off) {
        wx.setStorageSync(GOLD_OFF_KEY, 1);
    } else {
        wx.removeStorageSync(GOLD_OFF_KEY);
    }
    return !off;
}

function setShareState(count, badge) {
    const n = Math.max(0, Math.min(parseInt(count, 10) || 0, 99));
    if (n > 0) {
        wx.setStorageSync(SHARE_COUNT_KEY, n);
    } else {
        wx.removeStorageSync(SHARE_COUNT_KEY);
    }
    if (badge) {
        wx.setStorageSync(SHARE_BADGE_KEY, 1);
    } else {
        wx.removeStorageSync(SHARE_BADGE_KEY);
    }
    // 恢复后默认展示金色，不继承上一次的隐藏状态
    wx.removeStorageSync(GOLD_OFF_KEY);
}

// 清空全部数据时一并抹掉分享进度与称号
function clearShareState() {
    wx.removeStorageSync(SHARE_COUNT_KEY);
    wx.removeStorageSync(SHARE_BADGE_KEY);
    wx.removeStorageSync(GOLD_OFF_KEY);
    // 清空数据后旧海报不再对应当前快照：丢弃缓存并作废所有在途绘制任务（迟到回调不再入缓存）
    drawSeq += 1;
    cachedPath = '';
    cachedKey = '';
    latestKey = '';
    pendingDrawing = {};
}

// 页面 onReady/数据就绪后调用；页面需含 <canvas type="2d" id="shareCanvas"/>
// 同一快照的在途绘制合并为一次；晚到的旧快照结果不覆盖缓存（只认最新请求的 key）
function ensurePoster(page, stats) {
    const key = posterKey(stats);
    latestKey = key;
    if (cachedPath && cachedKey === key) {
        return;
    }
    if (pendingDrawing[key]) {
        return;
    }
    const token = (drawSeq += 1);
    pendingDrawing[key] = token;
    const isCurrent = function () {
        return pendingDrawing[key] === token;
    };
    const release = function () {
        if (isCurrent()) {
            delete pendingDrawing[key];
        }
    };
    const done = function (path) {
        // 清空/重开/被新任务替换后的迟到回调：既不改缓存，也不清掉新任务的在途标记
        if (!isCurrent()) {
            return;
        }
        delete pendingDrawing[key];
        if (path && key === latestKey) {
            cachedPath = path;
            cachedKey = key;
        }
    };
    wx.createSelectorQuery()
        .in(page)
        .select('#shareCanvas')
        .fields({ node: true, size: true })
        .exec(function (res) {
            if (!isCurrent()) {
                return;
            }
            if (!res || !res[0] || !res[0].node) {
                release();
                return; // 画布未就绪，等下一次 onShow 重试
            }
            drawPoster(res[0].node, stats, done, release);
        });
}

// 只有传入有效快照且缓存键与之一致时才返回自定义海报路径；无快照/无缓存/已变化一律为空
function getPosterPath(stats) {
    if (!stats) {
        return '';
    }
    return (cachedPath && cachedKey === posterKey(stats)) ? cachedPath : '';
}

// 分享出口统一用这个：快照匹配用当前海报，未就绪/已变化用固定通用图
function getPosterImage(stats) {
    return getPosterPath(stats) || SHARE_FALLBACK_IMAGE;
}

/* ---------------- 海报绘制 ---------------- */
// 5:4 微信分享缩略图：单张九宫格（3×3），把品牌、记录数据、利益点和小程序码都排进格子里
const W = 500;
const H = 400;
const SANS = '"PingFang SC", "Microsoft YaHei", sans-serif';
const SERIF = '"Songti SC", STSong, SimSun, serif';
const PAPER = '#f7ecdc';
const INK = '#35251d';
const CREAM = '#fff8ee';
const GOLD = '#f3c482';
const PEACH = '#f4d3ad';
const WHITE = '#fffdf9';
const BROWN = '#8b5e3c';
const DEEP = '#7a5230';
const QR_SRC = '/assets/annual/miniprogram-code.png'; // 正式小程序码（scene=from=annual，落地首页）

// 预加载徽章图标与小程序码（canvas 2d 必须走 canvas.createImage）
function loadBadgeImages(canvas, badges, done) {
    const list = badges || [];
    const images = {};
    let pending = list.length + 1; // 徽章 + 小程序码，码加载失败不阻塞海报
    let finished = false;

    function settle() {
        pending -= 1;
        if (pending <= 0 && !finished) {
            finished = true;
            done(images);
        }
    }

    const qr = canvas.createImage();
    qr.onload = function () {
        images.qr = qr;
        settle();
    };
    qr.onerror = function () {
        settle();
    };
    qr.src = QR_SRC;

    list.forEach(function (b) {
        const meta = BADGES.filter(function (x) { return x.id === b.id; })[0];
        if (!meta) {
            settle();
            return;
        }
        const img = canvas.createImage();
        img.onload = function () {
            images[b.id] = img;
            settle();
        };
        img.onerror = function () {
            settle();
        };
        img.src = b.on ? meta.iconOn : meta.iconOff;
    });

    // 兜底：1.2s 内没加载完也照常出图（缺的徽章跳过，用降级圆点）
    setTimeout(function () {
        if (!finished) {
            finished = true;
            done(images);
        }
    }, 1200);
}

function drawPoster(canvas, stats, done, onFail) {
    loadBadgeImages(canvas, (stats && stats.badges) || [], function (images) {
        paint(canvas, stats, images);
        wx.canvasToTempFilePath({
            canvas: canvas,
            destWidth: W,
            destHeight: H,
            success: function (r) {
                done(r.tempFilePath);
            },
            fail: function () {
                // 海报失败不影响分享：回调失败让在途标记释放，分享走固定通用图
                if (typeof onFail === 'function') {
                    onFail();
                }
            },
        });
    });
}

function paint(canvas, stats, images) {
    const ctx = canvas.getContext('2d');
    const dpr = Math.min((wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 2) || 2, 3);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.scale(dpr, dpr);

    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';

    const padX = 10;
    const padY = 11;
    const gap = 6;
    const tw = 156;
    const th = 122;
    const radius = 13;

    function txt(value, x, y, size, weight, color, align, serif) {
        ctx.textAlign = align || 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = color;
        ctx.font = (weight || 500) + ' ' + size + 'px ' + (serif ? SERIF : SANS);
        ctx.fillText(value, x, y);
    }
    function tile(col, row, bg) {
        const x = padX + col * (tw + gap);
        const y = padY + row * (th + gap);
        ctx.fillStyle = bg;
        roundRect(ctx, x, y, tw, th, radius);
        ctx.fill();
        return { x: x, y: y, cx: x + tw / 2 };
    }

    // 1 品牌
    let t = tile(0, 0, INK);
    txt('拉了么', t.x + 12, t.y + 43, 30, 700, CREAM, 'left', true);
    txt('记录每一次，', t.x + 12, t.y + 69, 12, 500, PEACH, 'left');
    txt('读懂你的肠道', t.x + 12, t.y + 87, 12, 500, PEACH, 'left');
    ctx.fillStyle = GOLD;
    roundRect(ctx, t.x + 12, t.y + 100, 26, 4, 2);
    ctx.fill();

    // 2 本月打卡天数
    t = tile(1, 0, GOLD);
    txt('本月打卡', t.cx, t.y + 22, 12, 700, '#5b3320', 'center');
    const monthStr = String((stats && stats.monthDays) || 0);
    const monthSize = monthStr.length >= 3 ? 34 : 42;
    ctx.font = '700 ' + monthSize + 'px ' + SANS;
    const monthW = ctx.measureText(monthStr).width;
    txt(monthStr, t.cx - 6, t.y + 80, monthSize, 700, INK, 'center');
    txt('天', t.cx + monthW / 2 - 2, t.y + 80, 13, 700, '#5b3320', 'left');

    // 3 成就徽章（2×2，未点亮半透明）
    t = tile(2, 0, CREAM);
    txt('成就徽章', t.cx, t.y + 21, 11, 700, DEEP, 'center');
    const badgeList = (stats && stats.badges) || [];
    const bSize = 34;
    const bgapX = 8;
    const bgapY = 4;
    const gx = t.cx - (bSize * 2 + bgapX) / 2;
    const gy = t.y + 31;
    for (let i = 0; i < 4; i += 1) {
        const b = badgeList[i] || { id: '', on: false };
        const bx = gx + (i % 2) * (bSize + bgapX);
        const by = gy + Math.floor(i / 2) * (bSize + bgapY);
        const img = images && images[b.id];
        if (img) {
            ctx.save();
            if (!b.on) {
                ctx.globalAlpha = 0.3;
            }
            ctx.drawImage(img, bx, by, bSize, bSize);
            ctx.restore();
        } else {
            ctx.beginPath();
            ctx.arc(bx + bSize / 2, by + bSize / 2, bSize / 2 - 2, 0, Math.PI * 2);
            ctx.fillStyle = b.on ? BROWN : '#EFE4D2';
            ctx.fill();
        }
    }

    // 4 品牌符号
    t = tile(0, 1, PEACH);
    ctx.beginPath();
    ctx.arc(t.cx, t.y + 55, 34, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 253, 249, 0.55)';
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = INK;
    ctx.font = '44px ' + SANS;
    ctx.fillText('💩', t.cx, t.y + 70);
    txt('顺顺打卡', t.cx, t.y + 103, 12, 700, '#6b3b1f', 'center');

    // 5 中心格：核心利益点
    t = tile(1, 1, INK);
    txt('每天 10 秒', t.cx, t.y + 39, 19, 700, GOLD, 'center');
    txt('记下肠道小信号', t.cx, t.y + 64, 14, 700, CREAM, 'center');
    txt('看懂自己的节律', t.cx, t.y + 84, 12, 500, PEACH, 'center');

    // 6 本月日历（图形化打卡，无数字小块）
    t = tile(2, 1, CREAM);
    const cal = stats && stats.calendar;
    if (cal) {
        txt(cal.monthLabel + ' · 记了 ' + cal.activeDays + ' 天', t.cx, t.y + 19, 11, 700, DEEP, 'center');
        const cell = 11;
        const cgap = 2.5;
        const startX = t.cx - (7 * cell + 6 * cgap) / 2;
        const startY = t.y + 30;
        (cal.cells || []).forEach(function (c, index) {
            if (c.blank) {
                return;
            }
            const row = Math.floor(index / 7);
            if (row > 5) {
                return;
            }
            const col = index % 7;
            const x = startX + col * (cell + cgap);
            const y = startY + row * (cell + cgap);
            if (c.count > 0) {
                ctx.fillStyle = BROWN;
                roundRect(ctx, x, y, cell, cell, 3);
                ctx.fill();
            } else if (c.today) {
                ctx.strokeStyle = BROWN;
                ctx.lineWidth = 1.4;
                roundRect(ctx, x + 0.7, y + 0.7, cell - 1.4, cell - 1.4, 2.5);
                ctx.stroke();
            } else {
                ctx.fillStyle = '#efe0cc';
                roundRect(ctx, x, y, cell, cell, 3);
                ctx.fill();
            }
            if (c.count > 1) {
                ctx.beginPath();
                ctx.arc(x + cell - 1.5, y + 1.5, 2, 0, Math.PI * 2);
                ctx.fillStyle = GOLD;
                ctx.fill();
            }
        });
    } else {
        txt('本月日历', t.cx, t.y + 62, 12, 600, BROWN, 'center');
    }

    // 7 连续记录
    t = tile(0, 2, GOLD);
    txt('连续记录', t.cx, t.y + 22, 12, 700, '#5b3320', 'center');
    const streakStr = String((stats && stats.streak) || 0);
    const streakSize = streakStr.length >= 3 ? 32 : 42;
    ctx.font = '700 ' + streakSize + 'px ' + SANS;
    const streakW = ctx.measureText(streakStr).width;
    txt(streakStr, t.cx - 6, t.y + 80, streakSize, 700, INK, 'center');
    txt('天', t.cx + streakW / 2 - 2, t.y + 80, 13, 700, '#5b3320', 'left');

    // 8 长期好处
    t = tile(1, 2, PEACH);
    txt('连续记录攒段位', t.cx, t.y + 48, 16, 700, INK, 'center');
    txt('每年有顺顺年报', t.cx, t.y + 73, 13, 600, '#5a3a26', 'center');

    // 9 小程序码（右下角独立一格）
    t = tile(2, 2, WHITE);
    const qr = images && images.qr;
    const qs = 84;
    if (qr) {
        ctx.drawImage(qr, t.cx - qs / 2, t.y + 10, qs, qs);
    } else {
        ctx.strokeStyle = '#d9bfa6';
        ctx.lineWidth = 1.5;
        roundRect(ctx, t.cx - qs / 2, t.y + 10, qs, qs, 6);
        ctx.stroke();
    }
    txt('微信扫码 · 免费记录', t.cx, t.y + 112, 12, 700, INK, 'center');
}

// 圆角矩形路径
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

module.exports = {
    makeStats: makeStats,
    makeShareInfo: makeShareInfo,
    ensurePoster: ensurePoster,
    getPosterPath: getPosterPath,
    getPosterImage: getPosterImage,
    posterKey: posterKey,
    SHARE_FALLBACK_IMAGE: SHARE_FALLBACK_IMAGE,
    shareCount: shareCount,
    shareBadge: shareBadge,
    trackShare: trackShare,
    shareMeta: shareMeta,
    shareGold: shareGold,
    toggleGold: toggleGold,
    setShareState: setShareState,
    clearShareState: clearShareState,
    SHARE_BADGE_TARGET: SHARE_BADGE_TARGET,
};
