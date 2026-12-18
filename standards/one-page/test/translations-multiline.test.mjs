import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchTranslations, typoHashOf } from '../src/translations.mjs';

// 多行格拆行匹配（2026-12-14 Lead 裁定）：翻译表一格多行（\n 分隔），稿上拆成多个节点。
// 节点文字等于某格某一行（规范化比较）即命中，取外语格同序号那一行。行数不一致拦下报错。

const values = [
  ['简中', '英语', '繁中', '韩语'],
  ['ALPHA标题  Da日 H0时\nBETA标题  Db日H0时',
   'ALPHA TITLE:Da日 H1 AM\nBETA TITLE: Db日 H2 PM',
   '阿法標題：Da日 H0时\n貝塔標題：Db日 H0时',
   '알파 제목: Da일 H3시\n베타 제목: Db일 H4시'],
];
const columns = [
  { index: 0, lang: 'cn' }, { index: 1, lang: 'en' }, { index: 2, lang: 'tw' }, { index: 3, lang: 'kr' },
];
const run = (texts, vals = values) => matchTranslations({ values: vals, columns, batches: [], selectedBatchIds: null, texts, targetLanguages: ['en', 'tw', 'kr'] });

test('节点文字等于多行格第二行 → 取外语格第二行', () => {
  const out = run([{ characters: 'BETA标题  Db日H0时', nodeId: 'n1', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
  assert.equal(out.matched[0].byLang.en, 'BETA TITLE: Db日 H2 PM');
  assert.equal(out.matched[0].byLang.tw, '貝塔標題：Db日 H0时');
});

test('节点文字等于多行格第一行 → 取外语格第一行', () => {
  const out = run([{ characters: 'ALPHA标题  Da日 H0时', nodeId: 'n2', end: 'mobile' }]);
  assert.equal(out.matched[0].byLang.en, 'ALPHA TITLE:Da日 H1 AM');
});

test('规范化匹配：多余空白与标点差异不碍命中', () => {
  const out = run([{ characters: 'BETA标题 Db日 H0时', nodeId: 'n3', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
});

test('外语格行数与简中不一致 → 显式拦下报错', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'ONLY ONE LINE';
  assert.throws(() => run([{ characters: 'BETA标题  Db日H0时', nodeId: 'n4', end: 'mobile' }], bad), /行数与简中不一致/);
});

test('整格完全匹配优先于拆行（行为不变）', () => {
  const out = run([{ characters: values[1][0], nodeId: 'n5', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
  assert.ok(out.matched[0].byLang.en.includes('\n'), 'whole-cell keeps multiline translation');
});

// 标题+日期成对拆分（2026-12-14 Lead 裁定第二轮）：稿面把行拆成标题/日期两个相邻节点。
// 简中行连续空白切两段且分别等于相邻节点时，外语行按分隔冒号（前字符非数字者，唯一）切两段。

const pairTexts = [
  { characters: 'ALPHA标题', nodeId: 'p-t1', end: 'pc', section: 1 },
  { characters: 'Da日  H0时', nodeId: 'p-d1', end: 'pc', section: 1 },
  { characters: 'BETA标题', nodeId: 'p-t2', end: 'pc', section: 1 },
  { characters: 'Db日  H0时', nodeId: 'p-d2', end: 'pc', section: 1 },
];
const runPair = (vals, txts = pairTexts) => matchTranslations({ values: vals, columns, batches: [], selectedBatchIds: null, texts: txts, targetLanguages: ['en', 'tw', 'kr'] });

test('成对拆分：标题节点拿冒号前段，日期节点拿冒号后段', () => {
  const out = runPair(values);
  const byId = Object.fromEntries(out.matched.map((m) => [m.nodeId, m.byLang]));
  assert.equal(byId['p-t1'].en, 'ALPHA TITLE');
  assert.equal(byId['p-d1'].en, 'Da日 H1 AM');
  assert.equal(byId['p-t2'].kr, '베타 제목');
  assert.equal(byId['p-d2'].kr, 'Db일 H4시');
  assert.equal(byId['p-t1'].tw, '阿法標題');
  assert.equal(byId['p-d1'].tw, 'Da日 H0时');
});

test('成对拆分：时间里的冒号（digit 相邻）不算分隔', () => {
  // en 行无时区 digit:colon 形态也能命中；kr 行尾部含时间冒号不干扰
  const out = runPair(values);
  assert.equal(out.matched.length, 4);
});

test('成对拆分：外语行无分隔冒号 → 拦下报错', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'ALPHA TITLE D1\nBETA TITLE D2';
  assert.throws(() => runPair(bad), /分隔冒号缺失或不唯一/);
});

test('成对拆分：多个分隔候选冒号 → 拦下报错不猜', () => {
  const bad = JSON.parse(JSON.stringify(values));
  bad[1][1] = 'ALPHA: TITLE: D1\nBETA TITLE: Db日 H2 PM';
  assert.throws(() => runPair(bad), /分隔冒号缺失或不唯一/);
});

test('成对拆分：日期对不上相邻节点 → 保持 pending 不报错', () => {
  const txts = [
    { characters: 'ALPHA标题', nodeId: 'q-t1', end: 'pc', section: 1 },
    { characters: 'Dc日 H0时', nodeId: 'q-d1', end: 'pc', section: 1 },
  ];
  const out = runPair(values, txts);
  assert.equal(out.matched.length, 0);
  assert.equal(out.pending.length, 2);
});

test('成对拆分：不同端/不同屏不成对', () => {
  const txts = [
    { characters: 'ALPHA标题', nodeId: 'x-t1', end: 'pc', section: 1 },
    { characters: 'D日  8:00', nodeId: 'x-d1', end: 'mobile', section: 1 },
  ];
  const out = runPair(values, txts);
  assert.equal(out.matched.length, 0);
});

// 连续行拼接匹配（2026-12-15 Lead 裁定，回 report so8mnvyu291og6dw7gp7clxu）：
// 稿面把同一多行格连续几行并成一个节点时，外语取同序号那几行用换行拼接。
const concatValues = [
  ['简中', '英语', '繁中', '韩语'],
  ['你还可以使用Alpha文件导入其他常用的测试组件：\n1.下载Alpha文件；\n2.打开文件，系统会自动获取组件。\n3.如Alpha组件订阅失败，请将系统设置>系统网络>组件的数据打开后重试。',
   'You can also import the Alpha file:\n1. Download Alpha file;\n2. Open the file, and the system will automatically retrieve the component.\n3. If you cannot subscribe via the Alpha component, please enable the component data in Settings.',
   '你也可以使用Alpha檔案匯入其他常用的測試組件：\n1.下載Alpha檔案。\n2.開啟文件，系統會自動取得組件。\n3.如Alpha組件訂閱失敗，請將設定>系統網路>組件的選項開啟後重試。',
   'Alpha파일 사용:\n1.Alpha 파일 다운로드 받기\n2.파일을 클릭하면 시스템에서 자동적으로 컴포넌트 일정을 확보할수 있습니다.\n3.Alpha컴포넌트 스케쥴 예약 실패시 다시 시도해보세요.'],
];
// 错别字容忍登记表只存真实句哈希（公开仓库清洁），测试用中性 fixture 句的哈希注入 matchOptions。
const fixtureTypoHashes = [[
  typoHashOf('3.如Alpha组件订间失败，请将系统设置>系统网络>组件的数据打开后重试。'),
  typoHashOf('3.如Alpha组件订阅失败，请将系统设置>系统网络>组件的数据打开后重试。'),
]];
const runConcat = (texts, vals = concatValues) => matchTranslations({ values: vals, columns, batches: [], selectedBatchIds: null, texts, targetLanguages: ['en', 'tw', 'kr'], matchOptions: { typoHashes: fixtureTypoHashes } });

test('连续行拼接：节点含第2、3行（\r\n 分隔）→ 外语取同两行换行拼接', () => {
  const out = runConcat([{ characters: '2.打开文件，系统会自动获取组件。\r\n3.如Alpha组件订阅失败，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c1', end: 'pc' }]);
  assert.equal(out.matched.length, 1);
  assert.equal(out.matched[0].byLang.en, '2. Open the file, and the system will automatically retrieve the component.\n3. If you cannot subscribe via the Alpha component, please enable the component data in Settings.');
  assert.equal(out.matched[0].byLang.tw, '2.開啟文件，系統會自動取得組件。\n3.如Alpha組件訂閱失敗，請將設定>系統網路>組件的選項開啟後重試。');
});

test('连续行拼接：不换行连写（稿面无换行口音）也命中', () => {
  const out = runConcat([{ characters: '2.打开文件，系统会自动获取组件。3.如Alpha组件订阅失败，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c2', end: 'pc' }]);
  assert.equal(out.matched.length, 1);
  assert.ok(out.matched[0].byLang.en.includes('\n'), '外语仍按行拼接');
});

test('连续行拼接：单行匹配仍优先走单行路径（第3行独立节点）', () => {
  const out = runConcat([{ characters: '3.如Alpha组件订阅失败，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c3', end: 'pc' }]);
  assert.equal(out.matched.length, 1);
  assert.ok(!out.matched[0].byLang.en.includes('\n'), '单行不拼接');
});

// 错别字一次性容忍（2026-12-15 Lead 裁定）：mobile 1944:12854 稿上「订间」错字，
// 与表格「订阅」同一句，仅此一对允许一字之差。
test('错别字容忍：「订间」节点命中「订阅」行（仅此登记对）', () => {
  const out = runConcat([{ characters: '3.如Alpha组件订间失败，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c4', end: 'mobile' }]);
  assert.equal(out.matched.length, 1);
  assert.equal(out.matched[0].byLang.tw, '3.如Alpha組件訂閱失敗，請將設定>系統網路>組件的選項開啟後重試。');
});

test('错别字容忍不扩散：未登记的同形差异（「订阎」）不命中', () => {
  const out = runConcat([{ characters: '3.如Alpha组件订阎失败，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c5', end: 'mobile' }]);
  assert.equal(out.matched.length, 0);
  assert.equal(out.pending.length, 1);
});

test('错别字容忍不误伤：差两个字不命中', () => {
  const out = runConcat([{ characters: '3.如Alpha组件订间失财，请将系统设置>系统网络>组件的数据打开后重试。', nodeId: 'c6', end: 'mobile' }]);
  assert.equal(out.matched.length, 0);
});

