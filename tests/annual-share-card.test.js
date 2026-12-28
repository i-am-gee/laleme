// 运行：node tests/annual-share-card.test.js
const assert = require('assert');
const path = require('path');
const annual = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-report.js'));
const card = require(path.join(__dirname, '..', 'laleme-miniprogram', 'utils', 'annual-share-card.js'));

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

const local = (y, m, d, hh, mm = 0) => new Date(y, m - 1, d, hh, mm, 0, 0).getTime();
const rec = (id, ts) => ({ id, timestamp: ts, durationMin: 5 });

function modelOf(overrides) {
    return Object.assign({
        brand: annual.BRAND,
        cardYear: '2027',
        title: '晨间顺风羊',
        line: '新一天还没过半，我已经顺起来了。',
        greeting: annual.GREETING,
        question: annual.QUESTION,
    }, overrides || {});
}

function reportAt(hour) {
    return annual.buildReport([
        rec('a', local(2026, 11, 2, hour, 0)),
        rec('b', local(2026, 12, 2, hour, 0)),
    ]);
}

function byKey(list, key) {
    return list.filter((x) => x.key === key)[0];
}

console.log('annual-share-card');

check('网格与画布：960×960、9 格、纸底 #F7ECDC、间距/圆角/预览 rpx 换算', () => {
    const layout = card.buildCardLayout(modelOf(), 'morning');
    assert.strictEqual(layout.width, 960);
    assert.strictEqual(layout.height, 960);
    assert.strictEqual(layout.background, '#F7ECDC');
    assert.strictEqual(layout.tiles.length, 9);
    assert.deepStrictEqual(layout.tiles.map((t) => t.key), ['brand', 'year', 'mascot', 'line', 'title', 'greet', 'benefit', 'invite', 'qr']);
    const xs = [21, 331, 641];
    layout.tiles.forEach((t, i) => {
        assert.strictEqual(t.x, xs[i % 3]);
        assert.strictEqual(t.y, xs[Math.floor(i / 3)]);
        assert.strictEqual(t.w, 298);
        assert.strictEqual(t.h, 298);
        assert.strictEqual(t.r, 26);
        assert.ok(t.css.indexOf('width:212.95rpx') >= 0);
        assert.ok(t.css.indexOf('height:212.95rpx') >= 0);
        assert.ok(t.css.indexOf('border-radius:18.58rpx') >= 0);
    });
    assert.ok(layout.tiles[0].css.indexOf('left:15.01rpx;top:15.01rpx;') === 0);
});

check('文案逐字：新利益点/钩子齐全，旧承诺文案不再出现', () => {
    const layout = card.buildCardLayout(modelOf(), 'morning');
    const values = layout.texts.map((t) => t.value);
    [
        '拉了么', '肠道记录小程序', '2026', '羊年顺顺年报', '已盖章', '咩，顺啦！',
        '我的顺顺宣言', '我的羊年称号', '晨间顺风羊',
        '愿你新年，', '事事顺顺！',
        '10 秒记一次', '记下肠道小信号', '看看自己的节律',
        '你是哪只羊？', '先记一笔', '给日常盖个章',
        '微信扫码或长按识别', '免费 · 不用下载',
    ].forEach((v) => assert.ok(values.indexOf(v) >= 0, '缺少文案：' + v));
    const all = values.join('|') + '|' + Object.values(annual.SHARE_COPY).join('|');
    ['扫码测一测', '年年有报告', '每天 10 秒', '看懂自己的节律', '治疗', '诊断', '预防', '治愈'].forEach((bad) => {
        assert.strictEqual(all.indexOf(bad), -1, '不应出现：' + bad);
    });
});

