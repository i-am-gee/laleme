// Codex 审查整改（R01–R13）纯逻辑验收：运行 node tests/audit-fixes.test.js
// 覆盖：云备份默认开启/已参与 PK 默认启用/状态机、sync 资格与清空作废在途、段位只读快照、CSV 严格解析与全签名去重、
// 自然日范围、record-store 批量合并、分享缓存键与通用图回退、隐私授权调度。
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', 'laleme-miniprogram');

// ---------------- wx 模拟 ----------------
const store = {};
let requests = [];
let loginCalls = 0;
let mode = { loginFail: false, requestFns: [] };

global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? JSON.parse(JSON.stringify(store[k])) : ''; },
    setStorageSync(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync(k) { delete store[k]; },
    getStorageInfoSync() { return { keys: Object.keys(store) }; },
    clearStorageSync() { Object.keys(store).forEach((k) => delete store[k]); },
    login(opt) {
        loginCalls += 1;
        if (mode.loginFail) {
            opt.fail && opt.fail({ errMsg: 'login:fail' });
        } else {
            opt.success && opt.success({ code: 'mock-code' });
        }
    },
    request(opt) {
        const entry = { url: opt.url, method: opt.method, data: opt.data };
        requests.push(entry);
        const fn = mode.requestFns.length ? mode.requestFns.shift() : null;
        if (fn) {
            fn(opt, entry);
            return;
        }
        if (opt.url.indexOf('/api/login') !== -1) {
            opt.success({ statusCode: 200, data: { token: 'tok-1', profile: {}, recordCount: 0 } });
            return;
        }
        if (opt.url.indexOf('/api/sync/push') !== -1) {
            const recs = (opt.data && opt.data.records) || [];
            opt.success({ statusCode: 200, data: { accepted: recs.map((r) => r.clientId) } });
            return;
        }
        if (opt.url.indexOf('/api/sync/pull') !== -1) {
            opt.success({ statusCode: 200, data: { seqCursor: 0, seqCursorId: '', records: [], hasMore: false } });
            return;
        }
        opt.success({ statusCode: 200, data: {} });
    },
    vibrateShort() {},
    vibrateLong() {},
    showToast() {},
    showLoading() {},
    hideLoading() {},
    showModal() {},
};

const cloud = require(path.join(ROOT, 'utils', 'cloud.js'));
const sync = require(path.join(ROOT, 'utils', 'sync.js'));
const rank = require(path.join(ROOT, 'utils', 'rank.js'));
const csv = require(path.join(ROOT, 'utils', 'csv.js'));
const dateRange = require(path.join(ROOT, 'utils', 'date-range.js'));
const { createRecordStore, normalizeImportRow, recordSignature } = require(path.join(ROOT, 'utils', 'record-store.js'));
const share = require(path.join(ROOT, 'utils', 'share.js'));
const privacyAuth = require(path.join(ROOT, 'utils', 'privacy-auth.js'));
const privacyPopup = require(path.join(ROOT, 'utils', 'privacy-popup.js'));

let passed = 0;
function check(name, fn) {
    try {
        fn();
        passed += 1;
        console.log('  ✓ ' + name);
    } catch (err) {
        console.error('  ✗ ' + name + ': ' + err.message);
        process.exitCode = 1;
    }
}
async function checkAsync(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log('  ✓ ' + name);
    } catch (err) {
        console.error('  ✗ ' + name + ': ' + err.message);
        process.exitCode = 1;
    }
}
function resetStore(obj) {
    Object.keys(store).forEach((k) => delete store[k]);
    Object.keys(obj || {}).forEach((k) => { store[k] = JSON.parse(JSON.stringify(obj[k])); });
    requests = [];
    loginCalls = 0;
    mode = { loginFail: false, requestFns: [] };
}

const local = (y, m, d, hh = 0, mm = 0, ss = 0, ms = 0) => new Date(y, m - 1, d, hh, mm, ss, ms).getTime();

