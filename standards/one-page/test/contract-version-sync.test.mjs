import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { CONTRACT_VERSION } from '../../figma-naming/spec/onepage.mjs';

/** 契约版本在文档里必须跟随 spec/onepage.mjs 的 CONTRACT_VERSION。升版漏改会直接红。 */

function docText(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

/** 提取文档里所有 `onepage-naming/v<...>` 契约引用（不含 inventory/onepage-v1、handoff/onepage-v1 这类独立 schema 版本）。 */
function contractRefs(markdown) {
  return [...markdown.matchAll(/onepage-naming\/v\d+(?:\.\d+)*/g)].map((match) => match[0]);
}

test('SKILL.md 引用的契约版本等于 spec/onepage.mjs 的 CONTRACT_VERSION', () => {
  const refs = contractRefs(docText('../SKILL.md'));
  assert.ok(refs.length > 0, 'SKILL.md 应引用契约版本');
  for (const ref of refs) {
    assert.equal(ref, CONTRACT_VERSION, `SKILL.md 契约引用 ${ref} 与 spec/onepage.mjs 的 ${CONTRACT_VERSION} 不一致`);
  }
});

test('README.md 引用的契约版本等于 spec/onepage.mjs 的 CONTRACT_VERSION', () => {
  const refs = contractRefs(docText('../README.md'));
  assert.ok(refs.length > 0, 'README.md 应引用契约版本');
  for (const ref of refs) {
    assert.equal(ref, CONTRACT_VERSION, `README.md 契约引用 ${ref} 与 spec/onepage.mjs 的 ${CONTRACT_VERSION} 不一致`);
  }
});

test('onepage-naming.md 现役引用等于 CONTRACT_VERSION（changelog 历史行除外）', () => {
  const markdown = readFileSync(new URL('../../figma-naming/spec/onepage-naming.md', import.meta.url), 'utf8');
  // changelog 行（v1.1 增补…v1.2 增补…这类升版注记）允许保留旧版本号：它们是历史记录。
  const activeLines = markdown.split('\n').filter((line) => !/v\d+\.\d+ 增补/u.test(line));
  const refs = contractRefs(activeLines.join('\n'));
  assert.ok(refs.length > 0, 'onepage-naming.md 应引用契约版本');
  for (const ref of refs) {
    assert.equal(ref, CONTRACT_VERSION, `onepage-naming.md 现役引用 ${ref} 与 spec/onepage.mjs 的 ${CONTRACT_VERSION} 不一致`);
  }
});

test('生成指南里的契约版本等于 CONTRACT_VERSION', () => {
  for (const name of ['onepage-naming-guide.md', 'onepage-naming-guide.html']) {
    const content = readFileSync(new URL('../../figma-naming/spec/' + name, import.meta.url), 'utf8');
    const refs = contractRefs(content);
    assert.ok(refs.length > 0, name + ' 应引用契约版本');
    for (const ref of refs) {
      assert.equal(ref, CONTRACT_VERSION, `${name} 契约引用 ${ref} 与 spec/onepage.mjs 的 ${CONTRACT_VERSION} 不一致（指南需重新生成）`);
    }
  }
});

test('stage-record 失败诊断不再写死版本号', () => {
  const source = readFileSync(new URL('../src/stage-record.mjs', import.meta.url), 'utf8');
  assert.ok(!/onepage-naming\/v\d/.test(source.replace(/ONEPAGE_CONTRACT_VERSION/g, '')),
    'stage-record.mjs 不应写死 onepage-naming 版本字面量，失败诊断要插入 ONEPAGE_CONTRACT_VERSION');
});
