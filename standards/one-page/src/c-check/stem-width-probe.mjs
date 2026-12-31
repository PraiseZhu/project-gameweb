// Wave 2-C SC-C3：多语单笔画字重探针。
// 在真实 Chromium <canvas> 中渲染零业务词的探测字形，逐行扫描水平连续游程（run-length）
// 统计中位单笔画宽度，给出相对基准语种的笔画比值与推荐字重参考。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { launchChromium } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

export const PROBE_GLYPHS = Object.freeze({
  'zh-CN': '工干十',
  'zh-TW': '工干十',
  en: 'HIl',
  ja: '工エ十',
  ko: 'ㅣㅏㅓ',
});

export const PROBE_SCHEMA = 'onepage-stem-width-probe/v1';

const FONT_STACKS = Object.freeze({
  'zh-CN': '"Microsoft YaHei","Noto Sans CJK SC","PingFang SC",sans-serif',
  'zh-TW': '"Microsoft JhengHei","Noto Sans CJK TC","PingFang TC",sans-serif',
  en: 'Arial,"Helvetica Neue",sans-serif',
  ja: '"Yu Gothic","Noto Sans CJK JP","Hiragino Sans",sans-serif',
  ko: '"Malgun Gothic","Noto Sans CJK KR","Apple SD Gothic Neo",sans-serif',
});

function recommendWeight(ratio) {
  if (!Number.isFinite(ratio)) return null;
  if (ratio < 0.85) return 500;
  if (ratio > 1.2) return 300;
  return 400;
}

export async function probeStemWidth(input = {}, maybeOptions = {}) {
  let browser = null;
  let options = {};
  if (input && typeof input.newContext === 'function') {
    browser = input;
    options = maybeOptions ?? {};
  } else if (input && typeof input.browser?.newContext === 'function') {
    browser = input.browser;
    options = input;
  } else {
    options = input ?? {};
  }
  const probePx = Number.isFinite(Number(options.probePx)) && Number(options.probePx) > 0
    ? Number(options.probePx) : 96;
  const baseLang = options.baseLang && Object.hasOwn(PROBE_GLYPHS, options.baseLang) ? options.baseLang : 'zh-CN';
  const languages = Array.isArray(options.languages) && options.languages.length
    ? options.languages.filter((lang) => Object.hasOwn(PROBE_GLYPHS, lang))
    : Object.keys(PROBE_GLYPHS);
  const includeStrip = options.includeStrip === true;
  const ownBrowser = !browser;
  if (ownBrowser) {
    const launched = await launchChromium(null, { headless:true });
    browser = launched.browser;
  }
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 }, serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await page.setContent('<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head><body></body></html>');
      const raw = await page.evaluate(({ probePx, languages, glyphMap, fontStacks, includeStrip }) => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const out = [];
        for (const lang of languages) {
          const glyphs = glyphMap[lang];
          canvas.width = Math.max(600, probePx * 6);
          canvas.height = Math.ceil(probePx * 1.8);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = '#000';
          ctx.textBaseline = 'alphabetic';
          ctx.font = '400 ' + probePx + 'px ' + (fontStacks[lang] || 'sans-serif');
          ctx.fillText(glyphs, 24, Math.round(probePx * 1.35));
          const { width, height } = canvas;
          const data = ctx.getImageData(0, 0, width, height).data;
          const runs = [];
          for (let y = 0; y < height; y += 1) {
            let run = 0;
            for (let x = 0; x < width; x += 1) {
              const alpha = data[(y * width + x) * 4 + 3];
              if (alpha > 32) {
                run += 1;
              } else if (run > 0) {
                runs.push(run);
                run = 0;
              }
            }
            if (run > 0) runs.push(run);
          }
          runs.sort((a, b) => a - b);
          let median = 0;
          if (runs.length) {
            const mid = Math.floor(runs.length / 2);
            median = runs.length % 2 ? runs[mid] : (runs[mid - 1] + runs[mid]) / 2;
          }
          out.push({ lang, glyphs, stemWidthPx: Number(median.toFixed(2)), runs: runs.length });
        }
        let stripDataUrl = null;
        if (includeStrip) {
          const rowHeight = 120;
          const strip = document.createElement('canvas');
          strip.width = 760;
          strip.height = rowHeight * languages.length;
          const sctx = strip.getContext('2d');
          sctx.fillStyle = '#ffffff';
          sctx.fillRect(0, 0, strip.width, strip.height);
          sctx.textBaseline = 'middle';
          languages.forEach((lang, index) => {
            const cy = index * rowHeight + rowHeight / 2;
            sctx.fillStyle = '#111111';
            sctx.font = '400 20px monospace';
            sctx.fillText(lang, 16, cy);
            sctx.font = '400 64px ' + (fontStacks[lang] || 'sans-serif');
            sctx.fillText(glyphMap[lang], 120, cy);
          });
          stripDataUrl = strip.toDataURL('image/png');
        }
        return { results: out, stripDataUrl };
      }, { probePx, languages, glyphMap: PROBE_GLYPHS, fontStacks: FONT_STACKS, includeStrip });
      const base = raw.results.find((item) => item.lang === baseLang) ?? raw.results[0] ?? null;
      const baseStem = base?.stemWidthPx > 0 ? base.stemWidthPx : null;
      const results = raw.results.map((item) => {
        const ratio = baseStem && item.stemWidthPx > 0 ? Number((item.stemWidthPx / baseStem).toFixed(4)) : null;
        return {
          lang: item.lang,
          glyphs: item.glyphs,
          stemWidthPx: item.stemWidthPx,
          runCount: item.runs,
          ratioToBase: ratio,
          recommendedWeight: recommendWeight(ratio),
        };
      });
      const report = {
        schema: PROBE_SCHEMA,
        probePx,
        baseLang,
        baseStemWidthPx: baseStem,
        results,
      };
      if (includeStrip && raw.stripDataUrl) {
        const base64 = String(raw.stripDataUrl).replace(/^data:image\/png;base64,/, '');
        report.stripPng = Buffer.from(base64, 'base64');
      }
      return report;
    } finally {
      await context.close();
    }
  } finally {
    if (ownBrowser) await browser.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      out: { type: 'string' },
      'strip-out': { type: 'string' },
      'probe-px': { type: 'string' },
      'base-lang': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log('Usage: node stem-width-probe.mjs [--out <json>] [--strip-out <png>] [--probe-px <px>] [--base-lang <lang>]');
    return 0;
  }
  const report = await probeStemWidth({
    probePx: values['probe-px'] ? Number(values['probe-px']) : undefined,
    baseLang: values['base-lang'],
    includeStrip: Boolean(values['strip-out']),
  });
  const printable = { ...report };
  delete printable.stripPng;
  if (values.out) {
    const target = resolve(values.out);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(printable, null, 2) + '\n');
  }
  if (values['strip-out'] && report.stripPng) {
    const target = resolve(values['strip-out']);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, report.stripPng);
  }
  console.log(JSON.stringify(printable, null, 2));
  return 0;
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  } catch { return false; }
})();

if (invokedDirectly) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}
