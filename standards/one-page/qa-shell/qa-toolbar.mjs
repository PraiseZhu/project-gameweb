import { bootQaChrome } from './qa-chrome.mjs';

const remote = /\/xdsite-toolbar\.mjs$/.test(new URL(import.meta.url).pathname);
if ((location.protocol === 'http:' && location.hostname === '127.0.0.1') || (remote && location.protocol === 'https:')) {
  const status = document.getElementById('status');
  try {
    const [config, presets] = await Promise.all(['config.json', 'qa-devices.json'].map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error('预览配置不可用');
      return response.json();
    }));
    if (remote) {
      for (const name of ['contextmenu','dragstart','copy','cut','selectstart']) document.addEventListener(name,(event) => {
        if (!event.target.closest?.('input,textarea,select,[contenteditable="true"]')) event.preventDefault();
      });
    }
    // manual-waiver-with-reason：预览页必须显著标注被豁免像素项由人重点复核（issue #231 决办）。
    if (Array.isArray(config.waivers) && config.waivers.length) {
      const banner = document.getElementById('waiver-banner');
      banner.hidden = false;
      const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      const items = config.waivers.map((row) => '<li><code>' + escape(row.target) + '</code>：' + escape(row.reason) + '</li>').join('');
      banner.innerHTML = '<strong>⚠ 人工豁免像素差异 ' + config.waivers.length + ' 项——以下区域未经像素门核验，验收时必须由人重点复核</strong>'
        + '<details open><summary>豁免清单与理由（manual-waiver-with-reason）</summary><ul>' + items + '</ul></details>';
    }
    bootQaChrome(config, presets);
  } catch (error) { status.textContent = error.message; }
}
