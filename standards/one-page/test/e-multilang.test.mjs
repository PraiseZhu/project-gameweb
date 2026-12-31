import { reviewReply } from '../src/review-reply.mjs';
import assert from 'node:assert/strict';
import { pillowPython } from './helpers/python.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { runCCheck } from '../src/c-check/index.mjs';
import { approve } from '../src/d-accept.mjs';
import { inspectAcceptance } from '../src/d-proof.mjs';
import { byteDigest, HANDOFF_CONSUMER } from '../src/handoff-check.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { buildStageRecord, checkEntry } from '../src/stage-record.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { isolatedOutputRoot, planAdjustments, runEBuild, verifyLocaleImage } from '../src/e-multilang/e-build.mjs';
import { fileHashes, languageFilterCases, measureLocale } from '../src/e-multilang/e-check.mjs';
import { indexVisualFingerprints } from '../src/visual-fingerprint.mjs';
import { auditCopy, checkedLocale, translationIndex } from '../src/e-multilang/locale-copy-audit.mjs';
import { fitGroup, fitGroups, localeSelector, readLocaleLocks, boxCeiling } from '../src/e-multilang/locale-css-fit.mjs';
import { localeConfig, localeHtml, localeRuntime, regionalActions } from '../src/e-multilang/locale-html.mjs';
import { browserCaseMs, measureStage } from './browser-test-budget.mjs';
import { approveF, previewF, routeEdit, stripF } from '../src/f-accept.mjs';
import { inspectF, verifyBrowserEvidence } from '../src/f-proof.mjs';
import { projectStrip } from '../src/f-strip-lang.mjs';
import { targetRegion } from '../src/c-check/pixel-scope.mjs';
import { verifyXdsiteChain } from './fixtures/xdsite-chain.mjs';
import { runAutoOnePage } from '../src/orchestrator/auto-onepage.mjs';
import { buildPreviewSite, inspectRound, inspectSiteSource } from '../src/xdsite/build-preview-site.mjs';
import { approveXdsite } from '../src/xdsite/xdsite-record.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBAnswer } from '../src/b-answer.mjs';
import { runBSupplement } from '../src/b-supplement.mjs';

test('E：译文、缺字、占位符、RTL 和独立排版组失败闭锁', async () => {
  const font = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
  assert.equal(auditCopy({ source:'首页', translation:'A', font, target:'pc:1' }).text, 'A');
  assert.deepEqual(auditCopy({ source:'首页', target:'pc:1' }), { text:'—', untranslated:true, warnings:[] });
  assert.equal(auditCopy({ source:'首页', translation:' A ', font, target:'pc:1' }).warnings.length, 1);
  assert.throws(() => auditCopy({ source:'{count}', translation:'A', font, target:'pc:1' }), /占位符/);
  assert.throws(() => auditCopy({ source:'首页', translation:'Z', font, target:'pc:1' }), /缺字/);
  assert.throws(() => checkedLocale('ar'), /RTL/);
  const row = { end:'pc', screen:'first', parent:'cluster', role:'copy', fontPx:15, overflow:true, id:'first' };
  const grouped = fitGroups([row, { ...row, id:'same', overflow:false }, { ...row, id:'different', screen:'second', overflow:false }]);
  assert.deepEqual(grouped.map((group) => group.map(({ id }) => id)), [['first','same'],['different']]);
  assert.deepEqual(fitGroup(grouped[0]).map(({ scale }) => scale), [.8,.8]);
  assert.deepEqual(fitGroup(grouped[1]), []);
  assert.throws(() => fitGroup([{ ...row, locked:true }]), /锁定/);
  // 字号底线（2026-12-13 用户决定）：设计 ≥12px 的正文保持旧口径（12/13=.923>1 缩不动即停）；
  // 设计本身 <12px 的小字 caption 绝对底线降为 10px——11px 可缩到 10px（floor .909<1 不抛）；
  // 设计 12px 的行旧口径下就缩不动（floor 12/12=1），新口径同样停下。
  // 8px 缩到 10px 还不够（floor 1.25>1）仍停下来报人。
  assert.throws(() => fitGroup([{ ...row, fontPx:12 }]), /底线/);
  assert.deepEqual(fitGroup([{ ...row, fontPx:11 }]).map(({ scale }) => scale), [10/11]);
  assert.throws(() => fitGroup([{ ...row, fontPx:8 }]), /底线/);
  assert.equal(localeSelector('zh-TW','copy-1'), 'html:lang(zh-TW) #copy-1');
  assert.throws(() => localeSelector('en','broken input'), /锚点/);
  const translation = { end:'pc', nodeId:'1', characters:'首页', byLang:{ en:'A' } };
  assert.equal(translationIndex({ matched:[translation], pending:[translation] }, 'en').size, 1);
  assert.throws(() => translationIndex({ matched:[translation], pending:[{ ...translation, byLang:{ en:'B' } }] }, 'en'), /冲突/);
  assert.match((await runEBuild({})).reason, /D 验包失败/);
});

test('E Chromium：独立 HTML 同源骨架、纯文案替换、模板与精确缺译标记',
  { skip:process.env.ONEPAGE_E_BROWSER !== '1', timeout:browserCaseMs }, async () => {
    const { browser } = await launchChromium();
    try {
      const context = await browser.newContext({ serviceWorkers:'block' });
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      const source = '<!doctype html><html lang="zh-CN"><head><title>首页</title><script src="js/config.js" defer></script></head>'
        + '<body><h1 id="title"><span data-slogan-ink>首页</span></h1><p id="pending">金币</p><template><p id="pending">金币</p></template></body></html>';
      const locale = { lang:'en', tag:'en', images:[], rows:[{ id:'title', source:'首页', text:'<b>Home</b>' },
        { id:'pending', source:'金币', text:'—', untranslated:true }] };
      const html = await localeHtml(page, source, locale, 'zh-CN');
      await page.setContent(html);
      assert.equal(await page.locator('html').getAttribute('lang'), 'en');
      assert.equal(await page.title(), '<b>Home</b>');
      assert.equal(await page.locator('h1 span').textContent(), '<b>Home</b>');
      assert.equal(await page.locator('h1 b').count(), 0);
      assert.equal(await page.locator('[data-untranslated]').count(), 1);
      assert.equal(await page.locator('template').evaluate((node) => node.content.querySelector('[data-untranslated]').textContent), '—');
      assert.equal(await page.locator('script').getAttribute('src'), 'js/config-en.js');
      assert.equal(await page.evaluate((script) => JSON.parse(JSON.parse(script.match(/JSON.parse\((.*)\);/)[1])).language,
        localeConfig('window.OnePageConfig = JSON.parse("{\\"language\\":\\"zh-CN\\"}");', 'en')), 'en');
      await assert.rejects(localeHtml(page, source, { ...locale, rows:[{ ...locale.rows[0], source:'wrong' }] }, 'zh-CN'), /漂移/);
    } finally { await browser.close(); }
  });

// issue 2026-12-14：Figma 多行文案带 \r\n，HTML 解析归一成 \n 后 E 阶段严格比较必炸
// （真数据 copy-3cd457d4f7314656 日历订阅弹窗两行说明）。合成稿带 \r\n 与裸 \r 各过一遍。
test('E Chromium：\r\n 与裸 \r 多行文案按 HTML 归一规则比对与写回',
  { skip:process.env.ONEPAGE_E_BROWSER !== '1', timeout:browserCaseMs }, async () => {
    const { browser } = await launchChromium();
    try {
      const context = await browser.newContext({ serviceWorkers:'block' });
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      // HTML 源码里可以合法出现裸 \r / \r\n；浏览器 parse 后 text node 一律是 \n。
      const source = '<!doctype html><html lang="zh-CN"><head><title>订阅\r\n说明</title><script src="js/config.js" defer></script></head>'
        + '<body><h1 id="title"><span data-slogan-ink>订阅\r\n说明</span></h1>'
        + '<p id="multi">第一行\r\n第二行</p><p id="bare">甲\r乙</p>'
        + '<p id="lfonly">第一行\n第二行</p>'
        + '<input id="phonetic" data-input-kind="phone" type="text" placeholder="請輸入手機號碼" aria-label="請輸入手機號碼">'
        + '<input id="phonecrlf" data-input-kind="phone" type="text" placeholder="輸入\r\n號碼" aria-label="輸入\r\n號碼"></body></html>';
      const rows = [
        { id:'title', source:'订阅\r\n说明', text:'Subscribe\nNotes' },
        { id:'multi', source:'第一行\r\n第二行', text:'Line one\r\nLine two' },
        { id:'bare', source:'甲\r乙', text:'A\rB' },
        { id:'lfonly', source:'第一行\n第二行', text:'LF one\nLF two' },
        { id:'phonetic', source:'請輸入手機號碼', text:'Enter phone number' },
        { id:'phonecrlf', source:'輸入\r\n號碼', text:'Enter\nnumber' },
      ];
      const html = await localeHtml(page, source, { lang:'en', tag:'en', images:[], rows }, 'zh-CN');
      await page.setContent(html);
      // 全部替换成功（未报漂移）且写回译文按同规则归一：成品 DOM 里没有 \r。
      assert.equal(await page.locator('#multi').evaluate((node) => node.textContent), 'Line one\nLine two');
      assert.equal(await page.locator('#bare').evaluate((node) => node.textContent), 'A\nB');
      assert.equal(await page.locator('#lfonly').evaluate((node) => node.textContent), 'LF one\nLF two');
      assert.equal(await page.title(), 'Subscribe Notes');
      assert.equal(await page.locator('#phonetic').getAttribute('placeholder'), 'Enter phone number');
      assert.equal(await page.locator('#phonetic').getAttribute('aria-label'), 'Enter phone number');
      assert.equal(await page.locator('#phonecrlf').getAttribute('placeholder'), 'Enter\nnumber');
      assert.ok(!html.includes('\r'), 'serialized 外语 HTML 不残留裸 \r');
      // 真漂移仍要拦：source 与成品不相干时报漂移。
      const drifted = '<!doctype html><html lang="zh-CN"><head><script src="js/config.js" defer></script></head>'
        + '<body><p id="multi">完全不同</p></body></html>';
      await assert.rejects(localeHtml(page, drifted, { lang:'en', tag:'en', images:[], rows:[rows[1]] }, 'zh-CN'), /漂移/);
    } finally { await browser.close(); }
  });

