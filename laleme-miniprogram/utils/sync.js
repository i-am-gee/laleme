// 同步引擎：本地优先。
// 规则：本地永远是主存储，界面不等网络；云端只负责「换个手机还能回来」。
// 冲突：同一 id 以 updatedAt 大者为准；删除用墓碑（tombstone）同步，避免删了又被旧数据推回来。

const cloud = require('./cloud.js');
const { STORAGE_KEY } = require('./constants.js');

const TOMB_KEY = 'laleme_tombstones';
const LOCAL_CLEARED_KEY = 'laleme_local_cleared';
const CLEAR_PENDING_KEY = 'laleme_clear_pending';
const BATCH = 200;

// 同步完成通知：供 PK 榜等页面在本机写入/远端拉取有变更后做一次合并刷新，避免切 Tab 时额外打一轮全量同步
let syncListeners = [];
// 待补推写入计数：本机每次写入 +1；同步轮次开始/明确失败时结转到下一轮或回补，
// 清理中止/未登录/清理挂起时不丢弃（等下一轮干净同步再消费），避免跨清理代次的新写入标记被旧轮次清掉。
let pendingWrite = 0;

function onSyncDone(fn) {
    if (typeof fn !== 'function') {
        return function () {};
    }
    syncListeners.push(fn);
    return function () {
        syncListeners = syncListeners.filter(function (x) { return x !== fn; });
    };
}

function emitSyncDone(info) {
    syncListeners.slice().forEach(function (fn) {
        try {
            fn(info || {});
        } catch (e) {
            // 单个监听器异常不影响同步结果
        }
    });
}

function readRecords() {
    const raw = wx.getStorageSync(STORAGE_KEY);
    return Array.isArray(raw) ? raw : [];
}

function writeRecords(list) {
    wx.setStorageSync(STORAGE_KEY, list);
}

function readTombstones() {
    const raw = wx.getStorageSync(TOMB_KEY);
    return Array.isArray(raw) ? raw : [];
}

function writeTombstones(list) {
    wx.setStorageSync(TOMB_KEY, list);
}

// 记录删除时留一块墓碑，等同步把它送到云端
// 撤销一条墓碑（本地删除第二步失败时回滚用）
function unmarkDeleted(id, updatedAt) {
    const rest = readTombstones().filter(function (t) {
        return !(t.id === id && t.updatedAt === updatedAt);
    });
    writeTombstones(rest);
}

function markDeleted(id, version) {
    const list = readTombstones();
    const tomb = { id: id, updatedAt: version || Date.now() };
    list.push(tomb);
    writeTombstones(list);
    return tomb;
}

function toRemote(rec) {
    return {
        clientId: rec.id,
        ts: rec.timestamp,
        durationMin: rec.durationMin,
        bristol: rec.bristol === undefined ? null : rec.bristol,
        amount: rec.amount === undefined ? null : rec.amount,
        smell: rec.smell === undefined ? null : rec.smell,
        aux: rec.aux === undefined ? null : rec.aux,
        mood: rec.mood === undefined ? null : rec.mood,
        color: rec.color === undefined ? null : rec.color,
        updatedAt: rec.updatedAt || rec.createdAt || rec.timestamp,
        deleted: false,
    };
}

/* ------------------------------ 推送 ------------------------------ */

// 清理任务代次：退出/关云/注销开始后，在途同步必须停止发后续批次并丢弃旧结果
function cleanupGen() {
    try {
        return require('./squat.js').cleanupEpoch();
    } catch (e) {
        return 0;
    }
}

// 本机清空/重新开启等动作会让此前的在途同步整体作废：结果不许再写回本地，也不许继续发下一批
let epoch = 0;

function invalidate() {
    epoch += 1;
}

function isLocalCleared() {
    try {
        return !!wx.getStorageSync(LOCAL_CLEARED_KEY);
    } catch (e) {
        return false;
    }
}

// 本机清空时先持久化「已清空」并作废在途同步：之后自动同步被拦截，直到用户再次明确开启云同步
function markLocalCleared() {
    invalidate();
    pendingWrite = 0;
    wx.setStorageSync(LOCAL_CLEARED_KEY, Date.now());
}

function cleanupAborted(gen, ep) {
    return cleanupPending() || cleanupGen() !== gen || (ep !== undefined && ep !== epoch);
}

function abortError() {
    const err = new Error('清理任务进行中，同步已中止');
    err.cleanupAborted = true;
    return err;
}

