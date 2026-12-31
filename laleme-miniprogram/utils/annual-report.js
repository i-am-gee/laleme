// 2026 羊年顺顺年报：纯函数计算层（不读写 storage、不发网络请求）
// 首页资格只做存在性扫描；只有用户在授权页点「同意并生成」后，页面才调用 buildReport 读取完整记录。

const YEAR = 2026;
const DAY = 86400000;
const PARTS = [
    { name: '清晨', hours: '00:00–05:59' },
    { name: '上午', hours: '06:00–11:59' },
    { name: '下午', hours: '12:00–17:59' },
    { name: '晚上', hours: '18:00–23:59' },
];
const GREETING = '愿你新年，事事顺顺！';
const QUESTION = '你是哪只羊？';
const BRAND = '拉了么 · 羊年称号卡';
// 小程序 2026 年 11 月上线：月历只展示上线后的月份（11、12 月），不铺整年
const LAUNCH_MONTH = 10; // 0 基下标，10 = 11 月
const CALENDAR_START_MONTH = LAUNCH_MONTH + 1;
// 首次使用时间（本地存储）；2027 年及以后注册的新用户不展示 2026 年报入口
const REGISTERED_AT_KEY = 'laleme_registered_at';

function localYearStart(year) {
    return new Date(year, 0, 1, 0, 0, 0, 0).getTime();
}

// 首页入口资格窗口：[2026-01-01 00:00, 2027-01-01 00:00) 本地时间，统计周期截止至 2026-12-31（含当天）
function entryWindow() {
    return {
        start: localYearStart(YEAR),
        end: localYearStart(YEAR + 1),
    };
}

// 年报统计窗口：完整 2026 自然年 [2026-01-01 00:00, 2027-01-01 00:00)，包含 12 月 31 日
function reportWindow() {
    return {
        start: localYearStart(YEAR),
        end: localYearStart(YEAR + 1),
    };
}

function validTs(r) {
    return !!(r && typeof r.timestamp === 'number' && isFinite(r.timestamp));
}

// 只用已有记录状态判断资格：命中一条就提前结束，不做排序/聚合
function hasEligibleRecord(records) {
    if (!Array.isArray(records)) {
        return false;
    }
    const win = entryWindow();
    for (let i = 0; i < records.length; i += 1) {
        if (!validTs(records[i])) {
            continue;
        }
        const ts = records[i].timestamp;
        if (ts >= win.start && ts < win.end) {
            return true;
        }
    }
    return false;
}

// 2027 年（含）以后首次使用的用户视为新用户，不展示 2026 年报入口
function isNewUserAfter2026(registeredAt) {
    const t = Number(registeredAt);
    return isFinite(t) && t >= localYearStart(YEAR + 1);
}

// 首页入口最终判定：老用户 + 2026 统计周期内（截至 12-31）有记录
function canShowEntry(records, registeredAt) {
    return !isNewUserAfter2026(registeredAt) && hasEligibleRecord(records);
}

// 本地自然日序号（按本地年月日映射到 UTC 零点，避免夏令时造成的一天偏差）
function localDaySerial(ts) {
    const d = new Date(ts);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
}

