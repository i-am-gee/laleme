// 邀请来源追踪服务端测试：邀请码生成/校验、首次建档归属、不可改写、访问日志、查询字段。
process.env.DB_DRIVER = 'sqlite';
process.env.SQLITE_FILE = ':memory:';
process.env.ALLOW_DEBUG_AUTH = '1';
process.env.NODE_ENV = 'test';
process.env.PORT = '3198';
process.env.TOKEN_SECRET = 'test-secret';
process.env.PUSH_DRY_RUN = '1';

const { server, db } = await import('../src/index.js');
await new Promise((r) => server.listen(3198, r));
const base = 'http://127.0.0.1:3198';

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

const CODE_RE = /^i_[a-f0-9]{24}$/;
const login = (openid, body) => call('POST', '/api/login', '', Object.assign({ code: 'debug:' + openid }, body || {}));

console.log('邀请码与归属');

// 1. 登录建档即下发邀请码；/api/invite/me 返回同一个，且必须登录
const a = await login('u_a', { nick: '小A' });
check('登录返回邀请码（i_ + 24 位十六进制）', a.status === 200 && CODE_RE.test(a.data.inviteCode), a.data);
const aCode = a.data.inviteCode;

const meNoAuth = await call('GET', '/api/invite/me', '');
check('未登录查询邀请码被拒 401', meNoAuth.status === 401, meNoAuth.status);
const meA = await call('GET', '/api/invite/me', 'u_a');
check('已登录查询自己的邀请码且与登录返回值一致', meA.status === 200 && meA.data.code === aCode, meA.data);
const meA2 = await call('GET', '/api/invite/me', 'u_a');
check('重复查询邀请码保持稳定', meA2.data.code === aCode);

// 2. 新用户带有效 ref 登录：首次建档写入归属
const b = await login('u_b', { nick: '小B', ref: aCode, ch: 'stats' });
check('被邀请人登录成功且获得自己的邀请码', b.status === 200 && CODE_RE.test(b.data.inviteCode) && b.data.inviteCode !== aCode, b.data);
const bAttr = await db.inviteAttributionOf('u_b');
check('新用户归属记录：邀请人 / 入口 / 时间', bAttr && bAttr.invited_by === 'u_a' && bAttr.invite_channel === 'stats' && Number(bAttr.invited_at) > 0, bAttr);
check('查询字段带邀请人昵称', bAttr && bAttr.inviter_nick === '小A', bAttr);
const Arow = await db.one('SELECT invited_by, invited_at FROM users WHERE openid = ?', ['u_a']);
check('邀请人本人不会被归属（无来源）', Arow && Arow.invited_by === null && Arow.invited_at === null, Arow);

// 3. 无效 / 伪造 / 未知 / 篡改的 ref 一律忽略，且登录仍成功
const c = await login('u_c', { nick: '小C', ref: 'i_' + '0'.repeat(24), ch: 'pk' });
check('未知但格式合法的 ref 不产生归属', c.status === 200 && (await db.inviteAttributionOf('u_c')).invited_by === null);
const c2 = await login('u_c2', { nick: '小C2', ref: 'm_deadbeefdeadbeef', ch: 'pk' });
check('格式非法的 ref 被忽略', c2.status === 200 && (await db.inviteAttributionOf('u_c2')).invited_by === null);
const c3 = await login('u_c3', { nick: '小C3', ref: aCode.toUpperCase(), ch: 'pk' });
check('大小写篡改的 ref 被忽略', c3.status === 200 && (await db.inviteAttributionOf('u_c3')).invited_by === null);
const c4 = await login('u_c4', { nick: '小C4', ref: aCode + 'x', ch: 'pk' });
check('尾部追加字符的 ref 被忽略', c4.status === 200 && (await db.inviteAttributionOf('u_c4')).invited_by === null);

