// 本地自然日范围工具（纯函数，供段位页「近 7 天 / 近 30 天 / 自定义」共用同一口径）
// 约定：范围是左闭右开的 [start, end)，start = 首日 00:00:00.000，end = 末日次日 00:00:00.000；
// 自然日数按本地年月日折算的日序差计算，不受夏令时 23/25 小时天影响。

const DAY = 86400000;

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

function fmt(y, m, d) {
    return y + '-' + pad2(m) + '-' + pad2(d);
}

function parseYmd(str) {
    const m = String(str || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) {
        return null;
    }
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const d = parseInt(m[3], 10);
    if (mo < 1 || mo > 12 || d < 1 || d > new Date(y, mo, 0).getDate()) {
        return null;
    }
    return { y: y, m: mo, d: d };
}

function serial(y, m, d) {
    return Math.round(Date.UTC(y, m - 1, d) / DAY);
}

function startOfDay(y, m, d) {
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}

function shiftDays(y, m, d, n) {
    const dt = new Date(y, m - 1, d + n, 0, 0, 0, 0);
    return { y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate() };
}

// 两个日期字符串（YYYY-MM-DD）组成的自定义范围；起止颠倒自动交换；无效日期返回 null
function rangeFromStrings(startStr, endStr) {
    const a = parseYmd(startStr);
    const b = parseYmd(endStr);
    if (!a || !b) {
        return null;
    }
    let first = a;
    let last = b;
    if (serial(a.y, a.m, a.d) > serial(b.y, b.m, b.d)) {
        first = b;
        last = a;
    }
    const next = shiftDays(last.y, last.m, last.d, 1);
    return {
        start: startOfDay(first.y, first.m, first.d),
        end: startOfDay(next.y, next.m, next.d),
        days: serial(last.y, last.m, last.d) - serial(first.y, first.m, first.d) + 1,
        startStr: fmt(first.y, first.m, first.d),
        endStr: fmt(last.y, last.m, last.d),
    };
}

// 含今天的最近 n 个本地自然日（不再按滚动 168 小时截取，避免午后打开横跨 8 个日期）
function lastNDays(n, nowMs) {
    const count = Math.max(1, Math.floor(Number(n) || 1));
    const now = new Date(nowMs === undefined ? Date.now() : nowMs);
    const first = shiftDays(now.getFullYear(), now.getMonth() + 1, now.getDate(), -(count - 1));
    const afterEnd = shiftDays(now.getFullYear(), now.getMonth() + 1, now.getDate(), 1);
    return {
        start: startOfDay(first.y, first.m, first.d),
        end: startOfDay(afterEnd.y, afterEnd.m, afterEnd.d),
        days: count,
        startStr: fmt(first.y, first.m, first.d),
        endStr: fmt(now.getFullYear(), now.getMonth() + 1, now.getDate()),
    };
}

function inRange(ts, range) {
    return !!range && ts >= range.start && ts < range.end;
}

module.exports = {
    parseYmd: parseYmd,
    rangeFromStrings: rangeFromStrings,
    lastNDays: lastNDays,
    inRange: inRange,
};
