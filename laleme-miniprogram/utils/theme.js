// 限定主题门控：圣诞「圣诞顺顺」 + 羊年「羊年顺顺」
// 小程序包发出去就不能热更，所以起止日期写死在这里：
// 窗口内自动生效，过期自动回到常态，不需要再发一版。
//
// 设计口径：节日皮肤只换配色、装饰与庆祝形态；
//   表单结构、日历逻辑、数据字段与交互流程一律不动。
//   圣诞主题沿用全站换底；羊年主题按开发规格只作用于首页与普通打卡庆祝，
//   其他入口保持常态。两个窗口若重叠，同一页面只应用羊年一个主题（active 只返回一个值）。

const START = '2026-12-01';   // 圣诞生效首日（含）：任何 12 月发布的版本都立即生效，不被首日卡住
const END = '2026-12-26';     // 圣诞生效末日（含），当天 23:59 后自动回退常规界面

// 羊年「羊年顺顺」：覆盖春节到元宵（2027-02-06 春节 · 2027-02-20 元宵），首尾日均含
// 起止日期写死（包发出后不能热更），到期自动回到常态。
const GOAT_START = '2026-12-26';
const GOAT_END = '2027-02-20';

// 仅开发环境（微信开发者工具）可用的验收开关，不会影响预览/体验/正式版：
//   laleme_theme_dev_today        模拟「今天」，如 2027-02-06
//   laleme_theme_dev_goat_window  模拟羊年窗口，如 2027-02-01~2027-02-07
// 用来验证首日前、首日、末日、次日，以及跨天回前台重新结算。
const DEV_TODAY_KEY = 'laleme_theme_dev_today';
const DEV_GOAT_KEY = 'laleme_theme_dev_goat_window';

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function dayKey(date) {
    const d = date || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function validDay(s) {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function inRange(day, start, end) {
    return validDay(start) && validDay(end) && start <= end && day >= start && day <= end;
}

function isDev() {
    try {
        const info = wx.getAccountInfoSync && wx.getAccountInfoSync();
        return !!(info && info.miniProgram && info.miniProgram.envVersion === 'develop');
    } catch (err) {
        return false;
    }
}

function readDev(key) {
    if (!isDev()) {
        return '';
    }
    try {
        return String(wx.getStorageSync(key) || '').trim();
    } catch (err) {
        return '';
    }
}

// 今天：正式环境永远取真实日期；开发环境允许用验收开关临时模拟
function today(now) {
    if (now) {
        return dayKey(now);
    }
    const dev = readDev(DEV_TODAY_KEY);
    return validDay(dev) ? dev : dayKey(new Date());
}

// 羊年窗口：开发环境可用验收开关覆盖；否则读正式配置（未配置 = 不启用）
function goatWindow() {
    const dev = readDev(DEV_GOAT_KEY);
    if (dev) {
        const parts = dev.split('~');
        if (parts.length === 2) {
            const a = parts[0].trim();
            const b = parts[1].trim();
            if (validDay(a) && validDay(b) && a <= b) {
                return [a, b];
            }
        }
    }
    if (validDay(GOAT_START) && validDay(GOAT_END) && GOAT_START <= GOAT_END) {
        return [GOAT_START, GOAT_END];
    }
    return null;
}

// 当前生效的主题：'goat' | 'xmas' | ''（互斥，羊年优先，同一页面只会应用一个）
function active(now) {
    const day = today(now);
    const g = goatWindow();
    if (g && day >= g[0] && day <= g[1]) {
        return 'goat';
    }
    if (day >= START && day <= END) {
        return 'xmas';
    }
    return '';
}

// 圣诞窗口（旧调用点保持原语义：全站 .xmas 皮肤，只认圣诞）
function inWindow(now) {
    const key = now ? dayKey(now) : today();
    return key >= START && key <= END;
}

function enabled(now) {
    return active(now) === 'xmas';
}

function goatEnabled(now) {
    return active(now) === 'goat';
}

// 保存新记录后是否需要交给首页播「普通打卡庆祝」：两个节日主题都算
function festive(now) {
    return !!active(now);
}

module.exports = {
    START: START,
    END: END,
    GOAT_START: GOAT_START,
    GOAT_END: GOAT_END,
    dayKey: dayKey,
    inWindow: inWindow,
    active: active,
    enabled: enabled,
    goatEnabled: goatEnabled,
    festive: festive,
};