function pushAll(gen, ep) {
    const myGen = gen === undefined ? cleanupGen() : gen;
    const myEp = ep === undefined ? epoch : ep;
    if (cleanupAborted(myGen, myEp)) {
        return Promise.reject(abortError());
    }
    const records = readRecords().map(toRemote);
    const tombs = readTombstones().map(function (t) {
        return { clientId: t.id, ts: t.updatedAt, durationMin: 1, updatedAt: t.updatedAt, deleted: true };
    });
    const all = records.concat(tombs);
    if (!all.length) {
        return Promise.resolve({ pushed: 0 });
    }

    const chunks = [];
    for (let i = 0; i < all.length; i += BATCH) {
        chunks.push(all.slice(i, i + BATCH));
    }

    let pushed = 0;
    return chunks.reduce(function (chain, chunk) {
        return chain.then(function () {
            // 每个批次发出前都复核代次：清理或本机清空开始后不再发下一批
            if (cleanupAborted(myGen, myEp)) {
                throw abortError();
            }
            return cloud.call('/api/sync/push', 'POST', { records: chunk }, {
                isCancelled: function () { return cleanupAborted(myGen, myEp); },
            }).catch(function (err) {
                // 账号已注销 / 旧会话令牌 / 清理导致的重登取消：都按中止处理，不再自动重发
                if (err && (err.serverCode === 'account_deleted' || err.serverCode === 'session_stale' || err.cancelled)) {
                    throw abortError();
                }
                throw err;
            }).then(function (res) {
                if (cleanupAborted(myGen, myEp)) {
                    throw abortError();
                }
                pushed += (res.accepted || []).length;
                // 只清「本次快照里上传过的墓碑」：按 (id, updatedAt) 同时匹配。
                // 否则请求在途期间新产生的同名墓碑（用户刚删除）会被这次普通记录的 accepted 误清。
                const acceptedIds = new Set(res.accepted || []);
                const sentTombs = new Map();
                chunk.forEach(function (c) {
                    if (c.deleted) {
                        sentTombs.set(c.clientId, c.updatedAt);
                    }
                });
                const rest = readTombstones().filter(function (t) {
                    return !(acceptedIds.has(t.id) && sentTombs.has(t.id) && sentTombs.get(t.id) === t.updatedAt);
                });
                writeTombstones(rest);
            });
        });
    }, Promise.resolve()).then(function () {
        return { pushed: pushed };
    });
}

/* ------------------------------ 拉取 ------------------------------ */

function mergeRemote(rows) {
    const local = readRecords();
    const byId = new Map();
    local.forEach(function (r) {
        byId.set(r.id, r);
    });
    // 本地还没上传的墓碑：远端版本不高于它时，不允许把刚删掉的记录又合并回来
    const tombAt = new Map();
    readTombstones().forEach(function (t) {
        if (t && t.id) {
            tombAt.set(t.id, Math.max(tombAt.get(t.id) || 0, t.updatedAt || 0));
        }
    });
    let added = 0;
    let updated = 0;
    let removed = 0;

    rows.forEach(function (row) {
        const cur = byId.get(row.clientId);
        if (row.deleted) {
            // 删除同样看版本：本地在删除之后的新编辑不能被一条旧删除抹掉（更新分支本来就在比 updatedAt）
            if (cur && row.updatedAt >= (cur.updatedAt || 0)) {
                byId.delete(row.clientId);
                removed += 1;
            }
            return;
        }
        if (!cur) {
            if ((tombAt.get(row.clientId) || 0) >= row.updatedAt) {
                return;
            }
            byId.set(row.clientId, {
                id: row.clientId,
                timestamp: row.ts,
                durationMin: row.durationMin,
                bristol: row.bristol,
                mood: row.mood,
                color: row.color,
                amount: row.amount === undefined ? null : row.amount,
                smell: row.smell === undefined ? null : row.smell,
                aux: row.aux === undefined ? null : row.aux,
                createdAt: row.updatedAt,
                updatedAt: row.updatedAt,
            });
            added += 1;
            return;
        }
        if (row.updatedAt > (cur.updatedAt || 0)) {
            byId.set(row.clientId, Object.assign({}, cur, {
                timestamp: row.ts,
                durationMin: row.durationMin,
                bristol: row.bristol,
                mood: row.mood,
                color: row.color,
                amount: row.amount === undefined ? null : row.amount,
                smell: row.smell === undefined ? null : row.smell,
                aux: row.aux === undefined ? null : row.aux,
                updatedAt: row.updatedAt,
            }));
            updated += 1;
        }
    });

    const merged = Array.from(byId.values()).sort(function (a, b) {
        return b.timestamp - a.timestamp;
    });
    writeRecords(merged);
    return { added: added, updated: updated, removed: removed, total: merged.length };
}

