// PK 签（个人签文）本地缓存 + 云端同步。
//
// 数据：laleme_pk_sign = { content, updatedAt, dirty, syncedAt }
//   - content：最多 40 字，换行/连续空白归一为单个空格；
//   - updatedAt：本地编辑时的逻辑版本（毫秒，单调递增）；
//   - dirty：本地有尚未被服务端确认的编辑（离线/弱网时保留，联网后重试）；
//   - syncedAt：最近一次与服务端对齐的时间（仅展示/调试用）。
//
// 同步规则（LWW：updatedAt 大者胜）：
//   1) 先 GET 服务端状态，与本机比对；
//   2) 本机 updatedAt 更大 → PUT 推送本机内容（服务端仅接受严格更新的版本）；
//   3) 服务端 updatedAt 更大或相同 → 采用服务端内容（相同时间内容不同时服务端优先），清除 dirty；
//   4) PUT 返回 conflict（推送期间另一设备写了更新版本）→ 采用服务端返回的版本；
//   5) 任何一步网络/服务失败都不覆盖本机 dirty 内容，留给下次同步重试。
// 退出 PK、关闭云同步都不清本机缓存与服务端记录；只有「删除云端数据/注销」由清理流程调用 clearLocal。
const STORAGE_KEY = 'laleme_pk_sign';
const MAX_LEN = 40;

function cloudMod() {
    return require('./cloud.js');
}

function normalizeContent(raw) {
    if (typeof raw !== 'string') {
        return '';
    }
    return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
}

function read() {
    try {
        const raw = wx.getStorageSync(STORAGE_KEY);
        if (raw && typeof raw === 'object') {
            const updatedAt = Number(raw.updatedAt);
            return {
                content: normalizeContent(raw.content),
                updatedAt: Number.isSafeInteger(updatedAt) && updatedAt > 0 ? updatedAt : 0,
                dirty: !!raw.dirty,
                syncedAt: Number(raw.syncedAt) || 0,
            };
        }
    } catch (e) {
        // 忽略
    }
    return { content: '', updatedAt: 0, dirty: false, syncedAt: 0 };
}

function write(rec) {
    try {
        wx.setStorageSync(STORAGE_KEY, {
            content: rec.content,
            updatedAt: rec.updatedAt,
            dirty: !!rec.dirty,
            syncedAt: Number(rec.syncedAt) || 0,
        });
    } catch (e) {
        // 存储异常时保留内存态由调用方处理
    }
}

// 本地保存（立即生效，先落本机再等同步）：内容有变化才推进版本；内容相同不制造新版本
function saveLocal(raw) {
    const content = normalizeContent(raw);
    const cur = read();
    if (content === cur.content) {
        return cur;
    }
    const next = {
        content: content,
        // 单调递增：同一毫秒内连改两次或系统时钟回拨也不会出现旧版本覆盖新版本
        updatedAt: Math.max(Date.now(), (cur.updatedAt || 0) + 1),
        dirty: true,
        syncedAt: cur.syncedAt || 0,
    };
    write(next);
    return next;
}

function clearLocal() {
    try {
        wx.removeStorageSync(STORAGE_KEY);
    } catch (e) {
        // 忽略
    }
}

function toSign(raw) {
    if (!raw || typeof raw !== 'object') {
        return { content: '', updatedAt: 0 };
    }
    const updatedAt = Number(raw.updatedAt);
    return {
        content: normalizeContent(typeof raw.content === 'string' ? raw.content : ''),
        updatedAt: Number.isSafeInteger(updatedAt) && updatedAt > 0 ? updatedAt : 0,
    };
}

function syncOnce() {
    const cloud = cloudMod();
    return cloud.call('/api/pk/sign', 'GET').then(function (res) {
        const remote = toSign(res && res.sign);
        const local = read();
        if (local.updatedAt > remote.updatedAt) {
            // 本机版本更新（离线编辑 / 云端丢失）：推送到服务端
            return cloud.call('/api/pk/sign', 'PUT', {
                content: local.content,
                updatedAt: local.updatedAt,
            }).then(function (putRes) {
                const server = toSign(putRes && putRes.sign);
                const cur = read();
                // 推送在途期间本机又有新编辑：保留新编辑，等下一次同步继续推
                if (cur.updatedAt > server.updatedAt) {
                    return { sign: cur, dirty: !!cur.dirty, conflict: false, pending: true };
                }
                const next = {
                    content: server.content,
                    updatedAt: server.updatedAt,
                    dirty: false,
                    syncedAt: Date.now(),
                };
                write(next);
                return {
                    sign: next,
                    dirty: false,
                    conflict: !!(putRes && putRes.conflict),
                    pending: false,
                };
            });
        }
        // 服务端版本更新或相同：采用服务端为准（相同时间不同内容时冲突收敛到服务端版本）
        const cur = read();
        if (cur.updatedAt > remote.updatedAt) {
            // GET 在途期间本机产生了更新的编辑：保留并等待下次推送
            return { sign: cur, dirty: !!cur.dirty, conflict: false, pending: true };
        }
        const conflict = !!(cur.dirty && (cur.content !== remote.content || cur.updatedAt !== remote.updatedAt));
        const next = {
            content: remote.content,
            updatedAt: remote.updatedAt,
            dirty: false,
            syncedAt: Date.now(),
        };
        write(next);
        return { sign: next, dirty: false, conflict: conflict, pending: false };
    });
}

let inflight = null;

// 同步一次（并发调用共用同一轮请求，避免重复 GET/PUT）
function sync() {
    if (inflight) {
        return inflight;
    }
    inflight = syncOnce().then(function (res) {
        inflight = null;
        return res;
    }, function (err) {
        inflight = null;
        throw err;
    });
    return inflight;
}

module.exports = {
    STORAGE_KEY: STORAGE_KEY,
    MAX_LEN: MAX_LEN,
    normalizeContent: normalizeContent,
    read: read,
    saveLocal: saveLocal,
    clearLocal: clearLocal,
    sync: sync,
};
