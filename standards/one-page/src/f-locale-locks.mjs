import { basename, dirname } from 'node:path';
import { readRegular } from './c-check/evidence.mjs';
import { byteDigest } from './handoff-check.mjs';
import { checkEEntry, equal, need } from './e-multilang/e-check.mjs';
import { checkedLocale } from './e-multilang/locale-copy-audit.mjs';
import { localeSelector } from './e-multilang/locale-css-fit.mjs';

export const LOCK_SCHEMA = 'onepage-f-locale-locks/v1';
const start = '/* localeOverrides:start */';
const finish = '/* localeOverrides:end */';
const properties = {
  'font-size': /^(?:1[2-9]|[2-9][0-9]|1[0-9]{2})(?:\.\d{1,2})?px$/,
  'line-height': /^(?:[1-2](?:\.\d{1,2})?|3)$/,
  'letter-spacing': /^-?[0-4](?:\.\d{1,2})?px$/,
  'text-align': /^(?:left|right|center|start|end)$/,
  'white-space': /^(?:normal|pre-wrap)$/,
};

export function lockRule(row, meta, targets) {
  need(row && equal(Object.keys(row).sort(), ['declarations','domId','end','lang','module','nodeId']) && targets.includes(row.lang), '手调超出目标语范围');
  const matches = meta.nodes.filter((node) => node.domId === row.domId && node.end === row.end && node.module === row.module
    && node.nodeId === row.nodeId && node.text?.trim());
  need(matches.length === 1, '手调对象失效或不唯一');
  const entries = Object.entries(row.declarations ?? {}).sort(([left], [right]) => left.localeCompare(right));
  need(entries.length && entries.every(([property, value]) => Object.hasOwn(properties, property) && typeof value === 'string' && properties[property].test(value)), '手调属性或值不在白名单');
  return { selector:localeSelector(checkedLocale(row.lang), row.domId), declarations:entries.map(([key, value]) => key + ':' + value).join(';') };
}

export function mergeLocks(css, rows, meta, targets) {
  const rules = rows.map((row) => lockRule(row, meta, targets));
  need(new Set(rules.map(({ selector }) => selector)).size === rules.length, '手调对象重复或冲突');
  const first = css.indexOf(start);
  const last = css.indexOf(finish);
  need(first === -1 && last === -1 || first >= 0 && last > first && css.lastIndexOf(start) === first && css.lastIndexOf(finish) === last, '锁区边界非法');
  const old = first < 0 ? '' : css.slice(first + start.length,last);
  for (const { selector } of rules) need(![...old.matchAll(/([^{}]+)\{/g)].some(([, existing]) => existing.trim() === selector), '手调与 D 既有锁冲突');
  const content = '\n' + rules.map(({ selector, declarations }) => selector + '{' + declarations + '}').join('\n') + '\n';
  return first < 0 ? css + '\n' + start + content + finish + '\n' : css.slice(0,last) + content + css.slice(last);
}

export function previousLocaleLocks(options, { meta, targets, inputs, b3 }) {
  const { localeLocks, localeLocksSha256, previousE, previousEVersion, scopeVersion } = options;
  if ([localeLocks,localeLocksSha256,previousE,previousEVersion].every((value) => value === undefined)) return (css) => css;
  need(localeLocks && localeLocksSha256 && previousE && previousEVersion, '需要完整的旧 E 与 F 锁交接');
  const previous = checkEEntry(previousE, { expectedStage:'E', expectedOutputVersion:previousEVersion,scopeVersion, check:options.check, b3, meta, targets });
  need(previous.ok, previous.reason);
  const bytes = readRegular(dirname(localeLocks), basename(localeLocks));
  need(byteDigest(bytes) === localeLocksSha256, 'F 手调文件摘要不匹配');
  const lock = JSON.parse(bytes);
  need(lock.schema === LOCK_SCHEMA && lock.eVersion === previousEVersion && lock.eDigest === previous.record.output.digest
    && equal(lock.d,inputs[0]) && equal(previous.manifest.inputs,inputs) && equal(previous.manifest.targets,targets)
    && Array.isArray(lock.rows) && lock.rows.length, 'F 手调来源、D 凭证或语言范围不匹配');
  return (css) => mergeLocks(css,lock.rows,meta,targets);
}
