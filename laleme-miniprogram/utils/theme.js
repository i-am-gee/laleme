// 圣诞「圣诞顺顺」限定主题
// 小程序包发出去就不能热更，所以起止日期写死在这里：
// 窗口内自动生效，过期自动回到常态，不需要再发一版。
//
// 设计口径：节日皮肤只换配色、装饰与庆祝形态；
//   表单结构、日历逻辑、数据字段与交互流程一律不动。

const START = '2026-12-01';   // 生效首日（含）：任何 12 月发布的版本都立即生效，不被首日卡住
const END = '2026-12-26';     // 生效末日（含），当天 23:59 后自动回退常规界面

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

module.exports = {
    START: START,
    END: END,
    dayKey: dayKey,
    inWindow: inWindow,
    enabled: enabled,
};