function pullAll(gen, ep) {
    const myGen = gen === undefined ? cleanupGen() : gen;
    const myEp = ep === undefined ? epoch : ep;
    if (cleanupAborted(myGen, myEp)) {
        return Promise.reject(abortError());
    }
    const cfg = cloud.readConfig();
    // 新协议：服务端分配的变更序号 (seqCursor, seqCursorId)，和客户端时钟无关
    let seqCursor = cfg.seqCursor || 0;
    let seqCursorId = cfg.seqCursorId || '';
    // 旧协议：updatedAt 复合游标（服务端未升级时回退用）
    let legacyCursor = cfg.cursor || 0;
    let legacyCursorId = cfg.cursorId || '';
    const rows = [];
    const seenSeq = new Set();
    const seenLegacy = new Set();
    let mode = 'seq';

    // 游标校验（每页都调，含末页）：
    //   1) 任何页不得倒退；2) 有数据的页必须严格推进（字典序）且不得循环访问；
    //   3) 空页允许保持原游标；空页还有 hasMore 说明服务端不动了 → 中止防死循环
    function checkCursor(prevSeq, prevId, nextSeq, nextId, recCount, hasMore, visited, label) {
        const nextIdStr = String(nextId);
        if (nextSeq < prevSeq || (nextSeq === prevSeq && nextIdStr < String(prevId))) {
            throw new Error('同步游标倒退（' + label + '），已中止本次拉取');
        }
        const advanced = nextSeq > prevSeq || (nextSeq === prevSeq && nextIdStr > String(prevId));
        if (recCount > 0) {
            if (!advanced) {
                throw new Error('同步游标未推进（' + label + '），已中止本次拉取');
            }
            const key = nextSeq + '|' + nextIdStr;
            if (visited.has(key)) {
                throw new Error('同步分页出现循环（' + label + '），已中止本次拉取');
            }
            visited.add(key);
            return;
        }
        if (hasMore && !advanced) {
            throw new Error('同步游标未推进（' + label + '），已中止本次拉取');
        }
    }

    function stepSeq() {
        if (cleanupAborted(myGen, myEp)) {
            return Promise.reject(abortError());
        }
        const url = '/api/sync/pull?sinceSeq=' + seqCursor
            + '&sinceSeqId=' + encodeURIComponent(seqCursorId)
            + '&limit=' + BATCH;
        return cloud.call(url, 'GET', undefined, {
            isCancelled: function () { return cleanupAborted(myGen, myEp); },
        }).then(function (res) {
            if (cleanupAborted(myGen, myEp)) {
                throw abortError();
            }
            // 服务端还不认识 sinceSeq（旧版服务端）：改走 since/cursor 分页。
            // 已收的行作废重来，避免把旧协议下「按 since=0 拉的第一页」混进来。
            if (res.seqCursor === undefined) {
                mode = 'legacy';
                rows.length = 0;
                return stepLegacy();
            }
            const prevSeq = seqCursor;
            const prevId = String(seqCursorId);
            if (typeof res.seqCursor === 'number') seqCursor = res.seqCursor;
            if (res.seqCursorId !== undefined) seqCursorId = String(res.seqCursorId);
            const pageRows = res.records || [];
            // 校验先于入队与状态更新：异常响应不合并、不落盘游标、不更新 lastSync
            checkCursor(prevSeq, prevId, seqCursor, seqCursorId, pageRows.length, !!res.hasMore, seenSeq, 'serverseq');
            pageRows.forEach(function (r) { rows.push(r); });
            if (res.hasMore) {
                return stepSeq();
            }
            return null;
        });
    }

    function stepLegacy() {
        if (cleanupAborted(myGen, myEp)) {
            return Promise.reject(abortError());
        }
        const url = '/api/sync/pull?since=' + legacyCursor
            + '&sinceId=' + encodeURIComponent(legacyCursorId)
            + '&limit=' + BATCH;
        return cloud.call(url, 'GET', undefined, {
            isCancelled: function () { return cleanupAborted(myGen, myEp); },
        }).then(function (res) {
            if (cleanupAborted(myGen, myEp)) {
                throw abortError();
            }
            const prevSeq = legacyCursor;
            const prevId = String(legacyCursorId);
            if (typeof res.cursor === 'number') legacyCursor = res.cursor;
            if (res.cursorId !== undefined) legacyCursorId = String(res.cursorId);
            const pageRows = res.records || [];
            checkCursor(prevSeq, prevId, legacyCursor, legacyCursorId, pageRows.length, !!res.hasMore, seenLegacy, 'legacy');
            pageRows.forEach(function (r) { rows.push(r); });
            if (res.hasMore) {
                return stepLegacy();
            }
            return null;
        });
    }

    return stepSeq().then(function () {
        if (cleanupAborted(myGen, myEp)) {
            throw abortError();
        }
        const stat = mergeRemote(rows);
        const patch = { lastSync: Date.now() };
        if (mode === 'seq') {
            patch.seqCursor = seqCursor;
            patch.seqCursorId = seqCursorId;
        } else {
            patch.cursor = legacyCursor;
            patch.cursorId = legacyCursorId;
        }
        cloud.writeConfig(patch);
        return Object.assign({ pulled: rows.length }, stat);
    });
}

