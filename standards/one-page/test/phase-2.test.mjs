import assert from 'node:assert/strict';
import { skipWithoutPlaywright } from './helpers/env.mjs';
import { test } from 'node:test';
import { launchChromium } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { contentChecks } from '../src/c-check/browser-audit.mjs';
import { auditSource } from '../src/c-check/source-audit.mjs';
import { runtime } from '../src/c-page-runtime.mjs';
import { applyLeafMarkup } from '../src/c-patch-leaves.mjs';
import { localeHtml, localeRuntime } from '../src/e-multilang/locale-html.mjs';
import { endFile, PACK_FILES } from '../src/handoff-check.mjs';

const item = '<article id="card"><p id="copy">原文&amp;问候</p></article>';
const template = (markup) => '<template data-item-template>' + markup + '</template>';
const pageMarkup = (markup) => '<!doctype html><html lang="zh-CN"><head><script src="js/config.js"></script>'
  + '<script src="js/main.js"></script></head><body><main data-device="pc"><section data-screen="1" id="screen">'
  + '<div id="list">' + markup + '</div></section></main></body></html>';
const edit = { domId:'copy', fromText:'原文&问候', toText:'修订<文案>', inBlueprint:true };
const meta = { nodes:[{ end:'pc', domId:'screen', nodeId:'sec', role:'sec' },
  { end:'pc', domId:'copy', module:'sec', text:edit.fromText }] };
const malformed = {
  '缺少整个蓝本': item,
  '正文重号': template(item) + item + item,
  '正文丢失，只有蓝本': template(item),
  '孤立蓝本': item + template(item) + '<div id="other"></div>',
  '蓝本漏叶': template('<article id="card"></article>') + item,
  '蓝本重复叶': template(item.replace('</article>', '<p id="copy">原文&amp;问候</p></article>')) + item,
  '蓝本漏更新': template(item.replace('原文', '旧文')) + item,
};

test('G1 C4 原子更新正文和蓝本，拒绝重号、孤立和漂移', () => {
  const markup = pageMarkup(template(item) + item);
  assert.equal(applyLeafMarkup(markup, edit), markup.replaceAll('原文&amp;问候', '修订&lt;文案&gt;'));
  for (const [name, body] of Object.entries(malformed)) {
    assert.throws(() => applyLeafMarkup(pageMarkup(body), edit), /原生文字|孤立|漂移|缺失/, name);
  }
});

test('G1 Chromium 正文和 Fragment 独立核验，C4 后 E 文案同步与 H31 注入', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => route.abort());
    const check = async (markup) => {
      await page.setContent(markup);
      const [row] = (await contentChecks(page,meta,'pc',{list:{data:{kind:'list'}}})).filter(({ id }) => id === 'copy');
      return row.matches === 1 && row.text && row.location && row.image && row.device && row.blueprintScopes.every(({valid}) => valid);
    };
    const body = template(item) + item;
    assert.equal(await check(pageMarkup(body)), true);
    for (const [name, bad] of Object.entries(malformed)) assert.equal(await check(pageMarkup(bad)),false,name);
    const source = '(' + runtime.toString() + ')();';
    const anchor = '      const rows = dataValue(data, binding.data.path);';
    assert.equal(source.split(anchor).length,2);
    const localizedRuntime = localeRuntime(source,[{ owner:'list', path:['rows',{itemOf:'list'},'name'] }]);
    assert.match(localizedRuntime,/let rows = dataValue\(data, binding.data.path\);/);
    const translated = await localeHtml(page, applyLeafMarkup(pageMarkup(body),edit), {
      tag:'en',lang:'en',images:[],rows:[{ id:'copy',source:edit.toText,text:'Revised copy' }],localizedRuntime:true,
    },'zh-CN');
    await page.setContent(translated);
    assert.equal(await page.locator('#copy').textContent(),'Revised copy');
    assert.equal(await page.locator('template').evaluate((node) => node.content.getElementById('copy').textContent),'Revised copy');
    assert.equal(await page.locator('script[src="js/main-en.js"]').count(),1);
  } finally { await browser.close(); }
});

