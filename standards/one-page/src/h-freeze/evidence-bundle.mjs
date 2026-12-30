import { dirname, join } from 'node:path';
import { checkHandoff, HANDOFF_CONSUMER, PACK_FILES } from '../handoff-check.mjs';
import { json, plainPath } from '../xdsite/build-preview-site.mjs';
import { readRegular } from '../c-check/evidence.mjs';
import { parseConfig } from '../e-multilang/locale-html.mjs';
import { need } from '../e-multilang/e-check.mjs';
import { buildModeSwitchDiff, formatModeSwitchDiffMarkdown } from '../g-package/mode-diff.mjs';
import { scanPrivacyAndSensitivity } from '../g-package/privacy-scan.mjs';

export function freezeEvidence(options, checked, round, previous, zipHash) {
  const { manifest,record,dist } = checked;
  const upstream = checkHandoff({ pack:options.handoffPack,expectVersion:options.handoffVersion,
    scopeVersion:options.scopeVersion,consumerContract:options.consumerContract ?? HANDOFF_CONSUMER },{includePayloads:true});
  need(upstream.ok,'B3 留档不可用');
  const read = (path) => JSON.parse(readRegular(dirname(plainPath(path)), 'stage-record.json'));
  const approval = read(options.approval);
  const trace = { schema:'onepage-h-trace/v1',project:manifest.source.project,languages:manifest.source.languages,
    A:upstream.manifest.upstream.a,B:{ ...upstream.manifest.upstream,b3:read(join(options.handoffPack,'stage-record.json')) },
    C:{ c1:read(join(options.assetsPack,'stage-record.json')),page:read(join(options.pagePack,'stage-record.json')),check:read(options.check) },
    D:approval,E:options.eRecord ? read(options.eRecord) : {status:'skipped',reason:'single-language'},
    F:options.fRecord ? read(options.fRecord) : {status:'skipped',reason:'single-language'},
    xdsite:options.skipXdsite ? manifest.gate : { record:read(options.xdsiteRecord),
      previewUrl:JSON.parse(readRegular(dirname(options.xdsiteRecord),'xdsite-stakeholder-approved.json')).previewUrl },
    G:record,H:{ slug:options.slug,version:options.version,round,zipSha256:zipHash } };
  const config = parseConfig(readRegular(dist,'js/config.js').toString('utf8'));
  const manifestFiles = manifest.files && typeof manifest.files === 'object' && !Array.isArray(manifest.files) ? manifest.files : {};
  const modeSwitchDiff = buildModeSwitchDiff(dist, manifestFiles);
  const privacyAudit = scanPrivacyAndSensitivity(dist, Object.keys(manifestFiles).length ? manifestFiles : undefined);
  need(privacyAudit.ok === true, 'H 冻结前隐私与敏感词扫描未通过：' + privacyAudit.hits.slice(0, 5).map((hit) => hit.file + ':' + hit.category).join('；'));
  need(modeSwitchDiff.strictValidationEnforced === true, 'H 冻结前正式交付开关校验未通过：' + modeSwitchDiff.violations.slice(0, 5).map((row) => row.file + ':' + row.reason).join('；'));
  const todos = JSON.parse(upstream.payloads.get(PACK_FILES.todos));
  const missing = manifest.missing;
  const details = { links:config.links,languageUrls:config.languageUrls,social:config.social,api:config.dataUrl,components:config.components,todos };
  const fence = (value) => JSON.stringify(value,null,2).replaceAll('\x60','\\u0060').replaceAll('<','\\u003c');
  const heading = missing.length ? '<h1 style="color:#b00020">🔴 R243 缺件警示</h1>\n\n' + missing.map(row => '- ' + fence(row).replaceAll('\n',' ')).join('\n') + '\n\n' : '';
  const files = new Map([
    ['trace-chain.json',json(trace)],
    ['checksums.sha256',Buffer.from(Object.keys(manifest.files).sort().map(path => manifest.files[path].sha256 + '  ' + path).join('\n') + '\n')],
    ['zip.sha256',Buffer.from(zipHash + '  ' + options.slug + '-' + options.version + '.zip\n')],
    ['dev-todos.md',Buffer.from(heading + '# 开发交接待办\n\n设计侧静态交付完成 ≠ 正式上线。\n\n~~~json\n' + fence(details) + '\n~~~\n')],
    ['mode-switch-diff.json',json(modeSwitchDiff)],
    ['mode-switch-diff.md',Buffer.from(formatModeSwitchDiffMarkdown(modeSwitchDiff))],
    ['privacy-audit.json',json(privacyAudit)],
  ]);
  if (previous) {
    const old = previous.files;
    const current = manifest.files;
    const paths = [...new Set([...Object.keys(old),...Object.keys(current)])].sort();
    const change = paths.flatMap(path => !Object.hasOwn(old,path) ? ['新增 ' + path] : !Object.hasOwn(current,path) ? ['删除 ' + path]
      : old[path].sha256 !== current[path].sha256 ? ['修改 ' + path] : []);
    files.set('changelog-from-' + previous.version + '.md',Buffer.from('# 与 ' + previous.version + ' 的差异\n\n' + (change.length ? change.map(row => '- ' + row).join('\n') : '文件字节无变化。') + '\n'));
  }
  return files;
}
