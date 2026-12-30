import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { formatChecksumsSha256, verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { fileHashes } from '../e-multilang/e-check.mjs';
import { byteDigest } from '../handoff-check.mjs';
import { sha256Hex } from '../canonical.mjs';
import { auditCleanliness } from '../g-package/cleanliness-audit.mjs';
import { buildModeSwitchDiff, formatModeSwitchDiffMarkdown } from '../g-package/mode-diff.mjs';
import { scanPrivacyAndSensitivity } from '../g-package/privacy-scan.mjs';
import { packZip } from './zip-pack.mjs';
import { verifyZip } from './zip-verify.mjs';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION = /^v[1-9]\d{0,5}\.(0|[1-9]\d{0,5})$/;
const EXCLUDED_BASENAMES = new Set(['worker-template.js', 'site-manifest.json', 'xdsite-manifest.json', 'samples.json', '.DS_Store', 'Thumbs.db']);
const jsonBytes = (value) => Buffer.from(JSON.stringify(value, null, 2) + '\n');

function physicalPath(value) {
  let ancestor = resolve(value);
  const missing = [];
  for (;;) {
    try { lstatSync(ancestor); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || ancestor === dirname(ancestor)) throw error;
      missing.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
  const physical = realpathSync(ancestor);
  return join(physical, ...missing);
}

function containsPath(parent, child) {
  const offset = relative(parent, child);
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
}

function overlaps(a, b) {
  return a === b || containsPath(a, b) || containsPath(b, a);
}

function walk(root, prefix = '') {
  const out = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const rel = prefix ? prefix + '/' + name : name;
    const stat = lstatSync(join(root, rel));
    if (stat.isSymbolicLink()) throw new Error('正式交付清洗不接受符号链接：' + rel);
    if (stat.isDirectory()) out.push(...walk(root, rel));
    else if (stat.isFile()) out.push(rel);
    else throw new Error('正式交付清洗只接受普通文件与目录：' + rel);
  }
  return out;
}

function isExcluded(rel) {
  const segments = rel.split('/');
  if (segments.some((part) => part === 'qa-preview' || part === 'qa-shell')) return true;
  return EXCLUDED_BASENAMES.has(basename(rel));
}

function cleanHtml(path, rel, strippedArtifacts) {
  let text = readFileSync(path, 'utf8');
  const before = text;
  const script = /<script\b[^>]*(?:qa-preview|qa-shell|xdsite-toolbar|worker-template\.js)[^>]*>[\s\S]*?<\/script\s*>/gi;
  const scriptInline = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
  text = text.replace(script, (match) => {
    strippedArtifacts.push({ action: 'stripped-tag', path: rel, detail: match.slice(0, 160) });
    return '';
  });
  text = text.replace(scriptInline, (match) => {
    if (!/qa-preview|qa-shell|xdsite-toolbar|worker-template\.js|window\.__QA_PREVIEW__|data-qa-preview/i.test(match)) return match;
    strippedArtifacts.push({ action: 'stripped-tag', path: rel, detail: match.slice(0, 160) });
    return '';
  });
  text = text.replace(/<link\b[^>]*(?:qa-preview|qa-shell|xdsite-toolbar|worker-template\.js)[^>]*\/?>/gi, (match) => {
    strippedArtifacts.push({ action: 'stripped-tag', path: rel, detail: match.slice(0, 160) });
    return '';
  });
  const attrs = /\s+(data-preview-mode|data-preview-bypass-validation|data-validation-bypassed)\s*=\s*(?:"true"|'true'|true)(?=[\s>])/gi;
  for (const match of [...text.matchAll(attrs)]) {
    strippedArtifacts.push({ action: 'reset-preview-switch', path: rel, detail: match[0].trim() + '（移除）' });
  }
  text = text.replace(attrs, '');
  if (text !== before) writeFileSync(path, text);
}

function cleanConfigScript(path, rel, strippedArtifacts) {
  let text = readFileSync(path, 'utf8');
  const before = text;
  const assign = /((?:\\?["'])?)(previewMode|previewBypassInputValidation|bypassInputValidation)((?:\\?["'])?)(\s*)(:|=(?!=))(\s*)true\b/g;
  text = text.replace(assign, (match, leftQuote, key, rightQuote, beforeDelimiter, delimiter, afterDelimiter) => {
    const replacement = (leftQuote || '') + key + (rightQuote || '') + beforeDelimiter + delimiter + afterDelimiter + 'false';
    strippedArtifacts.push({ action: 'reset-preview-switch', path: rel, detail: match + ' -> ' + replacement });
    return replacement;
  });
  if (text !== before) writeFileSync(path, text);
}

export function buildCleanDeliveryBundle({ sourceDir, outputDir, slug, version = 'v1.0', allowEmails = [] }) {
  if (!SLUG.test(slug ?? '')) throw new Error('slug 无效（需小写字母数字与连字符，例如 project-demo）');
  if (!VERSION.test(version ?? '')) throw new Error('version 无效（例如 v1.0）');
  const source = resolve(sourceDir);
  const output = resolve(outputDir);
  if (!existsSync(source) || !lstatSync(source).isDirectory() || lstatSync(source).isSymbolicLink()) {
    throw new Error('源目录不存在或不是普通目录：' + sourceDir);
  }
  const targetPack = join(output, slug + '-' + version);
  if (existsSync(targetPack)) throw new Error('禁止覆写已存在的交付版本：' + targetPack);

  const productDir = join(source, 'assets', 'product');
  const contentRoot = existsSync(productDir) && lstatSync(productDir).isDirectory() ? productDir : source;
  const sourcePhysical = physicalPath(source);
  const contentPhysical = physicalPath(contentRoot);
  const outputPhysical = physicalPath(output);
  const targetPhysical = join(outputPhysical, slug + '-' + version);
  if ([sourcePhysical, contentPhysical].some((item) => item === outputPhysical || containsPath(item, outputPhysical) || containsPath(outputPhysical, item))) {
    throw new Error('正式交付输出目录不得与源目录重叠或互相包含：' + outputDir);
  }
  if ([sourcePhysical, contentPhysical].some((item) => overlaps(item, targetPhysical))) {
    throw new Error('正式交付版本目录不得与源目录重叠或互相包含：' + targetPack);
  }
  mkdirSync(output, { recursive: true });
  const packRoot = mkdtempSync(join(output, '.clean-delivery-'));
  const distDir = join(packRoot, slug + '-' + version);
  const allowList = Array.isArray(allowEmails) ? allowEmails : String(allowEmails ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  const strippedArtifacts = [];
  try {
    mkdirSync(distDir);
    for (const rel of walk(contentRoot)) {
      if (isExcluded(rel)) {
        strippedArtifacts.push({ action: 'excluded', path: rel, reason: '预览壳/留档/系统文件' });
        continue;
      }
      const bytes = readFileSync(join(contentRoot, rel));
      const target = join(distDir, rel);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, bytes);
    }
    if (contentRoot !== source) {
      const manifestPath = join(distDir, 'assets/manifest.json');
      if (existsSync(manifestPath)) {
        const raw = readFileSync(manifestPath, 'utf8');
        const manifest = JSON.parse(raw);
        if (Array.isArray(manifest.retained)) {
          const kept = [];
          for (const row of manifest.retained) {
            const rel = row && typeof row === 'object' ? row.path : undefined;
            if (typeof rel === 'string' && rel && !existsSync(join(distDir, rel))) {
              strippedArtifacts.push({ action: 'pruned-manifest-retained', path: rel, detail: 'manifest.retained:' + rel });
            } else {
              kept.push(row);
            }
          }
          if (kept.length !== manifest.retained.length) {
            manifest.retained = kept;
            if (Object.hasOwn(manifest, 'version')) {
              delete manifest.version;
              manifest.version = sha256Hex(manifest);
            }
            writeFileSync(manifestPath, JSON.stringify(manifest));
          }
        }
      }
    }
    for (const rel of walk(distDir)) {
      const path = join(distDir, rel);
      if (/\.html?$/i.test(rel)) cleanHtml(path, rel, strippedArtifacts);
      else if (/(?:^|\/)js\/config[^/]*\.js$/i.test(rel)) cleanConfigScript(path, rel, strippedArtifacts);
    }
    strippedArtifacts.sort((left, right) => left.path.localeCompare(right.path) || left.action.localeCompare(right.action));

    const files = fileHashes(distDir);
    verifyDeliveryFiles(distDir, files, { label: '正式交付清洗后成品目录' });
    const audit = auditCleanliness(distDir, files, { allowEmails: allowList });
    const privacy = scanPrivacyAndSensitivity(distDir, files, { allowEmails: allowList });
    const modeSwitchDiff = buildModeSwitchDiff(distDir, files);
    if (audit.problems.length || privacy.ok !== true || modeSwitchDiff.strictValidationEnforced !== true) {
      const privacyProblems = privacy.hits.map((hit) => ({ file: hit.file, reason: hit.category + '：' + hit.detail }));
      const problems = [...audit.problems, ...privacyProblems, ...modeSwitchDiff.violations.map((row) => ({ file: row.file, reason: row.reason }))];
      const reasonParts = [];
      if (audit.problems.length) reasonParts.push('干净度审计失败 ' + audit.problems.length + ' 项');
      if (privacy.ok !== true) reasonParts.push('隐私/敏感词扫描命中 ' + privacy.hitCount + ' 项');
      if (modeSwitchDiff.strictValidationEnforced !== true) reasonParts.push('预览免检开关未关闭 ' + modeSwitchDiff.violations.length + ' 项');
      return {
        status: 'blocked',
        reason: reasonParts.join('；'),
        problems,
        privacy,
        modeSwitchDiff,
        strippedArtifacts,
      };
    }

    const zipPath = join(packRoot, slug + '-' + version + '.zip');
    packZip(distDir, files, zipPath);
    const zipBytes = readFileSync(zipPath);
    const zipSha256 = byteDigest(zipBytes);
    const extractDir = join(packRoot, '.extract-check');
    mkdirSync(extractDir);
    verifyZip(zipBytes, files, extractDir);
    verifyDeliveryFiles(extractDir, files, { label: '正式交付 ZIP 解压核验目录' });
    rmSync(extractDir, { recursive: true, force: true });

    const evidenceDir = join(packRoot, 'handoff-evidence');
    mkdirSync(evidenceDir);
    const manifestBody = {
      schema: 'onepage-clean-delivery/v1',
      slug,
      version,
      files,
      zipSha256,
      privacy: { ok: privacy.ok, hitCount: privacy.hitCount, scannedFiles: privacy.scannedFiles.length },
      modeSwitch: { strictValidationEnforced: modeSwitchDiff.strictValidationEnforced, violations: modeSwitchDiff.violations },
      strippedArtifacts,
    };
    const evidenceFiles = new Map([
      ['checksums.sha256', formatChecksumsSha256(files)],
      ['zip.sha256', Buffer.from(zipSha256 + '  ' + slug + '-' + version + '.zip\n')],
      ['mode-switch-diff.json', jsonBytes(modeSwitchDiff)],
      ['mode-switch-diff.md', Buffer.from(formatModeSwitchDiffMarkdown(modeSwitchDiff))],
      ['privacy-audit.json', jsonBytes(privacy)],
      ['delivery-manifest.json', jsonBytes(manifestBody)],
    ]);
    for (const [name, bytes] of evidenceFiles) writeFileSync(join(evidenceDir, name), bytes, { flag: 'wx' });

    if (existsSync(targetPack)) throw new Error('禁止覆写已存在的交付版本：' + targetPack);
    renameSync(packRoot, targetPack);
    return {
      status: 'pass',
      pack: targetPack,
      dist: join(targetPack, slug + '-' + version),
      zip: join(targetPack, slug + '-' + version + '.zip'),
      evidence: join(targetPack, 'handoff-evidence'),
      files,
      privacy,
      modeSwitchDiff,
      strippedArtifacts,
      zipSha256,
    };
  } finally {
    rmSync(packRoot, { recursive: true, force: true });
  }
}

export function main(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        source: { type: 'string' },
        output: { type: 'string' },
        slug: { type: 'string' },
        version: { type: 'string' },
        'allow-emails': { type: 'string', multiple: true },
        help: { type: 'boolean' },
      },
    });
    if (values.help) {
      console.log('delivery:clean --source <目录> --output <目录> --slug <名称> [--version v1.0] [--allow-emails a@b.com,...]');
      return 0;
    }
    const allowEmails = (values['allow-emails'] ?? []).flatMap((item) => String(item).split(',')).map((item) => item.trim()).filter(Boolean);
    const result = buildCleanDeliveryBundle({
      sourceDir: values.source,
      outputDir: values.output,
      slug: values.slug,
      version: values.version ?? 'v1.0',
      allowEmails,
    });
    console.log(JSON.stringify(result));
    return result.status === 'pass' ? 0 : 1;
  } catch (error) {
    console.error(JSON.stringify({ status: 'blocked', reason: error.message }));
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
