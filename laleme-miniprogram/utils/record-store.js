// 本地记录存储层（基于 list-crud 骨架 item-store 的 API 约定改写）
// list / create / update / remove 均返回 { data, error }，不 reject。
// 数据存于本地 wx storage，key 为 laleme_records。
// 后续如需上云，只需把本 store 替换为 cloud-service 的 createTableAccess 返回对象，页面层不变。

const { STORAGE_KEY, pad2, AMOUNT_OPTIONS, SMELL_OPTIONS, AUX_OPTIONS, isHexColor } = require('./constants.js');

const AMOUNT_KEYS = AMOUNT_OPTIONS.map(function (o) { return o.key; });
const SMELL_KEYS = SMELL_OPTIONS.map(function (o) { return o.key; });
const AUX_KEYS = AUX_OPTIONS.map(function (o) { return o.key; });

const NOT_FOUND_OR_FORBIDDEN_ERROR = {
    code: 'NOT_FOUND_OR_FORBIDDEN',
    message: '没有保存成功，这条记录可能已被删除或无权修改',
};

const INVALID_ID_ERROR = {
    code: 'INVALID_ID',
    message: '缺少记录 id',
};

const INVALID_PAYLOAD_ERROR = {
    code: 'INVALID_PAYLOAD',
    message: '没有可提交的字段',
};

let idCounter = 0;

