import { lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { byteDigest } from '../handoff-check.mjs';
import { fileHashes, equal, need } from '../e-multilang/e-check.mjs';

export function originalFiles(binding) {
  const files = Object.entries(binding.files);
  need(files.length && files.every(([path]) => path.startsWith('page/')), '原成品路径不合法');
  return Object.fromEntries(files.map(([path,hash]) => [path.slice(5),hash]));
}

export function deliveryReadme(languages,warnings) {
  const alert = warnings.length ? '<h1 style="color:#b00020">🔴 R243 缺件警示：本包仍含占位，不是正式上线版</h1>\n\n'
    + warnings.map(({ file,id,line,marker }) => '- ' + JSON.stringify({ file,id,line,marker }).replaceAll('<','\\u003c')).join('\n') + '\n\n' : '';
  return Buffer.from(alert + '# One Page 设计交付\n\n语言：' + languages.join('、') + '。\n\n通过静态 HTTP 服务打开各语言 HTML。设计交付不等于正式上线。\n');
}

export function put(root,path,bytes) {
  const target = join(root,path);
  mkdirSync(dirname(target),{ recursive:true });
  writeFileSync(target,bytes,{ flag:'wx' });
}

export function assembleDist(source,target,files) {
  for (const [path,hash] of Object.entries(files)) {
    const bytes = readRegular(source,path);
    need(bytes.length === hash.bytes && byteDigest(bytes) === hash.sha256,'原成品已漂移：' + path);
    put(target,path,bytes);
  }
  need(equal(fileHashes(target),files),'dist 复制未保持逐字节相等');
  return files;
}

export async function publishRound(parent,build) {
  const lock = join(parent,'.g-package-lock');
  mkdirSync(lock);
  try {
    const round = 1 + readdirSync(parent).reduce((max,name) => Math.max(max,Number(/^g-package\.r([1-9]\d*)$/.exec(name)?.[1] ?? 0)),0);
    need(Number.isSafeInteger(round),'G 轮号错误');
    const name = 'g-package.r' + round;
    const target = join(parent,name);
    const scratch = mkdtempSync(join(parent,'.g-writing-'));
    try {
      const result = await build(scratch,round,target);
      if (result.status !== 'pass') return result;
      need(!readdirSync(parent).includes(name) && lstatSync(scratch).isDirectory(),'禁止覆盖 G 轮次');
      renameSync(scratch,target);
      return { ...result,pack:target,record:join(target,'stage-record.json') };
    } finally { rmSync(scratch,{ recursive:true,force:true }); }
  } finally { rmdirSync(lock); }
}
