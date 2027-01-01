// PK 签（个人签文）客户端同步测试：运行 node tests/pk-sign.test.js
// 覆盖：内容归一化、本地保存版本单调、换机/重入恢复、离线推送、LWW 冲突、推送期间冲突、
// 并发单飞、GET 在途期间本机再编辑、网络失败保留 dirty、403 保留草稿、清空签文。
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', 'laleme-miniprogram');

const store = {};
let requests = [];
let route = null;
let server = { content: '', updatedAt: 0 };

global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? JSON.parse(JSON.stringify(store[k])) : ''; },
    setStorageSync(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync(k) { delete store[k]; },
    getStorageInfoSync() { return { keys: Object.keys(store) }; },
    clearStorageSync() { Object.keys(store).forEach((k) => delete store[k]); },
    request(opt) {
        const entry = { url: opt.url, method: opt.method, data: opt.data };
        requests.push(entry);
        if (route) {
            route(opt, entry);
            return;
        }
        defaultRoute(opt, entry);
    },
    login(opt) { opt.success && opt.success({ code: 'mock-code' }); },
    showToast() {},
    showLoading() {},
    hideLoading() {},
};

function defaultRoute(opt, entry) {
    if (entry.url.indexOf('/api/pk/sign') === -1) {
        opt.success({ statusCode: 200, data: {} });
        return;
    }
    if (entry.method === 'GET') {
        opt.success({ statusCode: 200, data: { version: 1, serverTime: Date.now(), sign: { content: server.content, updatedAt: server.updatedAt } } });
        return;
    }
    if (entry.method === 'PUT') {
        const incoming = { content: entry.data.content, updatedAt: entry.data.updatedAt };
        let conflict = false;
        if (incoming.updatedAt > server.updatedAt) {
            server = incoming;
        } else {
            conflict = !(incoming.content === server.content && incoming.updatedAt === server.updatedAt);
        }
        opt.success({ statusCode: 200, data: { version: 1, serverTime: Date.now(), sign: { content: server.content, updatedAt: server.updatedAt }, conflict: conflict } });
        return;
    }
    opt.success({ statusCode: 200, data: {} });
}

function reset() {
    Object.keys(store).forEach((k) => delete store[k]);
    store.laleme_cloud = { enabled: true, choice: 'on', token: 'tok-1', baseUrl: 'https://api.example.test' };
    requests = [];
    route = null;
    server = { content: '', updatedAt: 0 };
}

const pkSign = require(path.join(ROOT, 'utils', 'pk-sign.js'));
const cloud = require(path.join(ROOT, 'utils', 'cloud.js'));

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
const signCalls = (method) => requests.filter((r) => r.url.indexOf('/api/pk/sign') !== -1 && (!method || r.method === method));

