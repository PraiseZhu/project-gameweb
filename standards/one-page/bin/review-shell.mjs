import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

const labels = {
  version:'模板版本', command:'生成命令', entry:'产品入口', baseLanguage:'基础语言',
  mode:'生成模式', compressed:'压缩', languages:'语言', devices:'支持端',
  stateCount:'场景数', debugFields:'调试字段', debugLinks:'调试链接',
  imageUpload:'图片上传配置', commentMode:'评论配置', commentPageId:'评论页', siteRound:'站点轮次',
};
const names = new Map(Object.entries({
  single:'单语', 'single-preview':'单语先行预览', multilingual:'多语',
  local:'仅本机', 'shared-configured':'已配置共享（未验证同步）', invalid:'配置异常',
}));
function show(value) {
  if (value === null) return '不适用';
  if (value === undefined) return '未记录';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (Array.isArray(value)) return value.join('、') || '无';
  return names.get(value) ?? String(value);
}
function read(path) {
  const doc = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('需要预览命令结果或站点清单');
  return doc.reviewShell ?? null;
}
try {
  const files = process.argv.slice(2);
  if (files.length < 1 || files.length > 2) throw new Error('用法：node bin/review-shell.mjs 记录A.json [记录B.json]');
  const rows = files.map(read);
  const details = [];
  for (const [field,label] of Object.entries(labels)) {
    const values = rows.map(row => row?.[field]);
    if (rows.length === 2 && isDeepStrictEqual(...values)) continue;
    details.push(label + '  ' + values.map(show).join(' → '));
  }
  if (rows.some(r => !r || Object.keys(labels).some(k => !Object.hasOwn(r,k)))) {
    console.log('部分来源未记录，不能判定两份工具栏一致。');
  } else if (!details.length) {
    console.log('记录字段一致。若显示不同，请检查浏览器窗口、设备、缓存和实际请求。');
  }
  if (details.length) console.log(details.join('\n'));
} catch (error) {
  console.error('无法读取工具栏记录。' + error.message);
  process.exitCode = 1;
}
