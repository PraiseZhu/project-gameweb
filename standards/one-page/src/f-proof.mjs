import { basename, dirname } from 'node:path';
import { assertSeparated, readRegular } from './c-check/evidence.mjs';
import { sha256Hex } from './canonical.mjs';
import { byteDigest, isDigest } from './handoff-check.mjs';
import { checkEEntry, checkInputs, E_BROWSER_RULE, E_KIND, equal, need, readJson } from './e-multilang/e-check.mjs';
import { applyStripRecord } from './f-strip-lang.mjs';

export const F_KIND = 'f-design-approved';
export const F_FILE = 'f-design-approved.json';
export const F_SCHEMA = 'onepage-f-design-approved/v1';

export function readBound(path, digest) {
  need(path && isDigest(digest), '必须提供外置文件与 SHA-256');
  const bytes = readRegular(dirname(path),basename(path));
  need(byteDigest(bytes) === digest, '外置文件 SHA-256 不一致');
  return { bytes, value:JSON.parse(bytes) };
}

export function verifyBrowserEvidence(root, targets, meta) {
  const reportBytes = readRegular(root,'browser-checks.json');
  const report = JSON.parse(reportBytes);
  const index = readJson(root,'browser-screenshots.json');
  need(index.rule === E_BROWSER_RULE && index.reportSha256 === byteDigest(reportBytes)
    && equal(Object.keys(report).sort(), [...targets].sort()) && Array.isArray(index.screenshots)
    && index.screenshots.length === targets.length * meta.ends.length, 'E 浏览器规则、报告或截图索引缺损');
  for (const lang of targets) for (const end of meta.ends) {
    const [width,height] = end === 'pc' ? [1280,720] : [320,568];
    const shot = index.screenshots.find((row) => row.lang === lang && row.end === end);
    const path = 'browser-screenshots/' + lang + '-' + end + '.png';
    need(shot?.path === path && shot.width === width && shot.height === height
      && meta.nodes.some((node) => node.role === 'sec' && node.end === end && node.domId === shot.state)
      && Array.isArray(report[lang]) && report[lang].some((row) => row.end === end && row.width === width && row.height === height && row.state === shot.state)
      && report[lang].every((row) => Array.isArray(row.rows) && row.rows.every(({ fontLoaded, overflow, occluded }) => fontLoaded === true && overflow === false && occluded === false)), 'E 截图未绑定最终通过的语言/视口/状态');
    const bytes = readRegular(root,path);
    need(bytes.length >= 33 && bytes.subarray(0,8).toString('hex') === '89504e470d0a1a0a' && bytes.toString('ascii',12,16) === 'IHDR'
      && bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height && byteDigest(bytes) === shot.sha256, 'E 截图为空、尺寸不对或摘要漂移');
  }
  return index;
}

export function inspectF(options) {
  const upstream = checkInputs(options);
  const { meta, targets, inputs } = upstream;
  if (!targets.length) return { status:'skipped', reason:'D 已确认的范围没有目标外语' };
  need(options.eRecord, '缺 E 阶段记录');
  const checked = checkEEntry(options.eRecord,{ expectedStage:'E',expectedOutputVersion:options.eVersion,scopeVersion:options.scopeVersion });
  need(checked.ok,checked.reason);
  const { manifest, record } = checked;
  const root = dirname(options.eRecord);
  need(equal(manifest.inputs,inputs) && equal(manifest.targets,targets) && manifest.baseLanguage === meta.baseLanguage,
    'E 未绑定当前 D/B3/C1 或完整语言范围');
  for (const [path, hash] of Object.entries(meta.files)) if (path !== 'page/css/locales.css') {
    need(equal(manifest.files[path],hash),'E 基础成品漂移：' + path);
  }
  const languages = [meta.baseLanguage,...targets];
  need(equal(Object.keys(manifest.files).filter((path) => /^page\/[^/]+\.html$/.test(path)).sort(),languages.map((lang) => 'page/' + lang + '.html').sort()), '独立语言页缺损或超范围');
  const browser = verifyBrowserEvidence(root,targets,meta);
  const guide = readJson(root,'locale-guide.json');
  const adjustments = readJson(root,'locale-adjustments.json');
  need(equal(Object.keys(guide).sort(),[...targets].sort()) && equal(Object.keys(adjustments).sort(),[...targets].sort()),'E 导览范围不匹配');
  for (const lang of targets) need(['missingTranslations','missingImages','translationWarnings','adjustments'].every((key) => Array.isArray(guide[lang][key]))
    && equal(guide[lang].adjustments,adjustments[lang].adjustments),'E 四类导览缺损');
  const files = Object.fromEntries(Object.entries(manifest.files).filter(([path]) => path.startsWith('page/')));
  const binding = { scopeVersion:options.scopeVersion, languages, d:inputs[0], e:{ kind:E_KIND,version:manifest.version,digest:record.output.digest,
    scopeVersion:options.scopeVersion }, files, browserRule:browser.rule };
  const accepted = { status:'pass', root, binding, fingerprint:sha256Hex(binding), guide, meta, upstream, manifest };
  if (options.stripRecord !== undefined || options.stripVersion !== undefined) {
    need(options.stripRecord && isDigest(options.stripVersion),'需要完整的剥离凭证');
    return applyStripRecord(accepted,options.stripRecord,options.stripVersion);
  }
  return accepted;
}

export function requireGroupConfirmation(confirmation, accepted) {
  need(confirmation && equal(Object.keys(confirmation).sort(),['basis','designer','fingerprint','languages','schema'])
    && confirmation.schema === 'onepage-f-dialogue-confirmation/v1' && confirmation.fingerprint === accepted.fingerprint
    && equal(confirmation.languages,accepted.binding.languages)
    && ['basis','designer'].every((key) => typeof confirmation[key] === 'string' && confirmation[key].trim() && confirmation[key].length <= 300),
  '缺整组设计师对话确认，或确认未绑定当前语言及成品');
}

export function checkFApproved(recordPath, options) {
  try {
    const accepted = inspectF(options);
    const root = dirname(recordPath);
    need(accepted.status === 'pass' && options.expectedStage === 'F' && basename(recordPath) === 'stage-record.json'
      && isDigest(options.expectedOutputVersion),'缺 F 阶段、版本或多语成品');
    assertSeparated(root, accepted.root);
    const bytes = readRegular(root,F_FILE);
    const manifest = JSON.parse(bytes);
    const { version,...body } = manifest;
    const record = readJson(root,'stage-record.json');
    const { version:recordVersion,...fields } = record;
    const stored = readBound(root + '/confirmation.json',body.confirmationSha256);
    need(body.schema === F_SCHEMA && version === options.expectedOutputVersion && version === sha256Hex(body)
      && body.fingerprint === accepted.fingerprint && equal(body.binding,accepted.binding) && equal(body.confirmation,stored.value)
      && recordVersion === sha256Hex(fields) && fields.stage === 'F' && fields.result === 'pass'
      && equal(fields.inputs,[accepted.binding.d,accepted.binding.e])
      && equal(fields.output,{ kind:F_KIND,version,path:F_FILE,digest:byteDigest(bytes) }), 'F 签发凭证或上游已漂移');
    requireGroupConfirmation(stored.value,accepted);
    return { ok:true, manifest, record };
  } catch (error) { return { ok:false,reason:'F 验包失败：' + error.message }; }
}
