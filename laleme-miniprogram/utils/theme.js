// 圣诞「圣诞顺顺」限定主题
// 小程序包发出去就不能热更，所以起止日期写死在这里：
// 窗口内自动生效，过期自动回到常态，不需要再发一版。
//
// 设计口径（见 docs/圣诞主题_方案对齐.md）：
//   仅换主色与背景，不动字号、圆角、间距、表单结构与日历逻辑。

const START = '2026-12-12';   // 生效首日（含）：发版当天即生效
const END = '2026-12-26';     // 生效末日（含），过后自动回退

const WELCOME_KEY = 'laleme_xmas_welcome_v2'; // 开机弹屏是否已看过（带版本，换版本会再弹一次）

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

function readFlag(key) {
    try {
        return wx.getStorageSync(key) === 1;
    } catch (err) {
        return false;
    }
}

// 开机弹屏：主题生效期间只弹一次，看过就记下来
function welcomePending(now) {
    return enabled(now) && !readFlag(WELCOME_KEY);
}

function markWelcomeSeen() {
    try {
        wx.setStorageSync(WELCOME_KEY, 1);
    } catch (err) {
        // 写不进去只会下次再弹一次，不影响主流程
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