check('三主题底色白名单与标题联动；未知主题回退晨间', () => {
    const map = { morning: '#963B31', streak: '#653C37', month: '#805026' };
    Object.keys(map).forEach((k) => {
        const layout = card.buildCardLayout(modelOf({ title: k === 'month' ? '日历盖章羊' : (k === 'streak' ? '稳稳连签羊' : '晨间顺风羊') }), k);
        assert.strictEqual(byKey(layout.tiles, 'title').fill, map[k]);
        assert.strictEqual(layout.accent, map[k]);
        assert.strictEqual(byKey(layout.texts, 'title-text').value, k === 'month' ? '日历盖章羊' : (k === 'streak' ? '稳稳连签羊' : '晨间顺风羊'));
        const frame = byKey(layout.shapes, 'title-frame');
        assert.strictEqual(frame.kind, 'frame');
        assert.strictEqual(frame.stroke, '#F3C482');
        assert.strictEqual(frame.lineWidth, 2);
    });
    assert.strictEqual(card.buildCardLayout(modelOf(), 'unknown-key').accent, '#963B31');
});

check('四档时段 + 三称号：称号一行、宣言两行、祝福两行，文字盒都在卡内', () => {
    const hours = [2, 9, 14, 20];
    hours.forEach((hour) => {
        const report = reportAt(hour);
        report.themes.forEach((theme, i) => {
            const layout = card.buildCardLayout(annual.buildShareModel(report, theme, false), theme.key);
            const titleNode = byKey(layout.texts, 'title-text');
            assert.strictEqual(titleNode.value, theme.title);
            assert.strictEqual(titleNode.value.length, 5);
            const lineNodes = layout.texts.filter((t) => /^line-\d+$/.test(t.key));
            assert.strictEqual(lineNodes.length, 2);
            assert.strictEqual(lineNodes.map((t) => t.value).join(''), theme.line);
            const greetNodes = layout.texts.filter((t) => /^greet-\d+$/.test(t.key));
            assert.strictEqual(greetNodes.length, 2);
            assert.strictEqual(greetNodes.map((t) => t.value).join(''), annual.GREETING);
            layout.texts.forEach((t) => {
                assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= 960 && t.y + t.h <= 960, '文字出界：' + t.key);
                const inside = layout.tiles.some((tile) => {
                    const cx = t.x + t.w / 2;
                    const cy = t.y + t.h / 2;
                    return cx >= tile.x && cx <= tile.x + tile.w && cy >= tile.y && cy <= tile.y + tile.h;
                });
                assert.ok(inside, '文字不在任何格内：' + t.key);
                assert.ok(t.align === 'left' || t.align === 'center', '未知对齐：' + t.align);
            });
        });
    });
});

check('次数开关：默认「已盖章」；开启后胶囊显示 1/12/123/9999 次，差异仅限格 2 胶囊', () => {
    const base = modelOf();
    const off = card.buildCardLayout(base, 'morning');
    const offPill = byKey(off.shapes, 'year-pill');
    const offTxt = byKey(off.texts, 'year-pill-text');
    assert.strictEqual(offPill.fill, '#F4D3AD');
    assert.strictEqual(offTxt.value, '已盖章');
    assert.strictEqual(offTxt.color, '#653C37');
    assert.strictEqual(JSON.stringify(off).indexOf('记录了'), -1);

    [1, 12, 123, 9999].forEach((n) => {
        const on = card.buildCardLayout(modelOf({ countYear: 2026, countText: '2026 年记录了 ' + n + ' 次' }), 'morning');
        const pill = byKey(on.shapes, 'year-pill');
        const txt = byKey(on.texts, 'year-pill-text');
        assert.strictEqual(pill.fill, '#963B31');
        assert.strictEqual(txt.value, '2026 年记录了 ' + n + ' 次');
        assert.strictEqual(txt.color, '#FFF8EE');
        assert.strictEqual(txt.x, byKey(off.texts, 'year-pill-text').x);
        assert.strictEqual(txt.w, 250);
        assert.strictEqual(txt.h, 44);
        // 除胶囊底色与胶囊文案（含颜色）外，其余节点与关闭态一致
        const strip = (layout) => {
            const copy = JSON.parse(JSON.stringify(layout));
            copy.shapes = copy.shapes.map((s) => (s.key === 'year-pill' ? Object.assign({}, s, { fill: 'X', css: 'X' }) : s));
            copy.texts = copy.texts.map((t) => (t.key === 'year-pill-text' ? Object.assign({}, t, { value: 'X', color: 'X', css: 'X' }) : t));
            return JSON.stringify(copy);
        };
        assert.strictEqual(strip(on), strip(off));
    });
});

