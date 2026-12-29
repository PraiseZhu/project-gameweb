import assert from 'node:assert/strict';
import test from 'node:test';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

const DEVICES = [
  { name: 'pc', viewport: { width: 1440, height: 900 } },
  { name: 'mobile', viewport: { width: 390, height: 844 } },
];

function baseConfig(language, extra = {}) {
  return {
    language,
    links: {}, social: {}, videos: {}, components: {}, bindings: {},
    actions: {
      'open-a': { type: 'open-modal', targets: ['modal-a'] },
      'open-b': { type: 'open-modal', targets: ['modal-b'] },
      'close-a': { type: 'close-modal', targets: ['modal-a'] },
      'close-b': { type: 'close-modal', targets: ['modal-b'] },
      'open-form': { type: 'open-modal', targets: ['form-modal'] },
      'close-form': { type: 'close-modal', targets: ['form-modal'] },
      'submit-form': {
        type: 'open-modal', validateInputs: true,
        langTargets: { 'zh-CN': 'result-cn', en: 'result-en', ja: 'result-ja' },
      },
      'close-result-cn': { type: 'close-modal', targets: [] },
      'close-result-en': { type: 'close-modal', targets: [] },
      'close-result-ja': { type: 'close-modal', targets: [] },
    },
    ...extra,
  };
}

function pageHtml({ device, language, configExtra = null, rootAttrs = '' }) {
  const config = baseConfig(language, configExtra ?? {});
  return `<!doctype html>
<html ${rootAttrs}>
<head><meta charset="utf-8"><style>
[data-overlay]{position:fixed;left:20px;top:20px;padding:8px;background:#fff;}
</style></head>
<body>
<div data-device="${device}">
  <section class="screen" data-screen="1" id="screen-1" tabindex="-1">
    <button id="open-a" data-action type="button">Open A</button>
    <button id="open-form" data-action type="button">Open Form</button>
  </section>
  <div id="modal-a" data-overlay hidden inert>
    <button id="open-b" data-action type="button">Open B</button>
    <button id="close-a" data-action type="button">Close A</button>
  </div>
  <div id="modal-b" data-overlay hidden inert>
    <button id="close-b" data-action type="button">Close B</button>
  </div>
  <div id="form-modal" data-overlay hidden inert>
    <input id="email-input" data-input-kind="email">
    <input id="phone-input" data-input-kind="phone">
    <button id="submit-form" data-action type="button">Submit</button>
    <button id="close-form" data-action type="button">Close Form</button>
  </div>
  <div id="result-cn" data-overlay hidden inert>
    <p>结果</p><button id="close-result-cn" data-action type="button">Close</button>
  </div>
  <div id="result-en" data-overlay hidden inert>
    <p>Result</p><button id="close-result-en" data-action type="button">Close</button>
  </div>
  <div id="result-ja" data-overlay hidden inert>
    <p>結果</p><button id="close-result-ja" data-action type="button">Close</button>
  </div>
</div>
<script>
window.OnePageConfig = ${JSON.stringify(config)};
(${runtime.toString()})();
</script>
</body>
</html>`;
}

async function openPage(browser, device, options) {
  const page = await browser.newPage({ viewport: device.viewport, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  const origin = 'http://modal-stack.fixture.invalid';
  await page.route(origin + '/**', async (route) => {
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: pageHtml({ device: device.name, ...options }) });
  });
  await page.goto(origin + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
  return { page, errors };
}

async function attr(page, selector, name) {
  return page.locator(selector).evaluate((node, key) => node.getAttribute(key), name);
}

async function stateOf(page, selector) {
  return page.locator(selector).evaluate((node) => ({
    hidden: node.hidden,
    inert: node.inert,
    depth: node.getAttribute('data-modal-stack-depth'),
    state: node.getAttribute('data-modal-stack-state'),
    parent: node.getAttribute('data-modal-parent'),
    validationBypassed: node.getAttribute('data-validation-bypassed'),
  }));
}

test('多语双端真实浏览器：多级弹窗返回栈（兄弟 DOM 压栈/关闭/Escape 恢复焦点）', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    for (const device of DEVICES) {
      const { page, errors } = await openPage(browser, device, { language: 'zh-CN' });
      try {
        await page.locator('#open-a').click();
        let a = await stateOf(page, '#modal-a');
        assert.equal(a.hidden, false);
        assert.equal(a.depth, '0');
        assert.equal(a.state, 'active');

        await page.locator('#open-b').click();
        a = await stateOf(page, '#modal-a');
        let b = await stateOf(page, '#modal-b');
        assert.equal(a.hidden, false, device.name + ' 父层保持可见');
        assert.equal(a.inert, true);
        assert.equal(a.depth, '0');
        assert.equal(a.state, 'background');
        assert.equal(b.hidden, false);
        assert.equal(b.depth, '1');
        assert.equal(b.state, 'active');
        assert.equal(b.parent, 'modal-a');

        await page.locator('#close-b').click();
        a = await stateOf(page, '#modal-a');
        b = await stateOf(page, '#modal-b');
        assert.equal(b.hidden, true);
        assert.equal(b.inert, true);
        assert.equal(a.hidden, false);
        assert.equal(a.inert, false);
        assert.equal(a.depth, '0');
        assert.equal(a.state, 'active');
        assert.equal(a.parent, null);
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'open-b');

        await page.locator('#open-b').click();
        assert.equal((await stateOf(page, '#modal-b')).state, 'active');
        await page.keyboard.press('Escape');
        a = await stateOf(page, '#modal-a');
        b = await stateOf(page, '#modal-b');
        assert.equal(b.hidden, true);
        assert.equal(a.hidden, false);
        assert.equal(a.inert, false);
        assert.equal(a.state, 'active');
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'open-b');

        await page.locator('#close-a').click();
        a = await stateOf(page, '#modal-a');
        assert.equal(a.hidden, true);
        assert.equal(a.depth, null);
        assert.equal(await page.locator('#screen-1').isVisible(), true);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
});

