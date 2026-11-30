import { bootQaChrome } from './qa-chrome.mjs';

if (location.protocol === 'https:' || (location.protocol === 'http:' && location.hostname === '127.0.0.1')) {
  const status = document.getElementById('status');
  try {
    const [config,presets] = await Promise.all(['config.json','qa-devices.json'].map(async (path) => {
      const response = await fetch(path);
      if (!response.ok) throw new Error('预览配置不可用');
      return response.json();
    }));
    document.getElementById('data-menu').hidden = config.states.length < 2;
    document.getElementById('share').addEventListener('click',async () => {
      const url = new URL('/qa-preview/',location.origin);
      const version = new URL(location.href).searchParams.get('v');
      if (/^[a-f0-9]{12}$/.test(version ?? '')) url.searchParams.set('v',version);
      try { await navigator.clipboard.writeText(url.href); status.textContent = '已复制真实数据预览链接'; }
      catch { status.textContent = '无法访问剪贴板：' + url.href; }
    });
    for (const name of ['contextmenu','dragstart','copy','cut','selectstart']) document.addEventListener(name,(event) => {
      if (!event.target.closest?.('input,textarea,select,[contenteditable="true"]')) event.preventDefault();
    });
    bootQaChrome(config,presets);
  } catch (error) { status.textContent = error.message; }
}
