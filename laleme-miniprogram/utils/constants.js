// 布里斯托分类与共享常量、展示辅助
const BRISTOL = [
    { t: 1, name: '硬球', desc: '一颗颗硬球', hint: '严重便秘，多喝水、多补膳食纤维', level: 'bad', icon: '/assets/bristol/t1.png' },
    { t: 2, name: '结块', desc: '腊肠状结块', hint: '轻度便秘，多吃蔬果粗粮', level: 'warn', icon: '/assets/bristol/t2.png' },
    { t: 3, name: '干裂', desc: '干裂腊肠', hint: '正常偏干，注意补水', level: 'ok', icon: '/assets/bristol/t3.png' },
    { t: 4, name: '理想', desc: '光滑软条', hint: '理想状态，继续保持！', level: 'ok', icon: '/assets/bristol/t4.png' },
    { t: 5, name: '软块', desc: '软块边缘清晰', hint: '偏软，建议补充膳食纤维', level: 'ok', icon: '/assets/bristol/t5.png' },
    { t: 6, name: '糊状', desc: '糊状蓬松', hint: '轻度腹泻，注意饮食清淡', level: 'warn', icon: '/assets/bristol/t6.png' },
    { t: 7, name: '水状', desc: '完全水状', hint: '腹泻，注意补水休息，持续请就医', level: 'bad', icon: '/assets/bristol/t7.png' },
];

const MOOD_TEXT = { good: '通畅', normal: '一般', hard: '费劲' };

// 感受的图标（与形状图标同一套视觉）
const MOOD_ICONS = {
    good: '/assets/bristol/m-good.png',
    normal: '/assets/bristol/m-normal.png',
    hard: '/assets/bristol/m-hard.png',
};

// 颜色：只留肉眼能稳定分辨的几档。
// 发黑与带红不做诊断，只给一句就医提示——这是产品该守的边界
const POOP_COLORS = [
    // 色值按需求文档 3.3 的固定色，不随主题变化
    { key: 'brown', name: '棕褐', hex: '#966B48', hint: '' },
    { key: 'dark', name: '深棕', hex: '#593A27', hint: '' },
    { key: 'tan', name: '黄褐', hex: '#C49A52', hint: '' },
    { key: 'green', name: '黄绿', hex: '#849747', hint: '偏绿多与饮食有关，持续留意' },
    // 发黑 / 带红：只做就医提示，不做诊断
    { key: 'black', name: '发黑', hex: '#383633', hint: '食物、药物等可能影响颜色；若出现柏油样黑便，请及时就医评估' },
    { key: 'red', name: '带红', hex: '#A83D35', hint: '食物、药物等可能影响颜色；若出现明显便血，请及时就医评估' },
];

// 用户自己取的颜色直接存 #RRGGBB：色板只给三个常用色，其余交给取色器
function isHexColor(value) {
    return /^#[0-9a-fA-F]{6}$/.test(String(value));
}

function colorHexOf(value) {
    if (isHexColor(value)) {
        return value;
    }
    const hit = POOP_COLORS.filter(function (c) { return c.key === value; })[0];
    return hit ? hit.hex : '';
}

function colorNameOf(value) {
    if (isHexColor(value)) {
        return '自定义';
    }
    return COLOR_TEXT[value] || '';
}

const COLOR_TEXT = {};
POOP_COLORS.forEach(function (c) {
    COLOR_TEXT[c.key] = c.name;
});

// 量：按「份量」这个隐喻来取名字，比「多/少」更好选，也不带评判
const AMOUNT_OPTIONS = [
    { key: 'little', text: '一点点', emoji: '🤏' },
    { key: 'normal', text: '刚合适', emoji: '👌' },
    { key: 'much', text: '挺有份量', emoji: '💪' },
    { key: 'tons', text: '排山倒海', emoji: '🌊' },
];

// 气味：从「没感觉」到「生化武器」，用日常说法，不写化验术语
const SMELL_OPTIONS = [
    { key: 'none', text: '没感觉', emoji: '😶' },
    { key: 'mild', text: '淡淡的', emoji: '🌿' },
    { key: 'strong', text: '有点上头', emoji: '😵' },
    { key: 'toxic', text: '生化武器', emoji: '☣️' },
];

