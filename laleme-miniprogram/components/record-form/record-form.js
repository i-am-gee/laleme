// 记录表单：首页底部抽屉与编辑页共用同一套逻辑
// 记录表单：形状/颜色/感受必填，量/气味选填
const {
    BRISTOL, CHEERS, pad2, pickRecord, POOP_COLORS, MOOD_ICONS,
    AMOUNT_OPTIONS, SMELL_OPTIONS, AUX_OPTIONS, AUX_TEXT, isHexColor, COLOR_TEXT, MOOD_TEXT,
} = require('../../utils/constants.js');
const { createRecordStore } = require('../../utils/record-store.js');
const haptics = require('../../utils/haptics.js');
const theme = require('../../utils/theme.js');

const store = createRecordStore();

// 未保存的选择存个草稿：关掉浮层、去别的页面逛一圈，回来还是原来的选择
const DRAFT_KEY = 'laleme_draft';
const DRAFT_TTL = 24 * 60 * 60 * 1000;

function dateValueOf(ms) {
    const d = new Date(ms);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function monthDayOf(iso) {
    const parts = String(iso).split('-');
    if (parts.length < 3) {
        return iso;
    }
    return Number(parts[1]) + '月' + parts[2] + '日';
}

function timeValueOf(ms) {
    const d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

// 4 型（理想）排第一位：它是最常选的一档，放首屏第一格能少找一次
const BRISTOL_ORDER = [4, 1, 2, 3, 5, 6, 7];

// picked：是否真的选过。「不确定」在值为 null 时会被误显示成选中，必填场景必须区分
function bristolOptions(selected, picked) {
    const list = BRISTOL_ORDER.map(function (t) {
        const b = BRISTOL[t - 1];
        return { t: b.t, name: b.name, icon: b.icon, ideal: b.t === 4, sel: selected === b.t };
    });
    list.push({
        t: 0,
        name: '不确定',
        icon: '',
        ideal: false,
        sel: !!picked && (selected === null || selected === undefined),
    });
    return list;
}

// 颜色的提示语：只有少数几档需要提醒，其余留空
function colorHintOf(key) {
    const hit = POOP_COLORS.filter(function (c) { return c.key === key; })[0];
    return hit ? hit.hint : '';
}

// 只保留色差最大的三个常用色，第四格固定为自定义取色入口
const COMMON_COLOR_KEYS = ['brown', 'dark', 'tan'];

function colorOptions(selected) {
    const custom = isHexColor(selected);
    const list = POOP_COLORS
        .filter(function (c) { return COMMON_COLOR_KEYS.indexOf(c.key) !== -1; })
        .map(function (c) {
            return { key: c.key, name: c.name, hex: c.hex, sel: !custom && selected === c.key };
        });
    // 历史数据里的黄绿 / 发黑 / 带红：编辑时补一张卡，避免"选中了却看不见"
    const legacy = POOP_COLORS.filter(function (c) {
        return COMMON_COLOR_KEYS.indexOf(c.key) === -1 && c.key === selected;
    })[0];
    if (legacy) {
        list.push({ key: legacy.key, name: legacy.name, hex: legacy.hex, sel: true });
    }

    const pickerSwatch = 'conic-gradient(#E05C5C, #E0B85C, #8FBF6A, #5CB8E0, #9068C8, #E05C5C)';
    list.push({
        key: 'custom',
        name: custom ? '自定义' : '自己选',
        hex: custom ? String(selected) : pickerSwatch,
        sel: custom,
    });
    return list;
}

// HSL → HEX：色相、饱和度、明度三档，支持低饱和与近黑
function hslToHex(h, s, l) {
    const sat = s / 100;
    const lig = l / 100;
    const k = function (n) { return (n + h / 30) % 12; };
    const a = sat * Math.min(lig, 1 - lig);
    const f = function (n) {
        return lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    };
    const toHex = function (x) {
        return Math.round(x * 255).toString(16).padStart(2, '0');
    };
    return '#' + toHex(f(0)) + toHex(f(8)) + toHex(f(4));
}

function amountOptions(selected) {
    return AMOUNT_OPTIONS.map(function (o, i) {
        return { key: o.key, text: o.text, bars: i + 1, sel: selected === o.key };
    });
}

function auxOptions(selected) {
    return AUX_OPTIONS.map(function (o) {
        return { key: o.key, text: o.text, icon: o.icon, sel: o.key === selected };
    });
}

function smellOptions(selected) {
    return SMELL_OPTIONS.map(function (o, i) {
        return { key: o.key, text: o.text, bars: i + 1, sel: selected === o.key };
    });
}

function labelOf(options, key) {
    const hit = options.filter(function (o) { return o.key === key; })[0];
    return hit ? hit.text : '';
}

const MOOD_ORDER = ['good', 'normal', 'hard'];

// 拖拽刻度的图标：0 档是「还没选」，所以用问号占位
const METER_BLANK_EMOJI = '🤔';

// 「上次记录：理想 · 棕褐 · 通畅」
function summaryOf(record) {
    const parts = [];
    if (record.bristol) {
        const b = BRISTOL.filter(function (x) { return x.t === record.bristol; })[0];
        if (b) {
            parts.push(b.name);
        }
    }
    if (record.color) {
        parts.push(record.color.charAt(0) === '#' ? '自定义' : (COLOR_TEXT[record.color] || record.color));
    }
    if (record.mood) {
        parts.push(MOOD_TEXT[record.mood] || record.mood);
    }
    return parts.join(' · ');
}

function meterIndexOf(options, key) {
    for (let i = 0; i < options.length; i += 1) {
        if (options[i].key === key) {
            return i + 1;
        }
    }
    return 0;
}

function meterEmoji(options, index) {
    if (!index) {
        return METER_BLANK_EMOJI;
    }
    return options[index - 1].emoji;
}

function moodOptions(selected) {
    return [
        { key: 'good', text: '通畅', icon: MOOD_ICONS.good, sel: selected === 'good' },
        { key: 'normal', text: '一般', icon: MOOD_ICONS.normal, sel: selected === 'normal' },
        { key: 'hard', text: '费劲', icon: MOOD_ICONS.hard, sel: selected === 'hard' },
    ];
}

function moodIndexOf(selected) {
    const i = MOOD_ORDER.indexOf(selected);
    return i === -1 ? -1 : i;
}


// 时长拉霸：逐分钟，1 到 60
const MINUTE_STEPS = (function () {
    const list = [];
    for (let m = 1; m <= 60; m += 1) list.push(m);
    return list;
})();

const DURATION_DEFAULT = 5;
const DUR_ITEM_RPX = 88; // 一行高度，与 wxss 的 .dur-row 保持一致

function durationOptions() {
    return MINUTE_STEPS.map(function (m) {
        return { value: m, label: m + ' 分钟' };
    });
}

// 编辑态的时长可能不在步进里（比如 63 分钟），插进有序列表，别让拉霸错位
function withValue(list, value) {
    if (!(value > 0)) {
        return list;
    }
    const exists = list.some(function (o) { return o.value === value; });
    if (exists) {
        return list;
    }
    const out = list.slice();
    let pos = out.length;
    for (let i = 0; i < out.length; i += 1) {
        if (out[i].value > value) {
            pos = i;
            break;
        }
    }
    out.splice(pos, 0, { value: value, label: value + ' 分钟' });
    return out;
}

function indexOfValue(list, value) {
    for (let i = 0; i < list.length; i += 1) {
        if (list[i].value === value) {
            return i;
        }
    }
    return 0;
}

Component({
    properties: {
        // 传入则为编辑模式
        recordId: { type: String, value: '' },
        // 首页浮层底下压着自定义 tabBar，时长面板要给人家让出位置
        tabbarSpace: { type: Boolean, value: false },
        // 独立页面时把保存按钮固定在底部；放进抽屉时跟随表单流
        fixedFooter: { type: Boolean, value: false },
    },

    data: {
        xmas: false,
        isEdit: false,
        dateValue: '',
        timeValue: '',
        todayValue: '',
        dateText: '',
        amountIndex: 0,
        smellIndex: 0,
        moreOpen: false,
        extraSummary: '',
        showLast: false,
        draftTip: false,
        lastSummary: '',
        missingText: '',
        formReady: false,
        colorOpen: false,
        hue: 30,
        sat: 62,
        light: 55,
        customHex: '#C8A27A',
        moodIndex: -1,
        amountOptions: amountOptions(null),
        smellOptions: smellOptions(null),
        auxOptions: auxOptions(null),
        auxIndex: 0,
        timeText: '',
        amountText: '',
        smellText: '',
        manualMin: '',
        durationLabel: '5 分钟',
        durationHint: '点一下手动指定时长',
        bristolWarn: false,
        colorWarn: false,
        moodWarn: false,
        durOpen: false,
        durOptions: [],
        durScrollTop: 0,
        durAnim: false,
        durActive: 0,
        bristolOptions: bristolOptions(null),
        bristolHint: '',
        colorOptions: colorOptions(null),
        colorHint: '',
        moodOptions: moodOptions(null),
                    moodIndex: moodIndexOf(null),
        amountText: '',
        smellText: '',
    },

    lifetimes: {
        created() {
            this.selBristol = null;
            this.selMood = null;
            this.selColor = null;
            this.selAmount = null;
            this.selSmell = null;
            this.selAux = null;
            this.bristolPicked = false;
            this._saving = false;
        },
        attached() {
            // 组件本地兜底了令牌，继承不到页面的 .xmas，自己判一次
            this.setData({ xmas: theme.enabled(), todayValue: dateValueOf(Date.now()) });
        },
    },

    // recordId 由父页面 onLoad 后才写入，必须用 observer 监听（attached 时还是空串）
    observers: {
        recordId(value) {
            if (value) {
                this.loadRecord(value);
            }
        },
    },

    methods: {
        /* ---------- 新建：由外部（首页抽屉）调用 ---------- */
        /* ---------- 草稿：保住没保存的选择 ---------- */
        readDraft() {
            const raw = wx.getStorageSync(DRAFT_KEY);
            if (!raw || typeof raw !== 'object') {
                return null;
            }
            if (!raw.savedAt || Date.now() - raw.savedAt > DRAFT_TTL) {
                wx.removeStorageSync(DRAFT_KEY);
                return null;
            }
            return raw;
        },

        saveDraft() {
            if (this.data.isEdit || this._prefill) {
                return;
            }
            const draft = {
                bristol: this.selBristol,
                mood: this.selMood,
                color: this.selColor,
                amount: this.selAmount,
                smell: this.selSmell,
                aux: this.selAux,
                savedAt: Date.now(),
            };
            // 用户手动改过日期/时间才写进草稿：没改过的草稿下次继续用打开时的当前时间
            if (this._dateTimeEdited) {
                draft.dateValue = this.data.dateValue;
                draft.timeValue = this.data.timeValue;
            }
            wx.setStorageSync(DRAFT_KEY, draft);
        },

        clearDraft() {
            wx.removeStorageSync(DRAFT_KEY);
        },

        /* V1.22：不再自动复制上一条记录。草稿恢复 → 提示；否则只给「上次记录」摘要，用户点沿用才复制 */
        restoreSelection() {
            const that = this;
            const draft = this.readDraft();
            if (draft) {
                this.selBristol = draft.bristol === undefined ? null : draft.bristol;
                this.selMood = draft.mood === undefined ? null : draft.mood;
                this.selColor = draft.color === undefined ? null : draft.color;
                this.selAmount = draft.amount === undefined ? null : draft.amount;
                this.selSmell = draft.smell === undefined ? null : draft.smell;
                this.selAux = draft.aux === undefined ? null : draft.aux;
                this.bristolPicked = draft.bristol !== undefined;
                const patch = {
                    bristolOptions: bristolOptions(this.selBristol, this.bristolPicked),
                    bristolHint: this.selBristol ? BRISTOL[this.selBristol - 1].hint : '',
                    colorOptions: colorOptions(this.selColor),
                    colorHint: colorHintOf(this.selColor),
                    moodOptions: moodOptions(this.selMood),
                    moodIndex: moodIndexOf(this.selMood),
                    amountText: labelOf(AMOUNT_OPTIONS, this.selAmount),
                    smellText: labelOf(SMELL_OPTIONS, this.selSmell),
                    auxText: this.selAux ? AUX_TEXT[this.selAux] : '',
                    amountIndex: meterIndexOf(AMOUNT_OPTIONS, this.selAmount),
                    smellIndex: meterIndexOf(SMELL_OPTIONS, this.selSmell),
                    auxIndex: this.selAux ? AUX_OPTIONS.findIndex(function (o) { return o.key === this.selAux; }, this) + 1 : 0,
                    amountOptions: amountOptions(this.selAmount),
                    smellOptions: smellOptions(this.selSmell),
                    auxOptions: auxOptions(this.selAux),
                    moreOpen: !!(this.selAmount || this.selSmell || this.selAux),
                    extraSummary: this.extraSummary(),
                    draftTip: true,
                };
                // 手动改过的日期/时间随草稿恢复（旧草稿无此字段则保持打开时的当前时间）
                const hasDraftDate = /^\d{4}-\d{2}-\d{2}$/.test(String(draft.dateValue || ''));
                const hasDraftTime = /^\d{2}:\d{2}$/.test(String(draft.timeValue || ''));
                if (hasDraftDate && hasDraftTime) {
                    this._dateTimeEdited = true;
                    patch.dateValue = draft.dateValue;
                    patch.timeValue = draft.timeValue;
                    patch.dateText = monthDayOf(draft.dateValue);
                    patch.timeText = draft.timeValue;
                }
                this.setData(patch);
                this.updateReady();
                return;
            }

            store.list().then(function (res) {
                const list = res.data || [];
                const last = list.length ? list[0] : null;
                if (!last) {
                    return;
                }
                // V1.22 修订：默认沿用上一次的三项核心选择，用户可直接保存
                that._lastRecord = last;
                that.selBristol = last.bristol === undefined ? null : last.bristol;
                that.selMood = last.mood === undefined ? null : last.mood;
                that.selColor = last.color === undefined ? null : last.color;
                that.bristolPicked = last.bristol !== undefined;
                that.setData({
                    lastSummary: summaryOf(last),
                    showLast: true,
                    bristolOptions: bristolOptions(that.selBristol, that.bristolPicked),
                    bristolHint: that.selBristol ? BRISTOL[that.selBristol - 1].hint : '',
                    colorOptions: colorOptions(that.selColor),
                    colorHint: colorHintOf(that.selColor),
                    moodOptions: moodOptions(that.selMood),
                    moodIndex: moodIndexOf(that.selMood),
                });
                that.updateReady();
            });
        },

        // 主动沿用：只复制形状/颜色/感受，其余保持空白
        applyLast() {
            const last = this._lastRecord;
            if (!last) {
                return;
            }
            haptics.tap();
            this.selBristol = last.bristol === undefined ? null : last.bristol;
            this.selMood = last.mood === undefined ? null : last.mood;
            this.selColor = last.color === undefined ? null : last.color;
            this.bristolPicked = last.bristol !== undefined;
            this.setData({
                showLast: false,
                bristolOptions: bristolOptions(this.selBristol, this.bristolPicked),
                bristolHint: this.selBristol ? BRISTOL[this.selBristol - 1].hint : '',
                colorOptions: colorOptions(this.selColor),
                colorHint: colorHintOf(this.selColor),
                moodOptions: moodOptions(this.selMood),
                moodIndex: moodIndexOf(this.selMood),
            });
            this.updateReady();
            this.saveDraft();
        },

        dismissTips() {
            this.setData({ showLast: false, draftTip: false });
        },

        open(prefill) {
            const pre = prefill && typeof prefill === 'object' ? prefill : null;
            this._prefill = pre;
            this._sourceId = pre && pre.sourceId ? String(pre.sourceId) : '';
            const now = pre && Number(pre.timestamp) > 0 ? Number(pre.timestamp) : Date.now();
            const dur = pre && Number(pre.durationMin) > 0
                ? Math.min(720, Math.max(1, Math.round(Number(pre.durationMin))))
                : DURATION_DEFAULT;
            this.selBristol = null;
            this.selMood = null;
            this.selColor = null;
            this.selAmount = null;
            this.selSmell = null;
            this.selAux = null;
            this.bristolPicked = false;
            this._saving = false;
            this._lastRecord = null;
            this._dateTimeEdited = false;
            this.setData({
                isEdit: false,
                manualMin: String(dur),
                dateValue: dateValueOf(now),
                timeValue: timeValueOf(now),
                todayValue: dateValueOf(Date.now()),
                dateText: monthDayOf(dateValueOf(now)),
                timeText: timeValueOf(now),
                bristolOptions: bristolOptions(null, false),
                bristolHint: '',
                colorOptions: colorOptions(null),
                colorHint: '',
                moodOptions: moodOptions(null),
                moodIndex: moodIndexOf(null),
                amountText: '',
                smellText: '',
                auxText: '',
                amountOptions: amountOptions(null),
                smellOptions: smellOptions(null),
                auxOptions: auxOptions(null),
                auxIndex: 0,
                moreOpen: false,
                extraSummary: '',
                showLast: false,
                draftTip: false,
                lastSummary: '',
                durOpen: false,
            });
            this.updateDurationLabel();
            this.updateReady();

            // 一起蹲小结预填：不读也不覆盖普通记录草稿；普通新建仍走草稿恢复 / 上次摘要
            if (pre) {
                this.setData({ showLast: false, draftTip: false });
            } else {
                this.restoreSelection();
            }
        },

        close() {},

        loadRecord(id) {
            const that = this;
            store.list().then(function (res) {
                const rec = pickRecord(id, res.data || []);
                if (!rec) {
                    wx.showToast({ title: '记录不存在', icon: 'none' });
                    that.triggerEvent('deleted');
                    return;
                }
                that.editId = rec.id;
                that.bristolPicked = true;
                that.selBristol = rec.bristol;
                that.selMood = rec.mood;
                that.selColor = rec.color === undefined ? null : rec.color;
                // 三个扩展字段同样要回填到「提交用」的实例属性，只回填展示态会导致编辑保存时被写成 null
                that.selAmount = rec.amount || null;
                that.selSmell = rec.smell || null;
                that.selAux = rec.aux || null;
                that._dateTimeEdited = false;
                that.setData({
                    isEdit: true,
                    manualMin: String(rec.durationMin),
                    dateValue: dateValueOf(rec.timestamp),
                    timeValue: timeValueOf(rec.timestamp),
                    todayValue: dateValueOf(Date.now()),
                    dateText: monthDayOf(dateValueOf(rec.timestamp)),
                    timeText: timeValueOf(rec.timestamp),
                    bristolOptions: bristolOptions(rec.bristol, true),
                    bristolHint: rec.bristol ? BRISTOL[rec.bristol - 1].hint : '',
                    colorOptions: colorOptions(rec.color === undefined ? null : rec.color),
                    colorHint: colorHintOf(rec.color),
                    moodOptions: moodOptions(rec.mood),
                    moodIndex: moodIndexOf(rec.mood),
                    amountText: labelOf(AMOUNT_OPTIONS, rec.amount),
                    smellText: labelOf(SMELL_OPTIONS, rec.smell),
                    auxText: rec.aux ? AUX_TEXT[rec.aux] : '',
                    amountOptions: amountOptions(rec.amount),
                    smellOptions: smellOptions(rec.smell),
                    auxOptions: auxOptions(rec.aux),
                    amountIndex: meterIndexOf(AMOUNT_OPTIONS, rec.amount),
                    smellIndex: meterIndexOf(SMELL_OPTIONS, rec.smell),
                    auxIndex: rec.aux ? AUX_OPTIONS.findIndex(function (o) { return o.key === rec.aux; }) + 1 : 0,
                    extraSummary: (rec.amount ? labelOf(AMOUNT_OPTIONS, rec.amount) : '')
                        + (rec.smell ? (rec.amount ? ' · ' : '') + labelOf(SMELL_OPTIONS, rec.smell) : '')
                        + (rec.aux ? ((rec.amount || rec.smell) ? ' · ' : '') + labelOf(AUX_OPTIONS, rec.aux) : ''),
                    durOpen: false,
                });
                that.updateDurationLabel();
                that.updateReady();
            });
        },

        /* ---------- 交互 ---------- */
        /* ---------- 时长拉霸 ---------- */
        // 三个必选项齐全才让保存按钮变亮
        updateReady() {
            const miss = [];
            if (!this.bristolPicked) {
                miss.push('形状');
            }
            if (this.selColor === null || this.selColor === undefined) {
                miss.push('颜色');
            }
            if (!this.selMood) {
                miss.push('感受');
            }
            const ready = miss.length === 0;
            const missingText = ready ? '' : '还需选择：' + miss.join('、');
            if (ready !== this.data.formReady || missingText !== this.data.missingText) {
                this.setData({ formReady: ready, missingText: missingText });
            }
        },

        updateDurationLabel() {
            const min = parseInt(this.data.manualMin, 10);
            const has = !isNaN(min) && min > 0;
            this.setData({
                durationLabel: (has ? min : DURATION_DEFAULT) + ' 分钟',
            });
        },

        openDuration() {
            haptics.light();
            const isEdit = this.data.isEdit;
            const cur = parseInt(this.data.manualMin, 10);
            const target = (!isNaN(cur) && cur > 0) ? cur : DURATION_DEFAULT;
            const list = withValue(durationOptions(isEdit), target);
            const index = indexOfValue(list, target);
            this._itemH = this.rpxToPx(DUR_ITEM_RPX);
            this._durIndex = index;
            this.setData({
                durOpen: true,
                durOptions: list,
                durScrollTop: index * this._itemH,
                durAnim: false,
                durActive: index,
            });
        },

        // rpx → px：scroll-view 的 scrollTop 只认 px
        rpxToPx(rpx) {
            const info = wx.getSystemInfoSync();
            return (info.windowWidth || 375) / 750 * rpx;
        },

        // 滚轮每翻过一行震一下（不出声）；停稳后再对齐到整行
        onDurScroll(event) {
            const h = this._itemH;
            if (!h) {
                return;
            }
            const max = (this.data.durOptions || []).length - 1;
            let i = Math.round(event.detail.scrollTop / h);
            i = Math.max(0, Math.min(max, i));
            if (i !== this._scrollIdx) {
                this._scrollIdx = i;
                if (!this._snapping) {
                    haptics.light();
                }
                if (i !== this.data.durActive) {
                    this.setData({ durActive: i });
                }
            }
            // 连续 140ms 没有新的滚动事件，就认为惯性结束，吸附到整行
            if (this._settleTimer) {
                clearTimeout(this._settleTimer);
            }
            const that = this;
            this._settleTimer = setTimeout(function () {
                that.snapDur();
            }, 140);
        },

        onDurRowTap(event) {
            const i = Number(event.currentTarget.dataset.index);
            if (isNaN(i)) {
                return;
            }
            this._durIndex = i;
            haptics.light();
            this._snapping = true;
            this.setData({ durScrollTop: i * this._itemH, durAnim: true, durActive: i });
            this._scrollIdx = i;
            const that = this;
            setTimeout(function () {
                that._snapping = false;
            }, 320);
        },

        snapDur() {
            const i = typeof this._scrollIdx === 'number' ? this._scrollIdx : this.data.durActive;
            this._durIndex = i;
            if (i * this._itemH === this.data.durScrollTop) {
                return;
            }
            this._snapping = true;
            this.setData({ durScrollTop: i * this._itemH, durAnim: true, durActive: i });
            const that = this;
            setTimeout(function () {
                that._snapping = false;
            }, 320);
        },

        confirmDuration() {
            haptics.tap();
            const list = this.data.durOptions || [];
            const idx = typeof this._durIndex === 'number' ? this._durIndex : this.data.durActive;
            const opt = list[idx];
            const value = opt && opt.value > 0 ? opt.value : 0;
            this.clearDurTimer();
            this.setData({ durOpen: false, manualMin: value > 0 ? String(value) : '' });
            this.updateDurationLabel();
        },

        closeDuration() {
            haptics.light();
            this.clearDurTimer();
            this.setData({ durOpen: false });
        },

        clearDurTimer() {
            if (this._settleTimer) {
                clearTimeout(this._settleTimer);
                this._settleTimer = null;
            }
        },

        // 拉霸打开时挡住底层滚动
        stopTouch() {},

        onDateChange(event) {
            haptics.light();
            const value = event.detail.value;
            this._dateTimeEdited = true;
            this.setData({
                dateValue: value,
                dateText: monthDayOf(value),
                todayValue: dateValueOf(Date.now()),
            });
            this.saveDraft();
        },

        onTimeChange(event) {
            haptics.light();
            const value = event.detail.value;
            this._dateTimeEdited = true;
            this.setData({ timeValue: value, timeText: value });
            this.saveDraft();
        },

        pickBristol(event) {
            haptics.light();
            const t = Number(event.currentTarget.dataset.t);
            this.selBristol = t === 0 ? null : t;
            this.bristolPicked = true;
            this.setData({
                bristolOptions: bristolOptions(this.selBristol, true),
                bristolHint: t > 0 ? BRISTOL[t - 1].hint : '',
                bristolWarn: false,
            });
            this.saveDraft();
        },

        openColorPicker() {
            haptics.light();
            this.setData({ colorOpen: true, customHex: hslToHex(this.data.hue, this.data.sat, this.data.light) });
        },

        pickColor(event) {
            const key = event.currentTarget.dataset.color;
            if (key === 'custom') {
                this.openColorPicker();
                return;
            }
            haptics.light();
            // 颜色是必填项，再点同一档不再取消，只做选中
            this.selColor = key;
            this.setData({
                colorOptions: colorOptions(this.selColor),
                colorHint: colorHintOf(this.selColor),
                colorWarn: false,
            });
            this.updateReady();
            this.saveDraft();
        },

        onHueChange(event) {
            const hue = Number(event.detail.value);
            this.setData({ hue: hue, customHex: hslToHex(hue, this.data.sat, this.data.light) });
        },

        onSatChange(event) {
            const sat = Number(event.detail.value);
            this.setData({ sat: sat, customHex: hslToHex(this.data.hue, sat, this.data.light) });
        },

        onLightChange(event) {
            const light = Number(event.detail.value);
            this.setData({ light: light, customHex: hslToHex(this.data.hue, this.data.sat, light) });
        },

        closeColorPicker() {
            this.setData({ colorOpen: false });
        },

        confirmCustomColor() {
            haptics.tap();
            this.selColor = this.data.customHex;
            this.setData({
                colorOpen: false,
                colorOptions: colorOptions(this.selColor),
                colorHint: '',
                colorWarn: false,
            });
            this.updateReady();
            this.saveDraft();
        },

        /* 更多特征：默认折叠，展开后分量/气味各四段，交互与感受一致 */
        toggleMore() {
            haptics.light();
            this.setData({ moreOpen: !this.data.moreOpen });
        },

        onPickAmount(event) {
            const key = event.currentTarget.dataset.key;
            haptics.tap();
            this.selAmount = this.selAmount === key ? null : key;
            this.setData({
                amountText: labelOf(AMOUNT_OPTIONS, this.selAmount),
                amountOptions: amountOptions(this.selAmount),
                amountIndex: meterIndexOf(AMOUNT_OPTIONS, this.selAmount),
                extraSummary: this.extraSummary(),
            });
            this.saveDraft();
        },

        onPickAux(event) {
            const key = event.currentTarget.dataset.key;
            haptics.light();
            this.selAux = this.selAux === key ? null : key;
            const idx = AUX_OPTIONS.findIndex(function (o) { return o.key === this.selAux; }, this);
            this.setData({
                auxOptions: auxOptions(this.selAux),
                auxText: this.selAux ? AUX_TEXT[this.selAux] : '',
                auxIndex: this.selAux ? idx + 1 : 0,
                extraSummary: this.extraSummary(),
            });
        },

        onPickSmell(event) {
            const key = event.currentTarget.dataset.key;
            haptics.tap();
            this.selSmell = this.selSmell === key ? null : key;
            this.setData({
                smellText: labelOf(SMELL_OPTIONS, this.selSmell),
                smellOptions: smellOptions(this.selSmell),
                smellIndex: meterIndexOf(SMELL_OPTIONS, this.selSmell),
                extraSummary: this.extraSummary(),
            });
            this.saveDraft();
        },

        extraSummary() {
            const parts = [];
            if (this.selAmount) {
                parts.push(labelOf(AMOUNT_OPTIONS, this.selAmount));
            }
            if (this.selSmell) {
                parts.push(labelOf(SMELL_OPTIONS, this.selSmell));
            }
            if (this.selAux) {
                parts.push(labelOf(AUX_OPTIONS, this.selAux));
            }
            return parts.join(' · ');
        },

        pickMood(event) {
            haptics.light();
            const key = event.currentTarget.dataset.mood;
            this.selMood = key;
            this.setData({
                moodOptions: moodOptions(key),
                    moodIndex: moodIndexOf(key),
                moodIndex: moodIndexOf(key),
                moodWarn: false,
            });
            this.updateReady();
            this.saveDraft();
        },

        submit() {
            // 防重复提交：保存过程中再点直接忽略
            if (this._saving) {
                return;
            }
            haptics.tap();
            // 形状 / 颜色 / 感受都是必填：缺哪个就把哪个标红并提示
            const missing = [];
            if (!this.bristolPicked) {
                missing.push('形状');
            }
            if (this.selColor === null || this.selColor === undefined) {
                missing.push('颜色');
            }
            if (!this.selMood) {
                missing.push('感受');
            }
            if (missing.length) {
                this.setData({
                    bristolWarn: !this.bristolPicked,
                    colorWarn: this.selColor === null || this.selColor === undefined,
                    moodWarn: !this.selMood,
                });
                wx.showToast({ title: '请选择' + missing[0], icon: 'none' });
                return;
            }

            // 同一次一起蹲只落一条健康记录：已保存过直接返回，避免崩溃恢复后重复写
            if (!this.data.isEdit && this._sourceId) {
                const squatUtil = require('../../utils/squat.js');
                if (squatUtil.isSaved(this._sourceId)) {
                    wx.showToast({ title: '本次已保存过记录', icon: 'none' });
                    this.triggerEvent('saved', { mode: 'create', dedup: true });
                    return;
                }
            }

            // 记录时间校验：日期、时间均可改，但不能晚于当前时刻（保存/展示都用这里算出的时间戳）
            const parts = String(this.data.dateValue).split('-');
            const timeParts = String(this.data.timeValue).split(':');
            const ts = new Date(
                Number(parts[0]),
                Number(parts[1]) - 1,
                Number(parts[2]),
                Number(timeParts[0]),
                Number(timeParts[1])
            ).getTime();
            if (!isFinite(ts)) {
                wx.showToast({ title: '记录时间无效，请重新选择', icon: 'none' });
                return;
            }
            if (ts > Date.now()) {
                wx.showToast({ title: '记录时间不能晚于现在', icon: 'none' });
                return;
            }

            // 校验通过后立刻请求订阅：仍在点击的同步栈里，弹窗才拉得起来
            try {
                require('../../utils/subscribe.js').askSync('daily');
            } catch (e) {
                // 订阅不可用不影响记录
            }

            const manual = parseInt(this.data.manualMin, 10);
            const duration = Math.min(!isNaN(manual) && manual > 0 ? manual : DURATION_DEFAULT, 720);

            const payload = {
                timestamp: ts,
                durationMin: duration,
                bristol: this.selBristol,
                mood: this.selMood,
                color: this.selColor,
                amount: this.selAmount,
                smell: this.selSmell,
                aux: this.selAux,
            };

            const that = this;
            this._saving = true;
            if (this.data.isEdit && this.editId) {
                store.update(this.editId, payload).then(function (res) {
                    that._saving = false;
                    if (res.error) {
                        wx.showToast({ title: res.error.message || '保存失败', icon: 'none' });
                        return;
                    }
                    wx.showToast({ title: '记录已更新', icon: 'success' });
                    that.clearDraft();
                    // 本地写入后立刻补推云端：PK 榜页面读的是服务端数据，
                    // 只等冷启动/回前台同步会让刚打的卡短暂显示成「今天还未打卡」
                    require('../../utils/sync.js').syncAfterWrite().catch(function () {});
                    that.triggerEvent('saved', { mode: 'update' });
                });
                return;
            }

            // 一起蹲小结：同场预留同一随机记录 ID，覆盖双击、取消重试与「写入后、回执前」崩溃
            const forcedId = this._sourceId
                ? require('../../utils/squat.js').recordIdForSession(this._sourceId)
                : '';
            store.create(payload, forcedId).then(function (res) {
                that._saving = false;
                if (res.error) {
                    wx.showToast({ title: res.error.message || '保存失败', icon: 'none' });
                    return;
                }
                const cheer = CHEERS[Math.floor(Math.random() * CHEERS.length)];
                const hint = that.selBristol ? BRISTOL[that.selBristol - 1].hint : '';
                // V1.22：日常保存只给轻量 toast，不再每次触发全屏庆祝；晋级庆祝仍由首页段位结算触发
                // 节日期间（圣诞 / 羊年）例外：写一次待播标记，回到首页由 maybeCelebrate 放全屏庆祝
                if (theme.festive()) {
                    wx.setStorageSync('laleme_celebrate_flag', Date.now());
                } else {
                    wx.showToast({ title: cheer, icon: 'success' });
                    if (hint) {
                        setTimeout(function () {
                            wx.showToast({ title: hint, icon: 'none', duration: 2500 });
                        }, 1200);
                    }
                }
                if (that._sourceId) {
                    require('../../utils/squat.js').markSaved(that._sourceId, res.data && res.data.id);
                    that.setData({ showLast: false, draftTip: false });
                } else {
                    that.clearDraft();
                }
                require('../../utils/sync.js').syncAfterWrite().catch(function () {});
                that.triggerEvent('saved', { mode: 'create' });

            });
        },

        removeThis() {
            haptics.tap();
            const that = this;
            const id = this.editId;
            wx.showModal({
                title: '删除这条记录',
                content: '删除后无法恢复。',
                confirmText: '删除',
                confirmColor: '#e24b4a',
                success(res) {
                    if (!res.confirm) {
                        return;
                    }
                    store.remove(id).then(function (r2) {
                        if (r2.error) {
                            wx.showToast({ title: r2.error.message || '删除失败', icon: 'none' });
                            return;
                        }
                        wx.showToast({ title: '已删除', icon: 'success' });
                        require('../../utils/sync.js').syncAfterWrite().catch(function () {});
                        that.triggerEvent('deleted');
                    });
                },
            });
        },

        onCancel() {
            haptics.light();
            this.triggerEvent('cancel');
        },

        // 阻止滚动穿透
        noop() {},
    },
});
