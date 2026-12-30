import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { textMachinePath } from './cleanliness-audit.mjs';

export const PRIVACY_SCHEMA = 'onepage-privacy-audit/v1';
const TEXT_FILE = /\.(?:html?|css|m?js|svg|json|md|txt)$/i;

const QA_PATH = /qa-preview|qa-shell|xdsite-toolbar|worker-template\.js/i;
const QA_CONTENT = [
  [/\/qa-preview\//, 'content:/qa-preview/'],
  [/(?<!\/)qa-preview\//, 'content:qa-preview/'],
  [/\/api\/qa-comments/, 'content:/api/qa-comments'],
  [/xdsite-toolbar/, 'content:xdsite-toolbar'],
  [/window\.__QA_PREVIEW__/, 'content:window.__QA_PREVIEW__'],
  [/data-qa-preview/, 'content:data-qa-preview'],
  [/worker-template\.js/, 'content:worker-template.js'],
];
const PREVIEW_ASSIGN = /(?:\\?["']?)(previewMode|previewBypassInputValidation|bypassInputValidation)(?:\\?["']?)\s*(?::|=(?!=))\s*true\b/g;
const PREVIEW_ATTR = /\b(data-preview-mode|data-preview-bypass-validation|data-validation-bypassed)\s*=\s*["']?true["']?/gi;
const EMAIL = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const INTERNAL_URLS = [
  [/https?:\/\/[^\s"'<>]*\.workers\.xd\.team\b/gi, 'workers-xd-team'],
  [/https?:\/\/(?:www\.)?figma\.com\/(?:design|file)\//gi, 'figma'],
  [/https?:\/\/[^\s"'<>]*\.(?:feishu\.cn|larkoffice\.com)\//gi, 'feishu'],
];
const SECRET_TOKENS = [
  [/ghp_[A-Za-z0-9]{20,}/g, 'github-pat-classic'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, 'github-pat-fine-grained'],
  [/figd_[A-Za-z0-9_-]{10,}/g, 'figma-token'],
  [/(?<![A-Za-z0-9_-])sk-(?:(?:proj|live|test|ant)-[A-Za-z0-9_-]{16,}|[A-Za-z0-9]{20,})/g, 'openai-style-key'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, 'slack-token'],
  [/AKIA[0-9A-Z]{16}/g, 'aws-access-key'],
  [/AIza[0-9A-Za-z_-]{35}/g, 'google-api-key'],
  [new RegExp('-----' + 'BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE ' + 'KEY-----', 'g'), 'private-key'],
  [/\bBearer\s+[A-Za-z0-9._-]{16,}/g, 'bearer-token'],
  [/(?:\\?["']?)(api[_-]?key|access[_-]?token|secret[_-]?key|auth[_-]?token|private[_-]?token)(?:\\?["']?)\s*[:=]\s*\\?["'][^"'\\\s]{8,}\\?["']/gi, 'credential-assignment'],
];
const TEST_DATA = /(?:\\?["']?)testData(?:\\?["']?)\s*(?::|=(?!=))\s*true\b/g;
const DEBUG_MARKER = /\b(?:TODO_REMOVE|FIXME_DEBUG|DEBUG_PREVIEW_ONLY)\b/g;

function walkFiles(root, prefix = '') {
  const out = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const rel = prefix ? prefix + '/' + name : name;
    const stat = lstatSync(join(root, rel));
    if (stat.isSymbolicLink()) throw new Error('隐私扫描不接受符号链接：' + rel);
    if (stat.isDirectory()) out.push(...walkFiles(root, rel));
    else if (stat.isFile()) out.push(rel);
  }
  return out;
}

export function findPreviewSwitchViolations(text) {
  const found = [];
  for (const match of text.matchAll(PREVIEW_ASSIGN)) {
    found.push({ rule: 'assignment:' + match[1], detail: match[0] });
  }
  for (const match of text.matchAll(PREVIEW_ATTR)) {
    found.push({ rule: 'attribute:' + match[1].toLowerCase(), detail: match[0] });
  }
  return found;
}

export function scanPrivacyAndSensitivity(root, expectedFiles, options = {}) {
  const paths = expectedFiles && typeof expectedFiles === 'object' && !Array.isArray(expectedFiles)
    ? Object.keys(expectedFiles).sort()
    : walkFiles(root).sort();
  for (const rel of paths) {
    const stat = lstatSync(join(root, rel));
    if (stat.isSymbolicLink()) throw new Error('隐私扫描不接受符号链接：' + rel);
    if (!stat.isFile()) throw new Error('隐私扫描只接受普通文件：' + rel);
  }
  const expectedMap = Object.fromEntries(paths.map((rel) => [rel, true]));
  const allowEmails = new Set((options.allowEmails ?? []).map((email) => String(email).toLowerCase()));
  const hits = [];
  const push = (file, category, rule, detail) => hits.push({ file, category, rule, detail });

  for (const rel of paths) {
    if (QA_PATH.test(rel)) {
      push(rel, 'qa-preview', 'path', '路径命中 QA 预览壳：' + rel);
    }
    const bytes = readFileSync(join(root, rel));
    const text = bytes.toString('utf8');
    const isText = TEXT_FILE.test(rel) || !bytes.includes(0);

    if (isText) {
      for (const [pattern, detail] of QA_CONTENT) {
        if (pattern.test(text)) push(rel, 'qa-preview', 'content', detail);
      }
      for (const item of findPreviewSwitchViolations(text)) {
        push(rel, 'preview-switch', item.rule, item.detail);
      }
      if (TEXT_FILE.test(rel) && textMachinePath(text, rel, expectedMap)) {
        push(rel, 'machine-path', 'text-machine-path', '文本含本机绝对路径');
      }
      if (!rel.endsWith('.license.txt')) {
        for (const match of text.matchAll(EMAIL)) {
          if (/\.(?:png|jpe?g|webp|gif|svg|avif|ico|bmp|mp4|webm|mp3|wav|woff2?|ttf|otf|css|m?js|json|html?|map)$/i.test(match[0])) continue;
          if (allowEmails.has(match[0].toLowerCase())) continue;
          push(rel, 'personal-account', 'email', match[0]);
        }
      }
      for (const [pattern, label] of INTERNAL_URLS) {
        for (const match of text.matchAll(pattern)) {
          push(rel, 'internal-url', label, match[0]);
        }
      }
      for (const [pattern, label] of SECRET_TOKENS) {
        for (const match of text.matchAll(pattern)) {
          let detail;
          if (label === 'credential-assignment') {
            const key = /^\s*(?:\\?["'])?([A-Za-z0-9_-]+)/.exec(match[0])?.[1] ?? 'credential';
            detail = key + ': [REDACTED]';
          } else {
            detail = match[0].slice(0, 4) + '…[REDACTED]';
          }
          push(rel, 'secret-token', label, detail);
        }
      }
      for (const match of text.matchAll(TEST_DATA)) {
        push(rel, 'test-trace', 'test-data-samples', match[0]);
      }
      for (const match of text.matchAll(DEBUG_MARKER)) {
        push(rel, 'test-trace', 'debug-marker', match[0]);
      }
    }
  }
  return {
    schema: PRIVACY_SCHEMA,
    ok: hits.length === 0,
    scannedFiles: paths,
    hitCount: hits.length,
    hits,
  };
}
