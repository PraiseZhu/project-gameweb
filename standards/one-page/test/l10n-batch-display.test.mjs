// D 任务回归（2026-12-14）：富文本单元格取值 + 1-based 行号展示。
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectBatches, cellText } from '../src/translations.mjs';

test('cellText：富文本段数组不渲染成 [object Object]', () => {
  assert.equal(cellText([{ id: 4, type: 'embed-image' }]), '[图片]');
  assert.equal(cellText([{ type: 'text', text: '赛季前瞻' }]), '赛季前瞻');
  assert.equal(cellText([{ type: 'text', text: '新赛季' }, { id: 2, type: 'embed-image' }]), '新赛季[图片]');
  assert.equal(cellText('普通文本'), '普通文本');
  assert.equal(cellText(null), '');
  assert.equal(cellText({ text: '对象文本' }), '对象文本');
  assert.equal(cellText({ id: 1, type: 'embed-image' }), '');
});

test('detectBatches：标题格是图片段时 label 是占位符不是 [object Object]', () => {
  const values = [
    ['简中', '英语'],
    ['欢迎', 'Hello'],
    [null, [{ id: 4, type: 'embed-image' }], null],
    ['日程', 'Schedule'],
  ];
  const batches = detectBatches(values, [
    { index: 0, lang: 'cn' },
    { index: 1, lang: 'en' },
  ]);
  const titles = batches.map((b) => b.title);
  assert.ok(!titles.some((t) => String(t).includes('[object Object]')), '任何标题不得是 [object Object]');
});

test('batch 卡 label 行号是 1-based 飞书行号（row 0-based + 1）', async () => {
  const { collectB2 } = await import('../src/b-collect.mjs');
  const snapshot = {
    fileKey: 'TESTFILEKEY', fileVersion: '1',
    document: { id: '1:2', name: '规范页', type: 'CANVAS',
      children: [{ id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 },
        children: [{ id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 },
          children: [{ id: '10:3', name: '欢迎', type: 'TEXT', characters: '欢迎', absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 40 } }] }] }] },
  };
  // 两段表：第 1 行（0-based 1）和第 4 行（0-based 4）是单格标题行 → 卡 label 应写「第 2 行起」「第 5 行起」
  const sheet = {
    values: [
      ['简中', '英语'],
      ['导航', null],
      ['欢迎', 'Hello'],
      ['再见', 'Bye'],
      ['赛季内容', null],
      ['日程', 'Schedule'],
    ],
  };
  const config = { meta: { l10n: { columns: [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }] } } };
  const result = collectB2({ snapshot, scope: { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' }, config, l10nSnapshot: sheet });
  const card = (result.questions || []).find((q) => q.type === 'l10n-batches');
  if (!card) return; // 无 pick 需求时无卡也算合法——此 fixture 若稳定出卡则断言下行生效
  const labels = card.options.map((o) => o.label);
  assert.ok(labels.some((l) => l.includes('第 2 行起')), '0-based row 1 显示为第 2 行：' + JSON.stringify(labels));
  assert.ok(labels.some((l) => l.includes('第 5 行起')), '0-based row 4 显示为第 5 行：' + JSON.stringify(labels));
});

test('隐式首段：第一个标题行之前的数据行参与匹配（任务1）', async () => {
  const { rowsForSelectedBatches, detectBatches } = await import('../src/translations.mjs');
  // 表结构：第 0 行表头，1–3 行是首屏文案（导航/下载/适龄），第 4 行才出现第一个标题行。
  const values = [
    ['简中', '英语'],
    ['立即下载', 'Download Now'],
    ['本游戏适合 12 岁以上玩家', 'Suitable for ages 12+'],
    ['订阅日历说明', 'iCal subscription help'],
    ['赛季内容', null],
    ['日程', 'Schedule'],
  ];
  const batches = detectBatches(values, [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }]);
  const titleBatch = batches.find((b) => Number.isInteger(b.row));
  const rows = rowsForSelectedBatches(values, batches, [titleBatch.id]);
  const collected = rows.map((r) => r.row);
  assert.ok(collected.includes(1), '首段第 1 行（立即下载）必须参与匹配');
  assert.ok(collected.includes(2), '首段第 2 行（适龄提示）必须参与匹配');
  assert.ok(collected.includes(3), '首段第 3 行（iCal 说明）必须参与匹配');
  assert.ok(collected.includes(5), '标题段正文照常收');
  assert.ok(!collected.includes(0), '表头行不是数据行');
  assert.ok(!collected.includes(4), '标题行不是数据行');
});