function createRecordStore() {
    return {
        list() {
            return safely(function () {
                return { data: readRecords(), error: null };
            });
        },

        create(payload, forcedId) {
            return safely(function () {
                const row = toRow(payload);
                if (!hasWritableFields(row)) {
                    return { data: null, error: INVALID_PAYLOAD_ERROR };
                }
                const items = readRecords();
                // 一起蹲小结预分配记录 ID：同一场重试/崩溃恢复复用同一 ID，至多落一条
                const fid = typeof forcedId === 'string' && forcedId.trim() ? forcedId.trim() : '';
                if (fid) {
                    const existed = items.filter(function (it) { return it.id === fid; })[0];
                    if (existed) {
                        return { data: existed, error: null };
                    }
                }
                const now = Date.now();
                const item = {
                    id: fid || createItemId(now),
                    timestamp: row.timestamp,
                    durationMin: row.durationMin,
                    bristol: row.bristol === undefined ? null : row.bristol,
                    mood: row.mood === undefined ? null : row.mood,
                    color: row.color === undefined ? null : row.color,
                    amount: row.amount === undefined ? null : row.amount,
                    smell: row.smell === undefined ? null : row.smell,
                    aux: row.aux === undefined ? null : row.aux,
                    createdAt: now,
                    updatedAt: now,
                };
                items.unshift(item);
                writeRecords(items);
                return { data: item, error: null };
            });
        },

        update(id, patch) {
            if (isInvalidId(id)) {
                return Promise.resolve({ data: null, error: INVALID_ID_ERROR });
            }
            return safely(function () {
                const row = toRow(patch);
                if (!hasWritableFields(row)) {
                    return { data: null, error: INVALID_PAYLOAD_ERROR };
                }
                const items = readRecords();
                const index = findIndexById(items, String(id));
                if (index === -1) {
                    return { data: null, error: NOT_FOUND_OR_FORBIDDEN_ERROR };
                }
                const current = items[index];
                const next = {
                    id: current.id,
                    timestamp: row.timestamp === undefined ? current.timestamp : row.timestamp,
                    durationMin: row.durationMin === undefined ? current.durationMin : row.durationMin,
                    bristol: row.bristol === undefined ? current.bristol : row.bristol,
                    mood: row.mood === undefined ? current.mood : row.mood,
                    color: row.color === undefined ? current.color : row.color,
                    amount: row.amount === undefined ? current.amount : row.amount,
                    smell: row.smell === undefined ? current.smell : row.smell,
                    aux: row.aux === undefined ? current.aux : row.aux,
                    createdAt: current.createdAt,
                    // 版本严格递增：若记录本身带了「未来时间」，编辑后的版本必须更大，否则新编辑会被当成旧数据
                    updatedAt: Math.max(Date.now(), (Number.isSafeInteger(current.updatedAt) ? current.updatedAt : 0) + 1),
                };
                items[index] = next;
                writeRecords(items);
                return { data: next, error: null };
            });
        },

        remove(id) {
            if (isInvalidId(id)) {
                return Promise.resolve({ data: null, error: INVALID_ID_ERROR });
            }
            return safely(function () {
                const itemId = String(id);
                const items = readRecords();
                const filtered = items.filter(function (item) { return item.id !== itemId; });
                const removed = items.length - filtered.length;
                if (removed === 0) {
                    return { data: null, error: NOT_FOUND_OR_FORBIDDEN_ERROR };
                }
                // 墓碑版本必须严格大于被删记录本身的版本，否则服务端的严格比较会把删除当成旧数据忽略
                const target = items.filter(function (item) { return item.id === itemId; })[0] || {};
                const baseVer = Number.isSafeInteger(target.updatedAt) ? target.updatedAt : 0;
                const tombVersion = Math.max(Date.now(), baseVer + 1);
                // 先落墓碑再删本地：墓碑写不进去就不删，避免「本地已删、云端还在」导致换机后记录游回来
                const tomb = require('./sync.js').markDeleted(itemId, tombVersion);
                try {
                    writeRecords(filtered);
                } catch (err) {
                    // 第二步失败：撤回刚写的墓碑，保持「本地还在 = 云端也该在」，不然这次删除会在下次同步时把云端删掉
                    try {
                        require('./sync.js').unmarkDeleted(tomb.id, tomb.updatedAt);
                    } catch (e2) {
                        // 撤销也失败：本地与墓碑状态不一致，明确告诉用户重试
                        err.message = '删除未完成，请重试';
                    }
                    throw err;
                }
                return { data: { removed: removed }, error: null };
            });
        },

        removeAll() {
            return safely(function () {
                writeRecords([]);
                return { data: { removed: true }, error: null };
            });
        },

        // 批量合并（CSV 恢复用）：基于最新快照一次性判重并写入，返回 { added, skipped, failed }
        // 判重按全部可恢复字段的多重集合（同一份备份里两条完全相同的行按出现次数保留；库里已有的同签名先抵扣），
        // 在真正写入时对最新库重算，确认框期间同步合入的相同记录不会被重复写入。
        // 任一写入异常整体报错（不部分成功、不吞错），由调用方如实提示
        mergeMany(rows, expect) {
            return safely(function () {
                const items = readRecords();
                const bag = {};
                items.forEach(function (it) {
                    const sig = recordSignature(it);
                    bag[sig] = (bag[sig] || 0) + 1;
                });
                let skipped = 0;
                let failed = 0;
                const now = Date.now();
                const newItems = [];
                const addedSigs = [];
                (rows || []).forEach(function (payload, index) {
                    const entry = normalizeImportRow(payload);
                    if (!entry) {
                        failed += 1;
                        return;
                    }
                    const sig = recordSignature(entry);
                    if (bag[sig] > 0) {
                        bag[sig] -= 1;
                        skipped += 1;
                        return;
                    }
                    addedSigs.push(sig);
                    newItems.unshift(Object.assign({
                        id: createItemId(now) + '-' + index,
                        createdAt: now,
                        updatedAt: now,
                    }, entry));
                });
                // 确认前快照核对（与判重、写入同一同步片段完成）：实际新增集合或页面侧状态不在确认范围内时不写入，交由页面重新确认
                if (expect) {
                    if (typeof expect.isCurrent === 'function' && !expect.isCurrent()) {
                        return { data: { stale: true, added: 0, skipped: 0, failed: 0 }, error: null };
                    }
                    if (Array.isArray(expect.addedSigs)) {
                        const want = expect.addedSigs.slice().sort();
                        const got = addedSigs.slice().sort();
                        if (want.length !== got.length || want.some(function (v, i) { return v !== got[i]; })) {
                            return { data: { stale: true, added: 0, skipped: 0, failed: 0 }, error: null };
                        }
                    }
                }
                if (newItems.length > 0) {
                    writeRecords(newItems.concat(items));
                }
                return { data: { added: newItems.length, skipped: skipped, failed: failed }, error: null };
            });
        },
    };
}

function safely(executor) {
    return Promise.resolve()
        .then(executor)
        .catch(function (error) {
            const message = error && typeof error === 'object' && typeof error.message === 'string'
                ? error.message
                : '';
            return { data: null, error: { code: 'CLIENT_EXCEPTION', message: message } };
        });
}

function hasWritableFields(payload) {
    return payload !== null && typeof payload === 'object' && Object.keys(payload).length > 0;
}

// 从 payload 中提取可写字段；timestamp 为毫秒数、durationMin 为正整数
// 颜色白名单：只接受定义过的 key，脏数据直接丢弃
const COLOR_KEYS = ['brown', 'dark', 'tan', 'green', 'black', 'red'];

