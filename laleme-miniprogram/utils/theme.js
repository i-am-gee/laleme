// 圣诞「圣诞顺顺」限定主题
// 小程序包发出去就不能热更，所以起止日期写死在这里：
// 窗口内自动生效，过期自动回到常态，不需要再发一版。
//
// 设计口径（见 docs/圣诞主题_方案对齐.md）：
//   仅换主色与背景，不动字号、圆角、间距、表单结构与日历逻辑。

const START = '2026-12-01';   // 生效首日（含）：任何 12 月发布的版本都立即生效，不被首日卡住
const END = '2026-12-26';     // 生效末日（含），当天 23:59 后自动回退常规界面

const WELCOME_KEY = 'laleme_xmas_welcome_day_v2'; // 记录「最后一次弹屏的日期」，跨天就会再弹

function dayKey(date) {
    const d = date || new Date();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return d.getFullYear() + '-' + (m < 10 ? '0' + m : m) + '-' + (day < 10 ? '0' + day : day);
}

// 落在主题窗口内？不看其他条件
function inWindow(now) {
    const key = dayKey(now);
    return key >= START && key <= END;
}

// 页面该用的判断
function enabled(now) {
    return inWindow(now);
}

function readDay(key) {
    try {
        return wx.getStorageSync(key) || '';
    } catch (err) {
        return '';
    }
}

// 开机弹屏：主题生效期间，每天第一次打开都提示一次
// 存的是「最后一次弹屏的日期」，不是布尔标记，所以跨天自然失效
function welcomePending(now) {
    if (!enabled(now)) {
        return false;
    }
    return readDay(WELCOME_KEY) !== dayKey(now);
}

function markWelcomeSeen(now) {
    try {
        wx.setStorageSync(WELCOME_KEY, dayKey(now));
    } catch (err) {
        // 写不进去只会在同一天里多弹一次，不影响主流程
    }
}

module.exports = {
    START: START,
    END: END,
    dayKey: dayKey,
    inWindow: inWindow,
    enabled: enabled,
    welcomePending: welcomePending,
    markWelcomeSeen: markWelcomeSeen,
};