(async () => {
    console.log('本地内容与版本');

    check('内容归一化：去首尾空白、换行/连续空白合并、最多 40 字、非字符串按空', () => {
        assert.strictEqual(pkSign.normalizeContent('  你好   世界\n第二行 '), '你好 世界 第二行');
        assert.strictEqual(pkSign.normalizeContent('a'.repeat(60)).length, 40);
        assert.strictEqual(pkSign.normalizeContent(null), '');
        assert.strictEqual(pkSign.normalizeContent(123), '');
        assert.strictEqual(pkSign.normalizeContent('   '), '');
    });

    check('saveLocal：内容变化才写 dirty 并单调推进 updatedAt；相同内容不制造新版本', () => {
        reset();
        const a = pkSign.saveLocal('  第一版签文 ');
        assert.strictEqual(a.content, '第一版签文');
        assert.strictEqual(a.dirty, true);
        assert.ok(a.updatedAt > 0);
        const b = pkSign.saveLocal('第一版签文');
        assert.strictEqual(b.updatedAt, a.updatedAt);
        assert.strictEqual(b.dirty, true);
        const c = pkSign.saveLocal('第二版签文');
        assert.ok(c.updatedAt > a.updatedAt);
        assert.strictEqual(c.content, '第二版签文');
        assert.deepStrictEqual(pkSign.read(), c);
    });

    check('clearLocal 清除本机缓存', () => {
        reset();
        pkSign.saveLocal('待清除');
        pkSign.clearLocal();
        assert.deepStrictEqual(pkSign.read(), { content: '', updatedAt: 0, dirty: false, syncedAt: 0 });
        assert.strictEqual(store.laleme_pk_sign, undefined);
    });

    console.log('恢复与同步');

    await checkAsync('新手机（本机为空）自动从云端恢复签文', async () => {
        reset();
        server = { content: '换手机也要在', updatedAt: 1700000000000 };
        const out = await pkSign.sync();
        assert.strictEqual(out.sign.content, '换手机也要在');
        assert.strictEqual(out.sign.updatedAt, 1700000000000);
        assert.strictEqual(out.dirty, false);
        assert.strictEqual(out.conflict, false);
        assert.deepStrictEqual(pkSign.read().content, '换手机也要在');
        assert.strictEqual(pkSign.read().dirty, false);
        assert.strictEqual(signCalls('GET').length, 1);
        assert.strictEqual(signCalls('PUT').length, 0);
    });

    await checkAsync('本机离线编辑（dirty 且更新）→ 同步时 PUT 推送并清除 dirty', async () => {
        reset();
        server = { content: '云端旧版', updatedAt: 1000 };
        const local = pkSign.saveLocal('离线写的新签');
        const out = await pkSign.sync();
        const put = signCalls('PUT');
        assert.strictEqual(put.length, 1);
        assert.strictEqual(put[0].data.content, '离线写的新签');
        assert.strictEqual(put[0].data.updatedAt, local.updatedAt);
        assert.strictEqual(out.conflict, false);
        assert.strictEqual(out.dirty, false);
        assert.strictEqual(server.content, '离线写的新签');
        assert.strictEqual(pkSign.read().dirty, false);
        assert.strictEqual(pkSign.read().content, '离线写的新签');
    });

    await checkAsync('冲突：另一台设备版本更新 → 采用服务端较新版本，清 dirty 并标记 conflict', async () => {
        reset();
        const local = pkSign.saveLocal('本机离线旧编辑');
        server = { content: '另一台设备的新签', updatedAt: local.updatedAt + 5000 };
        const out = await pkSign.sync();
        assert.strictEqual(out.conflict, true);
        assert.strictEqual(out.sign.content, '另一台设备的新签');
        assert.strictEqual(signCalls('PUT').length, 0);
        assert.strictEqual(pkSign.read().content, '另一台设备的新签');
        assert.strictEqual(pkSign.read().dirty, false);
    });

    await checkAsync('冲突：相同 updatedAt 不同内容 → 服务端优先，返回 conflict', async () => {
        reset();
        store.laleme_pk_sign = { content: '本机A', updatedAt: 5000, dirty: true, syncedAt: 0 };
        server = { content: '服务端B', updatedAt: 5000 };
        const out = await pkSign.sync();
        assert.strictEqual(out.conflict, true);
        assert.strictEqual(out.sign.content, '服务端B');
        assert.strictEqual(pkSign.read().content, '服务端B');
        assert.strictEqual(pkSign.read().dirty, false);
        assert.strictEqual(signCalls('PUT').length, 0);
    });

    await checkAsync('云端丢失/清空但本机版本更新（非 dirty）→ 以本机为准补推回云端', async () => {
        reset();
        store.laleme_pk_sign = { content: '本机历史签', updatedAt: 5000, dirty: false, syncedAt: 0 };
        server = { content: '', updatedAt: 0 };
        const out = await pkSign.sync();
        assert.strictEqual(signCalls('PUT').length, 1);
        assert.strictEqual(server.content, '本机历史签');
        assert.strictEqual(out.sign.content, '本机历史签');
        assert.strictEqual(out.dirty, false);
    });

    await checkAsync('推送期间另一设备写入更新版本 → 采用服务端返回版本（conflict）', async () => {
        reset();
        server = { content: '云端旧', updatedAt: 1000 };
        const local = pkSign.saveLocal('我正在保存');
        route = (opt, entry) => {
            if (entry.method === 'GET') {
                opt.success({ statusCode: 200, data: { sign: { content: server.content, updatedAt: server.updatedAt } } });
                return;
            }
            if (entry.method === 'PUT') {
                // 模拟推送到达前，另一设备已写入更新版本
                server = { content: '另一设备更快', updatedAt: local.updatedAt + 100 };
                opt.success({ statusCode: 200, data: { sign: { content: server.content, updatedAt: server.updatedAt }, conflict: true } });
            }
        };
        const out = await pkSign.sync();
        assert.strictEqual(out.conflict, true);
        assert.strictEqual(out.sign.content, '另一设备更快');
        assert.strictEqual(pkSign.read().content, '另一设备更快');
        assert.strictEqual(pkSign.read().dirty, false);
    });

    await checkAsync('离线/网络失败：保留本机 dirty 内容，下次同步可恢复补推', async () => {
        reset();
        server = { content: '云端旧', updatedAt: 1000 };
        const local = pkSign.saveLocal('离线签名');
        route = (opt) => opt.fail({ errMsg: 'request:fail offline' });
        let failed = false;
        try {
            await pkSign.sync();
        } catch (e) {
            failed = true;
        }
        assert.strictEqual(failed, true);
        assert.strictEqual(pkSign.read().content, '离线签名');
        assert.strictEqual(pkSign.read().dirty, true);
        assert.strictEqual(pkSign.read().updatedAt, local.updatedAt);
        route = null;
        const out = await pkSign.sync();
        assert.strictEqual(out.dirty, false);
        assert.strictEqual(server.content, '离线签名');
        assert.strictEqual(signCalls('PUT').length, 1);
    });

    await checkAsync('PUT 返回 403 not_pk_member：拒绝但保留本机草稿与 dirty', async () => {
        reset();
        server = { content: '', updatedAt: 0 };
        const local = pkSign.saveLocal('未入榜时的草稿');
        route = (opt, entry) => {
            if (entry.method === 'GET') {
                opt.success({ statusCode: 200, data: { sign: { content: '', updatedAt: 0 } } });
                return;
            }
            opt.success({ statusCode: 403, data: { error: { code: 'not_pk_member', message: '加入 PK 榜后才能保存 PK 签' } } });
        };
        let err = null;
        try {
            await pkSign.sync();
        } catch (e) {
            err = e;
        }
        assert.ok(err && err.serverCode === 'not_pk_member');
        assert.strictEqual(pkSign.read().content, '未入榜时的草稿');
        assert.strictEqual(pkSign.read().dirty, true);
        assert.strictEqual(pkSign.read().updatedAt, local.updatedAt);
    });

    await checkAsync('GET 在途期间本机再次编辑 → 不被远端旧值覆盖，同一轮把新编辑推上去', async () => {
        reset();
        server = { content: '远端旧', updatedAt: 1000 };
        let pendingOpt = null;
        route = (opt, entry) => {
            if (entry.method === 'GET' && !pendingOpt) {
                pendingOpt = opt;
                return;
            }
            defaultRoute(opt, entry);
        };
        const p = pkSign.sync();
        // 请求已发出但未返回时，用户又保存了一版
        const newer = pkSign.saveLocal('在途新编辑');
        pendingOpt.success({ statusCode: 200, data: { sign: { content: '远端旧', updatedAt: 1000 } } });
        const out = await p;
        assert.strictEqual(out.dirty, false);
        assert.strictEqual(pkSign.read().content, '在途新编辑');
        assert.strictEqual(pkSign.read().updatedAt, newer.updatedAt);
        assert.strictEqual(signCalls('PUT').length, 1);
        assert.strictEqual(signCalls('PUT')[0].data.content, '在途新编辑');
        assert.strictEqual(server.content, '在途新编辑');
    });

    await checkAsync('PUT 在途期间本机再次编辑 → 保留更新的本地 dirty 草稿，不覆盖为刚返回的旧版本', async () => {
        reset();
        server = { content: '云端旧', updatedAt: 1000 };
        pkSign.saveLocal('第一版编辑');
        let putOpt = null;
        route = (opt, entry) => {
            if (entry.method === 'GET') {
                defaultRoute(opt, entry);
                return;
            }
            if (entry.method === 'PUT' && !putOpt) {
                putOpt = opt;
                return;
            }
            defaultRoute(opt, entry);
        };
        const p = pkSign.sync();
        await new Promise((r) => setTimeout(r, 0));
        const second = pkSign.saveLocal('第二版编辑');
        putOpt.success({ statusCode: 200, data: { sign: { content: '第一版编辑', updatedAt: 1000 + 1 }, conflict: false } });
        const out = await p;
        assert.strictEqual(out.pending, true);
        assert.strictEqual(pkSign.read().content, '第二版编辑');
        assert.strictEqual(pkSign.read().updatedAt, second.updatedAt);
        assert.strictEqual(pkSign.read().dirty, true);
        // 下一次同步把第二版推上去
        route = null;
        const out2 = await pkSign.sync();
        assert.strictEqual(out2.dirty, false);
        assert.strictEqual(server.content, '第二版编辑');
    });

    await checkAsync('并发调用 sync 共用同一轮请求（单飞）', async () => {
        reset();
        let optRef = null;
        route = (opt, entry) => {
            if (entry.method === 'GET') {
                optRef = opt;
                return;
            }
            defaultRoute(opt, entry);
        };
        const p1 = pkSign.sync();
        const p2 = pkSign.sync();
        assert.strictEqual(signCalls('GET').length, 1);
        optRef.success({ statusCode: 200, data: { sign: { content: '单飞', updatedAt: 10 } } });
        const [r1, r2] = await Promise.all([p1, p2]);
        assert.strictEqual(r1.sign.content, '单飞');
        assert.strictEqual(r2.sign.content, '单飞');
        assert.strictEqual(signCalls('GET').length, 1);
    });

    await checkAsync('清空签文：本机保存空内容 → 推送空串覆盖云端并清 dirty', async () => {
        reset();
        server = { content: '旧签', updatedAt: 1000 };
        await pkSign.sync();
        assert.strictEqual(pkSign.read().content, '旧签');
        const local = pkSign.saveLocal('');
        assert.strictEqual(local.content, '');
        assert.strictEqual(local.dirty, true);
        const out = await pkSign.sync();
        assert.strictEqual(out.conflict, false);
        assert.strictEqual(server.content, '');
        assert.strictEqual(server.updatedAt, local.updatedAt);
        assert.strictEqual(pkSign.read().content, '');
        assert.strictEqual(pkSign.read().dirty, false);
    });

    console.log(`\n结果：${passed} 通过${process.exitCode ? '，有失败' : '，0 失败'}`);
})();
