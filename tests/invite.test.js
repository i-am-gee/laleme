// 邀请来源追踪（客户端）纯逻辑与登录集成测试：运行 node tests/invite.test.js
// 覆盖：邀请码校验/缓存、分享链接 ref+ch 拼接（各分享入口共用）、落地首次归属捕获不覆盖、
// 访问上报去重、登录携带 ref/ch 且失败保留暂存。
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..', 'laleme-miniprogram');

const store = {};
let requests = [];
let requestHandler = null;

global.wx = {
    getStorageSync(k) { return Object.prototype.hasOwnProperty.call(store, k) ? JSON.parse(JSON.stringify(store[k])) : ''; },
    setStorageSync(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
    removeStorageSync(k) { delete store[k]; },
    getStorageInfoSync() { return { keys: Object.keys(store) }; },
    clearStorageSync() { Object.keys(store).forEach((k) => delete store[k]); },
    login(opt) { opt.success && opt.success({ code: 'mock-code' }); },
    request(opt) {
        const entry = { url: opt.url, method: opt.method, data: opt.data, header: opt.header };
        requests.push(entry);
        if (requestHandler) {
            requestHandler(opt, entry);
            return;
        }
        opt.success({ statusCode: 200, data: {} });
    },
    showToast() {},
    showLoading() {},
    hideLoading() {},
};

const invite = require(path.join(ROOT, 'utils', 'invite.js'));
const share = require(path.join(ROOT, 'utils', 'share.js'));
const cloud = require(path.join(ROOT, 'utils', 'cloud.js'));

const CODE_A = 'i_' + 'a'.repeat(24);
const CODE_B = 'i_' + 'b'.repeat(24);
const CODE_C = 'i_' + 'c'.repeat(24);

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
function resetStore() {
    Object.keys(store).forEach((k) => delete store[k]);
    requests = [];
    requestHandler = null;
}

(async () => {
    console.log('邀请码与链接参数');

    check('邀请码格式校验：仅接受服务端格式 i_+24 位小写十六进制', () => {
        assert.strictEqual(invite.isValidCode(CODE_A), true);
        assert.strictEqual(invite.isValidCode('i_' + 'A'.repeat(24)), false);
        assert.strictEqual(invite.isValidCode('i_abc'), false);
        assert.strictEqual(invite.isValidCode('m_deadbeefdeadbeef'), false);
        assert.strictEqual(invite.isValidCode(' ' + CODE_A + ' '), false);
        assert.strictEqual(invite.isValidCode(''), false);
        assert.strictEqual(invite.isValidCode(null), false);
    });

    check('分享入口白名单：非法频道归一为 other', () => {
        assert.strictEqual(invite.normalizeChannel('home'), 'home');
        assert.strictEqual(invite.normalizeChannel('PK_TIMELINE'), 'pk_timeline');
        assert.strictEqual(invite.normalizeChannel(' evil '), 'other');
        assert.strictEqual(invite.normalizeChannel(''), 'other');
        assert.strictEqual(invite.normalizeChannel(null), 'other');
    });

    check('无邀请码时分享链接只带 ch，不伪造 ref', () => {
        resetStore();
        assert.strictEqual(
            invite.withRef('/pages/friends/friends', 'pk'),
            '/pages/friends/friends?ch=pk'
        );
        assert.strictEqual(
            invite.withRef('/pages/index/index?challenge=1&streak=3&month=2', 'stats'),
            '/pages/index/index?challenge=1&streak=3&month=2&ch=stats'
        );
    });

    check('有邀请码时所有分享路径统一追加 ref 与 ch，保留原有参数', () => {
        resetStore();
        invite.setCode(CODE_A);
        assert.strictEqual(
            invite.withRef('/pages/friends/friends', 'pk'),
            '/pages/friends/friends?ref=' + CODE_A + '&ch=pk'
        );
        assert.strictEqual(
            invite.withRef('/pages/index/index?challenge=1&streak=3&month=2', 'rank'),
            '/pages/index/index?challenge=1&streak=3&month=2&ref=' + CODE_A + '&ch=rank'
        );
        assert.strictEqual(
            invite.timelineQuery('home_timeline'),
            'ref=' + CODE_A + '&ch=home_timeline'
        );
        assert.strictEqual(invite.timelineQuery('pk_timeline').indexOf('?'), -1);
    });

    check('setCode 拒绝非法值，缓存只接受合法邀请码', () => {
        resetStore();
        assert.strictEqual(invite.setCode('not-a-code'), '');
        assert.strictEqual(invite.myCode(), '');
        assert.strictEqual(invite.setCode(CODE_B), CODE_B);
        assert.strictEqual(invite.myCode(), CODE_B);
    });

    check('统一分享信息（首页/我的）自动携带 ref+ch 且保留挑战参数', () => {
        resetStore();
        invite.setCode(CODE_A);
        const info = share.makeShareInfo({ streak: 3, monthDays: 2 }, 'me');
        assert.ok(info.path.indexOf('/pages/index/index?challenge=1&streak=3&month=2') === 0);
        assert.ok(info.path.indexOf('ref=' + CODE_A) !== -1);
        assert.ok(info.path.indexOf('ch=me') !== -1);
    });

    console.log('落地捕获与首次归属');

    check('首次打开分享链捕获 ref/ch/page/ts 并标记未上报', () => {
        resetStore();
        const rec = invite.capture({ ref: CODE_A, ch: 'stats', streak: '3' }, 'index');
        assert.strictEqual(rec.ref, CODE_A);
        assert.strictEqual(rec.ch, 'stats');
        assert.strictEqual(rec.page, 'index');
        assert.strictEqual(rec.reported, false);
        assert.ok(rec.ts > 0);
        assert.deepStrictEqual(invite.pending(), rec);
    });

    check('首次归属优先：后打开的分享链接不覆盖已有待归属来源', () => {
        resetStore();
        invite.capture({ ref: CODE_A, ch: 'stats' }, 'index');
        const second = invite.capture({ ref: CODE_B, ch: 'pk' }, 'friends');
        assert.strictEqual(second.ref, CODE_A);
        assert.strictEqual(invite.pending().ref, CODE_A);
        assert.strictEqual(invite.pending().ch, 'stats');
    });

    check('非法 ref 不落暂存，也不覆盖已有来源', () => {
        resetStore();
        assert.strictEqual(invite.capture({ ref: 'evil' }, 'index'), null);
        assert.strictEqual(invite.pending(), null);
        invite.capture({ ref: CODE_A, ch: 'home' }, 'index');
        invite.capture({ ref: CODE_C.toUpperCase(), ch: 'pk' }, 'friends');
        assert.strictEqual(invite.pending().ref, CODE_A);
    });

    check('clearPending 可清除暂存待归属来源', () => {
        resetStore();
        invite.capture({ ref: CODE_A, ch: 'home' }, 'app');
        invite.clearPending();
        assert.strictEqual(invite.pending(), null);
    });

    await checkAsync('访问上报：未同意隐私/云同步关闭时不发请求', async () => {
        resetStore();
        invite.capture({ ref: CODE_A, ch: 'home' }, 'app');
        assert.strictEqual(await invite.reportVisit(), false);
        assert.strictEqual(requests.length, 0);
    });

    await checkAsync('访问上报：成功后标记 reported，重复调用不再上报', async () => {
        resetStore();
        store.laleme_privacy_agreed = true;
        store.laleme_cloud = { enabled: true, choice: 'on', token: 'tok-1', baseUrl: 'https://api.example.test' };
        requestHandler = (opt) => opt.success({ statusCode: 200, data: { ok: true } });
        invite.capture({ ref: CODE_A, ch: 'stats' }, 'index');
        // capture 内部已触发一次 best-effort 上报，等待微任务队列
        await new Promise((r) => setTimeout(r, 0));
        const visitCalls = requests.filter((r) => r.url.indexOf('/api/invite/visit') !== -1);
        assert.strictEqual(visitCalls.length, 1);
        assert.strictEqual(visitCalls[0].method, 'POST');
        assert.deepStrictEqual(visitCalls[0].data, { ref: CODE_A, ch: 'stats', page: 'index' });
        assert.strictEqual(invite.pending().reported, true);
        assert.strictEqual(await invite.reportVisit(), false);
        assert.strictEqual(requests.filter((r) => r.url.indexOf('/api/invite/visit') !== -1).length, 1);
    });

    await checkAsync('访问上报失败的标记：失败时保持未上报以便下次重试', async () => {
        resetStore();
        store.laleme_privacy_agreed = true;
        store.laleme_cloud = { enabled: true, choice: 'on', token: 'tok-1', baseUrl: 'https://api.example.test' };
        requestHandler = (opt) => opt.success({ statusCode: 500, data: { error: { message: 'boom' } } });
        invite.capture({ ref: CODE_A, ch: 'home' }, 'app');
        await new Promise((r) => setTimeout(r, 0));
        assert.strictEqual(invite.pending().reported, false);
    });

    console.log('登录关联与邀请码预取');

    await checkAsync('登录自动携带暂存的 ref/ch，成功后缓存自己的邀请码并清除暂存', async () => {
        resetStore();
        store.laleme_privacy_agreed = true;
        invite.capture({ ref: CODE_A, ch: 'pk' }, 'friends');
        requestHandler = (opt, entry) => {
            if (entry.url.indexOf('/api/login') !== -1) {
                opt.success({ statusCode: 200, data: { token: 'tok-2', profile: {}, recordCount: 0, inviteCode: CODE_B } });
            } else {
                opt.success({ statusCode: 200, data: {} });
            }
        };
        const res = await cloud.login({}, null);
        const loginReq = requests.find((r) => r.url.indexOf('/api/login') !== -1);
        assert.strictEqual(loginReq.data.ref, CODE_A);
        assert.strictEqual(loginReq.data.ch, 'pk');
        assert.strictEqual(loginReq.data.code, 'mock-code');
        assert.strictEqual(invite.pending(), null);
        assert.strictEqual(invite.myCode(), CODE_B);
        assert.strictEqual(res.inviteCode, CODE_B);
    });

    await checkAsync('登录失败时保留暂存来源与邀请码，不丢失', async () => {
        resetStore();
        store.laleme_privacy_agreed = true;
        invite.capture({ ref: CODE_A, ch: 'home' }, 'index');
        requestHandler = (opt) => opt.success({ statusCode: 500, data: { error: { message: 'down' } } });
        let failed = false;
        try {
            await cloud.login({}, null);
        } catch (e) {
            failed = true;
        }
        assert.strictEqual(failed, true);
        assert.strictEqual(invite.pending().ref, CODE_A);
        assert.strictEqual(invite.pending().ch, 'home');
        assert.strictEqual(invite.myCode(), '');
    });

    await checkAsync('prefetch：已有登录令牌时拉取并缓存自己的邀请码', async () => {
        resetStore();
        store.laleme_privacy_agreed = true;
        store.laleme_cloud = { enabled: true, choice: 'on', token: 'tok-3', baseUrl: 'https://api.example.test' };
        requestHandler = (opt, entry) => {
            if (entry.url.indexOf('/api/invite/me') !== -1) {
                opt.success({ statusCode: 200, data: { code: CODE_C } });
            } else {
                opt.success({ statusCode: 200, data: {} });
            }
        };
        const code = await invite.prefetch();
        assert.strictEqual(code, CODE_C);
        assert.strictEqual(invite.myCode(), CODE_C);
        const req = requests.find((r) => r.url.indexOf('/api/invite/me') !== -1);
        assert.strictEqual(req.method, 'GET');
        assert.strictEqual(req.header.Authorization, 'Bearer tok-3');
        // 已有缓存后不再请求
        const before = requests.length;
        assert.strictEqual(await invite.prefetch(), CODE_C);
        assert.strictEqual(requests.length, before);
    });

    console.log(`\n结果：${passed} 通过${process.exitCode ? '，有失败' : '，0 失败'}`);
})();
