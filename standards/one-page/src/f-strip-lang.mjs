import { basename, dirname, posix } from 'node:path';
import { sha256Hex } from './canonical.mjs';
import { readRegular } from './c-check/evidence.mjs';
import { byteDigest } from './handoff-check.mjs';
import { equal, fileHashes, need } from './e-multilang/e-check.mjs';
import { checkedLocale } from './e-multilang/locale-copy-audit.mjs';

export const STRIP_FILE = 'f-strip-lang.json';

function references(path, bytes) {
  const source = bytes.toString();
  const results = new Set();
  const patterns = [/\b(?:src|href|poster|data-src|data-poster|data-video-src)="([^"<>]+)"/g,
    /url\(\s*["']?([^"')\s]+)["']?\s*\)/g, /["']((?:assets|css|js)\/[\w./-]+\.[a-z0-9]+)["']/gi];
  for (const [index, pattern] of patterns.entries()) for (const [,raw] of source.matchAll(pattern)) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(raw)) continue;
    const value = decodeURIComponent(raw.split(/[?#]/,1)[0]);
    if (!value) continue;
    const rootRelative = index === 2 || (!path.endsWith('.css') && index === 1);
    const target = posix.normalize(rootRelative ? 'page/' + value : posix.join(posix.dirname(path),value));
    need(!value.startsWith('/') && target.startsWith('page/'), '发现无法迁移的本地引用：' + raw);
    results.add(target);
  }
  return results;
}

export function projectStrip(accepted, removed) {
  const tag = checkedLocale(removed);
  need(accepted.binding.languages.slice(1).includes(removed), '只能移出当前外语');
  const files = new Map(Object.keys(accepted.binding.files).map((path) => {
    const bytes = readRegular(accepted.root,path);
    need(accepted.binding.files[path].sha256 === byteDigest(bytes),'剥离期间成品漂移：' + path);
    return [path,bytes];
  }));
  const html = 'page/' + removed + '.html';
  const cssPath = 'page/css/locales.css';
  const css = files.get(cssPath).toString();
  const escaped = tag.replaceAll('-', '\\-');
  const removedRules = new RegExp(
    '(?:(?:html:lang\\(' + escaped + '\\)|html\\[lang="' + escaped + '"\\])[^{}]*|@font-face(?=\\{font-family:locale-' + removed + '-))\\{[^{}]*\\}\\n?',
    'g',
  );
  const candidates = new Set(references(html,files.get(html)));
  for (const rule of css.matchAll(removedRules)) for (const path of references(cssPath,Buffer.from(rule[0]))) candidates.add(path);
  const nextCss = css.replace(removedRules,'');
  need(!nextCss.includes('html:lang(' + tag + ')') && !nextCss.includes('html[lang="' + tag + '"]'),'不能完整定位该语样式');
  files.set(cssPath,Buffer.from(nextCss));
  files.delete(html);
  for (const type of ['main','config']) {
    const path = 'page/js/' + type + '-' + removed + '.js';
    if (!files.has(path)) continue;
    for (const ref of references(path,files.get(path))) candidates.add(ref);
    files.delete(path);
  }
  const referenced = new Set();
  for (const [path,bytes] of files) if (/\.(?:html|css|js)$/.test(path)) for (const ref of references(path,bytes)) {
    need(files.has(ref),'剥离后有断链：' + path + ' → ' + ref);
    referenced.add(ref);
  }
  for (const path of candidates) if (/^page\/(?:assets\/|css\/font\/)/.test(path) && !referenced.has(path) && !accepted.meta.files[path]) {
    files.delete(path);
    if (path.startsWith('page/css/font/') && !accepted.meta.files[path + '.license.txt'] && !referenced.has(path + '.license.txt')) files.delete(path + '.license.txt');
  }
  return files;
}

export function stripBinding(accepted, removed, files) {
  return { ...accepted.binding, languages:accepted.binding.languages.filter((lang) => lang !== removed), removed,
    files:Object.fromEntries([...files].map(([path,bytes]) => [path,{ bytes:bytes.length,sha256:byteDigest(bytes) }])) };
}

export function applyStripRecord(accepted, recordPath, version) {
  const root = dirname(recordPath);
  need(basename(recordPath) === STRIP_FILE,'剥离记录文件名不符');
  const { version:actualVersion,...record } = JSON.parse(readRegular(root,STRIP_FILE));
  need(actualVersion === version && sha256Hex(record) === version && record.schema === 'onepage-f-strip-lang/v1'
    && record.source === accepted.fingerprint, '剥离凭证或原语言组不匹配');
  const bytes = readRegular(root,'strip-decision.json');
  need(byteDigest(bytes) === record.decisionSha256 && equal(JSON.parse(bytes),record.decision),'剥离决定摘要漂移');
  validateStripDecision(record.decision,accepted,record.removed);
  const files = projectStrip(accepted,record.removed);
  const binding = stripBinding(accepted,record.removed,files);
  const observed = fileHashes(root);
  delete observed[STRIP_FILE];
  delete observed['strip-decision.json'];
  need(equal(binding,record.binding) && equal(observed,binding.files),'剥离成品或清单漂移');
  const guide = Object.fromEntries(Object.entries(accepted.guide).filter(([lang]) => lang !== record.removed));
  if (binding.languages.length === 1) return { status:'skipped',reason:'移除后只剩 D 已批准的基础语', binding };
  return { ...accepted,root,binding,guide,fingerprint:sha256Hex(binding) };
}

export function validateStripDecision(decision, accepted, lang) {
  need(decision && equal(Object.keys(decision).sort(),['basis','fingerprint','lang','schema']) && decision.schema === 'onepage-f-strip-decision/v1'
    && decision.fingerprint === accepted.fingerprint && decision.lang === lang && typeof decision.basis === 'string' && decision.basis.trim(), '缺当前版本及语种的用户剥离决定');
}