// issue #253：语言可见性标注（B2 人确认 → config.bindings visibility → 清单投影 →
// E 按语言排除节点与连带弹层，外语核验按「不该出现」验）。合成覆盖 open-modal 节点、
// 静态节点、弹层跟随隐藏、全触发器口径、编译层校验。
test('E：语言可见性归并——open-modal 节点、静态节点、弹层跟随与全触发器口径', async () => {
  const { localeHiddenNodes } = await import('../src/e-multilang/locale-html.mjs');
  const mk = (id, props = {}) => ({ id, role:'btn', scope:'page', ...props });
  // open-modal 徽章按钮（真数据 btn/年龄 形状）+ 静态 copy 节点 + 弹层与内文。
  const badge = mk('btn1', { hiddenInLocales:['tw','en','kr'], action:{ type:'open-modal', targets:[{ id:'modal1', scope:'page' }] } });
  const staticCopy = mk('copy1', { role:'copy', hiddenInLocales:['en'] });
  const modal = { id:'modal1', role:'modal', scope:'modal:modal1' };
  const modalCopy = { id:'copy2', role:'copy', parentId:'modal1', ancestorIds:['modal1'] };
  // 第二触发器：同一弹层别处还能开时，弹层不跟藏。
  const opener = mk('btn2', { action:{ type:'open-modal', targets:[{ id:'modal2', scope:'page' }] } });
  const opener2 = mk('btn3', { action:{ type:'open-modal', targets:[{ id:'modal2', scope:'page' }] } });
  const modal2 = { id:'modal2', role:'modal', scope:'modal:modal2' };
  const nodes = [badge, staticCopy, modal, modalCopy, opener, opener2, modal2];
  const byEnd = { pc:new Map(nodes.map((node) => [node.id, node])) };
  const meta = { ends:['pc'], baseLanguage:'cn' };
  const scopeLanguages = ['cn','tw','en','kr'];
  const tw = localeHiddenNodes({ byEnd, meta, lang:'tw', scopeLanguages });
  assert.ok(tw.hiddenNodes.has('pc:btn1'), '标注按钮在 tw 隐藏');
  assert.ok(tw.hiddenNodes.has('pc:modal1'), '唯一触发器隐藏的弹层连带隐藏');
  assert.ok(!tw.hiddenNodes.has('pc:copy1'), 'copy1 只标 en，tw 不藏');
  assert.ok(!tw.hiddenNodes.has('pc:modal2'), '另一触发器仍在，弹层不藏');
  const en = localeHiddenNodes({ byEnd, meta, lang:'en', scopeLanguages });
  assert.ok(en.hiddenNodes.has('pc:copy1'), '静态节点按标注隐藏');
  assert.ok(en.hiddenNodes.has('pc:modal1'), 'en 也藏 badge，弹层跟藏');
  // 触发器藏在弹层内的连锁隐藏。
  const chain = [mk('outer-btn', { hiddenInLocales:['tw'], action:{ type:'open-modal', targets:[{ id:'outer', scope:'page' }] } }),
    { id:'outer', role:'modal', scope:'modal:outer' },
    mk('inner-btn', { parentId:'outer', ancestorIds:['outer'], action:{ type:'open-modal', targets:[{ id:'inner', scope:'page' }] } }),
    { id:'inner', role:'modal', scope:'modal:inner' }];
  const chained = localeHiddenNodes({ byEnd:{ pc:new Map(chain.map((node) => [node.id, node])) }, meta, lang:'tw', scopeLanguages });
  assert.ok(chained.hiddenNodes.has('pc:inner'), '弹层内触发器跟藏后连锁藏内层弹层');
  // 数据矛盾：含基础语言 / 范围外语言必须拒。
  const bad = [mk('x', { hiddenInLocales:['cn'] })];
  assert.throws(() => localeHiddenNodes({ byEnd:{ pc:new Map(bad.map((n) => [n.id, n])) }, meta, lang:'tw', scopeLanguages }), /基础语言/);
  const bad2 = [mk('x', { hiddenInLocales:['jp'] })];
  assert.throws(() => localeHiddenNodes({ byEnd:{ pc:new Map(bad2.map((n) => [n.id, n])) }, meta, lang:'tw', scopeLanguages }), /范围语言/);
});

test('E Chromium：语言可见性排除的节点在成品里 hidden+inert，简中骨架不变',
  { skip:process.env.ONEPAGE_E_BROWSER !== '1', timeout:browserCaseMs }, async () => {
    const { browser } = await launchChromium();
    try {
      const context = await browser.newContext({ serviceWorkers:'block' });
      await context.route('**/*', (route) => route.abort());
      const page = await context.newPage();
      const source = '<!doctype html><html lang="zh-CN"><head><script src="js/config.js" defer></script></head>'
        + '<body><button id="badge">适龄</button><p id="legal">适龄提示文本</p>'
        + '<template><div id="modal-root"><p id="modal-copy">弹窗内容</p></div></template></body></html>';
      const html = await localeHtml(page, source,
        { lang:'tw', tag:'zh-TW', images:[], rows:[], excluded:['badge','legal','modal-root'] }, 'zh-CN');
      await page.setContent(html);
      // 排除节点与弹层根都 hidden+inert——「不该出现」的成品形态。
      for (const sel of ['#badge', '#legal']) {
        assert.equal(await page.locator(sel).evaluate((node) => node.hidden && node.inert), true, sel);
      }
      assert.equal(await page.locator('template').evaluate((node) => {
        const el = node.content.querySelector('#modal-root');
        return el.hidden && el.inert;
      }), true, 'template 内弹层根');
      // 内容仍在 DOM（保留原文），只是隐藏——不是删除。
      assert.equal(await page.locator('#badge').textContent(), '适龄');
      // 未排除语言不传 excluded 时骨架不变。
      const cn = await localeHtml(page, source, { lang:'cn', tag:'zh-CN', images:[], rows:[], excluded:[] }, 'zh-CN');
      assert.ok(!cn.includes('inert'), '简中页不出现 inert');
    } finally { await browser.close(); }
  });

test('B2 语言可见性卡与 binding 投影：卡片作答写 bindings，compile 投影进清单并拒非法值', async () => {
  const { compileOnePage } = await import('../../figma-naming/tool/src/onepage/compile.mjs');
  const { applyAnswers } = await import('../src/apply-answers.mjs');
  const { buildVisibilityQuestions } = await import('../src/questions.mjs');
  // 卡片生成：稿上带 langs 声明的运行时节点出卡。
  const invNode = { id:'n1', role:'btn', label:'年龄', scope:'page', langs:['cn'], status:'determined',
    name:'btn/年龄@go=modal/x@lang=cn' };
  const { questions } = buildVisibilityQuestions({ pc:{ nodes:[invNode], relations:[] } });
  assert.equal(questions.length, 1);
  assert.equal(questions[0].type, 'language-visibility');
  // 答题：hide-in-locales 写 node 级 visibility 绑定。
  const config = applyAnswers({ questions, answers:[{ id:questions[0].id, fingerprint:questions[0].fingerprint,
    value:{ hiddenInLocales:['tw','en','kr'] } }] });
  assert.deepEqual(config.bindings['node:n1'].visibility, { hiddenInLocales:['tw','en','kr'] });
  // 空数组 = 所有语言显示，不写绑定。
  const empty = applyAnswers({ questions, answers:[{ id:questions[0].id, fingerprint:questions[0].fingerprint,
    value:{ hiddenInLocales:[] } }] });
  assert.equal(empty.bindings?.['node:n1'], undefined);
  // 非法值拒。
  assert.throws(() => applyAnswers({ questions, answers:[{ id:questions[0].id, fingerprint:questions[0].fingerprint,
    value:{ hiddenInLocales:['TW'] } }] }), /hiddenInLocales/);
  assert.throws(() => applyAnswers({ questions, answers:[{ id:questions[0].id, fingerprint:questions[0].fingerprint,
    value:{ hiddenInLocales:['tw','tw'] } }] }), /hiddenInLocales/);
  // compile 投影：visibility binding 进清单 hiddenInLocales；非法形状被 BINDING 校验拒。
  const fx = (id, name, children) => ({ id, name, type:'FRAME', children,
    absoluteBoundingBox:{ x:0,y:0,width:100,height:100 } });
  const document = fx('1:1','cn_pc',[fx('1:2','sec/1-首页',[fx('1:3','btn/年龄@go=modal/提示',[])]),
    fx('1:9','modal/提示',[])]);
  const inv = compileOnePage(document, { requestedNodeId:'1:1',
    config:{ bindings:{ 'node:1:3':{ visibility:{ hiddenInLocales:['tw','en','kr'] } } } } });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues));
  const node = inv.nodes.find((item) => item.id === '1:3');
  assert.deepEqual(node.hiddenInLocales, ['tw','en','kr']);
  const bad = compileOnePage(document, { requestedNodeId:'1:1',
    config:{ bindings:{ 'node:1:3':{ visibility:{ hiddenInLocales:['xx'] } } } } });
  assert.ok(bad.issues?.some((issue) => /VISIBILITY_CONFIG/.test(issue.code || issue.message || '')), JSON.stringify(bad.issues));
  const badShape = compileOnePage(document, { requestedNodeId:'1:1',
    config:{ bindings:{ 'node:1:3':{ visibility:'yes' } } } });
  assert.ok(badShape.issues?.some((issue) => /VISIBILITY_CONFIG/.test(issue.code || issue.message || '')), JSON.stringify(badShape.issues));
});

const frame = (id, name, width, height, children, extra) => ({ id, name, type:'FRAME', children,
  absoluteBoundingBox:{ x:0,y:0,width,height }, ...extra });
const jsonFile = (path) => JSON.parse(readFileSync(path));

test('E：拒绝重叠路径和悬空输出别名，不创建目录', (context) => {
  const root = repairFixture(context);
  const input = join(root,'input');
  mkdirSync(input);
  const alias = join(root,'alias');
  symlinkSync(input,alias,'junction');
  const dangling = join(root,'dangling');
  symlinkSync(join(root,'absent'),dangling,'junction');
  for (const output of [input,root,join(input,'new','out'),join(alias,'new','out')]) {
    assert.throws(() => isolatedOutputRoot(output,[input]),/物理分离/);
  }
  assert.throws(() => isolatedOutputRoot(join(dangling,'out'),[input]),/ENOENT/);
  const sibling = join(root,'input-sibling','out');
  assert.equal(isolatedOutputRoot(sibling,[alias]),sibling);
  for (const path of [sibling,join(input,'new'),join(root,'absent')]) assert.equal(existsSync(path),false);
});