/* ------------------------------ 对外 ------------------------------ */

let running = null;

function cleanupPending() {
    try {
        return require('./squat.js').hasPendingCleanup();
    } catch (e) {
        return false;
    }
}

function syncNow() {
    // 退出/关云/注销的清理任务未完成前，拦截一切普通同步，避免清理后又被旧任务写回云端
    // 注意：清理挂起时保留 pendingWrite，清理完成后由下一轮同步补推，不丢写入标记
    if (cleanupPending()) {
        return Promise.resolve({ skipped: true, reason: 'cleanup_pending' });
    }
    // 只有用户明确开启云同步（choice === 'on'）才允许同步；
    // 本机清空后到再次明确开启之前，自动同步一律拦截，旧云备份不会自己恢复
    const cfg = cloud.readConfig();
    if (!cloud.isSyncOn(cfg)) {
        pendingWrite = 0;
        return Promise.resolve({ skipped: true, reason: 'not_enabled' });
    }
    if (isLocalCleared()) {
        pendingWrite = 0;
        return Promise.resolve({ skipped: true, reason: 'local_cleared' });
    }
    if (!cfg.token) {
        return Promise.resolve({ skipped: true, reason: 'not_logged_in' });
    }
    if (running) {
        return running;
    }
    // 写入标记只绑定到「在写入之后开始」的同步轮次：
    // 已在途的旧同步 A 拍的是写入前快照，哪怕它结束时有本机写入待推，也不能替 A 领走这个标记。
    const consumed = pendingWrite;
    pendingWrite = 0;
    const fromWrite = consumed > 0;
    const myGen = cleanupGen();
    const myEp = epoch;
    running = pushAll(myGen, myEp)
        .then(function () {
            if (cleanupAborted(myGen, myEp)) {
                throw abortError();
            }
            return pullAll(myGen, myEp);
        })
        .then(function (stat) {
            running = null;
            if (cleanupAborted(myGen, myEp)) {
                // 清理代次变化：本轮不算完成，把本轮消费的写入标记结转到下一轮（保留期间新累计的标记）
                pendingWrite += consumed;
                return { skipped: true, reason: 'cleanup_pending' };
            }
            emitSyncDone({
                fromWrite: fromWrite,
                added: Number(stat && stat.added) || 0,
                updated: Number(stat && stat.updated) || 0,
                removed: Number(stat && stat.removed) || 0,
            });
            return stat;
        }, function (err) {
            running = null;
            // 无论失败还是清理中止，都把本轮消费的标记回补（保留期间新写入累计的标记）；
            // 清理中止返回 skipped，其它失败继续抛出由调用方处理
            pendingWrite += consumed;
            if ((err && err.cleanupAborted) || cleanupAborted(myGen, myEp)) {
                return { skipped: true, reason: 'cleanup_pending' };
            }
            throw err;
        });
    return running;
}

// 本地刚写过记录（新增/编辑/删除/导入）：如果此刻已有一轮同步在途，
// 它拍的是写入前的旧快照，直接复用会漏掉这次改动；等它结束后必须再补一轮。
function syncAfterWrite() {
    pendingWrite += 1;
    const prev = running ? running.catch(function () {}) : Promise.resolve();
    return prev.then(function () {
        return syncNow();
    });
}

