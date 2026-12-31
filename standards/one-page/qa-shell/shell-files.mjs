import { readFileSync } from 'node:fs';

// 发布共享模板时同步更新版本及两个入口的模板快照。
export const SHELL_VERSION = '1.0.2';
const shared = ['qa-chrome.mjs','qa-comments.mjs','qa-debug.mjs','qa-visual.mjs','qa-devices.json','qa.css','qa-icon.svg','locale-switcher.mjs','multilang-guide.mjs','qa-waivers.mjs'];
// 首访性能（xdsite-first-load）：entry 已知时把产品 iframe 的初始 src 直接写进壳 HTML，
// 并预取 config.json——产品不再等壳 JS + 配置 + 设备列表的串行链跑完才开始加载。
// entry 未知（本地 d:preview 启动时尚未绑定成品）时退回空 src，行为与原版一致；
// qa-chrome 的 navigate() 保证同 URL 不重载。
export function shellFiles({ remote = false, entry = null, pageId = null } = {}) {
  const read = (name, encoding) => readFileSync(new URL(name,import.meta.url),encoding);
  const mode = remote ? '需求方预览' : '设计验收';
  const toolbar = remote ? 'xdsite-toolbar.mjs' : 'qa-toolbar.mjs';
  const validEntry = typeof entry === 'string' && /^[a-z0-9-]+\.html$/.test(entry) ? entry : null;
  // 已缓存的旧站点会直接复用同名资源。模块相对导入也必须落在本轮目录。
  if (pageId && !/^onepage-[a-f0-9]{24}-r[1-9]\d*$/.test(pageId)) throw new Error('工具栏轮次标识无效');
  const prefix = remote && pageId ? 'v' + SHELL_VERSION + '-' + pageId + '/' : '';
  const slots = {
    title:'One Page · ' + mode,
    toolbar:prefix + toolbar,
    localHelpHidden: remote ? 'hidden' : '',
    preload:validEntry ? '<link rel="preload" href="' + prefix + 'config.json" as="fetch" crossorigin="use-credentials">' : '',
    initialSrc:validEntry ? ' src="/product/real/' + validEntry + '"' : '',
  };
  return new Map([
    ...shared.map((name) => [name,read(name)]),
    ['index.html',Buffer.from(read('index.html','utf8')
      .replace('href="qa-icon.svg"', 'href="' + prefix + 'qa-icon.svg"')
      .replace('href="qa.css"', 'href="' + prefix + 'qa.css"')
      .replace(/{{(title|toolbar|localHelpHidden|preload|initialSrc)}}/g,(_, key) => slots[key]))],
    [toolbar,read('qa-toolbar.mjs')],
  ]);
}