function serialParts(serial) {
    const d = new Date(serial * DAY);
    return { month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function monthCalendar(monthSets) {
    const months = [];
    for (let m = LAUNCH_MONTH; m < 12; m += 1) {
        const first = new Date(Date.UTC(YEAR, m, 1));
        const offset = (first.getUTCDay() + 6) % 7; // 周一为一周起点
        const days = new Date(Date.UTC(YEAR, m + 1, 0)).getUTCDate();
        const marked = monthSets[m];
        const cells = [];
        for (let i = 0; i < 42; i += 1) {
            const day = i - offset + 1;
            const blank = day < 1 || day > days;
            cells.push({ blank: blank, mark: !blank && marked.has(day) });
        }
        months.push({
            index: m + 1,
            label: (m + 1) + ' 月',
            count: marked.size,
            aria: (m + 1) + ' 月，记录 ' + marked.size + ' 天',
            cells: cells,
        });
    }
    return months;
}

function themesForReport(report) {
    const peakName = PARTS[report.peak].name;
    return [
        {
            key: 'morning',
            title: report.peak === 1 ? '晨间顺风羊' : peakName + '顺风羊',
            line: report.peak === 1 ? '新一天还没过半，我已经顺起来了。' : '我的顺风时段，通常在' + peakName + '。',
            color: '#963b31',
        },
        { key: 'streak', title: '稳稳连签羊', line: '小事天天记，顺利慢慢攒。', color: '#653c37' },
        { key: 'month', title: '日历盖章羊', line: '给平平常常的日子，盖个顺顺的章。', color: '#805026' },
    ];
}

// 授权后才调用：使用完整 2026 自然年的有效记录计算，无有效记录返回 null
function buildReport(records) {
    if (!Array.isArray(records)) {
        return null;
    }
    const win = reportWindow();
    const daySet = new Set();
    const monthSets = [];
    for (let m = 0; m < 12; m += 1) {
        monthSets.push(new Set());
    }
    const times = [0, 0, 0, 0];
    let count = 0;
    for (let i = 0; i < records.length; i += 1) {
        const r = records[i];
        if (!validTs(r)) {
            continue;
        }
        const ts = r.timestamp;
        if (ts < win.start || ts >= win.end) {
            continue;
        }
        const d = new Date(ts);
        const month = d.getMonth();
        const day = d.getDate();
        const serial = Math.floor(Date.UTC(d.getFullYear(), month, day) / DAY);
        daySet.add(serial);
        monthSets[month].add(day);
        const hour = d.getHours();
        const bucket = hour < 6 ? 0 : hour < 12 ? 1 : hour < 18 ? 2 : 3;
        times[bucket] += 1;
        count += 1;
    }
    if (count === 0) {
        return null;
    }
    const activeDays = daySet.size;
    const sortedDays = Array.from(daySet).sort(function (a, b) { return a - b; });
    let longest = { span: 1, start: sortedDays[0], end: sortedDays[0] };
    let runLen = 1;
    let runStart = sortedDays[0];
    for (let i = 1; i < sortedDays.length; i += 1) {
        if (sortedDays[i] - sortedDays[i - 1] === 1) {
            runLen += 1;
        } else {
            runLen = 1;
            runStart = sortedDays[i];
        }
        if (runLen > longest.span) {
            longest = { span: runLen, start: runStart, end: sortedDays[i] };
        }
    }
    // 并列按稳定顺序取先出现者：时段按清晨→上午→下午→晚上，月份按 1→12 月
    let peak = 0;
    for (let i = 1; i < 4; i += 1) {
        if (times[i] > times[peak]) {
            peak = i;
        }
    }
    let peakMonth = 0;
    for (let m = 1; m < 12; m += 1) {
        if (monthSets[m].size > monthSets[peakMonth].size) {
            peakMonth = m;
        }
    }
    const startParts = serialParts(longest.start);
    const endParts = serialParts(longest.end);
    const streakDots = [];
    for (let i = 0; i < longest.span; i += 1) {
        const p = serialParts(longest.start + i);
        streakDots.push({
            label: p.day + ' 日',
            delay: Math.min(i, 11) * 33,
            first: i === 0,
            last: i === longest.span - 1,
        });
    }
    const timeBars = PARTS.map(function (part, i) {
        return {
            name: part.name,
            hours: part.hours,
            count: times[i],
            share: Number((times[i] / count * 100).toFixed(2)),
            pct: Math.round(100 * times[i] / count),
            peak: i === peak,
        };
    });
    const months = monthCalendar(monthSets);
    const report = {
        year: YEAR,
        count: count,
        activeDays: activeDays,
        times: times,
        peak: peak,
        peakName: PARTS[peak].name,
        peakHours: PARTS[peak].hours,
        peakPct: Math.round(100 * times[peak] / count),
        peakMonth: peakMonth,
        peakMonthDays: monthSets[peakMonth].size,
        longest: { span: longest.span, start: longest.start, end: longest.end },
        longestStart: startParts.month + ' 月 ' + startParts.day + ' 日',
        longestEnd: endParts.month + ' 月 ' + endParts.day + ' 日',
        timesText: timeBars,
        streakDots: streakDots,
        months: months,
    };
    report.themes = themesForReport(report);
    return report;
}

// 海报公开的段位标识白名单（只公开段位名与配色，不公开连续天数等实时数据）
const RANK_KEYS = ['none', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'star', 'king'];

// 预览与导出共用的公开字段模型：只包含确认公开的字段；次数仅在主动开启时加入
// rankKey：已结算段位标识（来自 rank.settledTier 的只读快照），非法值不入模型
function buildShareModel(report, theme, includeCount, rankKey) {
    const model = {
        brand: BRAND,
        cardYear: '2027',
        title: theme.title,
        line: theme.line,
        greeting: GREETING,
        question: QUESTION,
    };
    if (typeof rankKey === 'string' && RANK_KEYS.indexOf(rankKey) !== -1) {
        model.rankKey = rankKey;
    }
    if (includeCount && report) {
        model.countYear = YEAR;
        model.countText = YEAR + ' 年记录了 ' + report.count + ' 次';
    }
    return model;
}

module.exports = {
    YEAR: YEAR,
    REGISTERED_AT_KEY: REGISTERED_AT_KEY,
    PARTS: PARTS,
    BRAND: BRAND,
    GREETING: GREETING,
    QUESTION: QUESTION,
    CALENDAR_START_MONTH: CALENDAR_START_MONTH,
    RANK_KEYS: RANK_KEYS,
    entryWindow: entryWindow,
    reportWindow: reportWindow,
    hasEligibleRecord: hasEligibleRecord,
    isNewUserAfter2026: isNewUserAfter2026,
    canShowEntry: canShowEntry,
    buildReport: buildReport,
    themesForReport: themesForReport,
    buildShareModel: buildShareModel,
};