// 首次开启：登录换令牌 → 把本地全部推上去 → 再拉一次（合并其他设备的数据）
function enable(profile) {
    let prev = null;
    let hadCleared = false;
    let myEp = 0;
    let cleanupEp = 0;
    const errOf = function (code, message) {
        const e = new Error(message);
        e.code = code;
        return e;
    };
    return Promise.resolve().then(function () {
        // 1) 先检查挂起清理任务与未完成清空：有则不改动任何配置，直接拒绝并让页面引导先处理
        if (cleanupPending()) {
            throw errOf('cleanup_pending', '有云端操作尚未完成，请先完成后再开启云同步。');
        }
        let clearPending = false;
        try {
            clearPending = !!wx.getStorageSync(CLEAR_PENDING_KEY);
        } catch (e2) {
            clearPending = false;
        }
        if (clearPending) {
            throw errOf('clear_pending', '本机清空尚未完成，请先到「数据备份与恢复」重试完成清空。');
        }
        prev = cloud.readConfig();
        hadCleared = isLocalCleared();
        try {
            wx.removeStorageSync(LOCAL_CLEARED_KEY);
        } catch (e) { /* ignore */ }
        invalidate();
        myEp = epoch;
        cleanupEp = cleanupGen();
        cloud.setEnabling(true);
        // 2) 开启中：保留旧令牌与游标（取消/失败按原归属恢复），不提前写成已开启
        cloud.writeConfig({ enabled: false, choice: 'enabling' });
        // 守卫同时校验本机清空代次与清理任务代次：即使清理在登录回包前已完成也能识别
        const guard = function () {
            return epoch !== myEp || cleanupPending() || cleanupGen() !== cleanupEp;
        };
        return cloud.login(profile || {}, guard).then(function (res) {
            if (guard()) {
                const err = errOf('cleanup_pending', '有云端操作尚未完成，请先完成后再开启云同步。');
                err.cleanupAborted = true;
                throw err;
            }
            // 等被本机清空作废的旧同步轮次收尾后再提交开启，避免复用到旧的 skipped 结果
            const old = running ? running.catch(function () {}) : Promise.resolve();
            return old.then(function () {
                if (guard()) {
                    const err = errOf('cleanup_pending', '有云端操作尚未完成，请先完成后再开启云同步。');
                    err.cleanupAborted = true;
                    throw err;
                }
                // 3) 登录成功且仍归属本次开启：此刻才提交已开启与全新游标
                cloud.writeConfig({ enabled: true, choice: 'on', cursor: 0, cursorId: '', seqCursor: 0, seqCursorId: '' });
                return syncNow();
            }).then(function (stat) {
                if (!stat || stat.skipped) {
                    // 首轮同步被跳过（如清理/状态变化）：不得向页面报告已开启
                    throw errOf('enable_skipped', '开启未完成，请稍后重试。');
                }
                cloud.setEnabling(false);
                return { profile: res.profile, recordCount: res.recordCount, stat: stat };
            });
        });
    }).catch(function (err) {
        cloud.setEnabling(false);
        // 失败/取消回滚：仅按原归属恢复；若清理任务接管或开启中途清理已完成，保持关闭待确认，绝不落回已开启
        try {
            if (prev && hadCleared) {
                wx.setStorageSync(LOCAL_CLEARED_KEY, Date.now());
            }
            // 清理代次变化（含清理在开启途中已完成并移除任务）、清理挂起或明确清理接管：都不能按开启前旧值回滚，
            // 尤其「首轮同步期间删云成功」后不得把旧 token/游标/lastSync 写回；只确保保持关闭选择。
            const cleanupTookOver = !!(err && err.code === 'cleanup_pending')
                || cleanupPending()
                || cleanupGen() !== cleanupEp;
            if (cleanupTookOver) {
                if (prev) {
                    cloud.writeConfig({ enabled: false, choice: 'off' });
                }
            } else if (prev) {
                // 登录失败 / 首轮同步被跳过（非清理原因）/ 其他取消：按 prev 精确回滚（含原空 token、游标与 lastSync）
                cloud.writeConfig({
                    enabled: prev.choice === 'on',
                    choice: prev.choice,
                    cursor: prev.cursor || 0,
                    cursorId: prev.cursorId || '',
                    seqCursor: prev.seqCursor || 0,
                    seqCursorId: prev.seqCursorId || '',
                    token: prev.token || '',
                    lastSync: prev.lastSync || 0,
                });
            }
        } catch (e2) { /* ignore */ }
        throw err;
    });
}

function disable() {
    cloud.writeConfig({ enabled: false, choice: 'off' });
    return Promise.resolve({ ok: true });
}

module.exports = {
    LOCAL_CLEARED_KEY: LOCAL_CLEARED_KEY,
    CLEAR_PENDING_KEY: CLEAR_PENDING_KEY,
    invalidate: invalidate,
    isLocalCleared: isLocalCleared,
    markLocalCleared: markLocalCleared,
    onSyncDone: onSyncDone,
    enable: enable,
    disable: disable,
    unmarkDeleted: unmarkDeleted,
    syncNow: syncNow,
    syncAfterWrite: syncAfterWrite,
    pushAll: pushAll,
    pullAll: pullAll,
    mergeRemote: mergeRemote,
    markDeleted: markDeleted,
    readRecords: readRecords,
};