// 辅助工具：记录这次有没有借助外力，选填
const AUX_OPTIONS = [
    { key: 'none', text: '没用到', icon: '/assets/aux/none.png' },
    { key: 'enema', text: '开塞露', icon: '/assets/aux/enema.png' },
    { key: 'wipe', text: '湿巾', icon: '/assets/aux/wipe.png' },
    { key: 'other', text: '其他', icon: '/assets/aux/other.png' },
];

const AMOUNT_TEXT = {};
AMOUNT_OPTIONS.forEach(function (o) { AMOUNT_TEXT[o.key] = o.text; });
const SMELL_TEXT = {};
SMELL_OPTIONS.forEach(function (o) { SMELL_TEXT[o.key] = o.text; });
const AUX_TEXT = {};
AUX_OPTIONS.forEach(function (o) { AUX_TEXT[o.key] = o.text; });

const CHEERS = ['顺风顺水！', '今天也畅通了！', '一身轻松！', '完美完成任务！', '肠道谢谢你！', '纪录 +1，继续加油！'];

const STORAGE_KEY = 'laleme_records';

// 成就徽章定义：同色系棕色图标，点亮/未点亮两套（与分享海报共用）
const BADGES = [
    { id: 'week', name: '七日全勤', desc: '连续记录 7 天', iconOn: '/assets/badges/week-on.png', iconOff: '/assets/badges/week-off.png' },
    { id: 'flash', name: '闪电侠', desc: '单次用时 ≤ 3 分钟', iconOn: '/assets/badges/flash-on.png', iconOff: '/assets/badges/flash-off.png' },
    { id: 'marathon', name: '马拉松选手', desc: '单次用时 ≥ 20 分钟', iconOn: '/assets/badges/marathon-on.png', iconOff: '/assets/badges/marathon-off.png' },
    { id: 'collector', name: '收藏家', desc: '集齐布里斯托 1-7 型', iconOn: '/assets/badges/collector-on.png', iconOff: '/assets/badges/collector-off.png' },
];

