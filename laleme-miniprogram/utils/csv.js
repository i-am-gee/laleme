// CSV 导出/导入：备份恢复页与「我的」页共用
const { MOOD_TEXT, COLOR_TEXT, AMOUNT_TEXT, SMELL_TEXT, AUX_TEXT, bristolLabel } = require('./constants.js');

// 颜色是后来加的列，放在最后：老文件只有 4 列，导入时按缺省处理
const HEADER = ['时间', '时长(分钟)', '布里斯托类型', '感觉', '颜色', '量', '气味', '辅助工具'];

// 与文本对应的满意度 key（导入用）
const MOOD_KEYS = {};
Object.keys(MOOD_TEXT).forEach(function (k) {
    MOOD_KEYS[MOOD_TEXT[k]] = k;
});

const AMOUNT_KEYS = {};
Object.keys(AMOUNT_TEXT).forEach(function (k) {
    AMOUNT_KEYS[AMOUNT_TEXT[k]] = k;
});

const SMELL_KEYS = {};
Object.keys(SMELL_TEXT).forEach(function (k) {
    SMELL_KEYS[SMELL_TEXT[k]] = k;
});

const COLOR_KEYS = {};
Object.keys(COLOR_TEXT).forEach(function (k) {
    COLOR_KEYS[COLOR_TEXT[k]] = k;
});

// 组装 CSV 文本
// meta 为分享进度等附属状态，放在文件末尾的 # 注释行里：
// 不影响表格阅读，导入时再解析回来，保证「整份数据」可迁移
function buildCsv(records, meta) {
    const rows = [HEADER];
    (records || []).forEach(function (r) {
        rows.push([
            new Date(r.timestamp).toISOString(),
            String(r.durationMin),
            bristolLabel(r.bristol),
            r.mood ? MOOD_TEXT[r.mood] : '未记',
            r.color ? (COLOR_TEXT[r.color] || String(r.color)) : '未记',
            r.amount ? AMOUNT_TEXT[r.amount] : '未记',
            r.smell ? SMELL_TEXT[r.smell] : '未记',
            r.aux ? AUX_TEXT[r.aux] : '未记',
        ]);
    });
    const body = rows.map(function (row) {
        return row.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\n');
    const m = meta || {};
    const extra = [];
    if (m.shareCount) {
        extra.push('# 分享次数,' + m.shareCount);
    }
    if (m.shareBadge) {
        extra.push('# 大屎官,1');
    }
    return extra.length ? body + '\n' + extra.join('\n') : body;
}

// CSV 解析：支持引号转义、BOM、无引号、常见日期格式、末尾 # 附属状态行
function parseCsv(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '');
    const lines = clean.split(/\r?\n/);
    const out = [];
    const meta = { shareCount: 0, shareBadge: false };
    lines.forEach(function (line) {
        if (!line.trim()) {
            return;
        }
        // 附属状态行：以 # 开头，不参与记录计数
        if (line.trim().charAt(0) === '#') {
            const cells = splitLine(line);
            const name = String(cells[0] || '').replace(/^#\s*/, '').trim();
            const value = String(cells[1] || '').trim();
            if (name.indexOf('分享次数') !== -1) {
                meta.shareCount = parseInt(value, 10) || 0;
            } else if (name.indexOf('大屎官') !== -1) {
                meta.shareBadge = value === '1' || value === 'true';
            }
            return;
        }
        const cells = splitLine(line);
        if (String(cells[0] || '').replace(/\uFEFF/g, '').indexOf('时间') !== -1) {
            return; // 表头
        }
        const ts = parseDateCell(cells[0]);
        const dur = parseInt(cells[1], 10);
        if (!Number.isFinite(ts) || !Number.isFinite(dur) || dur <= 0) {
            return;
        }
        let bristol = null;
        const m = String(cells[2] || '').match(/^([1-7])/);
        if (m) {
            bristol = parseInt(m[1], 10);
        }
        let mood = null;
        const moodText = String(cells[3] || '').trim();
        if (moodText && MOOD_KEYS[moodText]) {
            mood = MOOD_KEYS[moodText];
        }
        // 第 5 列是后加的，老文件没有这一格
        let color = null;
        const colorText = String(cells[4] || '').trim();
        if (colorText && COLOR_KEYS[colorText]) {
            color = COLOR_KEYS[colorText];
        } else if (/^#[0-9a-fA-F]{6}$/.test(colorText)) {
            color = colorText; // 自定义取色
        }
        // 第 6、7 列也是后加的，老文件没有
        let amount = null;
        const amountText = String(cells[5] || '').trim();
        if (amountText && AMOUNT_KEYS[amountText]) {
            amount = AMOUNT_KEYS[amountText];
        }
        let smell = null;
        const smellText = String(cells[6] || '').trim();
        if (smellText && SMELL_KEYS[smellText]) {
            smell = SMELL_KEYS[smellText];
        }
        // 第 8 列：辅助工具，老文件没有
        let aux = null;
        const auxText = String(cells[7] || '').trim();
        if (auxText && AUX_KEYS[auxText]) {
            aux = AUX_KEYS[auxText];
        }
        out.push({
            timestamp: ts,
            durationMin: Math.min(dur, 720),
            bristol: bristol,
            mood: mood,
            color: color,
            amount: amount,
            smell: smell,
            aux: aux,
        });
    });
    return { rows: out, meta: meta };
}

// 日期解析：ISO 8601 / 2026-11-13 20:00 / 2026/11/13 20:00:00
function parseDateCell(raw) {
    const s = String(raw || '').trim().replace(/^"|"$/g, '');
    if (!s) {
        return NaN;
    }
    const iso = Date.parse(s);
    if (Number.isFinite(iso)) {
        return iso;
    }
    const m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
    if (m) {
        return new Date(
            parseInt(m[1], 10),
            parseInt(m[2], 10) - 1,
            parseInt(m[3], 10),
            parseInt(m[4] || '0', 10),
            parseInt(m[5] || '0', 10),
            parseInt(m[6] || '0', 10)
        ).getTime();
    }
    return NaN;
}

function splitLine(line) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
            if (inQuotes && line[i + 1] === '"') {
                cur += '"';
                i += 1;
            } else {
                inQuotes = !inQuotes;
            }
        } else if (ch === ',' && !inQuotes) {
            cells.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    cells.push(cur);
    return cells;
}

module.exports = {
    buildCsv: buildCsv,
    parseCsv: parseCsv,
};