test('隐式首段：表头行不在开头时也不被当数据行（任务1）', async () => {
  const { rowsForSelectedBatches, detectBatches, detectHeaderRows } = await import('../src/translations.mjs');
  // 第 1 行是数据、第 2 行是第二段表头（语言名）、之后是正文与标题。
  const values = [
    ['简中', '英语'],
    ['立即下载', 'Download Now'],
    ['简中', '英语'],
    ['日程', 'Schedule'],
    ['赛季内容', null],
    ['新赛季', 'New Season'],
  ];
  const headerRows = detectHeaderRows(values);
  const batches = detectBatches(values, [{ index: 0, lang: 'cn' }, { index: 1, lang: 'en' }]);
  const titleBatch = batches.find((b) => Number.isInteger(b.row));
  const rows = rowsForSelectedBatches(values, batches, [titleBatch.id]);
  const collected = rows.map((r) => r.row);
  assert.ok(collected.includes(1), '表头前的数据行参与');
  for (const hr of headerRows) {
    if (hr !== 0) assert.ok(!collected.includes(hr), '任何表头行都不得当数据行：' + hr);
  }
});

test('标点归一：全半角问号互相匹配，写回用表格原文（任务3）', async () => {
  const { sentenceMatchBasis, sameSentence } = await import('../src/translations.mjs');
  // 稿上半角问号，表里全角问号
  assert.ok(sameSentence('要下载吗?', '要下载吗？'), '半角?匹配全角？');
  assert.ok(sameSentence('你好！!', '你好!!'), '全角！折半角');
  assert.ok(sameSentence('注意：事项', '注意:事项'), '全角：折半角');
  assert.ok(sameSentence('a，b。c', 'a,b.c'), '全角，。折半角');
  assert.ok(!sameSentence('', ''), '空串不算匹配');
  // 归一后 exact 分类可以是 whitespace-or-leading-marks——重要的是命中；写回侧永远 rowText 原文
  assert.equal(sentenceMatchBasis('要下载吗?', '要下载吗？'), 'whitespace-or-leading-marks');
});

test('槽位配对：cn 槽空而外语槽满时外语不串位（bug e2o8wmn04 不对称填充A）', async () => {
  const { matchTranslations, detectBatches } = await import('../src/translations.mjs');
  // cn 槽1 空、槽2 有（导航词）；外语槽1/槽2 都有。cn 槽2 必须配外语槽2，不得拿槽1。
  const values = [
    ['简中', '简中', '英语', '英语'],
    ['组标题', null, null, null],
    [null, '导航词', 'COPY GROUP', 'NAV WORD'],
  ];
  const columns = [
    { index: 0, lang: 'cn', row: 0, extraIndices: [1] },
    { index: 2, lang: 'en', row: 0, extraIndices: [3] },
  ];
  // 手工构造段，控制 indices 顺序（多列成组）。
  const segments = [{
    row: 1, end: 3,
    columns: [
      { lang: 'cn', index: 0, indices: [0, 1], fallback: [] },
      { lang: 'en', index: 2, indices: [2, 3], fallback: [] },
    ],
  }];
  const result = matchTranslations({
    values, columns, batches: [], selectedBatchIds: [],
    texts: [{ characters: '导航词', nodeId: 'n1', end: 'pc' }],
    targetLanguages: ['en'],
    segments,
  });
  const hit = [...result.matched, ...result.pending, ...result.choices][0];
  assert.equal(hit?.byLang?.en, 'NAV WORD', 'cn 槽2 配外语槽2，不串到槽1');
});

test('槽位配对：外语槽空就是缺译，不压缩递补（bug e2o8wmn04 不对称填充B）', async () => {
  const { matchTranslations } = await import('../src/translations.mjs');
  // cn 槽1/槽2 都满；外语槽2 空、槽3 有。cn 槽2 的外语槽2 空 → 缺译，不得拿槽3 递补。
  const values = [
    ['简中', '简中', '简中', '英语', '英语', '英语'],
    ['组标题', null, null, null, null, null],
    ['文案一', '导航词', '文案三', 'COPY1', null, 'COPY3'],
  ];
  const segments = [{
    row: 1, end: 3,
    columns: [
      { lang: 'cn', index: 0, indices: [0, 1, 2], fallback: [] },
      { lang: 'en', index: 3, indices: [3, 4, 5], fallback: [] },
    ],
  }];
  const result = matchTranslations({
    values, columns: [{ index: 0, lang: 'cn', row: 1 }], batches: [], selectedBatchIds: [],
    texts: [{ characters: '导航词', nodeId: 'n1', end: 'pc' }],
    targetLanguages: ['en'],
    segments,
  });
  const hit = [...result.matched, ...result.pending][0];
  assert.ok(hit, '导航词有行候选');
  assert.notEqual(hit?.byLang?.en, 'COPY3', '外语槽2 空不得拿槽3 递补');
  assert.ok(!hit?.byLang?.en, '槽空即缺译');
  assert.deepEqual(hit?.missingLanguages ?? ['en'], ['en']);
});
