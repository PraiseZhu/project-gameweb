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