function repairFixture(context) {
  const temp = join(realpathSync(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp');
  mkdirSync(temp,{ recursive:true });
  assert.equal(realpathSync(temp),temp);
  const root = mkdtempSync(join(temp,'e-repair-'));
  context.after(() => rmSync(root,{ recursive:true,force:true }));
  return root;
}

test('F：剥离精确语言样式和独享资源，保留共用、基础与历史资产', (context) => {
  const root = repairFixture(context);
  const entries = {
    'page/cn.html':'<link href="css/locales.css"><img src="assets/base.png">',
    'page/jp.html':'<link href="css/locales.css"><img src="assets/shared.png">',
    'page/en.html':'<link href="css/locales.css"><img src="assets/shared.png"><img data-src="assets/only-en.png">',
    'page/assets/base.png':'base','page/assets/shared.png':'shared','page/assets/only-en.png':'en','page/assets/history.png':'historical',
    'page/css/locales.css':'html:lang(en) #copy{font-size:16px}\nhtml:lang(ja) #copy{font-size:15px}\n/* localeOverrides:start */\nhtml:lang(en) #copy{letter-spacing:1px}\n/* localeOverrides:end */\n',
  };
  for (const [path,text] of Object.entries(entries)) {
    mkdirSync(dirname(join(root,path)),{ recursive:true });
    writeFileSync(join(root,path),text);
  }
  const accepted = () => ({ root,binding:{ languages:['cn','en','jp'],files:fileHashes(root) },meta:{ files:{ 'page/assets/base.png':true,'page/assets/history.png':true } } });
  const remaining = projectStrip(accepted(),'en');
  for (const path of ['page/jp.html','page/assets/base.png','page/assets/shared.png','page/assets/history.png']) {
    assert.equal(remaining.get(path).toString(),entries[path]);
  }
  assert.ok(!remaining.has('page/en.html') && !remaining.has('page/assets/only-en.png'));
  assert.doesNotMatch(remaining.get('page/css/locales.css').toString(),/html:lang\(en\)/);
  assert.match(remaining.get('page/css/locales.css').toString(),/html:lang\(ja\)/);
  assert.throws(() => projectStrip(accepted(),'cn'),/只能移出/);
  writeFileSync(join(root,'page/jp.html'),'<img src="assets/Shared.png">');
  assert.throws(() => projectStrip(accepted(),'en'),/断链/);
});

test('E CLI：隔离 .env 认证外语图快照及渲染，父进程 token 优先', (context) => {
  const root = repairFixture(context);
  const standards = fileURLToPath(new URL('../..',import.meta.url));
  const mirror = join(root,'standards');
  cpSync(standards,mirror,{ recursive:true,filter: (source) => !/^(?:\.env(?:\..*)?|node_modules|_tmp|\.cache)$/.test(basename(source)) });
  const envToken = 'e-cli-test-env-token';
  const inherited = 'e-cli-test-inherited-token';
  writeFileSync(join(mirror,'figma-naming/tool/.env'),'FIGMA_ACCESS_TOKEN='+envToken+'\n');
  const input = join(root,'input');
  mkdirSync(join(input,'page/assets'),{ recursive:true });
  mkdirSync(join(input,'page/css'));
  mkdirSync(join(input,'page/js'));
  const files = { 'page/assets/manifest.json':'{"assets":[]}', 'page/css/locales.css':'/* fixture */', 'page/js/main.js':'/* fixture */' };
  for (const [name,bytes] of Object.entries(files)) writeFileSync(join(input,name),bytes);
  const shape = { id:'1:3',type:'RECTANGLE',fills:[{ type:'SOLID' }] };
  const document = { id:'1:2',type:'CANVAS',children:[shape] };
  const plan = { end:'pc',nodeId:shape.id,scope:'page',fileKey:'ETEST',visualFingerprint:indexVisualFingerprints(document).get(shape.id) };
  const dir = join(mirror,'one-page/src/e-multilang');
  const checker = join(dir,'e-check.mjs');
  const locale = join(dir,'locale-html.mjs');
  writeFileSync(checker,readFileSync(checker,'utf8').replace('export function checkInputs(options)', 'function realCheckInputs(options)')
    + '\nexport function checkInputs() { return '+JSON.stringify({ targets:['en'],meta:{ baseLanguage:'cn',files:Object.fromEntries(Object.entries(files)
      .map(([name,bytes]) => [name,{ bytes:Buffer.byteLength(bytes),sha256:byteDigest(bytes) }])) }, b3:{ manifest:{ scope:{ fileKey:'ETEST',fileVersion:'1',nodeId:'1:2' } } } })+'; }\n');
  writeFileSync(locale,readFileSync(locale,'utf8').replace('export function prepareLocale(', 'function realPrepareLocale(')
    + '\nexport function prepareLocale() { return { lang:"en", lists:{}, images:[{ plan:'+JSON.stringify(plan)+' }], byEnd:{ pc:new Map([["1:3",{ role:"img",box:{ x:0,y:0,w:8,h:8 } }]]) } }; }\n');
  const preload = join(root,'fetch.mjs');
  writeFileSync(preload, 'import { writeFileSync } from "node:fs";\n'
    + 'const requests = []; globalThis.fetch = async (address, options) => {\n'
    + ' const url = new URL(address); if (url.origin !== "https://api.figma.com") throw Error("unexpected fixture URL");\n'
    + ' const authorized = new Headers(options.headers).get("X-Figma-Token") === process.env.TEST_EXPECTED_TOKEN;\n'
    + ' requests.push({ path:url.pathname, authorized }); writeFileSync(process.env.TEST_REQUESTS,JSON.stringify(requests));\n'
    + ' if (!authorized || url.pathname === "/v1/images/ETEST") return new Response(null,{status:403});\n'
    + ' return Response.json({version:"1",nodes:{"1:2":{document:'+JSON.stringify(document)+'}}});\n};\n');
  for (const [name,token] of [['dotenv',envToken],['inherited',inherited]]) {
    const requests = join(root,name+'.json');
    const env = { ...process.env,TEST_EXPECTED_TOKEN:token,TEST_REQUESTS:requests };
    delete env.FIGMA_ACCESS_TOKEN;
    delete env.NODE_OPTIONS;
    if (name==='inherited') env.FIGMA_ACCESS_TOKEN = inherited;
    const child = spawnSync(process.execPath,['--import',pathToFileURL(preload).href,join(mirror,'one-page/bin/e-build.mjs'),
      '--page-pack',input,'--handoff-pack',input,'--assets-pack',input,'--approval',join(input,'approval.json'),
      '--check',join(input,'check.json'),'--run-dir',join(root,name)],{ cwd:root,env,encoding:'utf8',timeout:10000 });
    assert.equal((child.stdout+child.stderr).includes(token),false);
    assert.equal(child.status,1,child.error?.message);
    assert.notEqual(child.stdout.trim(),'',child.stderr);
    assert.match(JSON.parse(child.stdout).reason,/没有权限/);
    assert.deepEqual(jsonFile(requests),[{ path:'/v1/files/ETEST/nodes',authorized:true },{ path:'/v1/images/ETEST',authorized:true }]);
  }
});

test('E：素材尺寸、人工锁、地区动作及 H31 路径边界', () => {
  const image = { width:200,height:100,box:{ w:200,h:100 },path:'assets/en.png' };
  assert.equal(verifyLocaleImage(image,image,'hero'),'assets/en.png');
  for (const next of [{ ...image,width:400,height:200 },{ ...image,height:90 },{ ...image,box:{ w:200,h:110 } },undefined]) {
    assert.throws(() => verifyLocaleImage(image,next,'hero'), /尺寸或比例.*hero/);
  }
  const css = '/* localeOverrides:start */\nhtml:lang(en) #copy{font-size:16px}\n/* localeOverrides:end */';
  const row = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true };
  assert.deepEqual(readLocaleLocks(css,'en',[row]),['copy']);
  assert.throws(() => readLocaleLocks(css,'en',[]), /未知/);
  const locale = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
  for (const round of [0,1]) {
    assert.throws(() => planAdjustments(locale,[{ rows:[{ ...row,locked:true }] }],round), /锁定/);
    assert.equal(locale.rules.size,0);
    assert.deepEqual(locale.lists.adjustments,[]);
  }
  assert.throws(() => planAdjustments(locale,[{ rows:[row] }],4), /四步用尽/);
  // 适配链顺序（2026-12-13 用户决定）：box-grow → semantic-wrap → letter-spacing → font-scale。
  {
    const chain = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
    const target = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true, box:{ w:100,h:30 } };
    chain.rows = [target];
    const states = (extra = {}) => [{ rows:[{ ...target, ...extra }] }];
    // 无 ceiling：跳过第 0 步，直接 semantic-wrap。
    assert.ok(planAdjustments(chain, states(), 0).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'semantic-wrap');
    // 第 1 步后仍溢出 → letter-spacing -0.02em。
    assert.ok(planAdjustments(chain, states(), 1).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'letter-spacing');
    assert.ok([...chain.rules].some((rule) => rule.includes('letter-spacing') && rule.includes('-0.02')));
    // 第 2 步后仍溢出 → font-scale（fontPx 16 → 底线 max(.75, 12/16)=.75）。
    assert.ok(planAdjustments(chain, states(), 2).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'font-scale');
    assert.equal(chain.lists.adjustments.at(-1).scale, 0.75);
    assert.ok([...chain.rules].some((rule) => rule.includes('font-size:calc(var(--font-size) * 0.75)')));
  }
  {
    // 有 ceiling（设计上限）：第 0 步先按上限撑大，行打 grown 标记。
    const chain = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
    const target = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true,
      box:{ w:100,h:30 }, ceiling:{ w:140,h:48 } };
    chain.rows = [target];
    const states = () => [{ rows:[{ ...target }] }];
    assert.ok(planAdjustments(chain, states(), 0).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'box-grow');
    assert.equal(target.grown, true);
    const growRule = [...chain.rules].find((rule) => rule.includes('width:calc(var(--width)'));
    assert.ok(growRule && growRule.includes('* 1.4'), '按 ceiling/box 比例撑大');
    assert.ok(growRule.includes('height:calc(var(--height) * 1.6'));
    // 撑大后仍溢出（测量照 ceiling 阈值仍超）→ 进入 semantic-wrap。
    assert.ok(planAdjustments(chain, states(), 1).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'semantic-wrap');
  }
  {
    // 换行门控（2026-12-16 Lead 复查确认）：纯高度溢出（宽度装得下）的行不得 semantic-wrap——
    // 单行盒强转 pre-wrap 会折成两行把高度撑爆。直接进 letter-spacing。
    const chain = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
    const target = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true,
      overflow:true, overflowW:false, overflowH:true, box:{ w:100,h:30 } };
    chain.rows = [target];
    const states = () => [{ rows:[{ ...target }] }];
    assert.ok(planAdjustments(chain, states(), 0).length);
    assert.equal(chain.lists.adjustments.at(-1).kind, 'letter-spacing',
      '纯高度溢出行必须跳过 semantic-wrap（2026-12-14 规则，2026-12-16 Lead 复查）');
    assert.ok(![...chain.rules].some((rule) => rule.includes('white-space:pre-wrap')), '不得写换行规则');
  }
  {
    // 四步全部用尽（有 ceiling 的行走完 0~3 四步）：round=4 停下来报人。
    const chain = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
    const target = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true,
      box:{ w:100,h:30 }, ceiling:{ w:140 } };
    chain.rows = [target];
    const kinds = [];
    for (const round of [0,1,2,3]) {
      assert.ok(planAdjustments(chain, [{ rows:[{ ...target }] }], round).length);
      kinds.push(chain.lists.adjustments.at(-1).kind);
    }
    assert.deepEqual(kinds, ['box-grow','semantic-wrap','letter-spacing','font-scale']);
    assert.throws(() => planAdjustments(chain, [{ rows:[{ ...target }] }], 4), /四步用尽/);
  }
  {
    // 无 ceiling 的行跳过第 0 步，链条提前用尽：round=3 即报人（语义正确——每行走完自己可用的全部步骤）。
    const chain = { tag:'en',rules:new Set(),lists:{ adjustments:[] } };
    const target = { id:'copy', end:'pc', screen:'one', parent:'block', role:'text', fontPx:16,fontLoaded:true,overflow:true, box:{ w:100,h:30 } };
    chain.rows = [target];
    for (const round of [0,1,2]) assert.ok(planAdjustments(chain, [{ rows:[{ ...target }] }], round).length);
    assert.throws(() => planAdjustments(chain, [{ rows:[{ ...target }] }], 3), /四步用尽/);
  }
  {
    // boxCeiling：节点自身/祖先 layout.maxWidth/maxHeight，就近取层；小于设计盒的上限忽略。
    const ancestor = { id:'anc', layout:{ maxWidth:200 }, box:{ w:180,h:40 } };
    const node = { box:{ w:100,h:30 }, layout:{}, ancestorIds:['anc'] };
    assert.deepEqual(boxCeiling(node, new Map([['anc', ancestor]])), { w:200 });
    const nodeBoth = { box:{ w:100,h:30 }, layout:{ maxWidth:150, maxHeight:45 }, ancestorIds:['anc'] };
    assert.deepEqual(boxCeiling(nodeBoth, new Map([['anc', ancestor]])), { w:150, h:45 });
    assert.equal(boxCeiling({ box:{ w:100,h:30 }, layout:{}, ancestorIds:[] }, new Map()), null);
    const smaller = { box:{ w:100,h:30 }, layout:{ maxWidth:80 }, ancestorIds:[] };
    assert.equal(boxCeiling(smaller, new Map()), null);
  }
  const config = { actions:{ social:{ type:'open-link',key:'we' },ordinary:{ type:'open-link',key:'plain' } },
    social:{ we:{ platform:'wechat',regions:['zh-CN'] } } };
  assert.deepEqual(regionalActions(configScript(config),'en'),['social']);
  assert.deepEqual(regionalActions(configScript(config),'zh-CN'),[]);
  assert.throws(() => localeRuntime('different runtime',[{ owner:'list',path:['rows'] }]), /插入点/);
});

