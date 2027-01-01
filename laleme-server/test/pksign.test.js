// PK 签（个人签文）服务端测试：成员校验、LWW 冲突、内容归一化、时间钳制、退榜保留/重入恢复、注销删除。
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3199';
process.env.TOKEN_SECRET = 'test-secret';
process.env.PUSH_DRY_RUN = '1';

const { server, db } = await import('../src/index.js');
await new Promise((r) => server.listen(3199, r));
const base = 'http://127.0.0.1:3199';

let pass = 0;
let fail = 0;
const check = (name, cond, extra) => {
    if (cond) { pass += 1; console.log('  ✓', name); }
    else { fail += 1; console.log('  ✗', name, extra ?? ''); }
};

async function call(method, path, openid, body) {
    const headers = { 'content-type': 'application/json' };
    if (openid) {
        headers['x-debug-openid'] = openid;
    }
    const res = await fetch(base + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
}
const login = (openid, body) => call('POST', '/api/login', '', Object.assign({ code: 'debug:' + openid }, body || {}));

console.log('PK 签服务端');

const T1 = Date.now() - 60000;

// 1. 默认空签；未加入 PK 不能保存
const a = await login('u_a', { nick: '小A' });
check('登录成功', a.status === 200);
const empty = await call('GET', '/api/pk/sign', 'u_a');
check('未写过时返回空签', empty.status === 200 && empty.data.sign.content === '' && empty.data.sign.updatedAt === 0, empty.data);
const noAuth = await call('GET', '/api/pk/sign', '');
check('未登录读取被拒 401', noAuth.status === 401, noAuth.status);
const putNotMember = await call('PUT', '/api/pk/sign', 'u_a', { content: '未入榜', updatedAt: Date.now() });
check('未加入 PK 榜保存被拒 403 not_pk_member', putNotMember.status === 403 && putNotMember.data.error.code === 'not_pk_member', putNotMember);

// 2. 加入后可保存；GET 取回一致
const join = await call('POST', '/api/pk/join', 'u_a');
check('A 加入 PK 榜', join.status === 200 && join.data.joined === true, join.data);
const saved = await call('PUT', '/api/pk/sign', 'u_a', { content: '  顺顺利利   每一天\n第二行  ', updatedAt: T1 });
check('保存签文成功并归一化空白与换行', saved.status === 200 && saved.data.sign.content === '顺顺利利 每一天 第二行' && saved.data.conflict === false, saved.data);
check('保存后返回保存的时间版本', saved.data.sign.updatedAt === T1, saved.data);
const got = await call('GET', '/api/pk/sign', 'u_a');
check('GET 取回已保存签文', got.data.sign.content === '顺顺利利 每一天 第二行' && got.data.sign.updatedAt === T1, got.data);

// 3. 长度截断与幂等
const forty = '一二三四五六七八九十'.repeat(5); // 50 字
const longPut = await call('PUT', '/api/pk/sign', 'u_a', { content: forty, updatedAt: T1 + 1 });
check('超长内容截断到 40 字', longPut.data.sign.content.length === 40 && longPut.data.sign.content === forty.slice(0, 40), longPut.data);
const idem = await call('PUT', '/api/pk/sign', 'u_a', { content: forty.slice(0, 40), updatedAt: T1 + 1 });
check('相同内容与时间重复提交幂等、不报冲突', idem.status === 200 && idem.data.conflict === false && idem.data.sign.updatedAt === T1 + 1, idem.data);

// 4. LWW 冲突：旧版本不能覆盖新版本；新版本可覆盖
const stale = await call('PUT', '/api/pk/sign', 'u_a', { content: '过期的旧签', updatedAt: T1 });
check('旧时间版本不能覆盖并返回 conflict+服务端版本', stale.status === 200 && stale.data.conflict === true && stale.data.sign.content === forty.slice(0, 40) && stale.data.sign.updatedAt === T1 + 1, stale.data);
const newer = await call('PUT', '/api/pk/sign', 'u_a', { content: '更新后的签文', updatedAt: T1 + 2 });
check('更新时间版本可覆盖', newer.status === 200 && newer.data.conflict === false && newer.data.sign.content === '更新后的签文' && newer.data.sign.updatedAt === T1 + 2, newer.data);
const tieDiff = await call('PUT', '/api/pk/sign', 'u_a', { content: '同时间不同内容', updatedAt: T1 + 2 });
check('相同时间不同内容保留服务端值并返回 conflict', tieDiff.status === 200 && tieDiff.data.conflict === true && tieDiff.data.sign.content === '更新后的签文', tieDiff.data);

// 5. 非法时间使用服务器当前时间；超前时间钳制（用独立账号验证，不影响 A 的版本线）
const badTsAcc = await login('u_ts', { nick: '小时间' });
check('时间测试账号登录', badTsAcc.status === 200);
await call('POST', '/api/pk/join', 'u_ts');
const badTs = await call('PUT', '/api/pk/sign', 'u_ts', { content: '非法时间', updatedAt: 'abc' });
check('非法 updatedAt 用服务器当前时间接受', badTs.status === 200 && badTs.data.conflict === false && badTs.data.sign.content === '非法时间' && badTs.data.sign.updatedAt >= T1 && badTs.data.sign.updatedAt <= Date.now() + 1000, badTs.data);
const future = Date.now() + 24 * 3600 * 1000;
const farFuture = await call('PUT', '/api/pk/sign', 'u_ts', { content: '未来时间', updatedAt: future });
check('超前时间钳制到 now+5 分钟内', farFuture.status === 200 && farFuture.data.conflict === false && farFuture.data.sign.content === '未来时间' && farFuture.data.sign.updatedAt <= Date.now() + 5 * 60 * 1000 + 1000 && farFuture.data.sign.updatedAt < future, farFuture.data);

// 6. 退榜后签文保留；退榜期间不可写；重新加入后自动恢复且可继续保存
const leave = await call('POST', '/api/pk/leave', 'u_a');
check('A 退出 PK 榜', leave.status === 200 && leave.data.joined === false, leave.data);
const afterLeave = await call('GET', '/api/pk/sign', 'u_a');
check('退榜后云端签文仍保留（GET 可取回）', afterLeave.status === 200 && afterLeave.data.sign.content === '更新后的签文', afterLeave.data);
const putAfterLeave = await call('PUT', '/api/pk/sign', 'u_a', { content: '退榜后偷写', updatedAt: Date.now() });
check('退榜期间保存被拒 403', putAfterLeave.status === 403 && putAfterLeave.data.error.code === 'not_pk_member', putAfterLeave);
await call('POST', '/api/pk/join', 'u_a');
const afterRejoin = await call('GET', '/api/pk/sign', 'u_a');
check('重新加入 PK 后云端签文仍是退榜前内容', afterRejoin.status === 200 && afterRejoin.data.sign.content === '更新后的签文', afterRejoin.data);
const rejoinTs = Date.now();
const putAfterRejoin = await call('PUT', '/api/pk/sign', 'u_a', { content: '重入后的新签', updatedAt: rejoinTs });
check('重新加入后可以继续保存（新的有效版本）', putAfterRejoin.status === 200 && putAfterRejoin.data.conflict === false && putAfterRejoin.data.sign.content === '重入后的新签', putAfterRejoin.data);

// 7. 清空签文（空串）也作为一次有效版本
const clearPut = await call('PUT', '/api/pk/sign', 'u_a', { content: '   ', updatedAt: putAfterRejoin.data.sign.updatedAt + 1 });
check('空白内容保存为空签（清空）', clearPut.status === 200 && clearPut.data.conflict === false && clearPut.data.sign.content === '', clearPut.data);

// 8. 另一账号（B）互不影响；B 写自己的签
await login('u_b', { nick: '小B' });
await call('POST', '/api/pk/join', 'u_b');
const bSave = await call('PUT', '/api/pk/sign', 'u_b', { content: 'B 的签', updatedAt: Date.now() });
check('不同账号签文相互独立', bSave.status === 200 && bSave.data.sign.content === 'B 的签' && (await call('GET', '/api/pk/sign', 'u_a')).data.sign.content === '', bSave.data);

// 9. 并发写：两个版本并发 PUT，最终保留时间更大的那个（都在允许的时间窗内）
const tLow = Date.now() + 10000;
const tHigh = tLow + 5000;
await Promise.all([
    call('PUT', '/api/pk/sign', 'u_b', { content: '并发低版本', updatedAt: tLow }),
    call('PUT', '/api/pk/sign', 'u_b', { content: '并发高版本', updatedAt: tHigh }),
]);
const afterRace = await call('GET', '/api/pk/sign', 'u_b');
check('并发 PUT 最终收敛到更新时间更大的版本', afterRace.data.sign.content === '并发高版本' && afterRace.data.sign.updatedAt === tHigh, afterRace.data);

// 10. 注销删除 PK 签
const del = await call('DELETE', '/api/account', 'u_b');
check('B 注销账号成功', del.status === 200, del.data);
const row = await db.one('SELECT * FROM pk_signs WHERE openid = ?', ['u_b']);
check('注销后 PK 签记录被清除', row === null, row);
const aRow = await db.one('SELECT * FROM pk_signs WHERE openid = ?', ['u_a']);
check('他人签文不受影响', !!aRow);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
server.close();
process.exit(fail ? 1 : 0);
