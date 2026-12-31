import { bootQaChrome } from './qa-chrome.mjs';
import { renderWaiverBanner } from './qa-waivers.mjs';

const remote = /\/xdsite-toolbar\.mjs$/.test(new URL(import.meta.url).pathname);
if ((location.protocol === 'http:' && location.hostname === '127.0.0.1') || (remote && location.protocol === 'https:')) {
  const status = document.getElementById('status');
  status.textContent = '正在加载预览配置…';
  try {
    const [config, presets] = await Promise.all(['config.json', 'qa-devices.json'].map(async (path) => {
      const response = await fetch(new URL(path, import.meta.url));
      if (!response.ok) throw new Error('预览配置不可用');
      return response.json();
    }));
    if (remote) {
      const directory = new URL('.', import.meta.url).pathname;
      if (directory !== '/qa-preview/' && directory !== '/qa-preview/v' + config.reviewShellVersion + '-' + config.commentPageId + '/') {
        throw new Error('工具栏与站点轮次不一致，已停用评论，请重新打开本轮链接');
      }
      for (const name of ['contextmenu','dragstart','copy','cut','selectstart']) document.addEventListener(name,(event) => {
        if (!event.target.closest?.('input,textarea,select,[contenteditable="true"]')) event.preventDefault();
      });
    }
    // manual-waiver-with-reason：预览页必须显著标注被豁免像素项由人重点复核（issue #231 决办）。
    // A-v1.24 A16：已人工复核（reviewedBy/reviewedAt 成对写入豁免记录）的不再占页面——
    // 红色横幅只装未复核项，全复核完横幅整个消失；已复核项保留一条可查的静默记录。
    renderWaiverBanner(config.waivers, document);
    bootQaChrome(config, presets);
    document.querySelector('.qc-toolbar').hidden = false;
  } catch (error) { status.textContent = error.message; }
}
