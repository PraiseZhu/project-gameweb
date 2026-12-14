import { readFileSync } from 'node:fs';

const shared = ['qa-chrome.mjs','qa-comments.mjs','qa-debug.mjs','qa-visual.mjs','qa-devices.json','qa.css','locale-switcher.mjs','multilang-guide.mjs','qa-waivers.mjs'];
export function shellFiles({ remote = false } = {}) {
  const read = (name, encoding) => readFileSync(new URL(name,import.meta.url),encoding);
  const mode = remote ? '需求方预览' : '设计验收';
  const toolbar = remote ? 'xdsite-toolbar.mjs' : 'qa-toolbar.mjs';
  const slots = {
    title:'One Page · ' + mode,
    toolbar,
    help:remote ? '请使用内部预览链接。' : '请使用 d:preview 提供的本机 HTTP 地址。',
  };
  return new Map([
    ...shared.map((name) => [name,read(name)]),
    ['index.html',Buffer.from(read('index.html','utf8').replace(/{{(title|toolbar|help)}}/g,(_, key) => slots[key]))],
    [toolbar,read('qa-toolbar.mjs')],
  ]);
}
