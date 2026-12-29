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
