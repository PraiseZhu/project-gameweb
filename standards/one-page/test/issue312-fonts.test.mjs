import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { copyFonts } from '../src/c-assets.mjs';
import { PACK_FILES } from '../src/handoff-check.mjs';

const bytes = Buffer.from('synthetic font bytes');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const license = '合成许可 © sample';
const nodes = { mobile: new Map([['label', { id: 'label' }]]) };

function input(second) {
  const resources = {};
  const payloads = new Map();
  const faces = ['first', 'second'].map((key, index) => {
    resources[key] = { path: key, sha256, format: 'woff2', license: index ? second : license };
    payloads.set(key, bytes);
    return { key: key + '/400', locations: [{ end: 'mobile', nodeId: 'label', characters: 'A' }],
      langs: { cn: { resource: key } } };
  });
  payloads.set(PACK_FILES.fonts, Buffer.from(JSON.stringify({ faces, resources })));
  return { manifest: { scope: { baseLanguage: 'cn' } }, payloads };
}

for (const conflict of [false, true]) {
  test(conflict ? '同字体不同许可保留 EEXIST 和原文' : '同字体同 UTF-8 许可保留两份映射', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'issue312-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const path = 'css/font/' + sha256 + '.woff2';
    if (conflict) {
      assert.throws(() => copyFonts(input('另一许可'), nodes, root), { code: 'EEXIST' });
    } else {
      const rows = copyFonts(input(license), nodes, root);
      assert.deepEqual(rows.map((row) => row.faces), [['first/400'], ['second/400']]);
      assert.deepEqual(rows.map((row) => row.path), [path, path]);
      assert.deepEqual(rows[0].license, rows[1].license);
    }
    assert.deepEqual(readFileSync(join(root, path)), bytes);
    assert.equal(readFileSync(join(root, path + '.license.txt'), 'utf8'), license);
  });
}