test('多语双端真实浏览器：正式交付表单校验并跳转对应语种结果弹窗', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const resultIds = { 'zh-CN': 'result-cn', en: 'result-en', ja: 'result-ja' };
    for (const device of DEVICES) {
      for (const language of Object.keys(resultIds)) {
        const { page, errors } = await openPage(browser, device, { language });
        try {
          const resultId = resultIds[language];
          await page.locator('#open-form').click();
          assert.equal((await stateOf(page, '#form-modal')).hidden, false);

          await page.locator('#submit-form').click();
          assert.equal(await page.locator('#email-input').evaluate((node) => node.classList.contains('input-invalid')), true);
          assert.equal(await page.locator('#phone-input').evaluate((node) => node.classList.contains('input-invalid')), true);
          assert.equal((await stateOf(page, '#' + resultId)).hidden, true);
          assert.equal((await stateOf(page, '#form-modal')).hidden, false);

          await page.locator('#email-input').fill('user@example.test');
          await page.locator('#phone-input').fill('12ab');
          await page.locator('#submit-form').click();
          assert.equal((await stateOf(page, '#' + resultId)).hidden, true);
          assert.equal(await page.locator('#phone-input').evaluate((node) => node.classList.contains('input-invalid')), true);

          await page.locator('#phone-input').fill('12345');
          await page.locator('#submit-form').click();
          const result = await stateOf(page, '#' + resultId);
          assert.equal(result.hidden, false, device.name + '/' + language + ' 应跳转对应语种结果弹窗');
          assert.equal(result.state, 'active');
          assert.equal(result.depth, '0');
          assert.equal(result.validationBypassed, null);
          assert.equal((await stateOf(page, '#form-modal')).hidden, true);
          for (const [lang, id] of Object.entries(resultIds)) {
            if (id !== resultId) assert.equal((await stateOf(page, '#' + id)).hidden, true, lang + ' 其他语种结果不得打开');
          }

          await page.locator('#close-' + resultId).click();
          assert.equal((await stateOf(page, '#' + resultId)).hidden, true);
          assert.equal(await page.locator('#screen-1').isVisible(), true);
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
});

test('多语双端真实浏览器：预览态显式受控免校验直通与反例', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    for (const device of DEVICES) {
      const cases = [
        {
          name: 'config-preview-flags',
          language: 'en',
          configExtra: { previewMode: true, previewBypassInputValidation: true },
          resultId: 'result-en',
          bypass: true,
        },
        {
          name: 'config-preview-object',
          language: 'en',
          configExtra: { preview: { mode: true, bypassInputValidation: true } },
          resultId: 'result-en',
          bypass: true,
        },
        {
          name: 'root-data-attrs',
          language: 'ja',
          rootAttrs: 'data-preview-mode="true" data-preview-bypass-validation="true"',
          resultId: 'result-ja',
          bypass: true,
        },
        {
          name: 'partial-flag-only-negative',
          language: 'en',
          configExtra: { previewBypassInputValidation: true },
          resultId: 'result-en',
          bypass: false,
        },
      ];
      for (const item of cases) {
        const { page, errors } = await openPage(browser, device, item);
        try {
          await page.locator('#open-form').click();
          await page.locator('#submit-form').click();
          const result = await stateOf(page, '#' + item.resultId);
          if (item.bypass) {
            assert.equal(result.hidden, false, device.name + '/' + item.name + ' 应免校验直通');
            assert.equal(result.validationBypassed, 'true');
            assert.equal(result.state, 'active');
            assert.equal((await stateOf(page, '#form-modal')).hidden, true);
            assert.equal(await page.locator('#email-input').evaluate((node) => node.classList.contains('input-invalid')), false);
          } else {
            assert.equal(result.hidden, true, device.name + '/' + item.name + ' 反例不得放开校验');
            assert.equal((await stateOf(page, '#form-modal')).hidden, false);
            assert.equal(await page.locator('#email-input').evaluate((node) => node.classList.contains('input-invalid')), true);
            assert.equal(await page.locator('#phone-input').evaluate((node) => node.classList.contains('input-invalid')), true);
          }
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
});

test('真实浏览器回归（review1 HIGH-1/HIGH-2）：嵌套表单提交后底屏不永久 inert，且 DOM 嵌套子弹窗可交互关闭', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const config = {
      language: 'en',
      links: {}, social: {}, videos: {}, components: {}, bindings: {},
      actions: {
        'open-root': { type: 'open-modal', targets: ['modal-root'] },
        'open-nested-form': { type: 'open-modal', targets: ['modal-form'] },
        'submit-nested': { type: 'open-modal', validateInputs: true, langTargets: { en: 'modal-result' } },
        'close-result': { type: 'close-modal', targets: ['modal-result'] },
        'open-dom-parent': { type: 'open-modal', targets: ['dom-parent'] },
        'open-dom-child': { type: 'open-modal', targets: ['dom-child'] },
        'close-dom-child': { type: 'close-modal', targets: ['dom-child'] },
        'close-dom-parent': { type: 'close-modal', targets: ['dom-parent'] },
      },
    };
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      [data-overlay]{position:fixed;left:20px;top:20px;padding:8px;background:#fff;}
    </style></head><body>
      <div data-device="pc">
        <section class="screen" data-screen="1" id="screen-1" tabindex="-1">
          <button id="open-root" data-action type="button">Open Root</button>
          <button id="open-dom-parent" data-action type="button">Open DOM Parent</button>
          <button id="ping-screen" type="button" onclick="window.__screenClicked = (window.__screenClicked || 0) + 1">Ping</button>
        </section>
        <div id="modal-root" data-overlay hidden inert>
          <button id="open-nested-form" data-action type="button">Next Form</button>
        </div>
        <div id="modal-form" data-overlay hidden inert>
          <input id="nested-email" data-input-kind="email">
          <button id="submit-nested" data-action type="button">Submit</button>
        </div>
        <div id="modal-result" data-overlay hidden inert>
          <button id="close-result" data-action type="button">Done</button>
        </div>
        <div id="dom-parent" data-overlay hidden inert>
          <button id="open-dom-child" data-action type="button">Open Child</button>
          <button id="close-dom-parent" data-action type="button">Close Parent</button>
          <div id="dom-child" data-overlay hidden inert>
            <button id="close-dom-child" data-action type="button">Close Child</button>
          </div>
        </div>
      </div>
      <script>window.OnePageConfig = ${JSON.stringify(config)};(${runtime.toString()})();</script>
    </body></html>`;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error));
    try {
      const origin = 'http://modal-regression.fixture.invalid';
      await page.route(origin + '/**', async (route) => {
        await route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
      });
      await page.goto(origin + '/index.html', { waitUntil: 'load' });
      await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));

      // HIGH-1: 嵌套表单提交(replaceOverlay) -> 结果弹窗 -> 关闭结果弹窗后，底屏 inert 必须恢复为 false 且可点击
      await page.locator('#open-root').click();
      await page.locator('#open-nested-form').click();
      await page.locator('#nested-email').fill('player@example.com');
      await page.locator('#submit-nested').click();
      assert.equal((await stateOf(page, '#modal-result')).hidden, false);
      await page.locator('#close-result').click();
      assert.equal((await stateOf(page, '#modal-result')).hidden, true);
      assert.equal(await page.locator('#screen-1').evaluate((node) => node.inert), false, '清栈后底屏不得残留 inert');
      await page.locator('#ping-screen').click();
      assert.equal(await page.evaluate(() => window.__screenClicked), 1, '关闭结果弹窗后底屏必须可交互');

      // HIGH-2: DOM 嵌套子弹窗（#dom-child 在 #dom-parent 内部）打开后不得被父层 inert 卡死
      await page.locator('#open-dom-parent').click();
      await page.locator('#open-dom-child').click();
      assert.equal(await page.locator('#dom-parent').evaluate((node) => node.inert), false, 'DOM 嵌套场景父层不得置 inert');
      assert.equal((await stateOf(page, '#dom-child')).hidden, false);
      await page.locator('#close-dom-child').click();
      assert.equal((await stateOf(page, '#dom-child')).hidden, true);
      assert.equal((await stateOf(page, '#dom-parent')).hidden, false);
      await page.locator('#close-dom-parent').click();
      assert.equal((await stateOf(page, '#dom-parent')).hidden, true);
      assert.equal(await page.locator('#screen-1').evaluate((node) => node.inert), false);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