check('分享隐私：布局只使用公开字段，忽略注入的私密字段，关闭态无 countText', () => {
    const report = reportAt(9);
    const theme = report.themes[0];
    const offModel = annual.buildShareModel(report, theme, false);
    assert.strictEqual('countText' in offModel, false);
    assert.strictEqual('countYear' in offModel, false);
    // 即使伪造报告/模型上带私密字段，布局也不得带出
    const poisoned = Object.assign({}, offModel, {
        countText: '',
        dates: '2026-11-02',
        longest: 2,
        nickname: '隐私昵称',
        durationMin: 99,
        bristol: 7,
    });
    const layout = card.buildCardLayout(poisoned, theme.key);
    const serialized = JSON.stringify(layout);
    ['2026-11-02', '隐私昵称', 'durationMin', 'bristol', 'longest', 'nickname'].forEach((secret) => {
        assert.strictEqual(serialized.indexOf(secret), -1, '布局泄露：' + secret);
    });
    // 固定公开字段一致时，注入任意私密字段成图布局（进而 Canvas 字节）保持一致
    const other = Object.assign({}, offModel, { secret: 'xyz', countText: '' });
    assert.strictEqual(JSON.stringify(card.buildCardLayout(other, theme.key)), serialized);
});

check('图片节点：主角/金星/二维码绝对坐标、比例与安静区', () => {
    const layout = card.buildCardLayout(modelOf(), 'morning');
    assert.deepStrictEqual(layout.images.map((i) => i.key), ['mascot', 'spark', 'qr']);
    const mascot = byKey(layout.images, 'mascot');
    assert.deepStrictEqual([mascot.x, mascot.y, mascot.w, mascot.h], [682, 36, 216, 216]);
    assert.strictEqual(mascot.ratio, 512 / 505);
    assert.strictEqual(mascot.src, '/assets/goat-new-year/poop-horns-home.png');
    const spark = byKey(layout.images, 'spark');
    assert.deepStrictEqual([spark.x, spark.y, spark.w, spark.h], [885, 55, 25, 25]);
    assert.strictEqual(spark.ratio, 1);
    assert.strictEqual(spark.src, '/assets/goat-new-year/spark-gold.png');
    const qr = byKey(layout.images, 'qr');
    assert.deepStrictEqual([qr.x, qr.y, qr.w, qr.h], [691, 695, 198, 198]);
    assert.strictEqual(qr.ratio, 1);
    assert.strictEqual(qr.src, '/assets/annual/miniprogram-code.png');
    assert.strictEqual(byKey(layout.tiles, 'qr').fill, '#FFFFFF');
    // 安静区：左右各 50，码上与标题盒间隔 12，码下与底部文案盒间隔 14
    const cap = byKey(layout.texts, 'qr-caption');
    const sub = byKey(layout.texts, 'qr-sub');
    assert.strictEqual(qr.x - 641, 50);
    assert.strictEqual(939 - (qr.x + qr.w), 50);
    assert.strictEqual(qr.y - (cap.y + cap.h), 12);
    assert.strictEqual(sub.y - (qr.y + qr.h), 12);
    assert.strictEqual(cap.size, 27);
    assert.strictEqual(sub.size, 24);
    assert.strictEqual(sub.weight, 700);
    assert.ok(qr.css.indexOf('left:493.78rpx;top:496.64rpx;width:141.49rpx;height:141.49rpx;') === 0);
});

check('两端字体/基线单一来源：字体栈与行盒基线公式', () => {
    const layout = card.buildCardLayout(modelOf(), 'morning');
    assert.strictEqual(card.FONT_SANS, '"PingFang SC", "Microsoft YaHei", sans-serif');
    assert.strictEqual(card.FONT_SERIF, '"Songti SC", "Noto Serif CJK SC", STSong, SimSun, serif');
    assert.strictEqual(card.BASELINE_RATIO, 0.36);
    const t = byKey(layout.texts, 'brand-name');
    assert.strictEqual(card.baselineY(t), t.y + t.h / 2 + t.size * 0.36);
    // 仅「拉了么」「2026」「称号」「祝福」使用宋体系，其余（含格 8 问句）为无衬线
    const serifKeys = layout.texts.filter((x) => x.serif).map((x) => x.key);
    assert.deepStrictEqual(serifKeys, ['brand-name', 'year-number', 'title-text', 'greet-0', 'greet-1']);
});