async function main() {
    console.log('== R01 云备份默认开启 / 已参与 PK 默认启用 & 状态 ==');
    check('normalizeChoice：新库 / 旧默认 / 旧同步历史 / 未选择 → 默认开启 on；旧版明确关闭 → off；choice 优先', () => {
        assert.strictEqual(cloud.normalizeChoice(undefined), 'on');
        assert.strictEqual(cloud.normalizeChoice({}), 'on');
        assert.strictEqual(cloud.normalizeChoice({ enabled: true }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ choice: '' }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ choice: '', enabled: true }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ enabled: true, token: 't' }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ enabled: true, lastSync: 123 }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ enabled: false }), 'off');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'on', enabled: false }), 'on');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'off', enabled: true }), 'off');
    });
    check('normalizeChoice：已参与过 PK 默认启用（缺配置/待确认/旧同步历史），但明确关闭仍尊重', () => {
        assert.strictEqual(cloud.normalizeChoice(undefined, true), 'on');
        assert.strictEqual(cloud.normalizeChoice({}, true), 'on');
        assert.strictEqual(cloud.normalizeChoice({ enabled: true, token: 't' }, true), 'on');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'suspended' }, true), 'on');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'enabling', token: 't' }, true), 'on');
        // 明确关闭（用户关闭云同步 / 本机清空写入 choice:off）不被旧 PK 标记拉回开启
        assert.strictEqual(cloud.normalizeChoice({ choice: 'off', enabled: false }, true), 'off');
        assert.strictEqual(cloud.normalizeChoice({ enabled: false }, true), 'off');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'off' }, 0), 'off');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'suspended' }, 0), 'suspended');
    });
    check('normalizeChoice：开启中断的 enabling 有历史 → suspended；无历史 → off（不自动开启）', () => {
        assert.strictEqual(cloud.normalizeChoice({ choice: 'enabling', enabled: false, token: 't' }), 'suspended');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'enabling', enabled: false, lastSync: 1 }), 'suspended');
        assert.strictEqual(cloud.normalizeChoice({ choice: 'enabling', enabled: false }), 'off');
        resetStore({ laleme_cloud: { choice: 'enabling', enabled: false } });
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.enabled, false);
        assert.strictEqual(cloud.syncState().state, 'off');
    });
    check('readConfig：空库默认开启并同步；旧默认 enabled:true 视为开启；旧版关闭保持关闭；已参与 PK 默认启用', () => {
        resetStore({});
        let cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'on');
        assert.strictEqual(cfg.enabled, true);
        assert.strictEqual(cloud.isSyncOn(cfg), true);
        resetStore({ laleme_cloud: { enabled: true, mode: 'http' } });
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.enabled, true);
        assert.strictEqual(cfg.choice, 'on');
        resetStore({ laleme_cloud: { enabled: true, mode: 'http', token: 't', lastSync: 5 } });
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'on');
        assert.strictEqual(cfg.enabled, true);
        resetStore({ laleme_cloud: { enabled: false, mode: 'http' } });
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.enabled, false);
        assert.strictEqual(cfg.choice, 'off');
        resetStore({ laleme_pk_joined: 1 });
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'on');
        assert.strictEqual(cloud.isSyncOn(cfg), true);
        resetStore({ laleme_pk_joined: 1, laleme_cloud: { choice: 'off', enabled: false } });
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cloud.isSyncOn(cfg), false);
    });
    check('syncState：on（默认）/ off / closing / suspended / enabling / 退榜 pending 仍为 on', () => {
        resetStore({});
        assert.strictEqual(cloud.syncState().state, 'on');
        assert.strictEqual(cloud.syncState().enabled, true);
        resetStore({ laleme_cloud: { choice: 'on', token: 't' } });
        assert.strictEqual(cloud.syncState().state, 'on');
        resetStore({ laleme_cloud: { choice: 'off' } });
        assert.strictEqual(cloud.syncState().state, 'off');
        resetStore({ laleme_cloud: { choice: 'off' }, laleme_squat_pending_task: { id: 'a', kind: 'cloud_off', stage: 'server' } });
        assert.strictEqual(cloud.syncState().state, 'closing');
        assert.strictEqual(cloud.syncState().pendingCleanup, true);
        resetStore({ laleme_cloud: { choice: 'on', token: 't' }, laleme_squat_pending_task: { id: 'a', kind: 'cloud_off', stage: 'server' } });
        assert.strictEqual(cloud.syncState().state, 'closing');
        resetStore({ laleme_cloud: { choice: 'on', token: 't' }, laleme_squat_pending_task: { id: 'a', kind: 'leave', stage: 'server' } });
        assert.strictEqual(cloud.syncState().state, 'on');
        resetStore({ laleme_cloud: { choice: 'suspended', enabled: false } });
        assert.strictEqual(cloud.syncState().state, 'suspended');
        resetStore({});
        cloud.setEnabling(true);
        const en = cloud.syncState();
        assert.strictEqual(en.state, 'enabling');
        assert.strictEqual(en.enabled, false);
        cloud.setEnabling(false);
        assert.strictEqual(cloud.syncState().state, 'on');
    });

    console.log('== R01/R03 sync 资格与清空一致性 ==');
    await checkAsync('syncNow：默认开启但无令牌时不登录不发请求；明确关闭后 not_enabled', async () => {
        resetStore({ laleme_records: [{ id: 'r1', timestamp: 1, durationMin: 5 }] });
        const r1 = await sync.syncNow();
        assert.strictEqual(r1.skipped, true);
        assert.strictEqual(r1.reason, 'not_logged_in');
        resetStore({ laleme_cloud: { enabled: true, mode: 'http' }, laleme_records: [{ id: 'r1', timestamp: 1, durationMin: 5 }] });
        const r2 = await sync.syncNow();
        assert.strictEqual(r2.reason, 'not_logged_in');
        resetStore({ laleme_cloud: { choice: 'off', enabled: false, mode: 'http' }, laleme_records: [{ id: 'r1', timestamp: 1, durationMin: 5 }] });
        const r3 = await sync.syncNow();
        assert.strictEqual(r3.skipped, true);
        assert.strictEqual(r3.reason, 'not_enabled');
        assert.strictEqual(loginCalls, 0);
        assert.strictEqual(requests.length, 0);
    });
    await checkAsync('syncNow：明确开启且登录后按一轮推送+拉取，只调用一次登录', async () => {
        resetStore({ laleme_cloud: { choice: 'on', enabled: true, token: 't', mode: 'http' }, laleme_records: [{ id: 'r1', timestamp: 1, durationMin: 5 }] });
        const st = await sync.syncNow();
        assert.ok(st && st.pulled !== undefined, '应完成一轮同步');
        assert.strictEqual(requests.filter((r) => r.url.indexOf('/api/sync/push') !== -1).length, 1);
        assert.strictEqual(requests.filter((r) => r.url.indexOf('/api/sync/pull') !== -1).length, 1);
        assert.strictEqual(loginCalls, 0);
    });
    await checkAsync('syncNow：本机清空后跳过自动同步且不发请求；再次明确开启后解除封锁', async () => {
        resetStore({ laleme_cloud: { choice: 'on', enabled: true, token: 't', mode: 'http' }, laleme_records: [{ id: 'r1', timestamp: 1, durationMin: 5 }] });
        sync.markLocalCleared();
        assert.strictEqual(sync.isLocalCleared(), true);
        const r = await sync.syncNow();
        assert.strictEqual(r.reason, 'local_cleared');
        assert.strictEqual(requests.length, 0);
        const res = await sync.enable({});
        assert.ok(res && res.stat);
        assert.strictEqual(sync.isLocalCleared(), false);
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'on');
        assert.strictEqual(cfg.enabled, true);
        assert.ok(requests.some((r) => r.url.indexOf('/api/login') !== -1));
        assert.strictEqual(loginCalls, 1);
    });
    await checkAsync('enable：登录失败回滚到原状态并恢复清空封锁，不残留 enabling/on', async () => {
        resetStore({});
        wx.setStorageSync('laleme_local_cleared', 123);
        mode.requestFns = [function (opt) { opt.fail({ errMsg: 'request:fail mock offline' }); }];
        let failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed, '应抛出开启失败');
        assert.strictEqual(cloud.isEnabling(), false);
        const cfg = cloud.readConfig();
        // 默认开启：开启前原状态为 on（无令牌），失败后按原状态回滚，不残留 enabling 也不误写成 off
        assert.strictEqual(cfg.choice, 'on');
        assert.strictEqual(cfg.enabled, true);
        assert.strictEqual(cfg.token, '');
        assert.strictEqual(cloud.syncState().state, 'on');
        assert.strictEqual(sync.isLocalCleared(), true, '开启失败应恢复清空封锁');
    });
    await checkAsync('enable：先检查挂起清理任务与未完成清空，直接拒绝且不改任何配置', async () => {
        resetStore({ laleme_cloud: { choice: 'off', token: 'oldtok', cursor: 5, lastSync: 111 }, laleme_squat_pending_task: { id: 'tk', kind: 'cloud_off', stage: 'server' } });
        let failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed && failed.code === 'cleanup_pending', '清理挂起时应在登录前拒绝');
        assert.strictEqual(loginCalls, 0);
        assert.strictEqual(requests.length, 0);
        let cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.token, 'oldtok');
        assert.strictEqual(cfg.cursor, 5);
        assert.strictEqual(cloud.isEnabling(), false);
        // 未完成清空：同样拒绝且保留 clear_pending，由页面引导先去完成清空
        resetStore({ laleme_cloud: { choice: 'off', token: 'oldtok', cursor: 5 }, laleme_clear_pending: 12345 });
        failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed && failed.code === 'clear_pending');
        cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.token, 'oldtok');
        assert.strictEqual(cfg.cursor, 5);
        assert.strictEqual(store.laleme_clear_pending, 12345, '开启不得清除未完成的清空标记');
        assert.strictEqual(loginCalls, 0);
    });
    await checkAsync('enable：登录回包前清理任务已完成（清理代次变化）→ 旧回包不写令牌、不重新开启', async () => {
        resetStore({ laleme_cloud: { choice: 'off', mode: 'http', token: 'oldtok', cursor: 5, seqCursor: 7, seqCursorId: 'x', lastSync: 111 } });
        const squat = require(path.join(ROOT, 'utils', 'squat.js'));
        mode.requestFns = [
            function (opt) {
                // 模拟登录请求在途时，用户完成了一次退榜清理：清理代次递增且任务收尾移除
                squat.leavePk().then(function () {
                    opt.success({ statusCode: 200, data: { token: 'new-tok-from-race' } });
                }, function () {
                    opt.fail && opt.fail({ errMsg: 'leave failed' });
                });
            },
            function (opt) { opt.success({ statusCode: 200, data: { ok: true } }); }, // /api/pk/leave
        ];
        let failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed, '清理代次变化后开启应中止');
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.enabled, false);
        assert.strictEqual(cfg.token, 'oldtok', '不得写入竞态回包的令牌');
        assert.strictEqual(cfg.cursor, 5, '原游标保留');
        assert.strictEqual(cfg.seqCursor, 7);
        assert.strictEqual(squat.hasPendingCleanup(), false, '清理任务应已完成');
        assert.strictEqual(cloud.isEnabling(), false);
        assert.strictEqual(requests.filter(function (r) { return r.url.indexOf('/api/login') !== -1; }).length, 1);
    });
    await checkAsync('enable：首轮同步拉取在途时删云完成 → 旧 skipped 不写回旧凭据/游标，保持删云后的清空配置', async () => {
        resetStore({
            laleme_cloud: { choice: 'off', mode: 'http', token: 'oldtok', cursor: 5, seqCursor: 7, seqCursorId: 'x', lastSync: 111 },
            laleme_records: [{ id: 'r1', timestamp: 100, durationMin: 5 }],
        });
        const squat = require(path.join(ROOT, 'utils', 'squat.js'));
        let purgeDone = false;
        mode.requestFns = [
            function (opt) { opt.success({ statusCode: 200, data: { token: 'newtok' } }); }, // /api/login
            function (opt) {
                const recs = (opt.data && opt.data.records) || [];
                opt.success({ statusCode: 200, data: { accepted: recs.map(function (r) { return r.clientId; }) } });
            }, // push
            function (opt) {
                // 首轮拉取在途：删云清理跑完（服务端 DELETE → 本机清凭据/游标 → 写 off → 移除任务），再回拉取
                mode.requestFns.push(function (o2) { o2.success({ statusCode: 200, data: { ok: true } }); });
                squat.purgeAccount().then(function () {
                    purgeDone = true;
                    opt.success({ statusCode: 200, data: { seqCursor: 9, seqCursorId: 's', hasMore: false, records: [] } });
                });
            },
        ];
        let failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed, '清理接管后 enable 应失败且不报已开启');
        assert.strictEqual(purgeDone, true);
        assert.strictEqual(squat.hasPendingCleanup(), false);
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.enabled, false);
        assert.strictEqual(cfg.token, '', '删云后的空凭据不得被旧值写回');
        assert.strictEqual(cfg.cursor, 0);
        assert.strictEqual(cfg.seqCursor, 0);
        assert.strictEqual(cfg.lastSync, 0);
        assert.strictEqual(cloud.isEnabling(), false);
        assert.strictEqual(cloud.syncState().state, 'off');
    });
    await checkAsync('enable：普通失败按 prev 精确回滚，原空凭据不被本轮新令牌填回', async () => {
        resetStore({
            laleme_cloud: { choice: 'off', mode: 'http', token: '', cursor: 5, seqCursor: 7, seqCursorId: 'x', lastSync: 111 },
            laleme_records: [{ id: 'r1', timestamp: 100, durationMin: 5 }],
        });
        mode.requestFns = [
            function (opt) { opt.success({ statusCode: 200, data: { token: 'newtok' } }); }, // login 成功
            function (opt) { opt.fail({ errMsg: 'request:fail mock push' }); }, // push 失败
        ];
        let failed = null;
        try {
            await sync.enable({});
        } catch (e) {
            failed = e;
        }
        assert.ok(failed);
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.choice, 'off');
        assert.strictEqual(cfg.enabled, false);
        assert.strictEqual(cfg.token, '', '原凭据为空时不得保留本轮新令牌');
        assert.strictEqual(cfg.cursor, 5);
        assert.strictEqual(cfg.seqCursor, 7);
        assert.strictEqual(cfg.seqCursorId, 'x');
        assert.strictEqual(cfg.lastSync, 111);
    });
    await checkAsync('在途拉取迟到 + 本机清空：旧回包不写回记录、不落游标', async () => {
        resetStore({ laleme_cloud: { choice: 'on', enabled: true, token: 't', mode: 'http' }, laleme_records: [{ id: 'r1', timestamp: local(2026, 6, 1, 10), durationMin: 5 }] });
        let releasePull = null;
        mode.requestFns = [
            // push 正常
            null,
            // pull 延迟到清空后再回包
            (opt) => { releasePull = () => opt.success({ statusCode: 200, data: { seqCursor: 9, seqCursorId: 'x', records: [{ clientId: 'remote-1', ts: local(2026, 6, 2, 10), durationMin: 6, updatedAt: Date.now() }], hasMore: false } }); },
        ];
        // 第一项为 null 时 request 会走默认分支：要保证 push 正常、pull 被拦截
        mode.requestFns = [
            (opt) => {
                const recs = (opt.data && opt.data.records) || [];
                opt.success({ statusCode: 200, data: { accepted: recs.map((r) => r.clientId) } });
            },
            (opt) => { releasePull = () => opt.success({ statusCode: 200, data: { seqCursor: 9, seqCursorId: 'x', records: [{ clientId: 'remote-1', ts: local(2026, 6, 2, 10), durationMin: 6, updatedAt: Date.now() }], hasMore: false } }); },
        ];
        const p = sync.syncNow();
        // 等 push 完成、pull 已发出处于在途
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(releasePull, '应已发出拉取请求');
        // 模拟用户清空本机：作废在途 + 持久化清空 + 清记录与配置
        sync.markLocalCleared();
        store.laleme_records = [];
        cloud.writeConfig({ enabled: false, choice: 'off' });
        releasePull();
        const stat = await p;
        assert.strictEqual(stat.skipped, true);
        assert.deepStrictEqual(store.laleme_records, []);
        const cfg = cloud.readConfig();
        assert.strictEqual(cfg.seqCursor, 0);
        assert.strictEqual(cfg.lastSync, 0);
    });

    console.log('== R04 段位只读快照 ==');
    check('settledTier：无存档为未定级；有存档直接取 level，不重放记录、不写 storage', () => {
        resetStore({});
        assert.deepStrictEqual(rank.settledTier(), { level: -1, key: 'none', name: '未定级' });
        resetStore({ laleme_rank: { level: 3, peak: 4 }, laleme_records: [] });
        const before = JSON.stringify(store);
        const t = rank.settledTier();
        assert.strictEqual(t.key, 'platinum');
        assert.strictEqual(t.name, '尊贵铂金大屎');
        assert.strictEqual(t.level, 3);
        assert.strictEqual(JSON.stringify(store), before);
        resetStore({ laleme_rank: { level: 99 } });
        assert.strictEqual(rank.settledTier().key, 'king');
        resetStore({ laleme_rank: { level: -5 } });
        assert.strictEqual(rank.settledTier().key, 'none');
    });

    console.log('== R05 CSV 严格解析与合并 ==');
    check('同一分钟同样时长、不同性状的两条都保留，重导不新增', () => {
        const t = local(2026, 6, 1, 8, 30);
        const iso = new Date(t).toISOString();
        const text = '"时间","时长(分钟)","布里斯托类型","感觉","颜色","量","气味","辅助工具"\n'
            + '"' + iso + '","5","4 型","良好","未记","未记","未记","未记"\n'
            + '"' + iso + '","5","3 型","良好","未记","未记","未记","未记"\n';
        const p = csv.parseCsv(text);
        assert.strictEqual(p.rows.length, 2);
        assert.strictEqual(p.invalidCount, 0);
        const sigs = new Set(p.rows.map((r) => [r.timestamp, r.durationMin, r.bristol, r.mood, r.color, r.amount, r.smell, r.aux].join('|')));
        assert.strictEqual(sigs.size, 2);
        // 导出再导入一致
        const rebuilt = csv.parseCsv(csv.buildCsv(p.rows, { shareCount: 2, shareBadge: false }));
        assert.strictEqual(rebuilt.rows.length, 2);
        assert.strictEqual(rebuilt.rows[0].bristol, 4);
        assert.strictEqual(rebuilt.rows[1].bristol, 3);
        assert.strictEqual(rebuilt.meta.shareCount, 2);
        assert.ok(t === rebuilt.rows[0].timestamp);
    });
    check('不存在的日期与带尾缀时长计入 invalidCount', () => {
        const p = csv.parseCsv('时间,时长(分钟),布里斯托类型,感觉\n2026-02-30T10:00:00Z,5,4 型,良好\n2026-06-01T10:00:00Z,5abc,4 型,良好\n2026-06-01 10:00,7,3 型,一般\n');
        assert.strictEqual(p.rows.length, 1);
        assert.strictEqual(p.invalidCount, 2);
        assert.strictEqual(p.rows[0].durationMin, 7);
    });
    check('无时区时间统一做分量回读：夏令时跳过的本地时刻在纽约时区判为无效', () => {
        const gap = new Date(2026, 2, 8, 2, 30).getHours() !== 2; // America/New_York 2026-03-08 02:30 不存在
        const p = csv.parseCsv('时间,时长(分钟),布里斯托类型,感觉\n'
            + '2026-03-08T02:30:00,5,4 型,良好\n'
            + '2026-03-08 02:30,5,4 型,良好\n'
            + '2026-03-08T02:30:00Z,5,4 型,良好\n');
        if (gap) {
            assert.strictEqual(p.rows.length, 1);
            assert.strictEqual(p.invalidCount, 2);
            assert.strictEqual(p.rows[0].timestamp, Date.UTC(2026, 2, 8, 2, 30));
        } else {
            assert.strictEqual(p.rows.length, 3);
            assert.strictEqual(p.invalidCount, 0);
        }
    });
    check('ISO 时区偏移、本地格式、旧四列、BOM 与附属行兼容', () => {
        const text = '\uFEFF时间,时长(分钟),布里斯托类型,感觉\n2026-01-01T08:00:00+08:00,5,4 型,良好\n2026/11/13 20:00,6,3 型,一般\n# 分享次数,4\n# 大屎官,1';
        const p = csv.parseCsv(text);
        assert.strictEqual(p.rows.length, 2);
        assert.strictEqual(p.rows[0].timestamp, Date.UTC(2026, 0, 1, 0, 0, 0));
        assert.strictEqual(p.rows[1].timestamp, local(2026, 11, 13, 20, 0));
        assert.strictEqual(p.rows[0].color, null);
        assert.strictEqual(p.rows[0].amount, null);
        assert.strictEqual(p.rows[0].aux, null);
        assert.strictEqual(p.meta.shareCount, 4);
        assert.strictEqual(p.meta.shareBadge, true);
        assert.strictEqual(csv.parseCsv('时间,时长(分钟)\n2026-13-01 10:00,5\n2026-01-01 24:00,5\n2026-01-01 10:00,0\n').invalidCount, 3);
    });
    await checkAsync('record-store.mergeMany：写入时按最新库全字段多重集判重，失败不部分成功并返回 error', async () => {
        resetStore({});
        const s = createRecordStore();
        const rowA = { timestamp: local(2026, 6, 1, 9), durationMin: 5, bristol: 4, mood: 'good' };
        const rowB = { timestamp: local(2026, 6, 1, 9), durationMin: 5, bristol: 3, mood: 'good' };
        const r1 = await s.mergeMany([rowA, rowB]);
        assert.deepStrictEqual(r1.data, { added: 2, skipped: 0, failed: 0 });
        assert.strictEqual(store.laleme_records.length, 2);
        assert.notStrictEqual(store.laleme_records[0].id, store.laleme_records[1].id);
        // 同一份备份里两条完全相同的行：库里已有 1 条 → 抵 1 条再新增 1 条（多重集语义）
        const rowC = { timestamp: local(2026, 6, 2, 9), durationMin: 6, bristol: 5, mood: 'normal' };
        const r1b = await s.mergeMany([rowC, JSON.parse(JSON.stringify(rowC))]);
        assert.deepStrictEqual(r1b.data, { added: 2, skipped: 0, failed: 0 });
        // 确认框期间同步已合入同一条：写入时对最新库重算 → 不再重复
        const r1c = await s.mergeMany([rowC, rowB, { timestamp: local(2026, 6, 3, 9), durationMin: 7 }]);
        assert.deepStrictEqual(r1c.data, { added: 1, skipped: 2, failed: 0 });
        assert.strictEqual(store.laleme_records.length, 5);
        const r2 = await s.mergeMany([{ durationMin: 5 }]);
        assert.deepStrictEqual(r2.data, { added: 0, skipped: 0, failed: 1 });
        assert.strictEqual(store.laleme_records.length, 5);
        const orig = global.wx.setStorageSync;
        global.wx.setStorageSync = () => { throw new Error('quota'); };
        const r3 = await s.mergeMany([{ timestamp: local(2026, 6, 2, 9), durationMin: 5 }]);
        global.wx.setStorageSync = orig;
        assert.ok(r3.error && r3.error.code === 'CLIENT_EXCEPTION');
    });

    await checkAsync('导入归一化与落库共用规则：时间戳 0 / 时区偏移早于纪元的行在预览即判无效，有效行签名一致不反复 stale', async () => {
        const p = csv.parseCsv('时间,时长(分钟),布里斯托类型,感觉\n'
            + '1970-01-01T00:00:00Z,5,4 型,良好\n'
            + '1970-01-01T00:30:00+01:00,5,4 型,良好\n'
            + '2026-12-11 10:00,6,4 型,良好\n');
        assert.strictEqual(p.rows.length, 3);
        assert.strictEqual(p.invalidCount, 0);
        const norm = p.rows.map(normalizeImportRow);
        assert.strictEqual(norm[0], null, 'timestamp 0 在落库规则下非法，预览应同样判无效');
        assert.strictEqual(norm[1], null, '偏移后为负时间戳同样非法');
        assert.ok(norm[2] && norm[2].timestamp > 0);
        // 预览签名与落库签名同源
        assert.strictEqual(recordSignature(norm[2]), [norm[2].timestamp, 6, 4, '', '', '', '', ''].join('|'));
        // 有效行进入 mergeMany 时新增集合与预览一致（不会 stale）
        const sig = recordSignature(norm[2]);
        resetStore({});
        const r = await createRecordStore().mergeMany([norm[2]], { addedSigs: [sig] });
        assert.deepStrictEqual(r.data, { added: 1, skipped: 0, failed: 0 });
    });
    await checkAsync('CSV 混合备份（2 行归一化无效 + 1 行有效）：解析的无效/归一化丢弃分别计数可合并且落库一致', async () => {
        resetStore({});
        const parsed = csv.parseCsv('时间,时长(分钟),布里斯托类型,感觉\n1970-01-01T00:00:00Z,5,4 型,良好\n2026-12-11 10:00,6,4 型,良好\n');
        const rows = [];
        let dropped = 0;
        parsed.rows.forEach(function (r) { const n = normalizeImportRow(r); if (n) rows.push(n); else dropped += 1; });
        assert.strictEqual(dropped, 1);
        assert.strictEqual(rows.length, 1);
        const s = createRecordStore();
        const expected = rows.map(recordSignature);
        const r1 = await s.mergeMany(rows, { addedSigs: expected });
        assert.deepStrictEqual(r1.data, { added: 1, skipped: 0, failed: 0 });
        const r2 = await s.mergeMany(rows, { addedSigs: [] });
        assert.deepStrictEqual(r2.data, { added: 0, skipped: 1, failed: 0 });
    });
    await checkAsync('record-store.mergeMany：确认后实际新增集合/资格变化 → 返回 stale 且不写入，重新确认后可写入', async () => {
        resetStore({});
        const s = createRecordStore();
        const row = { timestamp: local(2026, 6, 4, 9), durationMin: 6, bristol: 4, mood: 'good' };
        const sig = [row.timestamp, row.durationMin, row.bristol, row.mood, '', '', '', ''].join('|');
        // 确认时以为没有新增（空数组），但写入时发现该行将成为新增（如确认期远端删掉了本机相同行）→ stale 不写入
        let r = await s.mergeMany([row], { addedSigs: [] });
        assert.strictEqual(r.data.stale, true);
        assert.strictEqual(store.laleme_records, undefined);
        // 页面侧状态（分享进度/同步资格）在确认后变化 → stale 不写入
        r = await s.mergeMany([row], { addedSigs: [sig], isCurrent: function () { return false; } });
        assert.strictEqual(r.data.stale, true);
        assert.strictEqual(store.laleme_records, undefined);
        // 重新确认后新增集合与当时一致 → 正常写入
        r = await s.mergeMany([row], { addedSigs: [sig], isCurrent: function () { return true; } });
        assert.deepStrictEqual(r.data, { added: 1, skipped: 0, failed: 0 });
        assert.strictEqual(store.laleme_records.length, 1);
        // 再次导入同一行：确认快照为重复（空新增）→ 写入时仍为重复 → 不 stale，skipped=1
        r = await s.mergeMany([row], { addedSigs: [] });
        assert.deepStrictEqual(r.data, { added: 0, skipped: 1, failed: 0 });
    });

    console.log('== R06 自然日范围 ==');
    check('同日为 1 天、反向自动交换、跨月与非法日期', () => {
        const a = dateRange.rangeFromStrings('2026-11-13', '2026-11-13');
        assert.strictEqual(a.days, 1);
        assert.strictEqual(a.start, local(2026, 11, 13));
        assert.strictEqual(a.end, local(2026, 11, 14));
        const b = dateRange.rangeFromStrings('2026-11-15', '2026-11-13');
        assert.strictEqual(b.days, 3);
        assert.strictEqual(b.startStr, '2026-11-13');
        assert.strictEqual(b.endStr, '2026-11-15');
        const c = dateRange.rangeFromStrings('2026-01-30', '2026-02-02');
        assert.strictEqual(c.days, 4);
        assert.strictEqual(c.end, local(2026, 2, 3));
        assert.strictEqual(dateRange.rangeFromStrings('2026-02-30', '2026-03-01'), null);
        assert.strictEqual(dateRange.rangeFromStrings('', '2026-03-01'), null);
    });
    check('近 7 天：午后打开仍只含 7 个自然日，末日最后一毫秒纳入、次日零点排除', () => {
        const now = local(2026, 11, 13, 15, 30);
        const r = dateRange.lastNDays(7, now);
        assert.strictEqual(r.days, 7);
        assert.strictEqual(r.startStr, '2026-11-07');
        assert.strictEqual(r.endStr, '2026-11-13');
        assert.strictEqual(r.start, local(2026, 11, 7));
        assert.strictEqual(r.end, local(2026, 11, 14));
        assert.strictEqual(dateRange.inRange(local(2026, 11, 7), r), true);
        assert.strictEqual(dateRange.inRange(local(2026, 11, 14) - 1, r), true);
        assert.strictEqual(dateRange.inRange(local(2026, 11, 14), r), false);
        assert.strictEqual(dateRange.inRange(local(2026, 11, 6, 23, 59, 59, 999), r), false);
        const m = dateRange.lastNDays(30, now);
        assert.strictEqual(m.days, 30);
        assert.strictEqual(m.startStr, '2026-10-15');
    });
    check('夏令时切换日：自然日数按日序而非 24 小时差计算', () => {
        const r = dateRange.rangeFromStrings('2026-03-07', '2026-03-09');
        assert.strictEqual(r.days, 3);
        assert.strictEqual(r.end, local(2026, 3, 10));
        const r2 = dateRange.rangeFromStrings('2026-10-31', '2026-11-02');
        assert.strictEqual(r2.days, 3);
        const n = dateRange.lastNDays(7, local(2026, 3, 9, 12));
        assert.strictEqual(n.days, 7);
        assert.strictEqual(n.startStr, '2026-03-03');
        assert.strictEqual(n.endStr, '2026-03-09');
    });

    console.log('== R07 分享缓存键与通用图回退 ==');
    check('逐格状态编码与实际绘制一致：1 条 vs 2 条（金点）、空白格/今日格/普通空格键不同', () => {
        const mk = (cells) => ({ streak: 1, monthDays: 1, calendar: { year: 2026, monthIndex: 11, today: 30, cells: cells }, badges: [] });
        const one = mk([{ count: 1 }, { count: 0 }, { count: 0 }]);
        const two = mk([{ count: 2 }, { count: 0 }, { count: 0 }]);
        const today = mk([{ count: 1 }, { count: 0, today: true }, { count: 0 }]);
        const blank = mk([{ count: 1 }, { blank: true }, { count: 0 }]);
        assert.notStrictEqual(share.posterKey(one), share.posterKey(two));
        assert.notStrictEqual(share.posterKey(today), share.posterKey(mk([{ count: 1 }, { count: 0 }, { count: 0 }])));
        assert.notStrictEqual(share.posterKey(today), share.posterKey(blank));
        // 无快照一律回退通用图，不返回全局旧图
        assert.strictEqual(share.getPosterPath(), '');
        assert.strictEqual(share.getPosterPath(undefined), '');
        assert.strictEqual(share.getPosterImage(undefined), share.SHARE_FALLBACK_IMAGE);
        assert.strictEqual(share.makeShareInfo(undefined).imageUrl, share.SHARE_FALLBACK_IMAGE);
    });
    check('总数/连签/徽章相同但打卡格不同 → 键不同；未就绪用固定通用图', () => {
        const base = {
            streak: 3,
            monthDays: 2,
            calendar: { year: 2026, monthIndex: 10, today: 13, cells: [{ count: 1 }, { count: 0 }, { count: 1 }] },
            badges: [{ id: 'a', on: true }, { id: 'b', on: false }],
        };
        const moved = JSON.parse(JSON.stringify(base));
        moved.calendar.cells = [{ count: 0 }, { count: 1 }, { count: 1 }];
        assert.notStrictEqual(share.posterKey(base), share.posterKey(moved));
        assert.strictEqual(share.getPosterPath(base), '');
        assert.strictEqual(share.getPosterImage(base), share.SHARE_FALLBACK_IMAGE);
        const info = share.makeShareInfo(base);
        assert.strictEqual(info.imageUrl, share.SHARE_FALLBACK_IMAGE);
    });

    console.log('== R02 隐私授权调度 ==');
    check('触发页有弹窗：就地弹窗；同意只结算一次；无弹窗页直接 disagree', () => {
        const calls = [];
        let page = { name: 'data', showPrivacyPopup() { calls.push('popup'); } };
        global.getCurrentPages = () => [page];
        let res = [];
        privacyAuth.onNeed((r) => res.push(r));
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(privacyAuth.isBusy(), true);
        assert.strictEqual(privacyAuth.pageHasPending(page), true);
        assert.strictEqual(privacyAuth.agree(page), true);
        assert.strictEqual(privacyAuth.agree(page), false);
        assert.deepStrictEqual(res, [{ event: 'agree', buttonId: 'agree-btn' }]);
        assert.strictEqual(privacyAuth.isBusy(), false);

        const bare = { name: 'stats' };
        global.getCurrentPages = () => [bare];
        res = [];
        privacyAuth.onNeed((r) => res.push(r));
        assert.deepStrictEqual(res, [{ event: 'disagree' }]);
        assert.strictEqual(privacyAuth.isBusy(), false);
    });
    check('数据页弹窗：本地授权标记写入抛错仍只结算一次并恢复页面后续动作；拒绝连点只弹一次', () => {
        let page = { data: { showPrivacy: true }, setData(o) { Object.assign(this.data, o); }, showPrivacyPopup() {} };
        global.getCurrentPages = () => [page];
        const res = [];
        privacyAuth.onNeed((r) => res.push(r));
        let after = 0;
        page.afterPrivacyAgree = function () { after += 1; };
        const origSet = global.wx.setStorageSync;
        global.wx.setStorageSync = function (k, v) {
            if (k === 'laleme_privacy_agreed') { throw new Error('quota exceeded'); }
            return origSet(k, v);
        };
        privacyPopup.methods.onPrivacyAgree.call(page);
        global.wx.setStorageSync = origSet;
        assert.deepStrictEqual(res, [{ event: 'agree', buttonId: 'agree-btn' }]);
        assert.strictEqual(page.data.showPrivacy, false);
        assert.strictEqual(after, 1);
        assert.strictEqual(privacyAuth.isBusy(), false);
        // 拒绝连点：只弹一个确认框；确认后只结算一次；再点无效果
        page = { data: { showPrivacy: true }, setData(o) { Object.assign(this.data, o); }, showPrivacyPopup() {} };
        global.getCurrentPages = () => [page];
        const res2 = [];
        privacyAuth.onNeed((r) => res2.push(r));
        let modalCalls = 0;
        let modalOpt = null;
        const origModal = global.wx.showModal;
        global.wx.showModal = function (opt) { modalCalls += 1; modalOpt = opt; };
        privacyPopup.methods.onPrivacyDecline.call(page);
        privacyPopup.methods.onPrivacyDecline.call(page);
        assert.strictEqual(modalCalls, 1);
        modalOpt.success({ confirm: true });
        assert.deepStrictEqual(res2, [{ event: 'disagree' }]);
        assert.strictEqual(page.data.showPrivacy, false);
        privacyPopup.methods.onPrivacyDecline.call(page);
        assert.strictEqual(modalCalls, 1);
        global.wx.showModal = origModal;
        assert.strictEqual(privacyAuth.isBusy(), false);
    });
    check('新请求顶掉旧请求、dropPage 收尾、跨页 agree 无效', () => {
        const a = { name: 'a', showPrivacyPopup() {} };
        const b = { name: 'b', showPrivacyPopup() {} };
        const resA = [];
        const resB = [];
        global.getCurrentPages = () => [a];
        privacyAuth.onNeed((r) => resA.push(r));
        global.getCurrentPages = () => [b];
        privacyAuth.onNeed((r) => resB.push(r));
        assert.deepStrictEqual(resA, [{ event: 'disagree' }]);
        assert.strictEqual(privacyAuth.agree(a), false);
        assert.strictEqual(privacyAuth.agree(b), true);
        assert.deepStrictEqual(resB, [{ event: 'agree', buttonId: 'agree-btn' }]);

        const c = { name: 'c', showPrivacyPopup() {} };
        const resC = [];
        global.getCurrentPages = () => [c];
        privacyAuth.onNeed((r) => resC.push(r));
        privacyAuth.dropPage(c);
        assert.deepStrictEqual(resC, [{ event: 'disagree' }]);
        assert.strictEqual(privacyAuth.agree(c), false);
        assert.strictEqual(privacyAuth.isBusy(), false);
    });

    console.log('\n结果：' + passed + ' 通过');
    if (process.exitCode) {
        console.error('存在失败用例');
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
