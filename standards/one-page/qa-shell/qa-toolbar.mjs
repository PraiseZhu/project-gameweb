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
    bootQaChrome(config, presets);
  } catch (error) { status.textContent = error.message; }
}