check('邀请格右箭头：三段实心条在 x224 y150 w44 h18 区域内且朝右', () => {
    const layout = card.buildCardLayout(modelOf(), 'morning');
    const shaft = byKey(layout.shapes, 'invite-arrow-shaft');
    const top = byKey(layout.shapes, 'invite-arrow-top');
    const bottom = byKey(layout.shapes, 'invite-arrow-bottom');
    assert.deepStrictEqual([shaft.x, shaft.y, shaft.w, shaft.h], [555, 798, 34, 4]);
    assert.deepStrictEqual([top.x, top.y, top.w, top.h, top.rot], [582.5, 795.2, 16, 4, 33.7]);
    assert.deepStrictEqual([bottom.x, bottom.y, bottom.w, bottom.h, bottom.rot], [582.5, 800.8, 16, 4, -33.7]);
    [shaft, top, bottom].forEach((s) => {
        assert.strictEqual(s.fill, '#653C37');
        assert.ok(s.x >= 331 + 224 - 0.5 && s.x + s.w <= 331 + 268 + 0.5);
    });
    // 旋转后的实际外接框仍在格 8 轮廓内（局部 x224..268 / y150..168 附近）
    const rad = 33.7 * Math.PI / 180;
    const cy = top.y + 2;
    const cx = top.x + 8;
    const halfX = (16 / 2) * Math.cos(rad) + 2 * Math.sin(rad);
    const halfY = (16 / 2) * Math.sin(rad) + 2 * Math.cos(rad);
    assert.ok(cx - halfX >= 331 + 224 - 0.5);
    assert.ok(cx + halfX <= 331 + 268 + 0.5);
    assert.ok(cy - halfY >= 641 + 150 - 0.5);
    assert.ok(cy + halfY <= 641 + 168 + 0.5);
});

check('预览 css 与画布坐标同一来源：css 数值均为 px × 686/960 四舍五入两位', () => {
    const layout = card.buildCardLayout(modelOf({ countYear: 2026, countText: '2026 年记录了 123 次' }), 'month');
    const rx = (n) => Number((n * 686 / 960).toFixed(2));
    layout.texts.forEach((t) => {
        assert.ok(t.css.indexOf('left:' + rx(t.x) + 'rpx;top:' + rx(t.y) + 'rpx;') === 0, t.key);
        assert.ok(t.css.indexOf('font-size:' + rx(t.size) + 'rpx;') >= 0, t.key);
        assert.ok(t.css.indexOf('line-height:' + rx(t.h) + 'rpx;') >= 0, t.key);
    });
    layout.shapes.forEach((s) => {
        assert.ok(s.css.indexOf('left:' + rx(s.x) + 'rpx;top:' + rx(s.y) + 'rpx;') === 0, s.key);
    });
    const frame = byKey(layout.shapes, 'title-frame');
    assert.ok(frame.css.indexOf('box-shadow:inset 0 0 0 1.43rpx #F3C482;') >= 0);
    assert.ok(byKey(layout.shapes, 'invite-arrow-top').css.indexOf('transform:rotate(33.7deg);') >= 0);
});

check('确定性与断行工具：重复构建完全一致，splitShareLines 保留标点', () => {
    const a = card.buildCardLayout(modelOf({ countYear: 2026, countText: '2026 年记录了 9999 次' }), 'streak');
    const b = card.buildCardLayout(modelOf({ countYear: 2026, countText: '2026 年记录了 9999 次' }), 'streak');
    assert.deepStrictEqual(a, b);
    assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
    assert.deepStrictEqual(card.splitShareLines('新一天还没过半，我已经顺起来了。'), ['新一天还没过半，', '我已经顺起来了。']);
    assert.deepStrictEqual(card.splitShareLines('愿你新年，事事顺顺！'), ['愿你新年，', '事事顺顺！']);
    assert.deepStrictEqual(card.splitShareLines(''), ['']);
});

console.log('结果：' + passed + ' 通过' + (process.exitCode ? '（有失败）' : '，0 失败'));
