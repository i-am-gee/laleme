// 段位制度：只看连续记录天数，不看质量。
//
// 规则：
//   1. 连续天数到达某一档的门槛就晋级，只升不降；
//   2. 唯一会掉级的原因是「断签」：断签第 1 天掉 1 级，此后每再断 3 天再掉 1 级；
//   3. 掉级从「断签开始时的等级」往下算，同一天多次进入小程序不会重复扣；
//   4. 重新记录后从当前（已降低的）等级继续往上爬；爬回历史最高档时算「重回」，单开一场动画；
//   5. 每档配一个便便图标，越往后越"贵"，首页「记一次」按钮与段位刻度共用同一套。
//
// 注意：原型文案里「连续五天正常=荣耀黄金」比「七天=秩序白银」天数更短，直接照抄会出现
// 「连到第 6 天反而掉段」，所以黄金档取 10 天，让天数严格单调。要调档位只改 TIERS 一处。

const { dayStr, streakDays } = require('./constants.js');

const RANK_KEY = 'laleme_rank';

const TIERS = [
    { key: 'bronze', name: '倔强青铜大屎', short: '倔强青铜', brief: '青铜', days: 3, icon: '/assets/rank/bronze.png' },
    { key: 'silver', name: '秩序白银大屎', short: '秩序白银', brief: '白银', days: 7, icon: '/assets/rank/silver.png' },
    { key: 'gold', name: '荣耀黄金大屎', short: '荣耀黄金', brief: '黄金', days: 10, icon: '/assets/rank/gold.png' },
    { key: 'platinum', name: '尊贵铂金大屎', short: '尊贵铂金', brief: '铂金', days: 14, icon: '/assets/rank/platinum.png' },
    { key: 'diamond', name: '永恒钻石大屎', short: '永恒钻石', brief: '钻石', days: 21, icon: '/assets/rank/diamond.png' },
    { key: 'star', name: '至尊星耀大屎', short: '至尊星耀', brief: '星耀', days: 30, icon: '/assets/rank/star.png' },
    { key: 'king', name: '最强王者大屎', short: '最强王者', brief: '王者', days: 60, icon: '/assets/rank/king.png' },
];

const DECAY_EVERY = 3; // 断签后每再断 N 天多掉一级
const UNRANKED_ICON = '/assets/rank/none.png';

const UNRANKED = {
    key: 'none',
    name: '未定级',
    short: '未定级',
    brief: '未定级',
    days: 0,
    icon: UNRANKED_ICON,
};

/* ---------------- 日期工具：按本地自然日对齐，规避时区与夏令时 ---------------- */