test('G2 仅放行同组件集且具备确定页面宿主的结构根', () => {
  const root = { id:'set', scope:'component-set:set', type:'COMPONENT_SET', status:'determined' };
  const variant = { id:'panel', scope:root.scope, parentId:root.id, type:'COMPONENT', status:'unknown' };
  const loose = { ...variant, id:'loose' };
  const screen = { id:'sec', scope:'page', role:'sec', status:'determined' };
  const host = { id:'host', scope:'page', type:'INSTANCE', status:'determined',
    parentId:screen.id, ancestorIds:[screen.id], pagination:{ kind:'panels', panels:[variant,loose] } };
  const ref = ({ id, scope }) => ({ id, scope });
  const member = (node) => ({ kind:'component-set-has-variant',status:'determined',from:ref(root),to:ref(node) });
  const use = { kind:'instance-uses-variant',status:'determined',from:ref(host),to:ref(variant) };
  const inventory = { nodes:[screen,host], attachments:{ componentSets:[{ nodes:[root,variant,loose] }] },
    relations:[member(variant),use] };
  const build = { baseLanguage:'cn',tabBindings:[],nodes:[screen,host,variant,loose].map((node) => ({
    end:'pc',scope:node.scope,nodeId:node.id,role:node.role,domId:node.id,module:screen.id,
    designBox:null,ancestors:node.ancestorIds ?? [],text:null,asset:null,
  })) };
  const check = () => {
    const payloads = new Map([[endFile('pc'),JSON.stringify({ inventory })],[PACK_FILES.assets,'[]'],[PACK_FILES.dataContract,'{}']]);
    return new Map(auditSource({ ends:['pc'],payloads,manifest:{scope:{}} },build,{ assets:[] })
      .map(({ target,status }) => [target,status]));
  };
  assert.equal(check().get('panel:trace'),'pass');
  assert.equal(check().get('loose:trace'),'fail');
  const panel = build.nodes.find(({ nodeId }) => nodeId === variant.id);
  panel.module = 'other-screen';
  assert.equal(check().get('panel:trace'),'fail');
  panel.module = screen.id;
  use.status = 'unknown';
  assert.equal(check().get('panel:trace'),'fail');
});

test('G10 Chromium 横拖和纵滑保留点击保护，键盘切屏解除', { skip: skipWithoutPlaywright() }, async () => {
  const { browser } = await launchChromium();
  try {
    const page = await browser.newPage({ viewport:{ width:390,height:844 }, isMobile:true, hasTouch:true,reducedMotion:'reduce' });
    const config = { language:'en',actions:{},components:{},
      bindings:{ track:{ pagination:{ panels:['first','second'] } } } };
    await page.setContent('<meta name="viewport" content="width=device-width"><style>section:not(.is-current){display:none}</style>'
      + '<main data-device="mobile"><section id="s1" data-screen="1"><div id="track" data-carousel="track">'
      + '<div id="first">Page 1</div><div id="second">Page 2</div></div><button id="a">Click</button></section>'
      + '<section id="s2" data-screen="2"><button id="b">Click</button></section></main>');
    await page.evaluate((value) => { window.OnePageConfig=value; },config);
    await page.addScriptTag({ content:'(' + runtime.toString() + ')();' });
    const result = await page.evaluate(() => {
      const track = document.getElementById('track');
      const report = [];
      const swipe = (dx,dy) => {
        const opts = { bubbles:true,isPrimary:true,button:0,pointerId:1,pointerType:'touch',clientX:200,clientY:220 };
        track.dispatchEvent(new PointerEvent('pointerdown',opts));
        track.dispatchEvent(new PointerEvent('pointerup',{ ...opts,clientX:opts.clientX+dx,clientY:opts.clientY+dy }));
        return performance.now();
      };
      const click = (id, time) => {
        const event=new MouseEvent('click',{ bubbles:true,cancelable:true,detail:1 });
        document.getElementById(id).dispatchEvent(event);
        return { blocked:event.defaultPrevented,elapsed:performance.now()-time,screen:document.querySelector('.is-current').id };
      };
      const horizontal = swipe(-80,0);
      report.push({ ...click('a',horizontal),pageTwo:!document.getElementById('second').hidden });
      const vertical = swipe(0,-90);
      report.push(click('b',vertical));
      document.body.dispatchEvent(new KeyboardEvent('keydown',{ key:'PageUp',bubbles:true,cancelable:true }));
      report.push(click('a',vertical));
      return report;
    });
    assert.deepEqual(result.map(({ blocked,screen }) => [blocked,screen]),[[true,'s1'],[true,'s2'],[false,'s1']]);
    assert.ok(result[0].pageTwo);
    assert.ok(result.every(({elapsed}) => elapsed < 350));
    console.log('G10 timing (ms)',JSON.stringify(result));
  } finally { await browser.close(); }
});