function toRow(payload) {
    const source = isPlainObject(payload) ? payload : {};
    const row = {};
    const ts = Number(source.timestamp);
    if (Number.isFinite(ts) && ts > 0) {
        row.timestamp = Math.floor(ts);
    }
    const dur = Number(source.durationMin);
    if (Number.isFinite(dur) && dur > 0) {
        row.durationMin = Math.min(Math.round(dur), 720);
    }
    if (source.bristol === null) {
        row.bristol = null;
    } else {
        const b = Number(source.bristol);
        if (Number.isInteger(b) && b >= 1 && b <= 7) {
            row.bristol = b;
        }
    }
    if (source.mood === null) {
        row.mood = null;
    } else if (source.mood === 'good' || source.mood === 'normal' || source.mood === 'hard') {
        row.mood = source.mood;
    }
    if (source.color === null) {
        row.color = null;
    } else if (COLOR_KEYS.indexOf(source.color) !== -1 || isHexColor(source.color)) {
        row.color = source.color;
    }
    if (source.amount === null) {
        row.amount = null;
    } else if (AMOUNT_KEYS.indexOf(source.amount) !== -1) {
        row.amount = source.amount;
    }
    if (source.smell === null) {
        row.smell = null;
    } else if (SMELL_KEYS.indexOf(source.smell) !== -1) {
        row.smell = source.smell;
    }
    if (source.aux === null) {
        row.aux = null;
    } else if (AUX_KEYS.indexOf(source.aux) !== -1) {
        row.aux = source.aux;
    }
    return row;
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object';
}

function readRecords() {
    const value = wx.getStorageSync(STORAGE_KEY);
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter(isStoredRecord)
        .sort(function (a, b) { return b.timestamp - a.timestamp; })
        .map(function (item) {
            return {
                id: String(item.id),
                timestamp: item.timestamp,
                durationMin: item.durationMin,
                bristol: item.bristol === undefined ? null : item.bristol,
                mood: item.mood === undefined ? null : item.mood,
                color: item.color === undefined ? null : item.color,
                amount: item.amount === undefined ? null : item.amount,
                smell: item.smell === undefined ? null : item.smell,
                aux: item.aux === undefined ? null : item.aux,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
            };
        });
}

function writeRecords(items) {
    wx.setStorageSync(STORAGE_KEY, items);
}

function findIndexById(items, itemId) {
    for (let i = 0; i < items.length; i += 1) {
        if (items[i].id === itemId) {
            return i;
        }
    }
    return -1;
}

function createItemId(timestamp) {
    idCounter = (idCounter + 1) % 1000000;
    return String(timestamp) + '-' + String(idCounter) + '-' + pad2(idCounter % 100);
}

function isInvalidId(id) {
    if (typeof id === 'string') {
        return id.trim() === '';
    }
    return true;
}

function isStoredRecord(item) {
    return item !== null
        && typeof item === 'object'
        && (typeof item.id === 'string' || typeof item.id === 'number')
        && typeof item.timestamp === 'number'
        && typeof item.durationMin === 'number';
}

// 导入字段的唯一归一化入口（CSV 预览与落库共用）：无法落库（时间戳非正、时长非法等）返回 null
function normalizeImportRow(payload) {
    const row = toRow(payload);
    if (row.timestamp === undefined || row.durationMin === undefined) {
        return null;
    }
    return {
        timestamp: row.timestamp,
        durationMin: row.durationMin,
        bristol: row.bristol === undefined ? null : row.bristol,
        mood: row.mood === undefined ? null : row.mood,
        color: row.color === undefined ? null : row.color,
        amount: row.amount === undefined ? null : row.amount,
        smell: row.smell === undefined ? null : row.smell,
        aux: row.aux === undefined ? null : row.aux,
    };
}

// 全字段签名：与导入预览、落库判重共用同一份归一化结果（缺失与 null 等价）
function recordSignature(r) {
    return [
        r.timestamp,
        r.durationMin,
        r.bristol === null || r.bristol === undefined ? '' : r.bristol,
        r.mood || '',
        r.color || '',
        r.amount || '',
        r.smell || '',
        r.aux || '',
    ].join('|');
}

module.exports = {
    createRecordStore: createRecordStore,
    normalizeImportRow: normalizeImportRow,
    recordSignature: recordSignature,
};
