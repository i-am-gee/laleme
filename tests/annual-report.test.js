// 运行：TZ=Asia/Shanghai node tests/annual-report.test.js（可换 TZ=UTC / America/New_York）
const assert = require('assert');
const path = require('path');
const annual = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-report.js'));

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
const local = (y, m, d, hh, mm = 0, ss = 0, ms = 0) => new Date(y, m - 1, d, hh, mm, ss, ms).getTime();
const rec = (id, ts, dur = 5) => ({ id, timestamp: ts, durationMin: dur });

console.log('TZ=' + (process.env.TZ || '(system)'));
check('首页资格：全年无记录隐藏', () => {
    assert.strictEqual(annual.hasEligibleRecord([]), false);
    assert.strictEqual(annual.hasEligibleRecord(null), false);
});
check('首页资格：仅 2025 或 2027 有记录隐藏', () => {
    assert.strictEqual(annual.hasEligibleRecord([
        rec('a', local(2025, 12, 30, 23, 59)),
        rec('b', local(2027, 1, 1, 0, 0)),
    ]), false);
});
check('首页资格：仅 2026-01-01 00:00 有记录展示', () => {
    assert.strictEqual(annual.hasEligibleRecord([rec('a', local(2026, 1, 1, 0, 0))]), true);
});
check('首页资格：仅 2026-12-30 23:59:59.999 有记录展示', () => {
    assert.strictEqual(annual.hasEligibleRecord([rec('a', local(2026, 12, 30, 23, 59, 59, 999))]), true);
});
check('首页资格：仅 2026-12-31 有记录也展示（统计截止 12-31 含当天）', () => {
    assert.strictEqual(annual.hasEligibleRecord([rec('a', local(2026, 12, 31, 0, 0))]), true);
    assert.strictEqual(annual.hasEligibleRecord([rec('a', local(2026, 12, 31, 23, 59, 59, 999))]), true);
    assert.strictEqual(annual.hasEligibleRecord([rec('a', local(2027, 1, 1, 0, 0))]), false);
});
check('2027 新注册用户不展示入口（即使有 2026 记录）', () => {
    const recs = [rec('a', local(2026, 12, 31, 12, 0))];
    assert.strictEqual(annual.isNewUserAfter2026(local(2027, 1, 1, 0, 0)), true);
    assert.strictEqual(annual.isNewUserAfter2026(local(2027, 6, 1, 9, 0)), true);
    assert.strictEqual(annual.isNewUserAfter2026(local(2026, 12, 31, 23, 59)), false);
    assert.strictEqual(annual.isNewUserAfter2026(0), false);
    assert.strictEqual(annual.canShowEntry(recs, local(2027, 1, 1, 0, 0)), false);
    assert.strictEqual(annual.canShowEntry(recs, local(2026, 12, 31, 23, 59)), true);
    assert.strictEqual(annual.canShowEntry(recs, 0), true);
    assert.strictEqual(annual.canShowEntry([], local(2026, 12, 31, 23, 59)), false);
});
check('首页资格：12-30 与 12-31 都有记录展示', () => {
    assert.strictEqual(annual.hasEligibleRecord([
        rec('a', local(2026, 12, 30, 23, 59)),
        rec('b', local(2026, 12, 31, 0, 0)),
    ]), true);
});
check('首页资格：无效 timestamp 被忽略', () => {
    assert.strictEqual(annual.hasEligibleRecord([
        { id: 'bad', timestamp: '2026-06-01' },
        { id: 'nan', timestamp: NaN },
        rec('ok', local(2026, 6, 1, 8, 0)),
    ]), true);
});
check('年报窗口：包含 12 月 31 日，不包含 2027-01-01 00:00', () => {
    const report = annual.buildReport([
        rec('d30', local(2026, 12, 30, 23, 59)),
        rec('d31', local(2026, 12, 31, 0, 0)),
        rec('old', local(2025, 12, 31, 23, 59)),
        rec('next', local(2027, 1, 1, 0, 0)),
    ]);
    assert.strictEqual(report.count, 2);
    assert.strictEqual(report.activeDays, 2);
    assert.strictEqual(report.longest.span, 2);
    assert.strictEqual(report.longestStart, '12 月 30 日');
    assert.strictEqual(report.longestEnd, '12 月 31 日');
    assert.strictEqual(report.months.find((m) => m.index === 12).count, 2);
});
check('月历只展示上线后的 11、12 月', () => {
    const report = annual.buildReport([
        rec('jun', local(2026, 6, 1, 9, 0)),
        rec('nov', local(2026, 11, 2, 9, 0)),
        rec('dec', local(2026, 12, 31, 0, 0)),
    ]);
    assert.strictEqual(annual.CALENDAR_START_MONTH, 11);
    assert.deepStrictEqual(report.months.map((m) => m.index), [11, 12]);
    assert.deepStrictEqual(report.months.map((m) => m.label), ['11 月', '12 月']);
    assert.strictEqual(report.months.length, 2);
    assert.strictEqual(report.months[0].count, 1);
    assert.strictEqual(report.months[1].count, 1);
    // 11 月 2 日被标记
    const novDay2 = report.months[0].cells.filter((c) => !c.blank)[1];
    assert.strictEqual(novDay2.mark, true);
    // 上线前（6 月）的记录不进入月历
    assert.strictEqual(report.months.every((m) => m.count <= 1), true);
    assert.strictEqual(report.count, 3);
});
check('无 2026 有效记录时 buildReport 返回 null', () => {
    assert.strictEqual(annual.buildReport([rec('x', local(2027, 1, 1, 0, 0)), rec('y', local(2025, 12, 31, 23, 59))]), null);
    assert.strictEqual(annual.buildReport([]), null);
});
check('同日多条：次数累加、天数去重、最长连签仍为 1', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 11, 14, 8, 0)),
        rec('b', local(2026, 11, 14, 9, 0)),
        rec('c', local(2026, 11, 14, 19, 0)),
    ]);
    assert.strictEqual(report.count, 3);
    assert.strictEqual(report.activeDays, 1);
    assert.strictEqual(report.longest.span, 1);
    assert.strictEqual(report.months.find((m) => m.index === 11).count, 1);
});
check('跨月连续：11-30 与 12-01 连为 2 天', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 11, 30, 23, 59)),
        rec('b', local(2026, 12, 1, 0, 0)),
    ]);
    assert.strictEqual(report.longest.span, 2);
    assert.strictEqual(report.longestStart, '11 月 30 日');
    assert.strictEqual(report.longestEnd, '12 月 1 日');
});
check('时段边界：00-05:59 / 06-11:59 / 12-17:59 / 18-23:59', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 1, 1, 0, 0)),
        rec('b', local(2026, 1, 1, 5, 59)),
        rec('c', local(2026, 1, 1, 6, 0)),
        rec('d', local(2026, 1, 1, 11, 59)),
        rec('e', local(2026, 1, 1, 12, 0)),
        rec('f', local(2026, 1, 1, 17, 59)),
        rec('g', local(2026, 1, 1, 18, 0)),
        rec('h', local(2026, 1, 1, 23, 59)),
    ]);
    assert.deepStrictEqual(report.times, [2, 2, 2, 2]);
    assert.strictEqual(report.peak, 0); // 并列取最早时段
    assert.strictEqual(report.themes[0].title, '清晨顺风羊');
    assert.deepStrictEqual(report.timesText.map((x) => x.share), [25, 25, 25, 25]);
});
check('最常时段/活跃月份并列按稳定顺序取先出现者', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 2, 1, 9, 0)),
        rec('b', local(2026, 3, 1, 9, 0)),
        rec('c', local(2026, 1, 1, 14, 0)),
        rec('d', local(2026, 1, 2, 20, 0)),
    ]);
    assert.strictEqual(report.peak, 1); // 上午 2 条、下午 1 条、晚上 1 条
    // 上午与下午并列 2:2，取更早的上午
    const tie = annual.buildReport([
        rec('a', local(2026, 2, 1, 9, 0)),
        rec('b', local(2026, 3, 1, 9, 0)),
        rec('c', local(2026, 1, 1, 14, 0)),
        rec('d', local(2026, 1, 2, 14, 0)),
    ]);
    assert.strictEqual(tie.peak, 1);
    assert.strictEqual(tie.themes[0].title, '晨间顺风羊');
    // 月份并列：1 月 2 天、2 月 1 天、3 月 1 天 -> 1 月最多
    assert.strictEqual(tie.peakMonth, 0);
    // 各月 1 天并列 -> 取 1 月
    const monthTie = annual.buildReport([
        rec('a', local(2026, 4, 1, 9, 0)),
        rec('b', local(2026, 2, 1, 9, 0)),
    ]);
    assert.strictEqual(monthTie.peakMonth, 1);
});
check('分享公开模型：默认不含次数，开启才有 countYear/countText，且无隐私字段', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 5, 1, 9, 0)),
        rec('b', local(2026, 5, 2, 10, 0)),
    ]);
    const theme = report.themes[0];
    const off = annual.buildShareModel(report, theme, false);
    const on = annual.buildShareModel(report, theme, true);
    assert.deepStrictEqual(Object.keys(off).sort(), ['brand', 'cardYear', 'greeting', 'line', 'question', 'title']);
    assert.deepStrictEqual(Object.keys(on).sort(), ['brand', 'cardYear', 'countText', 'countYear', 'greeting', 'line', 'question', 'title']);
    assert.strictEqual(on.countText, '2026 年记录了 2 次');
    for (const k of ['dates', 'records', 'streak', 'longest', 'peakMonth', 'times']) {
        assert.strictEqual(k in off || k in on, false);
    }
    assert.strictEqual(off.title, theme.title);
    assert.strictEqual(off.greeting, '愿你新年，事事顺顺！');
    assert.strictEqual(off.question, '你是哪只羊？');
    assert.strictEqual(off.cardYear, '2027');
    // 公开段位标识：只接受白名单 key，非法值不入模型
    const withRank = annual.buildShareModel(report, theme, false, 'diamond');
    assert.strictEqual(withRank.rankKey, 'diamond');
    const badRank = annual.buildShareModel(report, theme, false, 'secret-tier');
    assert.strictEqual('rankKey' in badRank, false);
    assert.ok(annual.RANK_KEYS.indexOf('king') !== -1);
});
check('分享公开模型：三种称号 × 次数开关（开/关）均只含白名单字段，无隐私信息', () => {
    const report = annual.buildReport([
        rec('a', local(2026, 11, 2, 9, 0)),
        rec('b', local(2026, 11, 3, 14, 0)),
        rec('c', local(2026, 12, 1, 20, 0)),
    ]);
    assert.strictEqual(report.themes.length, 3);
    const baseKeys = ['brand', 'cardYear', 'greeting', 'line', 'question', 'rankKey', 'title'];
    const countKeys = baseKeys.concat(['countText', 'countYear']).sort();
    const forbidden = ['dates', 'records', 'streak', 'longest', 'peakMonth', 'times', 'months', 'openid', 'timestamps', 'activeDays'];
    report.themes.forEach(function (theme) {
        [false, true].forEach(function (includeCount) {
            const model = annual.buildShareModel(report, theme, includeCount, 'gold');
            assert.deepStrictEqual(Object.keys(model).sort(), includeCount ? countKeys : baseKeys, theme.key + '/' + includeCount);
            assert.strictEqual(model.title, theme.title);
            assert.strictEqual(model.line, theme.line);
            assert.strictEqual(model.greeting, '愿你新年，事事顺顺！');
            assert.strictEqual(model.question, '你是哪只羊？');
            assert.strictEqual(model.cardYear, '2027');
            assert.strictEqual(model.rankKey, 'gold');
            forbidden.forEach(function (k) {
                assert.strictEqual(k in model, false, theme.key + ' 不应含 ' + k);
            });
            if (includeCount) {
                assert.strictEqual(model.countYear, 2026);
                assert.strictEqual(model.countText, '2026 年记录了 3 次');
            } else {
                assert.strictEqual('countText' in model, false);
                assert.strictEqual('countYear' in model, false);
            }
            const dump = JSON.stringify(model);
            assert.ok(dump.indexOf('11 月') < 0 && dump.indexOf('12 月') < 0, '不含具体日期');
            assert.ok(dump.indexOf('连续') < 0 && dump.indexOf('2026-') < 0, '不含连续天数 / ISO 日期');
        });
    });
});
console.log('结果：' + passed + ' 通过' + (process.exitCode ? '（有失败）' : '，0 失败'));