// 4. 归属一次性：老账号再登录带 ref、被邀请人再次登录带其他 ref 都不改写
const aAgain = await login('u_a', { nick: '小A', ref: c4.data.inviteCode, ch: 'home' });
const aRow2 = await db.one('SELECT invited_by, invited_at, invite_channel FROM users WHERE openid = ?', ['u_a']);
check('老账号（无来源）点击他人邀请也不会补归属', aAgain.status === 200 && aRow2.invited_by === null && aRow2.invited_at === null && aRow2.invite_channel === null);
await login('u_b', { nick: '小B', ref: c4.data.inviteCode, ch: 'home' });
const bAttr2 = await db.inviteAttributionOf('u_b');
check('被邀请人再次登录换 ref 不改写原归属', bAttr2.invited_by === 'u_a' && bAttr2.invite_channel === 'stats', bAttr2);
check('再次登录仍返回自己的邀请码', (await login('u_b', {})).data.inviteCode === b.data.inviteCode);

// 5. 入口白名单：未知 ch 归一为 other，不落任意字符串
const d = await login('u_d', { nick: '小D', ref: aCode, ch: 'evil<script>' });
const dAttr = await db.inviteAttributionOf('u_d');
check('非法频道归一为 other', d.status === 200 && dAttr.invited_by === 'u_a' && dAttr.invite_channel === 'other', dAttr);

// 6. 访问上报：有效码记录邀请人/频道/页面/时间；未知码不落库；访客身份只认令牌/debug 头
const before = Number((await db.one('SELECT COUNT(*) AS n FROM invite_visits')).n);
const v1 = await call('POST', '/api/invite/visit', '', { ref: aCode, ch: 'me', page: 'index' });
check('访问上报成功', v1.status === 200 && v1.data.ok === true, v1.data);
const v2 = await call('POST', '/api/invite/visit', 'u_e', { ref: aCode, ch: 'stats', page: 'friends' });
check('已登录访客访问上报成功并记录访客', v2.status === 200 && v2.data.ok === true, v2.data);
const v3 = await call('POST', '/api/invite/visit', '', { ref: 'i_' + 'f'.repeat(24), ch: 'me', page: 'index' });
check('未知邀请码访问不记录', v3.status === 200 && v3.data.ok === false, v3.data);
const v4 = await call('POST', '/api/invite/visit', '', { ref: 'not-a-code', ch: 'me', page: 'index' });
check('非法邀请码访问不记录', v4.status === 200 && v4.data.ok === false, v4.data);
const v5 = await call('POST', '/api/invite/visit', '', { ref: aCode, ch: 'bad channel!', page: '<script>' });
const visits = await db.all('SELECT * FROM invite_visits ORDER BY id ASC');
check('访问日志只新增有效 3 条', visits.length - before === 3, visits.length - before);
const lastVisit = visits[visits.length - 1];
check('非法频道/页面被清洗', v5.data.ok === true && lastVisit.channel === 'other' && (lastVisit.page === '' || lastVisit.page === null), lastVisit);
const firstVisit = visits[visits.length - 3];
check('匿名访客 visitor_openid 为空、邀请人正确', firstVisit.ref_code === aCode && firstVisit.inviter_openid === 'u_a' && firstVisit.visitor_openid === null && firstVisit.channel === 'me' && firstVisit.page === 'index', firstVisit);
const secondVisit = visits[visits.length - 2];
check('登录访客记录 visitor_openid', secondVisit.visitor_openid === 'u_e' && secondVisit.inviter_openid === 'u_a' && secondVisit.channel === 'stats', secondVisit);

// 7. 邀请码唯一索引：重复邀请码写入被拒
let dupRejected = false;
try {
    await db.run('UPDATE users SET invite_code = ? WHERE openid = ?', [aCode, 'u_c']);
} catch (e) {
    dupRejected = true;
}
check('邀请码唯一约束生效', dupRejected);

// 8. 数据查询：邀请人 → 被邀请人数
const invited = await db.all('SELECT openid FROM users WHERE invited_by = ? ORDER BY created_at ASC', ['u_a']);
check('按邀请人可查到全部被邀请用户', invited.length === 2 && invited.some((r) => r.openid === 'u_b') && invited.some((r) => r.openid === 'u_d'), invited);

console.log(`\n结果：${pass} 通过，${fail} 失败`);
server.close();
process.exit(fail ? 1 : 0);