const PRIVACY_TEXT = [
    '更新日期：2027-01-01　生效日期：2027-01-01',
    '「拉了么」（下称"本应用"）非常重视你的个人信息与隐私保护。请在使用前仔细阅读本指引，你点击"同意并继续"即表示已阅读并同意本指引全部内容。',
    '一、我们收集的信息',
    '1. 打卡记录：你主动记录的如厕时间、时长、布里斯托性状、颜色与满意度，以及选填的分量、气味与辅助工具（如开塞露、湿巾）。记录会先保存在本机，用于即时展示与离线使用。',
    '1.1 云备份（默认开启，可随时关闭）：你的记录会先保存在本机，并默认开启云备份，将记录加密上传至本应用的服务器（阿里云，中国境内节点）保存，用于你在清理缓存或更换设备后恢复数据。云端数据与你本人的微信身份标识（openid）关联，不向任何第三方提供。已参与 PK 榜的用户默认保持云备份开启。你可以随时在"我的"页关闭云同步，关闭后不再上传，数据仅保存在本机，并可在数据页删除已上传的云端数据。',
    '1.2 微信身份标识：使用云备份或提醒功能时，我们会通过微信登录获取你的 openid，仅用于区分不同用户的数据。本应用不获取你的微信头像、手机号、位置、通讯录；昵称仅在你通过微信昵称选择并确认加入 PK 榜时保存。',
    '1.3 邀请来源：当你通过好友分享的卡片或朋友圈进入本应用时，我们会暂存分享链接中的邀请码与分享入口，并在你首次登录建档时把「邀请人标识」与你的账号关联，用于统计邀请来源（仅内部可见，不向其他用户展示）。邀请关系仅首次建立、之后不会被其他分享链接改写；分享链接本身不包含你的记录内容或微信身份标识。',
    '2. PK 榜（可选，主动加入后生效）：加入后，榜上所有人可互相看到彼此的昵称、"今天是否已记录""连续天数""段位""近七天记录天数""平均时长"等聚合信息。任何单条记录的时间、性状、颜色、感受都不会向任何人展示。你可以随时退出，退出后立即从榜单消失，也不会再看到他人的排名。已参与过 PK 榜的用户升级后云备份默认保持开启。你还可以填写一条 PK 签（最多 40 字，仅本人可见），签文与账号绑定保存，用于换手机或退出后重新加入 PK 榜时自动恢复。',
    '2. 好运签（可选，加入 PK 榜后生效）：当前 PK 榜成员之间可互相递送预设好运签（每人每日对同一对象最多 3 张，同一对象两次间隔 60 秒），无需双方同时在线。收到好运签的赠送明细只有你能查看，签上的收到数量（近 7 天总数）对 PK 榜成员可见；好运签保留 7 天，退出 PK 榜、关闭云同步或删除云端数据会立即清除你的相关好运签。你的形状、颜色、感受等记录详情、位置始终不会展示。',
    '3. 订阅提醒（可选）：你授权后，本应用会在你当天未记录时发送一次提醒，并在好友完成打卡时通知你（每人每天最多一次）。不使用订阅消息发送任何营销内容。',
    '4. 本应用不接入任何第三方统计、广告或追踪 SDK。',
    '二、信息的使用与存储',
    '1. 云备份默认开启；关闭云同步后，全部数据仅保存在你的设备本地，不上传服务器。',
    '2. 云端数据存储于中国境内的服务器，传输使用 HTTPS 加密。服务器仅保留提供同步、PK 榜与提醒功能所必需的数据。',
    '3. 云端数据保留至你主动删除为止。',
    '三、你的控制与删除',
    '1. 关闭云同步：在"我的"页关闭开关后，会同时退出 PK 榜并清除在线状态与好运签，之后数据不再上传；已上传的云端记录仍会保留，可另行删除。',
    '2. 删除云端数据：在"我的 - 数据备份与恢复"页点击"删除云端数据"，将立即删除服务器上的记录、PK 榜成员身份、在线场次与好运签、提醒额度，且不可恢复。',
    '3. 清空本机数据：在数据页清空，或删除小程序，本地记录随之消失。在数据页"清空全部数据"会同时关闭云同步并作废本机未完成的计时与草稿，但不会删除已上传的云端备份；只有你再次明确开启云同步时，才会与云端备份合并恢复。',
    '4. 导出与导入：导出 CSV 只在本机生成文件或写入剪贴板，不会上传；导入 CSV 也只在本机读取与写入，若你已开启云同步，导入新增的记录会同步到云端备份。',
    '四、分享功能',
    '1. 仅当你主动点击分享按钮时，微信将向你选择的好友或朋友圈发送一条分享卡片，内容仅包含打卡统计（连续天数、本月次数、本月打卡日历图形、已点亮的成就徽章）。',
    '2. 本应用不会自动分享或外发任何信息。',
    '五、未成年人保护',
    '本应用面向成年人，不面向未成年人提供服务。',
    '六、联系我们',
    '如对本指引有任何疑问，可通过小程序帐号主体在微信公众平台的对外联系方式反馈。',
].join('\n');

// 分享标题模板，{s} 连续天数、{m} 本月天数
// 分享文案：走「关心」而不是「比拼」的路子，像顺手问候一句
const SHARE_TITLES = [
    '今天拉了么？我已经连续 {s} 天了，你也多留意身体',
    '今天拉了么？我连着记了 {s} 天，也想听听你的',
    '我们一起开始「拉」吧，从今天这一次开始',
    '今天拉了么？我这个月记了 {m} 次，别硬撑',
    '连着 {s} 天，我把这件小事记下来了，你呢',
];

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}

