import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { launchChromium } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { readRegular } from '../c-check/evidence.mjs';
import { auditBrowser } from '../c-check/browser-audit.mjs';
import { byteDigest } from '../handoff-check.mjs';
import { measureLocale, need } from '../e-multilang/e-check.mjs';
import { parseConfig } from '../e-multilang/locale-html.mjs';
import { verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { originalFiles } from './assemble-dist.mjs';
import { exactFile } from './case-sensitive-refs.mjs';

const tags = { cn:'zh-CN',tw:'zh-TW',en:'en',jp:'ja',kr:'ko' };
export const G_BROWSER_RULE = 'onepage-g-browser/v1';

export function postPackAuditRequest(root,meta,config,manifest,source) {
  return { root,meta,config,manifest,samples:source.samples,referenceCases:[],obligations:source.obligations };
}

export function normalizePostPackD03Findings(results, meta, languages) {
  const localeSelectors = languages.filter((lang) => lang !== meta.baseLanguage).map((lang) => 'html:lang(' + tags[lang] + ') #');
  const foreignLocaleSelectors = languages.map((lang) => 'html[lang="' + tags[lang] + '"] #');
  return results.map((row) => {
    const detail = row.detail;
    if (row.check !== 'D03' || row.status !== 'fail' || !row.target.endsWith(':css') || !detail?.invalid?.length
      || detail.styleNodes !== 0 || detail.paths?.join(',') !== '/css/styles.css,/css/mobile.css,/css/locales.css'
      || !detail.invalid.every(({ path,selector,prop }) => path === '/css/locales.css' && (
        prop === 'font-family' && localeSelectors.some((prefix) => selector.startsWith(prefix) && /^[-\w]+(?:\[data-untranslated\])?$/.test(selector.slice(prefix.length)))
        || (['font-family','color'].includes(prop) && foreignLocaleSelectors.some((prefix) => selector.startsWith(prefix) && /^[-\w]+$/.test(selector.slice(prefix.length))))))) return row;
    return { ...row,status:'pass',detail:{ ...detail,verifiedLocaleFonts:true } };
  });
}

export async function postPackVerify(root,meta,source) {
  verifyDeliveryFiles(root, originalFiles(source.binding), { label: 'G 打包后复验 dist 目录' });
  verifyDeliveryFiles(source.root + '/page', source.binding.files, { prefix: 'page/', label: 'G 复验原成品目录' });
  const config = parseConfig(readRegular(root,'js/config.js').toString('utf8'));
  const manifest = JSON.parse(readRegular(root,'assets/manifest.json'));
  const audit = await auditBrowser(postPackAuditRequest(root,meta,config,manifest,source));
  const findings = normalizePostPackD03Findings(audit.results, meta, source.binding.languages);
  const problems = findings.filter((row) => ['fail','not_run'].includes(row.status));
  need(!problems.length,'C4：打包后基础语浏览器复验失败：' + JSON.stringify(problems));
  const { browser } = await launchChromium();
  const server = createSafeStaticServer(root);
  const snapshots = [];
  const views = [];
  const navigation = [];
  try {
    const origin = await server.listen();
    for (const lang of source.binding.languages) {
      const rows = lang === meta.baseLanguage ? [] : meta.nodes.filter((node) => node.text?.trim()).map((node) => ({
        id:node.domId,end:node.end,untranslated:false,
      }));
      if (rows.length) {
        const html = readRegular(root,lang + '.html').toString('utf8');
        for (const row of rows) row.untranslated = new RegExp('<[^>]*(?=[^>]*\\bid="' + row.id + '")(?=[^>]*\\bdata-untranslated(?:\\s|[=>]))[^>]*>').test(html);
      }
      try {
        const originals = new Map();
        await measureLocale(browser,source.root + '/page',{ lang,tag:tags[lang],rows:[] },meta,(view,bytes) => {
          originals.set(view.end,{ ...view,sha256:byteDigest(bytes) });
        });
        const measured = await measureLocale(browser,root,{ lang,tag:tags[lang],rows },meta,(view,bytes) => {
          const original = originals.get(view.end);
          const sha256 = byteDigest(bytes);
          need(original?.state === view.state && original.width === view.width && original.height === view.height
            && original.sha256 === sha256,'关键画面与只读确认版不一致：' + view.end + ' / ' + view.state);
          snapshots.push({ lang,...view,bytes,sha256,originalSha256:original.sha256 });
        });
        need(measured.length && measured.every((view) => view.rows.every((row) => row.fontLoaded && !row.overflow && !row.occluded)), '视口或排版未通过');
        views.push({ lang,states:measured.map(({ end,width,height,state }) => ({ end,width,height,state })) });
      } catch (error) { throw new Error((lang === meta.baseLanguage ? 'C4' : 'E') + '：' + lang + ' 打包后复验失败：' + error.message,{ cause:error }); }
    }
    const context = await browser.newContext({ reducedMotion:'reduce',serviceWorkers:'block' });
    try {
      const brokenRequests = [];
      await context.route('**/*',(route) => {
        const url = new URL(route.request().url());
        try { if (url.origin === origin && exactFile(root,decodeURIComponent(url.pathname.slice(1)))) return route.continue(); }
        catch { /* Block paths outside the verified directory. */ }
        if (url.origin === origin) brokenRequests.push(url.pathname);
        return route.abort();
      });
      const page = await context.newPage();
      for (const lang of source.binding.languages) {
        const response = await page.goto(origin + '/' + lang + '.html');
        need(response?.ok() && await page.locator('html').getAttribute('lang') === tags[lang],'E：语言入口不可切换：' + lang);
        need(!brokenRequests.length,(lang === meta.baseLanguage ? 'C4' : 'E') + '：实际本地请求大小写不符或缺件：' + brokenRequests.join(', '));
        navigation.push(lang);
      }
    } finally { await context.close(); }
    need(snapshots.length === source.binding.languages.length * meta.ends.length,'缺打包后关键画面');
    return { report:{ rule:G_BROWSER_RULE,chromium:browser.version(),base:findings,navigation,views },snapshots };
  } finally {
    try { await browser.close(); } finally { await server.close(); }
  }
}