function dayStart(ms) {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function dayDiff(fromMs, toMs) {
    return Math.round((dayStart(toMs) - dayStart(fromMs)) / 86400000);
}

function shiftDay(ms, delta) {
    const d = new Date(dayStart(ms));
    d.setDate(d.getDate() + delta);
    return d.getTime();
}

// 'YYYY-MM-DD' → 当天 0 点的时间戳（手动拆，避免 iOS 对日期字符串解析不一致）
function parseDayKey(key) {
    const parts = String(key).split('-');
    return new Date(
        parseInt(parts[0], 10),
        parseInt(parts[1], 10) - 1,
        parseInt(parts[2], 10)
    ).getTime();
}

/* ---------------- 状态存取 ---------------- */

function readState() {
    const raw = wx.getStorageSync(RANK_KEY);
    const s = raw && typeof raw === 'object' ? raw : {};
    return {
        level: typeof s.level === 'number' ? s.level : -1,
        peak: typeof s.peak === 'number' ? s.peak : -1,
        // 断签从哪一天开始（当天没记、且此前是连续的）
        brokenSince: typeof s.brokenSince === 'string' ? s.brokenSince : '',
        // 断签开始那一刻的等级，退级以它为基准，避免逐日重复扣
        levelAtBreak: typeof s.levelAtBreak === 'number' ? s.levelAtBreak : null,
        demoteAt: typeof s.demoteAt === 'number' ? s.demoteAt : 0,
        demoteTo: typeof s.demoteTo === 'string' ? s.demoteTo : '',
        demoteDays: typeof s.demoteDays === 'number' ? s.demoteDays : 0,
        noticeOff: s.noticeOff === 1 || s.noticeOff === true,
        // 待播的晋级动画：两个页面都会结算段位，谁先读完谁负责播，所以落在这里而不是页面里
        pendingUp: typeof s.pendingUp === 'number' ? s.pendingUp : 0,
        upName: typeof s.upName === 'string' ? s.upName : '',
        upIcon: typeof s.upIcon === 'string' ? s.upIcon : '',
        upDays: typeof s.upDays === 'number' ? s.upDays : 0,
        upRecovered: s.upRecovered === 1 || s.upRecovered === true,
        wasDemoted: s.wasDemoted === 1 || s.wasDemoted === true,
        // 上次结算时的记录条数：用来发现「记录被删过」，段位要跟着记录走
        count: typeof s.count === 'number' ? s.count : -1,
    };
}

function writeState(state) {
    wx.setStorageSync(RANK_KEY, state);
}

function tierAt(index) {
    return typeof index === 'number' && index >= 0 && index < TIERS.length ? TIERS[index] : UNRANKED;
}

/* ---------------- 结算 ---------------- */

// 只看连续天数：满足门槛的最高一档
function tierFor(streak) {
    let hit = -1;
    for (let i = 0; i < TIERS.length; i += 1) {
        if (streak < TIERS[i].days) {
            break;
        }
        hit = i;
    }
    return hit;
}

function evaluate(records) {
    const streak = streakDays(records || []);
    // 最后一次记录落在哪一天：断签退级要从这里起算
    let lastTs = 0;
    (records || []).forEach(function (r) {
        if (r.timestamp > lastTs) {
            lastTs = r.timestamp;
        }
    });
    return {
        streak: streak,
        today: Date.now(),
        lastDay: lastTs || Date.now(),
    };
}

// 段位视图：当前档、下一档、进度、提示语
function view(level, base) {
    const cur = tierAt(level);
    const next = level + 1 < TIERS.length ? TIERS[level + 1] : null;
    let pct = 0;
    let nextLine = '';
    let hint = '';

    if (!next) {
        pct = 100;
        nextLine = '已到最高段位，守住它';
        hint = '断一天就掉一级，别松手';
    } else {
        const needDays = Math.max(0, next.days - base.streak);
        pct = Math.min(100, Math.round(base.streak / next.days * 100));
        nextLine = needDays > 0
            ? '再连续 ' + needDays + ' 天解锁「' + next.name + '」（累计 ' + next.days + ' 天）'
            : '「' + next.name + '」的天数已到';
        hint = level >= 0
            ? '连续 ' + base.streak + ' 天 · 断一天掉一级'
            : '连续 ' + base.streak + ' 天 · 记满 ' + TIERS[0].days + ' 天就有段位';
    }
    return {
        name: cur.name,
        short: cur.short,
        icon: cur.icon,
        nextLine: nextLine,
        pct: pct,
        hint: hint,
    };
}

function finish(result, base, state) {
    const v = view(state.level, base);
    result.level = state.level;
    result.peak = state.peak;
    result.name = v.name;
    result.short = v.short;
    result.icon = v.icon;
    result.nextLine = v.nextLine;
    result.pct = v.pct;
    result.hint = v.hint;
    result.days = base.streak;
    result.peakName = tierAt(state.peak).name;
    result.peakIcon = tierAt(state.peak).icon;
    // 解锁刻度：只看连续天数，每档对应一个便便图标
    result.ticks = TIERS.map(function (t, i) {
        return {
            brief: t.brief,
            name: t.name,
            days: t.days,
            dayLabel: t.days + ' 天',
            icon: t.icon,
            on: base.streak >= t.days,
            cur: i === state.level,
        };
    });
    return result;
}

// 从全部记录按自然日重放一遍段位规则，得到与设备无关的权威状态。
// 旧实现只增量修改本机存的 level/peak：两台设备（手机与电脑）同步时机、打开时机不同，
// 同一份记录会算出不同段位；新设备在断签状态下更是永远停在「未定级」。
// 现在每次结算都从记录重算，只把需要跨页面传递的 UI 标记（待播动画、掉级横幅）保留在本地。
function computeState(records, nowMs) {
    const days = new Set();
    (records || []).forEach(function (r) {
        if (!r || typeof r.timestamp !== 'number' || !isFinite(r.timestamp)) {
            return;
        }
        days.add(dayStr(r.timestamp));
    });
    if (!days.size) {
        return null;
    }
    const keys = Array.from(days).sort();
    let start = parseDayKey(keys[0]);
    const todayKey = dayStr(nowMs);
    const end = parseDayKey(todayKey);
    let total = dayDiff(start, end);
    if (total < 0) {
        total = 0;
    }
    // 极老的数据不让重放拖慢刷新（十年外的历史不影响当前段位）
    if (total > 3660) {
        start = shiftDay(end, -3660);
        total = 3660;
    }

    let level = -1;
    let peak = -1;
    let run = 0;
    let lastRecordMs = null;
    let brokenSince = '';
    let levelAtBreak = null;
    let wasDemoted = false;
    let demoteOn = '';
    let demoteDays = 0;
    let demoteTo = '';
    let todayUp = false;
    let todayRecovered = false;

    for (let i = 0; i <= total; i += 1) {
        const t = shiftDay(start, i);
        const key = dayStr(t);
        if (days.has(key)) {
            run = (lastRecordMs !== null && dayDiff(lastRecordMs, t) === 1) ? run + 1 : 1;
            lastRecordMs = t;
            brokenSince = '';
            levelAtBreak = null;
            const earned = tierFor(run);
            if (earned > level) {
                const recovered = !!(wasDemoted && earned >= peak && demoteOn);
                level = earned;
                if (earned > peak) {
                    peak = earned;
                }
                if (recovered) {
                    wasDemoted = false;
                }
                if (key === todayKey) {
                    todayUp = true;
                    todayRecovered = recovered;
                }
            }
        } else if (lastRecordMs !== null) {
            // 与 streakDays 口径一致：最后记录日的次日（gap=1）仍算连续，不扣级；
            // 从完整缺签的第 2 天（gap=2）起，断签天数 = gap，第 1 天掉 1 级，之后每 3 天再掉 1 级
            const gap = dayDiff(lastRecordMs, t);
            if (gap < 2) {
                continue;
            }
            if (!brokenSince) {
                brokenSince = dayStr(shiftDay(lastRecordMs, 1));
                levelAtBreak = level;
            }
            const bd = gap;
            const penalty = 1 + Math.floor(Math.max(0, bd - 1) / DECAY_EVERY);
            const next = Math.max(-1, levelAtBreak - penalty);
            if (next < level) {
                level = next;
                wasDemoted = true;
                demoteOn = key;
                demoteDays = bd;
                demoteTo = tierAt(next).name;
            }
        }
    }

    let brokenDaysNow = 0;
    if (brokenSince) {
        brokenDaysNow = dayDiff(parseDayKey(brokenSince), end) + 1;
    }
    return {
        level: level,
        peak: peak,
        brokenSince: brokenSince,
        levelAtBreak: levelAtBreak,
        wasDemoted: wasDemoted,
        demoteOn: demoteOn,
        demoteDays: demoteDays,
        demoteTo: demoteTo,
        brokenDaysNow: brokenDaysNow,
        todayUp: todayUp,
        todayRecovered: todayRecovered,
    };
}

// 主入口：结算段位并落库，返回给页面渲染的结果
// records 需为 record-store.list() 的 data（按时间倒序的数组）
function sync(records) {
    const list = records || [];
    const base = evaluate(list);
    const now = Date.now();
    const raw = wx.getStorageSync(RANK_KEY);
    const initialized = !!(raw && typeof raw === 'object' && typeof raw.level === 'number');
    const prev = readState();
    const next = computeState(list, now);
    const result = {
        level: prev.level,
        peak: prev.peak,
        days: base.streak,
        levelUp: false,
        recovered: false,
        demoted: false,
        brokenDays: 0,
    };

    // 全部清空：段位一起归零，别留下"幽灵称号"
    if (!next) {
        const empty = {
            level: -1,
            peak: -1,
            brokenSince: '',
            levelAtBreak: null,
            demoteAt: 0,
            demoteTo: '',
            demoteDays: 0,
            noticeOff: false,
            pendingUp: 0,
            upName: '',
            upIcon: '',
            upDays: 0,
            upRecovered: false,
            wasDemoted: false,
            count: 0,
        };
        writeState(empty);
        result.level = -1;
        result.peak = -1;
        return finish(result, base, empty);
    }

    const state = {
        level: next.level,
        peak: next.peak,
        brokenSince: next.brokenSince,
        levelAtBreak: next.levelAtBreak,
        demoteAt: prev.demoteAt,
        demoteTo: prev.demoteTo,
        demoteDays: prev.demoteDays,
        noticeOff: prev.noticeOff,
        pendingUp: prev.pendingUp,
        upName: prev.upName,
        upIcon: prev.upIcon,
        upDays: prev.upDays,
        upRecovered: prev.upRecovered,
        wasDemoted: next.wasDemoted,
        count: list.length,
    };

    const deleted = prev.count >= 0 && list.length < prev.count;
    if (next.level > prev.level) {
        // 只要升级就把旧的掉级横幅收掉
        state.noticeOff = true;
        state.demoteAt = 0;
        state.demoteTo = '';
        state.demoteDays = 0;
        // 只有「今天的记录」带来的晋级才播动画；本机旧状态与记录重算不一致时的
        // 静默修正（例如另一台设备早就算对）不打扰用户
        if (initialized && next.todayUp) {
            state.pendingUp = now;
            state.upName = tierAt(next.level).name;
            state.upIcon = tierAt(next.level).icon;
            state.upDays = base.streak;
            state.upRecovered = !!next.todayRecovered;
            result.levelUp = true;
            result.recovered = !!next.todayRecovered;
        }
    } else if (initialized && next.level < prev.level) {
        if (deleted) {
            // 删记录不是断签，不弹掉级横幅
            state.noticeOff = true;
            state.demoteAt = 0;
            state.demoteTo = '';
            state.demoteDays = 0;
        } else {
            result.demoted = true;
            result.brokenDays = next.demoteDays || next.brokenDaysNow;
            state.demoteAt = now;
            state.demoteTo = next.demoteTo;
            state.demoteDays = next.demoteDays || next.brokenDaysNow;
            state.noticeOff = false;
        }
    } else if (state.demoteAt && next.brokenDaysNow) {
        // 同一档持续断签：横幅上的天数要跟着走
        state.demoteDays = Math.max(state.demoteDays || 0, next.brokenDaysNow);
    }

    writeState(state);
    return finish(result, base, state);
}

// 取走待播的晋级动画；超过 2 小时的旧记录直接丢弃，避免隔天突然放一场
function takePendingUp() {
    const state = readState();
    if (!state.pendingUp) {
        return null;
    }
    const fresh = Date.now() - state.pendingUp < 2 * 3600 * 1000;
    const out = {
        name: state.upName,
        icon: state.upIcon,
        days: state.upDays,
        recovered: !!state.upRecovered,
    };
    state.pendingUp = 0;
    state.upName = '';
    state.upIcon = '';
    state.upDays = 0;
    state.upRecovered = false;
    writeState(state);
    return fresh ? out : null;
}

// 断签横幅：只在掉级后 3 天内出现，用户点掉后不再打扰
// 文案从存档读，不依赖本次 sync 的即时结果——否则切一次页面横幅就没了
function notice() {
    const state = readState();
    if (!state.demoteAt || state.noticeOff) {
        return '';
    }
    if (Date.now() - state.demoteAt > 3 * 86400000) {
        return '';
    }
    const to = state.demoteTo || '';
    const days = state.demoteDays > 0 ? state.demoteDays : 1;
    const head = to && to !== UNRANKED.name ? '段位掉到「' + to + '」' : '段位清零了';
    return head + '。断了 ' + days + ' 天，今天记一次就能止住';
}

function dismissNotice() {
    const state = readState();
    state.noticeOff = 1;
    writeState(state);
}

function clear() {
    wx.removeStorageSync(RANK_KEY);
}

// 只读的已结算段位快照（供年报海报等只读场景使用）：
// 只读 localStorage 中最近一次结算的 level，不重放记录、不写状态、不触发晋级动画。
function settledTier() {
    let level = -1;
    try {
        const raw = wx.getStorageSync(RANK_KEY);
        if (raw && typeof raw === 'object' && typeof raw.level === 'number' && isFinite(raw.level)) {
            level = Math.floor(raw.level);
        }
    } catch (e) {
        level = -1;
    }
    if (level < -1) {
        level = -1;
    }
    if (level > TIERS.length - 1) {
        level = TIERS.length - 1;
    }
    const cur = tierAt(level);
    return {
        level: level,
        key: level < 0 ? 'none' : cur.key,
        name: cur.name,
    };
}

module.exports = {
    RANK_KEY: RANK_KEY,
    TIERS: TIERS,
    UNRANKED_ICON: UNRANKED_ICON,
    evaluate: evaluate,
    sync: sync,
    takePendingUp: takePendingUp,
    notice: notice,
    dismissNotice: dismissNotice,
    clear: clear,
    settledTier: settledTier,
};