function dayStr(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function todayStr() {
    return dayStr(Date.now());
}

function fmtTime(ms) {
    const d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

function fmtDT(ms) {
    const d = new Date(ms);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + fmtTime(ms);
}

function fmtDur(min) {
    if (min >= 60) {
        return Math.floor(min / 60) + ' 小时 ' + (min % 60) + ' 分';
    }
    return min + ' 分钟';
}

function bristolLabel(t) {
    if (!t) {
        return '未记性状';
    }
    const b = BRISTOL[t - 1];
    return b ? b.t + ' 型 ' + b.name : '未记性状';
}

// 连续记录天数：从今天（今天没拉则从昨天）往前数有记录的天数
function streakDays(records) {
    const days = {};
    records.forEach(function (r) { days[dayStr(r.timestamp)] = true; });
    let n = 0;
    const d = new Date();
    if (!days[dayStr(d.getTime())]) {
        d.setDate(d.getDate() - 1);
    }
    while (days[dayStr(d.getTime())]) {
        n += 1;
        d.setDate(d.getDate() - 1);
    }
    return n;
}

// 成就判定，返回 { week, flash, marathon, collector }
function achievements(records) {
    const flash = records.some(function (r) { return r.durationMin <= 3; });
    const marathon = records.some(function (r) { return r.durationMin >= 20; });
    const types = {};
    records.forEach(function (r) { if (r.bristol) { types[r.bristol] = true; } });
    return {
        week: streakDays(records) >= 7,
        flash: flash,
        marathon: marathon,
        collector: Object.keys(types).length >= 7,
    };
}

function pickRecord(id, records) {
    for (let i = 0; i < records.length; i += 1) {
        if (records[i].id === id) {
            return records[i];
        }
    }
    return null;
}

// 本月日历（首页与分享海报共用同一口径）
// 返回 cells（含 blank/day/count/today/future）、countMap、activeDays 等
function monthCalendar(records, baseMs) {
    const real = new Date();
    const now = baseMs ? new Date(baseMs) : real;
    const year = now.getFullYear();
    const month = now.getMonth();
    // 只有渲染的确实是「当前月」时，才标记今天与未来日期
    const isCurrent = year === real.getFullYear() && month === real.getMonth();
    const countMap = {};
    (records || []).forEach(function (r) {
        const d = new Date(r.timestamp);
        if (d.getFullYear() === year && d.getMonth() === month) {
            countMap[d.getDate()] = (countMap[d.getDate()] || 0) + 1;
        }
    });
    const offset = (new Date(year, month, 1).getDay() + 6) % 7; // 周一开头
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const today = isCurrent ? real.getDate() : -1;
    const cells = [];
    for (let i = 0; i < offset; i += 1) {
        cells.push({ blank: true, day: 0, count: 0, today: false, future: false });
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
        const count = countMap[d] || 0;
        cells.push({
            blank: false,
            day: d,
            count: count,
            pooped: count > 0,
            today: d === today,
            future: isCurrent && d > today,
        });
    }
    // 固定 6 行（42 格）：行数不足时补齐空白，保证切月时日历高度与行距完全一致
    const CELL_TOTAL = 42;
    while (cells.length < CELL_TOTAL) {
        cells.push({ blank: true, day: 0, count: 0, today: false, future: false });
    }
    return {
        cells: cells,
        countMap: countMap,
        activeDays: Object.keys(countMap).length,
        offset: offset,
        daysInMonth: daysInMonth,
        today: today,
        isCurrent: isCurrent,
        monthLabel: (month + 1) + ' 月',
        year: year,
        monthIndex: month,
    };
}

module.exports = {
    BRISTOL: BRISTOL,
    MOOD_TEXT: MOOD_TEXT,
    MOOD_ICONS: MOOD_ICONS,
    POOP_COLORS: POOP_COLORS,
    COLOR_TEXT: COLOR_TEXT,
    isHexColor: isHexColor,
    colorHexOf: colorHexOf,
    colorNameOf: colorNameOf,
    AMOUNT_OPTIONS: AMOUNT_OPTIONS,
    SMELL_OPTIONS: SMELL_OPTIONS,
    AMOUNT_TEXT: AMOUNT_TEXT,
    SMELL_TEXT: SMELL_TEXT,
    AUX_OPTIONS: AUX_OPTIONS,
    AUX_TEXT: AUX_TEXT,
    CHEERS: CHEERS,
    STORAGE_KEY: STORAGE_KEY,
    BADGES: BADGES,
    PRIVACY_TEXT: PRIVACY_TEXT,
    SHARE_TITLES: SHARE_TITLES,
    dayStr: dayStr,
    todayStr: todayStr,
    fmtTime: fmtTime,
    fmtDT: fmtDT,
    fmtDur: fmtDur,
    bristolLabel: bristolLabel,
    streakDays: streakDays,
    achievements: achievements,
    monthCalendar: monthCalendar,
    pickRecord: pickRecord,
    pad2: pad2,
};
