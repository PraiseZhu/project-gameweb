import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findPreviewSwitchViolations } from './privacy-scan.mjs';

export const MODE_DIFF_SCHEMA = 'onepage-mode-switch-diff/v1';
const QA_SHELL_PATH = /(?:^|\/)(?:qa-preview|qa-shell)(?:\/|$)|(?:^|\/)worker-template\.js$|xdsite-toolbar/i;
const QA_SHELL_TEXT = /\/qa-preview\/|(?<!\/)qa-preview\/|\/api\/qa-comments|xdsite-toolbar|window\.__QA_PREVIEW__|data-qa-preview|worker-template\.js/;
const CONFIG_FILE = /(?:^|\/)js\/config[^/]*\.js$/i;
const HTML_FILE = /\.html?$/i;

function walkDisk(root, prefix = '') {
  const out = [];
  if (!existsSync(root)) return out;
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const rel = prefix ? prefix + '/' + name : name;
    const stat = lstatSync(join(root, rel));
    if (stat.isDirectory()) out.push(...walkDisk(root, rel));
    else if (stat.isFile()) out.push(rel);
  }
  return out;
}

function normalizePaths(distRoot, files) {
  const fromManifest = Array.isArray(files) ? files : Object.keys(files ?? {});
  const set = new Set([...fromManifest, ...walkDisk(distRoot)]);
  return [...set].sort();
}

export function buildModeSwitchDiff(distRoot, files) {
  const paths = normalizePaths(distRoot, files);
  const scanned = [];
  const violations = [];
  const evidenceFor = { qaPreviewShell: [], previewMode: [], previewBypassInputValidation: [], testDataSamples: [], previewAssetCompression: [] };
  const record = (switchId, file, reason) => {
    violations.push({ switch: switchId, file, reason });
    evidenceFor[switchId].push(file + '：' + reason);
  };

  for (const rel of paths) {
    if (QA_SHELL_PATH.test(rel)) record('qaPreviewShell', rel, '检出 QA 预览壳或 worker 模板文件');
    if (/(?:^|\/)samples\.json$/.test(rel)) record('testDataSamples', rel, '检出 samples.json 模拟样例文件');
    if (/(?:^|\/)compression-report\.json$/.test(rel)) record('previewAssetCompression', rel, '检出预览压缩报告');
    const isScanned = HTML_FILE.test(rel) || CONFIG_FILE.test(rel) || rel === 'assets/manifest.json';
    if (!isScanned || !existsSync(join(distRoot, rel))) continue;
    const stat = lstatSync(join(distRoot, rel));
    if (!stat.isFile()) continue;
    scanned.push(rel);
    const text = readFileSync(join(distRoot, rel), 'utf8');
    if (QA_SHELL_TEXT.test(text)) record('qaPreviewShell', rel, '正文/配置残留 QA 预览壳标记');
    for (const match of findPreviewSwitchViolations(text)) {
      if (match.rule.includes('previewMode') || match.rule.includes('data-preview-mode')) {
        record('previewMode', rel, '预览免检开关未关闭：' + match.detail);
      } else {
        record('previewBypassInputValidation', rel, '预览免检开关未关闭：' + match.detail);
      }
    }
    if (/(?:\\?["']?)testData(?:\\?["']?)\s*(?::|=(?!=))\s*true\b/.test(text)) {
      record('testDataSamples', rel, '配置/正文启用 testData 模拟数据');
    }
    if (rel === 'assets/manifest.json' && /"pCompressed"\s*:/.test(text)) {
      record('previewAssetCompression', rel, '素材清单带预览压缩标记 pCompressed');
    }
  }

  const switches = [
    {
      id: 'qaPreviewShell',
      label: 'QA 预览壳（qa-preview / qa-shell / worker）',
      previewValue: 'present',
      releaseValue: 'absent',
      verified: evidenceFor.qaPreviewShell.length === 0,
      evidence: evidenceFor.qaPreviewShell.length ? evidenceFor.qaPreviewShell : ['正式交付目录未检出 QA 预览壳或预览 worker 模板'],
    },
    {
      id: 'previewMode',
      label: '预览模式开关 previewMode',
      previewValue: 'true',
      releaseValue: 'false',
      verified: evidenceFor.previewMode.length === 0,
      evidence: evidenceFor.previewMode.length ? evidenceFor.previewMode : ['所有 HTML 与 js/config*.js 的 previewMode 均未启用'],
    },
    {
      id: 'previewBypassInputValidation',
      label: '预览跳过输入校验开关 previewBypassInputValidation',
      previewValue: 'true',
      releaseValue: 'false',
      verified: evidenceFor.previewBypassInputValidation.length === 0,
      evidence: evidenceFor.previewBypassInputValidation.length ? evidenceFor.previewBypassInputValidation : ['所有 HTML 与 js/config*.js 均未启用跳过输入校验开关'],
    },
    {
      id: 'testDataSamples',
      label: '模拟样例数据 testData / samples.json',
      previewValue: 'enabled',
      releaseValue: 'disabled',
      verified: evidenceFor.testDataSamples.length === 0,
      evidence: evidenceFor.testDataSamples.length ? evidenceFor.testDataSamples : ['正式交付清单不含 samples.json，HTML/配置未启用 testData'],
    },
    {
      id: 'previewAssetCompression',
      label: '预览压缩资产（P 压缩标记）',
      previewValue: 'compressed',
      releaseValue: 'full-resolution',
      verified: evidenceFor.previewAssetCompression.length === 0,
      evidence: evidenceFor.previewAssetCompression.length ? evidenceFor.previewAssetCompression : ['assets/manifest.json 无 pCompressed 预览压缩标记，清单不含压缩报告'],
    },
  ];

  return {
    schema: MODE_DIFF_SCHEMA,
    strictValidationEnforced: violations.length === 0,
    violations,
    switches,
    scannedFiles: scanned.sort(),
  };
}

export function formatModeSwitchDiffMarkdown(diff) {
  const lines = [
    '# 正式交付开关差异清单',
    '',
    '- 契约：`' + (diff?.schema ?? MODE_DIFF_SCHEMA) + '`',
    '- 严格校验强制生效：' + (diff?.strictValidationEnforced === true ? '是（true）' : '否（false）'),
    '- 违规项：' + (diff?.violations?.length ?? 0),
    '',
    '| 开关 | 预览态 | 正式交付 | 已核验 | 证据 |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const row of diff?.switches ?? []) {
    const evidence = (row.evidence ?? []).map((item) => String(item).replaceAll('|', '\\|').replace(/\r?\n/g, ' ')).join('；');
    lines.push('| ' + row.id + '（' + String(row.label).replaceAll('|', '\\|') + '） | ' + row.previewValue + ' | ' + row.releaseValue + ' | ' + (row.verified ? '通过' : '未通过') + ' | ' + evidence + ' |');
  }
  lines.push('', '## 校验结论', '');
  if (diff?.strictValidationEnforced === true && !(diff?.violations?.length)) {
    lines.push('全部预览免检开关处于关闭状态，未检出 QA 预览壳或测试样例残留，可进入正式交付。');
  } else {
    lines.push('阻断：检出以下预览态开关未关闭或残留项，必须清理后重新验收。');
    for (const violation of diff?.violations ?? []) {
      lines.push('- ' + (violation.file ?? '(未知文件)') + '：' + (violation.reason ?? '') + (violation.switch ? '（' + violation.switch + '）' : ''));
    }
  }
  lines.push('');
  return lines.join('\n');
}