const configScript = (config) => 'window.OnePageConfig = JSON.parse(' + JSON.stringify(JSON.stringify(config)) + ');\n';

test('E Chromium：双端九档遍历两 TAB 与弹层，定位遮挡、溢出并实测非空数据过滤归零',
  { skip:process.env.ONEPAGE_E_BROWSER !== '1', timeout:browserCaseMs }, async (context) => {
    const temp = join(realpathSync(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp');
    mkdirSync(temp,{ recursive:true });
    assert.equal(realpathSync(temp),temp);
    const root = mkdtempSync(join(temp,'e-layout-'));
    context.after(() => rmSync(root,{ recursive:true,force:true }));
    const ends = ['pc','mobile'];
    const config = { language:'en', bindings:{},actions:{},social:{} };
    const meta = { ends,nodes:[] };
    const fields = [{ language:'by-language',languageMissing:'hide-item',locations:[] }];
    const rows = [];
    const html = ends.map((end) => {
      config.actions[end+'-open'] = { type:'open-modal',targets:[end+'-modal'] };
      config.bindings[end+'-list'] = { data:{ kind:'list',path:['cards'] } };
      config.bindings[end+'-field'] = { fields:{ field:{ target:'text',path:['cards',{ itemOf:'list' },'title'] } } };
      config.bindings[end+'-paging'] = { pagination:{ list:end+'-list',perPage:1 } };
      meta.nodes.push({ end,nodeId:'list',domId:end+'-list' },{ end,nodeId:'field',domId:end+'-field' });
      fields[0].locations.push({ end,nodeId:'field' });
      for (const suffix of ['first','second','modal-copy']) rows.push({ end,id:end+'-'+suffix,untranslated:true });
      return '<div data-device="'+end+'"><section class="screen" data-screen="one" id="'+end+'-screen">'
        + '<button data-tab-group="'+end+'-tabs" data-tab-target="'+end+'-panel-a" data-content-key="a" id="'+end+'-tab-a">One</button>'
        + '<button data-tab-group="'+end+'-tabs" data-tab-target="'+end+'-panel-b" data-content-key="b" id="'+end+'-tab-b">Two</button>'
        + '<div id="'+end+'-panel-a"><p id="'+end+'-first">First</p></div>'
        + '<div id="'+end+'-panel-b" hidden inert><p id="'+end+'-second">Second</p><span id="'+end+'-cover"></span><button data-action id="'+end+'-open">Open</button></div>'
        + '<div data-carousel="'+end+'-carousel" id="'+end+'-paging"><div id="'+end+'-list" data-node-key="list"><template data-item-template><div data-carousel-item><span id="'+end+'-field">Card</span></div></template></div>'
        + '<div data-empty-for="'+end+'-list" hidden inert>Empty</div></div></section>'
        + '<section data-overlay id="'+end+'-modal" hidden inert><p id="'+end+'-modal-copy">Details</p></section></div>';
    }).join('');
    const samples = [{ id:'success-full',testData:true,data:{ cards:[{ title:{ zh_CN:'卡片',en_US:'Card' } }] } }];
    const filterCases = languageFilterCases({ fields,samples,config,meta,lang:'en' });
    const baseRuntime = '(' + runtime.toString() + ')();\n';
    const css = 'html{font:16px sans-serif}[hidden]{display:none!important}p{width:max-content}';
    const render = (script, styles = '') => {
      writeFileSync(join(root,'en.html'), '<!doctype html><html lang="en"><head><style>'
        + css + styles + '</style><script src="config.js" defer></script><script src="runtime.js" defer></script></head><body>'
        + html + '<output id="site-status"></output></body></html>');
      writeFileSync(join(root,'runtime.js'),script);
    };
    writeFileSync(join(root,'config.js'),configScript(config));
    render(localeRuntime(baseRuntime,filterCases));
    const { browser } = await launchChromium();
    const locale = { lang:'en',tag:'en',rows,filterCases };
    try {
      const measured = await measureStage('E dual viewport and H31',() => measureLocale(browser,root,locale,meta));
      for (const end of ends) for (const state of ['-screen','-screen:'+end+'-tab-a','-screen:'+end+'-tab-b','-screen:'+end+'-tab-b:'+end+'-open']) {
        assert.equal(measured.filter((record) => record.end===end && record.state===end+state).length,9);
      }
      assert.equal(measured.filter((record) => record.state.startsWith('H31:') && record.empty && record.items===0).length,2);
      assert.equal(measured.flatMap((record) => record.rows).some((row) => row.overflow || row.occluded),false);
      render(baseRuntime);
      await assert.rejects(measureLocale(browser,root,{ ...locale,rows:[] },{ ends:['pc'] }), /H31.*"items":1.*"empty":false/);
      render(localeRuntime(baseRuntime,filterCases),'#pc-modal-copy{transform:translateX(-100vw)}#mobile-panel-b{position:relative}#mobile-cover{position:absolute;top:0;left:0;width:100px;height:18px;background:black}');
      const negative = await measureLocale(browser,root,{ ...locale,filterCases:[] },meta);
      assert.ok(negative.some((record) => record.state.endsWith('pc-open') && record.rows.some((row) => row.id==='pc-modal-copy' && row.overflow)));
      assert.ok(negative.some((record) => record.state.endsWith('mobile-tab-b') && record.rows.some((row) => row.id==='mobile-second' && row.occluded)));
      assert.throws(() => planAdjustments({ tag:'en' },negative,0),/遮挡/);
    } finally { await browser.close(); }
  });

test('H Chromium：单语穿过 B2 首次商用和 xdsite 评论关口后冻结',
  { skip:process.env.ONEPAGE_G_BROWSER !== '1',timeout:browserCaseMs },async (context) => {
    const temporary = join(realpathSync(fileURLToPath(new URL('../../..',import.meta.url))),'_tmp');
    mkdirSync(temporary,{recursive:true});
    const root = mkdtempSync(join(temporary,'h-single-'));
    context.after(() => rmSync(root,{recursive:true,force:true}));
    const directory = (name) => { const path = join(root,name); mkdirSync(path); return path; };
    const write = (name,value) => {
      const path = join(root,name + '.json');
      const bytes = JSON.stringify(value);
      writeFileSync(path,bytes,{flag:'wx'});
      return {path,sha256:byteDigest(bytes)};
    };
    const attach = (target,key,value,name = 'single-' + key) => {
      const {path,sha256} = write(name,value);
      Object.assign(target,{[key]:path,[key + 'Sha256']:sha256});
    };
    const word = frame('10:3','标题',600,130,[],{type:'TEXT',characters:'首页',style:{fontFamily:'One Page Fixture',fontWeight:400,fontSize:44}});
    const document = {id:'1:2',name:'H single',type:'CANVAS',children:[frame('10:1','cn_pc',3840,2160,
      [frame('10:2','sec/1-首页',3840,2160,[word])])]};
    const fetchImpl = async (address) => {
      assert.equal(new URL(address).hostname,'api.figma.com');
      return Response.json({version:'1',nodes:{'1:2':{document}}});
    };
    const tokenValue = 'h-offline-fixture';
    const fonts = directory('candidate-fonts');
    const libraryDir = join(root,'fonts-library');
    writeFileSync(join(fonts,'candidate.otf'),readFileSync(new URL('./fixtures/fonts/one-page-variable.otf',import.meta.url)));
    const fontDiscovery = {directories:[fonts],libraryDir};
    const stateDir = directory('state');
    const engine = {stateDir,stages:{A:{url:'https://www.figma.com/design/HSINGLE/fixture?node-id=1-2',languages:'cn',baseLanguage:'cn',platform:'pc',runRoot:join(root,'producer')}}};
    const {stages} = engine;
    const fixture = {A:{tokenValue,fetchImpl},B1:{tokenValue,fetchImpl},B2:{tokenValue},C1:{tokenValue,fetchImpl,python:pillowPython()}};
    const run = () => runAutoOnePage(engine,fixture);
    const state = () => jsonFile(join(stateDir,'auto-onepage.json'));
    const actor = '合成验收夹具', basis = '本地测试，不授权生产';
    const draft = await run();
    assert.equal(draft.group,1,JSON.stringify(draft));
    Object.assign(stages.A,{shownFp:draft.details.fingerprintPrefix,confirmQuote:actor,confirmSource:'test'});
    stages.B2 = {fontDiscovery};
    stages.C1 = {runDir:join(root,'c1')};
    stages.C2 = {runDir:join(root,'c2')};
    const b2 = await run();
    assert.equal(b2.step,'B2',JSON.stringify(b2));
    assert.equal(b2.group,2);
    const card = b2.details.questions.find(item => item.type === 'font-candidates');
    assert.ok(card?.options.length,JSON.stringify(b2.details.questions));
    assert.equal(existsSync(join(libraryDir,'registry.json')),false);
    assert.deepEqual(state().receipts.map(({step}) => step),['A','B1']);
    const answer = write('font-confirmation',[{id:card.id,fingerprint:card.fingerprint,value:{confirmed:[{
      id:card.options[0].id,license:'SIL Open Font License 1.1',evidence:basis,
    }]}}]);
    stages.B2.answers = answer.path;
    stages.B2.confirmSource = "user-explicit";
    stages.B2.confirmQuote = actor;
    stages.B2.confirmedAt = "2026-12-03T00:00:00.000Z";


    const beforeC3 = await run();
    assert.equal(beforeC3.step,'C3',JSON.stringify(beforeC3));
    assert.equal(jsonFile(join(libraryDir,'registry.json')).entries.length,1);
    const c2 = state().receipts.find(item => item.step === 'C2');
    const meta = jsonFile(join(dirname(c2.path),'c2-build-meta.json'));
    const refs = directory('refs');
    const screenshot = execFileSync(pillowPython(),['-B','-c','from PIL import Image; import sys; Image.new("RGB",(1280,720),"#0a0b10").save(sys.stdout.buffer,"PNG")']);
    writeFileSync(join(refs,'screen.png'),screenshot);
    const index = Buffer.from(JSON.stringify({schema:'onepage-pixel-reference/v1',baseLanguage:meta.baseLanguage,scopeVersion:meta.scopeVersion,
      b3Digest:meta.b3.digest,screens:[{end:'pc',nodeId:'10:2',viewport:{width:1280,height:720},path:'screen.png',sha256:byteDigest(screenshot),local:[]}]}));
    const references = join(refs,'index.json');
    writeFileSync(references,index);
    stages.C3 = {out:directory('c3'),references,referencesSha256:byteDigest(index)};
    stages.D = {output:join(directory('d'),'approved')};
    stages.xdsite = {previewOutput:directory('preview'),output:join(root,'xdsite-approved')};
    stages.G = {output:directory('g')};
    stages.H = {output:directory('deliverables'),slug:'single-page',version:'v1.0'};
    const d = await run();
    assert.equal(d.step,'D',JSON.stringify(d));
    attach(stages.D,'confirmation',{schema:'onepage-d-dialogue-confirmation/v1',designer:actor,basis: reviewReply('D', inspectAcceptance(d.details.inputs).fingerprint),
      fingerprint:inspectAcceptance(d.details.inputs).fingerprint},'single-design-confirmation');
    const preview = await run();
    assert.equal(preview.group,4,JSON.stringify(preview));
    assert.equal(preview.step,'xdsite');
    assert.ok(!state().receipts.some(({step}) => step === 'E' || step === 'F'));
    const {manifest,manifestSha256} = inspectRound(preview.details.roundDir);
    const target = {siteId:'synthetic-single',slug:'synthetic-single',url:'https://synthetic-single.workers.xd.team/',
      project:manifest.binding.project,exposure:'internal',accessMode:'org',acl:[]};
    attach(stages.xdsite,'target',{schema:'onepage-xdsite-project-target/v1',...target});
    attach(stages.xdsite,'siteLock',{schema:'onepage-xdsite-site-lock/v1',...target});
    let offline = true;
    fixture.xdsite = { fetchImpl:async url => {
      const path = new URL(url).pathname;
      if (path === '/api/qa-comments') return offline ? new Response(null,{status:503}) : Response.json({durable:true,comments:[]});
      return new Response(path.endsWith('.json') ? '{}' : '<html>preview</html>');
    } };
    attach(stages.xdsite,'live',{schema:'onepage-xdsite-plugin-readback/v1',...target,deploymentId:null});
    attach(stages.xdsite,'deployConfirmation',{schema:'onepage-xdsite-deploy-confirmation/v1',target,manifestSha256,previousDeploymentId:null,basis});
    const planned = await run();
    assert.equal(planned.details.status,'plan-only',JSON.stringify(planned));
    const {plan} = planned.details;
    attach(stages.xdsite,'receipt',{schema:'onepage-xdsite-plugin-receipt/v1',ok:true,target,previousDeploymentId:null,
      manifestSha256,verifiedFiles:plan.files,previewUrl:plan.previewUrl,result:{status:'succeeded',site:{slug:target.slug},
        target:{url:target.url},deployment:{status:'succeeded',id:'synthetic-local-only',siteId:target.siteId,buildRevision:plan.sourceRevision}}});
    const comment = {commentId:'wording',version:manifest.round,lang:'cn',end:'pc',screen:null,text:'合成评论'};
    stages.xdsite.batches = [write('comments',{schema:'onepage-xdsite-comments/v1',version:manifest.round,fingerprint:manifest.fingerprint,comments:[comment]})];
    const triage = await run();
    assert.equal(triage.group,4);
    assert.equal(triage.delivery.commentRead,'failed');
    offline = false;
    assert.equal(triage.details.comments[0].route,'manual');
    assert.ok(!state().receipts.some(({step}) => step === 'xdsite' || step === 'G'));
    stages.xdsite.decisions = write('comment-confirmation',{wording:{kind:'base-language',basis}});
    const finalReview = await run();
    assert.equal(finalReview.group,4);
    assert.equal(finalReview.delivery.commentRead,'passed');
    assert.deepEqual(state().previewChecks.map(row => row.commentRead),['failed','passed']);
    assert.deepEqual(finalReview.details,{manifestSha256});
    attach(stages.xdsite,'confirmation',{schema:'onepage-xdsite-stakeholder-dialogue/v1',stakeholder:actor,basis,
      fingerprint:manifest.fingerprint,manifestSha256,receiptSha256:stages.xdsite.receiptSha256,previewUrl:plan.previewUrl});
    const h = await run();
    assert.equal(h.step,'H',JSON.stringify(h));
    assert.equal(h.group,5);
    attach(stages.H,'confirmation',{schema:'onepage-h-freeze-confirmation/v1',slug:stages.H.slug,version:stages.H.version,actor,basis,...h.details},'single-freeze-confirmation');
    const frozen = await run();
    assert.equal(frozen.status,'pass',JSON.stringify(frozen));
    assert.deepEqual(state().receipts.map(({step}) => step),['A','B1','B2','B3','C1','C2','C3','D','xdsite','G','H']);
    const trace = jsonFile(join(dirname(frozen.record),'trace-chain.json'));
    assert.deepEqual(trace.languages,['cn']);
    assert.equal(trace.E.status,'skipped');
    assert.equal(trace.F.status,'skipped');
    assert.equal(trace.xdsite.previewUrl,plan.previewUrl);
    const release = state().receipts.filter(({step})=>step==='G'||step==='H');
    for (const receipt of release) {
      const files = Object.keys(fileHashes(dirname(receipt.path)));
      assert.deepEqual(files.filter((name)=>/(?:^|\/)(?:qa-preview|qa-shell|xdsite-toolbar|qa-[a-z])/.test(name)),[]);
    }
    assert.deepEqual(await run(),frozen);
  });

test('E/F Chromium：同版 A→D 合成凭证、独立页验收、锁区迁移和整组签发',
  { skip:process.env.ONEPAGE_E_BROWSER !== '1', timeout:browserCaseMs }, async (context) => {
    const temp = join(realpathSync(fileURLToPath(new URL('../../..', import.meta.url))), '_tmp');
    mkdirSync(temp, { recursive:true });
    assert.equal(realpathSync(temp), temp);
    const root = mkdtempSync(join(temp, 'e-fixture-'));
    context.after(() => rmSync(root, { recursive:true, force:true }));
    const word = frame('10:3','标题',600,130,[],{ type:'TEXT', characters:'首页', style:{ fontFamily:'One Page Fixture',fontWeight:400,fontSize:44 } });
    const nav = frame('10:6','btn/下一屏@action=nextScreen',1000,300,[],{ absoluteBoundingBox:{ x:1600,y:160,width:1000,height:300 } });
    const link = frame('10:8','btn/活动@link=event',450,180,[],{absoluteBoundingBox:{x:2750,y:160,width:450,height:180}});
    const section = frame('10:2','sec/1-首页',3840,2160,[word,nav,link]);
    const follow = { ...word,id:'10:5',absoluteBoundingBox:{ ...word.absoluteBoundingBox,y:2200 } };
    const second = frame('10:4','sec/2-后页',3840,2160,[follow],{ absoluteBoundingBox:{ x:0,y:2200,width:3840,height:2160 } });
    const mobileNav = frame('11:4','btn/下一屏@action=nextScreen',600,220,[],{ absoluteBoundingBox:{ x:70,y:160,width:600,height:220 } });
    const mobileLink = frame('11:8','btn/活动@link=event',280,140,[],{absoluteBoundingBox:{x:70,y:440,width:280,height:140}});
    const mobileFirst = frame('11:2','sec/1-首页',750,1430,[mobileNav,mobileLink]);
    const mobileSecond = frame('11:3','sec/2-后页',750,1430,[],{ absoluteBoundingBox:{ x:0,y:1430,width:750,height:1430 } });
    const document = { id:'1:2',name:'E fixture',type:'CANVAS',children:[frame('10:1','cn_pc',3840,4360,[section,second]),
      frame('11:1','cn_mobile',750,2860,[mobileFirst,mobileSecond])] };
    const fetchImpl = async (address) => {
      assert.equal(new URL(address).hostname, 'api.figma.com');
      return Response.json({ version:'1', nodes:{ '1:2':{ document } } });
    };
    const options = { url:'https://www.figma.com/design/ETEST/fixture?node-id=1-2', languages:'cn,en', baseLanguage:'cn', platform:'pc+mobile',
      runRoot:join(root,'producer'), tokenValue:'e-offline-synthetic-token', fetchImpl };
    const stateDir = join(root,'auto');
    mkdirSync(stateDir);
    const { tokenValue,fetchImpl:fixtureFetch,...scopeOptions } = options;
    const engine = { stateDir,stages:{A:scopeOptions} };
    const local = {A:{tokenValue,fetchImpl:fixtureFetch},B1:{tokenValue,fetchImpl:fixtureFetch},
      B2:{tokenValue,fontDiscovery:{directories:[]}},C1:{tokenValue,fetchImpl:fixtureFetch,python:pillowPython()}};
    const waiting = await runAutoOnePage(engine,local);
    assert.equal(waiting.group,1,JSON.stringify(waiting));
    const configPath = projectConfigPath(options.runRoot,'ETEST','1:2');
    const base = readFileSync(new URL('./fixtures/fonts/one-page-variable.otf', import.meta.url));
    const english = Buffer.from(readFileSync(new URL('./fixtures/fonts/e-copy-fixture.otf.base64', import.meta.url), 'utf8'), 'base64');
    const font = (file, bytes) => ({ file, format:'otf', weights:[400], source:'fixture', license:'fixture license', digest:'sha256:' + byteDigest(bytes) });
    writeProjectConfigAtomic(configPath, { actions:{ nextScreen:{ type:'next-section' } }, fonts:{ faces:{ 'One Page Fixture/400':{ cn:'cn',en:'en' } },
      resources:{ cn:font('cn.otf',base), en:font('en.otf',english) } } });
    writeFileSync(join(dirname(configPath),'cn.otf'),base);
    writeFileSync(join(dirname(configPath),'en.otf'),english);
    const l10nSnapshot = join(root,'translations.json');
    writeFileSync(l10nSnapshot, JSON.stringify({ source:{range:'fixture!A1:B2'},values:[['简中','英语'],['首页','Home']] }));
    engine.stages = { A:{ ...scopeOptions,shownFp:waiting.details.fingerprintPrefix,confirmQuote:'合成测试确认',confirmSource:'test' },
      B2:{ l10nSnapshot,fontDiscovery:{directories:[]} },C1:{runDir:join(root,'c1')},C2:{runDir:join(root,'c2')} };
    const untilC3 = await runAutoOnePage(engine,local);
    assert.equal(untilC3.step,'C3',JSON.stringify(untilC3));
    const state = jsonFile(join(stateDir,'auto-onepage.json'));
    assert.deepEqual(state.receipts.map(({step}) => step),['A','B1','B2','B3','C1','C2']);
    assert.deepEqual(await runAutoOnePage(engine,local),untilC3);
    const [scopeEntry,b3Entry,c1Entry,c2Entry] = ['A','B3','C1','C2'].map(step => state.receipts.find(entry => entry.step === step));
    const b3 = { pack:dirname(b3Entry.path),version:b3Entry.version,scopeVersion:scopeEntry.version };
    const upstream = { pack:b3.pack, expectVersion:b3.version, scopeVersion:b3.scopeVersion, consumerContract:HANDOFF_CONSUMER };
    const assets = { assetsPack:dirname(c1Entry.path),assetsVersion:c1Entry.version,assetsSha256:jsonFile(c1Entry.path).output.digest };
    const c2 = { pack:dirname(c2Entry.path),version:c2Entry.version };
    const metaPath = join(c2.pack,'c2-build-meta.json');
    const stagePath = join(c2.pack,'stage-record.json');
    const originalMeta = readFileSync(metaPath);
    const originalStage = readFileSync(stagePath);
    const { version:initialVersion,...pageBody } = jsonFile(metaPath);
    assert.equal(initialVersion,c2.version);
    const title = pageBody.nodes.find((node) => node.nodeId===word.id);
    const lockCss = '/* localeOverrides:start */\nhtml:lang(en) #' + title.domId + '{letter-spacing:1px}\n/* localeOverrides:end */\n';
    const cssPath = 'page/css/locales.css';
    const originalCss = readFileSync(join(c2.pack,cssPath));
    writeFileSync(join(c2.pack,cssPath),lockCss);
    pageBody.files[cssPath] = { bytes:Buffer.byteLength(lockCss),sha256:byteDigest(lockCss) };
    const meta = { ...pageBody,version:sha256Hex(pageBody) };
    const metaBytes = JSON.stringify(meta);
    const { version:initialStageVersion,...stageBody } = jsonFile(stagePath);
    assert.equal(initialStageVersion,sha256Hex(stageBody));
    writeFileSync(metaPath,metaBytes);
    writeFileSync(stagePath,JSON.stringify(buildStageRecord({ ...stageBody,output:{ ...stageBody.output,version:meta.version,digest:byteDigest(metaBytes) } })));
    await assert.rejects(runAutoOnePage(engine,local),/阶段凭证已漂移：C2/);
    const viewport = { width:1280,height:720 };
    const refs = join(root,'refs');
    mkdirSync(refs);
    const screens = [section,second].map(({ id },number) => {
      const screen = meta.nodes.find((node) => node.nodeId === id);
      const controls = [nav,link].map(({id:nodeId}) => meta.nodes.find((node) => node.nodeId === nodeId));
      const local = number === 0 ? controls.map(button => ({domId:button.domId,region:targetRegion(meta,screen,button,viewport).region})) : [];
      const png = execFileSync(pillowPython(),['-B','-c','from PIL import Image; import sys; image=Image.new("RGB",(1280,720),"#0a0b10"); image.save(sys.stdout.buffer,"PNG")']);
      const path = 'screen-' + number + '.png';
      writeFileSync(join(refs,path),png);
      return { end:'pc',nodeId:id,viewport,path,sha256:byteDigest(png),local };
    });
    const mobileViewport = { width:375,height:715 };
    for (const { id } of [mobileFirst,mobileSecond]) {
      const screen = meta.nodes.find((node) => node.nodeId === id);
      const controls = [mobileNav,mobileLink].map(({id:nodeId}) => meta.nodes.find((node) => node.nodeId === nodeId));
      const local = id === mobileFirst.id ? controls.map(button => ({domId:button.domId,region:targetRegion(meta,screen,button,mobileViewport).region})) : [];
      const mobilePng = execFileSync(pillowPython(),['-B','-c','from PIL import Image; import sys; image=Image.new("RGB",(375,715),"#0a0b10"); image.save(sys.stdout.buffer,"PNG")']);
      const path = 'mobile-' + id.split(':')[1] + '.png';
      writeFileSync(join(refs,path),mobilePng);
      screens.push({ end:'mobile',nodeId:id,viewport:mobileViewport,path,sha256:byteDigest(mobilePng),local });
    }
    const index = Buffer.from(JSON.stringify({ schema:'onepage-pixel-reference/v1',baseLanguage:meta.baseLanguage,scopeVersion:meta.scopeVersion,
      b3Digest:meta.b3.digest,screens }));
    const references = join(refs,'index.json');
    writeFileSync(references,index);
    if (process.env.ONEPAGE_G_BROWSER === '1' && process.env.ONEPAGE_F_BROWSER === '1') {
      const patchedStage = readFileSync(stagePath);
      writeFileSync(metaPath,originalMeta);
      writeFileSync(stagePath,originalStage);
      writeFileSync(join(c2.pack,cssPath),originalCss);
      try {
        const prepare = (name) => {const dir = join(root,name); mkdirSync(dir); return dir;};
        const claim = (name,value) => {
          const confirmation = join(root,name + '.json');
          const content = JSON.stringify(value);
          writeFileSync(confirmation,content,{flag:'wx'});
          return { confirmation,confirmationSha256:byteDigest(content) };
        };
        const actor = '合成测试', basis = '仅用于夹具';
        const { stages } = engine;
        stages.C3 = {out:prepare('auto-c3'),references,referencesSha256:byteDigest(index)};
        stages.D = {output:join(prepare('auto-d'),'approval')};
        stages.E = {runDir:join(root,'auto-e')};
        stages.F = {output:join(root,'auto-f')};
        stages.G = {output:prepare('auto-g'),skipXdsite:true};
        stages.H = {output:prepare('deliverables'),slug:'auto-h',version:'v1.0'};
        const d = await runAutoOnePage(engine,local);
        assert.equal(d.step,'D',JSON.stringify(d));
        assert.equal(d.group,3);
        Object.assign(stages.D,claim('auto-d-confirm',{schema:'onepage-d-dialogue-confirmation/v1',designer:actor,basis: reviewReply('D', inspectAcceptance(d.details.inputs).fingerprint),
          fingerprint:inspectAcceptance(d.details.inputs).fingerprint}));
        const f = await runAutoOnePage(engine,local);
        assert.equal(f.step,'F',JSON.stringify(f));
        const accepted = inspectF(f.details.inputs);
        Object.assign(stages.F,claim('auto-f-confirm',{schema:'onepage-f-dialogue-confirmation/v1',designer:actor,basis: reviewReply('F', accepted.fingerprint),
          fingerprint:accepted.fingerprint,languages:accepted.binding.languages}));
        const g = await runAutoOnePage(engine,local);
        assert.equal(g.group,4,JSON.stringify(g));
        const fStage = join(stages.F.output,'stage-record.json');
        const { fingerprint,binding } = inspectSiteSource({ ...f.details.inputs,fRecord:fStage,fVersion:jsonFile(fStage).output.version });
        const skip = claim('auto-skip-confirm',{schema:'onepage-g-skip-confirmation/v1',actor,basis,fingerprint,details:binding.approval});
        Object.assign(stages.G,{skipConfirmation:skip.confirmation,skipConfirmationSha256:skip.confirmationSha256});
        const h = await runAutoOnePage(engine,local);
        assert.equal(h.step,'H',JSON.stringify(h));
        assert.equal(h.group,5);
        Object.assign(stages.H,claim('auto-h-confirm',{schema:'onepage-h-freeze-confirmation/v1',slug:stages.H.slug,
          version:stages.H.version,actor,basis,...h.details}));
        const frozen = await runAutoOnePage(engine,local);
        assert.equal(frozen.status,'pass',JSON.stringify(frozen));
        assert.deepEqual(await runAutoOnePage(engine,local),frozen);
        await measureStage('H actual B4 C4 E revision',async () => {
          const old = jsonFile(join(stateDir,'auto-onepage.json')).receipts;
          const oldEntry = (step) => old.find(row => row.step === step);
          const oldFreeze = dirname(dirname(frozen.record));
          const frozenBytes = fileHashes(oldFreeze);
          const revision = { ...scopeOptions,runRoot:join(root,'revision-producer'),tokenValue,fetchImpl:fixtureFetch };
          const draft = await runAScope(revision);
          assert.ok(draft.ok,JSON.stringify(draft));
          const current = {...revision,runDir:draft.runDir};
          const nextConfig = projectConfigPath(revision.runRoot,'ETEST','1:2');
          cpSync(dirname(configPath),dirname(nextConfig),{ recursive:true });
          const config = jsonFile(nextConfig);
          config.links.event.url = 'https://updated.example.invalid/';
          writeProjectConfigAtomic(nextConfig,config);
          assert.ok((await runAScope({...current,shownFp:draft.fingerprintPrefix,confirmQuote:actor,confirmSource:'test'})).ok);
          assert.ok((await runBExtract(current)).ok);
          let supplemented = await runBSupplement({...current,l10nSnapshot,fontDiscovery:{directories:[]}});
          if (supplemented.result === 'needs-input') {
            const answers = (supplemented.questions ?? []).filter((card) => card.object === 'external-link').map((card) => ({
              id: card.id, fingerprint: card.fingerprint, value: { key: card.evidence?.key || 'event', identity: '活动', url: null },
            }));
            assert.ok(answers.length, JSON.stringify(supplemented.questions));
            supplemented = await runBAnswer({
              runRoot: revision.runRoot, runDir: current.runDir, answersValue: answers,
              confirmSource: 'user-explicit', confirmQuote: actor, confirmedAt: '2026-12-03T00:00:00.000Z',
              l10nSnapshot, fontDiscovery: { directories: [] },
            });
          }
          assert.equal(supplemented.result,'pass',JSON.stringify(supplemented));
          engine.revision = {id:'layout-2',runDir:draft.runDir};
          const patchRoot = prepare('auto-c4');
          stages.C4 = {runDir:patchRoot,references,referencesSha256:byteDigest(index),fontDiscovery:{directories:[]}};
          const stale = await runAutoOnePage(engine,{...local,C4:{tokenValue,fetchImpl:fixtureFetch}});
          assert.equal(stale.step,'C4',JSON.stringify(stale));
          assert.match(stale.result?.message ?? '',/参考|复验/);
          const pending = jsonFile(join(stateDir,'auto-onepage.json'));
          assert.deepEqual(pending.receipts.map(({step}) => step),['B4']);
          const delta = jsonFile(join(dirname(pending.receipts[0].path),'delta-manifest.json'));
          assert.equal(delta.basePackVersion,b3.version);
          assert.equal(delta.source.fileVersion,'1');
          assert.deepEqual(delta.affectedSharedDeps.map(({kind}) => kind),['config']);
          const newIndex = Buffer.from(JSON.stringify({...JSON.parse(index),b4Digest:jsonFile(pending.receipts[0].path).output.digest}));
          const newReferences = join(refs,'revision-index.json');
          writeFileSync(newReferences,newIndex);
          Object.assign(stages.C4,{references:newReferences,referencesSha256:byteDigest(newIndex)});
          const oldApproval = {...stages.D};
          stages.D = {output:join(prepare('auto-d2'),'approval')};
          const revisedD = await runAutoOnePage(engine,{...local,C4:{tokenValue,fetchImpl:fixtureFetch}});
          assert.equal(revisedD.step,'D',JSON.stringify(revisedD));
          assert.notEqual(revisedD.details.inputs.pageVersion,oldEntry('C3').context.pageVersion);
          assert.match(readFileSync(join(revisedD.details.inputs.pagePack,'page/js/config.js'),'utf8'),/https:\/\/updated\.example\.invalid\//);
          assert.equal(checkEntry(oldEntry('D').path,{...revisedD.details.inputs,expectedStage:'D',expectedOutputKind:'d-design-approved',expectedOutputVersion:oldEntry('D').version}).ok,false);
          assert.notEqual(inspectAcceptance(revisedD.details.inputs).fingerprint,jsonFile(oldApproval.confirmation).fingerprint);
          Object.assign(stages.D,claim('auto-d2-confirm',{schema:'onepage-d-dialogue-confirmation/v1',designer:actor,basis: reviewReply('D', inspectAcceptance(revisedD.details.inputs).fingerprint),
            fingerprint:inspectAcceptance(revisedD.details.inputs).fingerprint}));
          stages.E = {runDir:join(root,'auto-e2')};
          stages.F = {output:join(root,'auto-f2')};
          const revisedF = await runAutoOnePage(engine,local);
          assert.equal(revisedF.step,'F',JSON.stringify(revisedF));
          const revisedState = jsonFile(join(stateDir,'auto-onepage.json'));
          assert.deepEqual(revisedState.receipts.map(({step}) => step),['B4','C4','D','E']);
          const revisedE = revisedState.receipts.at(-1);
          assert.notEqual(revisedE.version,oldEntry('E').version);
          const revisedDOutput = jsonFile(revisedState.receipts[2].path).output;
          assert.deepEqual(jsonFile(revisedE.path).inputs[0],{kind:revisedDOutput.kind,version:revisedDOutput.version,
            digest:revisedDOutput.digest,scopeVersion:b3.scopeVersion});
          assert.equal(checkEntry(oldEntry('F').path,{...revisedF.details.inputs,expectedStage:'F',expectedOutputKind:'f-design-approved',expectedOutputVersion:oldEntry('F').version}).ok,false);
          assert.deepEqual(fileHashes(oldFreeze),frozenBytes);
          return {status:'pass'};
        });
      } finally {
        writeFileSync(metaPath,metaBytes);
        writeFileSync(stagePath,patchedStage);
        writeFileSync(join(c2.pack,cssPath),lockCss);
      }
    }
    const out = join(root,'c3');
    mkdirSync(out);
    const checked = await measureStage('E approved fixture C3',() => runCCheck({ ...upstream, handoffPack:b3.pack,
      pack:c2.pack, expectVersion:meta.version, out, references, referencesSha256:byteDigest(index) }));
    assert.equal(checked.status,'pass',JSON.stringify(checked.rounds?.[0]?.problems ?? checked));
    const approvalInput = { check:join(checked.rounds[0].root,'stage-record.json'), pagePack:c2.pack, pageVersion:meta.version,
      checkVersion:checked.rounds[0].version, scopeVersion:b3.scopeVersion };
    const acceptance = inspectAcceptance(approvalInput);
    const confirmation = join(root,'confirmation.json');
    const confirmationBytes = Buffer.from(JSON.stringify({ schema:'onepage-d-dialogue-confirmation/v1', designer:'合成夹具', basis: reviewReply('D', acceptance.fingerprint), fingerprint:acceptance.fingerprint }));
    writeFileSync(confirmation,confirmationBytes);
    const approvalRoot = join(root,'approval');
    mkdirSync(approvalRoot);
    const staleD = JSON.stringify({...JSON.parse(confirmationBytes),basis:'旧版用户同意交付'});
    writeFileSync(confirmation,staleD);
    assert.throws(() => approve({ ...approvalInput, output:join(approvalRoot,'approved'), confirmation, confirmationSha256:byteDigest(staleD) }), /未收到本版/);
    writeFileSync(confirmation,confirmationBytes);
    const approved = approve({ ...approvalInput, output:join(approvalRoot,'approved'), confirmation, confirmationSha256:byteDigest(confirmationBytes) });
    const eInputs = { ...approvalInput, ...assets, approval:approved.record, approvalVersion:approved.version, handoffPack:b3.pack, handoffVersion:b3.version,
      consumerContract:HANDOFF_CONSUMER, runDir:join(root,'e') };

    // —— 单语预览轮（范围有外语但简中先行交付给人看）：不走 E/F，清单必须显式标单语、外语义务必须随行 ——
    {
      const monoInputs = { ...approvalInput, ...assets, approval:approved.record, approvalVersion:approved.version,
        handoffPack:b3.pack, handoffVersion:b3.version, consumerContract:HANDOFF_CONSUMER };
      const noFlagOut = join(root,'mono-noflag');
      mkdirSync(noFlagOut);
      assert.throws(() => buildPreviewSite({ ...monoInputs,output:noFlagOut }),/缺 E 阶段记录/);
      const monoOut = join(root,'mono-preview');
      mkdirSync(monoOut);
      const built = buildPreviewSite({ ...monoInputs,monolingualPreview:true,output:monoOut });
      const monoRound = inspectRound(built.roundDir);
      assert.equal(monoRound.manifest.monolingualPreview,true);
      assert.deepEqual(monoRound.manifest.binding.languages,['cn']);
      assert.ok(Array.isArray(monoRound.manifest.deferredForeignObligations),'外语义务必须随行登记');
      // 单语轮不能被签发为终审交付
      const blank = join(root,'blank-evidence.json');
      writeFileSync(blank,'{}');
      const blankSha = byteDigest(Buffer.from('{}'));
      const monoEvidence = Object.fromEntries(['target','live','confirmation','deployConfirmation','receipt']
        .flatMap((key) => [[key,blank],[key + 'Sha256',blankSha]]));
      assert.throws(() => approveXdsite({ ...monoInputs,monolingualPreview:true,roundDir:built.roundDir,manifestSha256:monoRound.manifestSha256,...monoEvidence,
        output:join(root,'mono-approval') }),/单语预览轮不能作为终审交付/);
    }
    const approvalDir = dirname(approved.record);
    const checkDir = dirname(approvalInput.check);
    const forbiddenAlias = join(root,'c2-alias');
    symlinkSync(c2.pack,forbiddenAlias,'junction');
    for (const source of [c2.pack,b3.pack,assets.assetsPack,approvalDir,checkDir,forbiddenAlias]) {
      const physical = realpathSync(source);
      const before = fileHashes(physical);
      const forbidden = join(source,'never-created','e');
      const rejected = await runEBuild({ ...eInputs,runDir:forbidden });
      assert.equal(rejected.result,'stopped');
      assert.match(rejected.reason,/物理分离/);
      assert.deepEqual(fileHashes(physical),before);
      assert.equal(existsSync(dirname(forbidden)),false);
    }
    const built = await measureStage('E Chromium build',() => runEBuild(eInputs));
    assert.equal(built.result,'pass',JSON.stringify(built));
    const verified = checkEntry(built.stagePath, { expectedStage:'E', expectedOutputKind:'e-multilang', expectedOutputVersion:built.version, scopeVersion:b3.scopeVersion });
    assert.ok(verified.ok, verified.reason);
    for (const file of ['cn.html','css/styles.css','css/mobile.css','js/main.js']) {
      assert.deepEqual(readFileSync(join(built.pack,'page',file)),readFileSync(join(c2.pack,'page',file)));
    }
    assert.match(readFileSync(join(built.pack,'page/en.html'),'utf8'), /Home/);
    assert.match(readFileSync(join(built.pack,'page/css/locales.css'),'utf8'), /html:lang\(en\)/);
    const rebuilt = await measureStage('E same D input, next round',() => runEBuild(eInputs));
    assert.equal(rebuilt.result,'pass',JSON.stringify(rebuilt));
    assert.notEqual(rebuilt.pack,built.pack);
    for (const output of [built,rebuilt]) {
      const css = readFileSync(join(output.pack,'page/css/locales.css'),'utf8');
      assert.equal(css.slice(css.indexOf('/* localeOverrides:start */')),lockCss);
      assert.deepEqual(jsonFile(join(output.pack,'locale-adjustments.json')).en,{ locks:[title.domId],adjustments:[] });
    }
    if (process.env.ONEPAGE_F_BROWSER === '1' || process.env.ONEPAGE_XDSITE_BROWSER === '1') await measureStage('F verified D/E, Chromium and handoff',async () => {
      const opts = { ...eInputs,eRecord:built.stagePath,eVersion:built.version };
      const accepted = inspectF(opts);
      assert.deepEqual(accepted.binding.languages,['cn','en']);
      const shot = join(built.pack,'browser-screenshots/en-pc.png');
      const shotBytes = readFileSync(shot);
      rmSync(shot);
      assert.throws(() => inspectF(opts),/E 验包失败/);
      writeFileSync(shot,Buffer.concat([shotBytes,Buffer.from('drift')]));
      assert.throws(() => inspectF(opts),/E 验包失败/);
      writeFileSync(shot,shotBytes);
      const indexPath = join(built.pack,'browser-screenshots.json');
      const indexBytes = readFileSync(indexPath);
      writeFileSync(indexPath,JSON.stringify({ ...JSON.parse(indexBytes),rule:'old' }));
      assert.throws(() => verifyBrowserEvidence(built.pack,['en'],meta),/规则/);
      writeFileSync(indexPath,indexBytes);
      const preview = await previewF(opts);
      const { browser } = await launchChromium();
      try {
        const page = await browser.newPage({ viewport:{ width:1450,height:900 },reducedMotion:'reduce' });
        await page.route('**/*',(route) => new URL(route.request().url()).origin === new URL(preview.url).origin ? route.continue() : route.abort());
        await page.goto(preview.url);
        const product = page.frameLocator('#product');
        const devices = page.locator('#devices');
        await page.locator('#product[data-locale-state=ready]').waitFor({ state:'visible' });
        const originalDevice = await devices.inputValue();
        const phone = await devices.locator('option').filter({ hasText:'iPhone SE' }).getAttribute('value');
        assert.ok(phone && phone !== originalDevice);
        const assertControls = async (state) => {
          // 已到最后一屏，加载结束也不能再往后翻。
          assert.equal(await page.locator('#next').isDisabled(),true);
          for (const id of ['devices','previous','screen-trigger','return','locate']) assert.equal(await page.locator('#' + id).isDisabled(),state !== 'ready',id);
          for (const id of ['states','languages']) assert.equal(await page.locator('#' + id).isDisabled(),state === 'loading',id);
          assert.equal(await page.locator('#locale-guide').evaluate((node) => node.inert),state !== 'ready');
        };
        const last = meta.nodes.find((node) => node.role === 'sec' && node.nodeId === second.id);
        await page.locator('#next').click();
        await product.locator('#' + last.domId + '.is-current').waitFor();
        const before = await product.locator('html').evaluate(() => [innerWidth,innerHeight]);
        const holdReveal = () => page.evaluate((target) => {
          const schedule = window.requestAnimationFrame;
          const paused = [];
          let released = false;
          window.requestAnimationFrame = (callback) => schedule((stamp) => {
            const doc = document.querySelector('#product').contentDocument;
            if (!released && doc.documentElement.lang === 'en' && doc.getElementById(target)?.classList.contains('is-current')) paused.push(callback);
            else callback(stamp);
          });
          window.resumeLocaleTest = () => {
            released = true;
            window.requestAnimationFrame = schedule;
            paused.forEach((callback) => schedule(callback));
          };
        },last.domId);
        await holdReveal();
        await page.locator('#languages').selectOption('en');
        await product.locator('html[lang=en] #' + last.domId + '.is-current').waitFor({ state:'attached' });
        const iframe = page.locator('#product');
        assert.equal(await iframe.getAttribute('data-locale-state'),'loading');
        await assertControls('loading');
        assert.equal(await iframe.evaluate((node) => node.style.visibility),'hidden');
        await page.evaluate(() => window.resumeLocaleTest());
        const settled = page.locator('#product:is([data-locale-state=ready],[data-locale-state=error])');
        await settled.waitFor({ state:'attached' });
        assert.equal(await settled.getAttribute('data-locale-state'),'ready',await page.locator('#status').textContent());
        await page.locator('#product[data-locale-state=ready]').waitFor({ state:'visible' });
        assert.equal(await iframe.evaluate((node) => node.style.visibility),'');
        await product.locator('html[lang=en] #' + last.domId + '.is-current').waitFor();
        assert.deepEqual(await product.locator('html').evaluate(() => [innerWidth,innerHeight]),before);
        assert.equal(await page.locator('#locale-guide details').count(),4);
        assert.equal(await product.locator('html').evaluate(() => location.search),'');
        const chinese = '**/product/real/cn.html';
        await page.route(chinese,(route) => route.fulfill({ status:409,contentType:'text/plain',body:'fixture drift' }));
        await page.locator('#languages').selectOption('cn');
        await page.locator('#product[data-locale-state=error]').waitFor({ state:'attached' });
        assert.equal(await iframe.evaluate((node) => node.style.visibility),'hidden');
        assert.match(await page.locator('#status').textContent(),/无法加载语言页：cn/);
        await assertControls('error');
        await devices.focus();
        assert.notEqual(await page.evaluate(() => document.activeElement.id),'devices');
        assert.equal(await devices.inputValue(),originalDevice);
        await page.unroute(chinese);
        await holdReveal();
        await page.locator('#languages').selectOption('en');
        await product.locator('html[lang=en] #' + last.domId + '.is-current').waitFor({ state:'attached' });
        assert.equal(await iframe.getAttribute('data-locale-state'),'loading');
        assert.equal(await iframe.evaluate((node) => node.style.visibility),'hidden');
        await page.evaluate(() => window.resumeLocaleTest());
        await settled.waitFor({ state:'attached' });
        assert.equal(await settled.getAttribute('data-locale-state'),'ready',await page.locator('#status').textContent());
        await page.locator('#product[data-locale-state=ready]').waitFor({ state:'visible' });
        await product.locator('html[lang=en] #' + last.domId + '.is-current').waitFor();
        assert.deepEqual(await product.locator('html').evaluate(() => [innerWidth,innerHeight]),before);
        await assertControls('ready');
        await devices.selectOption(phone);
        const phoneLast = meta.nodes.find((node) => node.role === 'sec' && node.nodeId === mobileSecond.id);
        await product.locator('html[lang=en] #' + phoneLast.domId + '.is-current').waitFor();
        assert.deepEqual(await product.locator('html').evaluate(() => [innerWidth,innerHeight]),[375,667]);
        await devices.selectOption(originalDevice);
        await product.locator('html[lang=en] #' + last.domId + '.is-current').waitFor();
        await product.locator('body').press('PageUp');
        const first = meta.nodes.find((node) => node.role === 'sec' && node.nodeId === section.id);
        await product.locator('html[lang=en] #' + first.domId + '.is-current').waitFor();
      } finally { await browser.close(); await preview.close(); }
      const nextTitle = meta.nodes.find((node) => node.nodeId === follow.id);
      const { end,module,nodeId,domId } = nextTitle;
      const tweak = { end,module,nodeId,domId,lang:'en',declarations:{ 'letter-spacing':'2px' } };
      const edit = { scope:'locale',fingerprint:accepted.fingerprint,rows:[tweak] };
      assert.throws(() => routeEdit(accepted,{ ...edit,rows:[{ ...tweak,nodeId:'wrong' }] }),/对象失效/);
      assert.equal(routeEdit(accepted,{ scope:'shared',file:'main.js',note:'合成意见',fingerprint:accepted.fingerprint }).returnTo,'C4');
      const routed = routeEdit(accepted,edit);
      assert.equal(routed.returnTo,'E');
      const localeLocks = join(root,'locale-locks.json');
      const lockBytes = JSON.stringify(routed.lock);
      writeFileSync(localeLocks,lockBytes);
      const lockOptions = { ...eInputs,localeLocks,localeLocksSha256:byteDigest(lockBytes),previousE:built.stagePath,previousEVersion:built.version };
      assert.match((await runEBuild({ ...lockOptions,previousEVersion:'0'.repeat(64) })).reason,/E 验包失败/);
      const oldPackAlias = join(root,'old-e-alias');
      symlinkSync(built.pack,oldPackAlias,'junction');
      const oldFiles = fileHashes(built.pack);
      const oldEntries = readdirSync(built.pack,{ recursive:true }).sort();
      for (const runDir of [built.pack, join(built.pack,'page'), join(built.pack,'absent','nested'), oldPackAlias, join(oldPackAlias,'absent','nested')]) {
        const rejected = await runEBuild({ ...lockOptions,runDir });
        assert.equal(rejected.result,'stopped');
        assert.match(rejected.reason,/不能等于或位于旧 E 包内/);
        assert.deepEqual(readdirSync(built.pack,{ recursive:true }).sort(),oldEntries);
        assert.deepEqual(fileHashes(built.pack),oldFiles);
      }
      const updated = await measureStage('F re-enter E with locked CSS',() => runEBuild(lockOptions));
      assert.equal(updated.result,'pass',JSON.stringify(updated));
      assert.equal(dirname(updated.pack),dirname(built.pack));
      assert.notEqual(updated.pack,built.pack);
      assert.deepEqual(readdirSync(built.pack,{ recursive:true }).sort(),oldEntries);
      assert.deepEqual(fileHashes(built.pack),oldFiles);
      assert.ok(readFileSync(join(updated.pack,cssPath),'utf8').includes('#' + domId + '{letter-spacing:2px}'));
      assert.ok(!readFileSync(join(built.pack,cssPath),'utf8').includes('#' + domId + '{letter-spacing:2px}'));
      assert.equal(readFileSync(join(c2.pack,cssPath),'utf8'),lockCss);
      const fConfirmation = join(root,'f-confirmation.json');
      const fBytes = JSON.stringify({ schema:'onepage-f-dialogue-confirmation/v1',fingerprint:accepted.fingerprint,languages:['cn','en'],designer:'合成夹具',basis: reviewReply('F', accepted.fingerprint) });
      writeFileSync(fConfirmation,fBytes);
      const staleF = JSON.stringify({...JSON.parse(fBytes),basis:'旧版用户同意交付'});
      writeFileSync(fConfirmation,staleF);
      assert.throws(() => approveF({ ...opts,confirmation:fConfirmation,confirmationSha256:byteDigest(staleF),output:join(root,'f-approval') }), /未收到本版/);
      writeFileSync(fConfirmation,fBytes);
      const approval = approveF({ ...opts,confirmation:fConfirmation,confirmationSha256:byteDigest(fBytes),output:join(root,'f-approval') });
      const fCheck = { ...opts,expectedStage:'F',expectedOutputKind:'f-design-approved',expectedOutputVersion:approval.version };
      assert.ok(checkEntry(approval.record,fCheck).ok);
      assert.equal(checkEntry(approval.record,{ ...fCheck,eRecord:updated.stagePath,eVersion:updated.version }).ok,false);
      if (process.env.ONEPAGE_XDSITE_BROWSER === '1' || process.env.ONEPAGE_G_BROWSER === '1') await measureStage('xdsite verified F, local worker and Chromium',
        () => verifyXdsiteChain({ ...opts,fRecord:approval.record,fVersion:approval.version },root));
      const decision = join(root,'strip.json');
      const decisionBytes = JSON.stringify({ schema:'onepage-f-strip-decision/v1',lang:'en',fingerprint:accepted.fingerprint,basis:'合成移出决定' });
      writeFileSync(decision,decisionBytes);
      const stripped = stripF({ ...opts,lang:'en',decision,decisionSha256:byteDigest(decisionBytes),output:join(root,'stripped') });
      assert.equal(inspectF({ ...opts,stripRecord:stripped.record,stripVersion:stripped.version }).status,'skipped');
      assert.equal(existsSync(join(dirname(stripped.record),'page/en.html')),false);
      assert.deepEqual(readFileSync(join(dirname(stripped.record),'page/cn.html')),readFileSync(join(built.pack,'page/cn.html')));
    });
    assert.equal((await runEBuild({ ...eInputs, assetsSha256:'0'.repeat(64) })).result, 'stopped');
    const changed = join(c2.pack,'page/cn.html');
    writeFileSync(changed,'\n',{ flag:'a' });
    assert.equal((await runEBuild(eInputs)).result,'stopped');
  });
