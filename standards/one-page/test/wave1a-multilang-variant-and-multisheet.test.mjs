import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  identifyLanguageColumns,
  snapshotDigest,
  unwrapSnapshot,
} from '../src/translations.mjs';
import { collectB2 } from '../src/b-collect.mjs';
import { localeHiddenNodes } from '../src/locale-visibility.mjs';
import {
  pageDomId,
  planLocaleVariantDom,
  renderVariantFragments,
} from '../src/e-multilang/locale-variant-dom.mjs';
import { planForeignNodes } from '../src/e-multilang/locale-foreign-nodes.mjs';
import {
  DEFAULT_LANG_WHITELIST_PATH,
  loadLangWhitelist,
  scanHtmlSourceResiduals,
  scanSourceLanguageResiduals,
} from '../src/e-multilang/locale-html.mjs';

function frame(id, parentId, name, x, y, w, h, extra = {}) {
  return {
    id, parentId, name, status: extra.status ?? 'determined', designVisible: extra.designVisible ?? true,
    type: extra.type ?? 'FRAME', role: extra.role, box: { x, y, w, h },
    scope: extra.scope ?? 'component-set:SET', ...extra,
  };
}

function label(id, parentId, x, y, w, h, characters) {
  return frame(id, parentId, 'label', x, y, w, h, { type: 'TEXT', role: 'copy', text: { characters, fontSize: 20 } });
}

test('SC-A1 通用 lang 变体组件：外语专属图/弹窗按钮/隐藏节点/缺失节点 100% 一致', () => {
  const cnRoot = frame('V-CN', 'SET', 'lang=cn', 0, 0, 300, 80, { type: 'COMPONENT' });
  const enRoot = frame('V-EN', 'SET', 'lang=en', 0, 300, 300, 80, { type: 'COMPONENT' });
  const action = { type: 'close-modal', targets: [{ id: 'MODAL-X', scope: 'page' }] };
  const cnNodes = [
    frame('CN-CLOSE', 'V-CN', 'btn/关闭', 0, 0, 80, 40, { role: 'btn' }),
    label('CN-CLOSE-TEXT', 'CN-CLOSE', 10, 8, 60, 24, 'Close'),
  ];
  const enNodes = [
    frame('EN-BADGE', 'V-EN', 'img/外语角标', 0, 300, 40, 24, { role: 'img', visualFingerprint: 'fp-en-badge' }),
    frame('EN-SUBMIT', 'V-EN', 'btn/提交', 60, 300, 100, 40, { role: 'btn', action }),
    label('EN-SUBMIT-TEXT', 'EN-SUBMIT', 70, 308, 80, 24, 'Submit'),
    frame('EN-SYNC', 'V-EN', 'btn/同步', 180, 300, 80, 40, { role: 'btn' }),
    label('EN-SYNC-TEXT', 'EN-SYNC', 188, 308, 60, 24, 'Sync'),
    frame('EN-HIDDEN', 'V-EN', 'btn/hidden', 0, 300, 20, 20, { status: 'skipped', why: 'invisible', designVisible: undefined }),
  ];
  const inventory = {
    fileKey: 'FILE',
    attachments: {
      componentSets: [{
        id: 'SET', name: 'popup/操作按钮',
        componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'en'] } },
        variants: [
          { id: 'V-CN', name: 'lang=cn', box: cnRoot.box, nodes: [cnRoot, ...cnNodes] },
          { id: 'V-EN', name: 'lang=en', box: enRoot.box, nodes: [enRoot, ...enNodes] },
        ],
      }],
    },
  };
  const instance = {
    id: 'INST', type: 'INSTANCE', scope: 'page', role: null, componentId: 'V-CN',
    box: { x: 0, y: 0, w: 150, h: 40 }, layout: { constraints: { horizontal: 'LEFT', vertical: 'TOP' } },
  };
  const plan = planLocaleVariantDom({
    end: 'pc', lang: 'en', baseLanguage: 'cn', inventory,
    byId: new Map([[instance.id, instance]]), instanceId: instance.id,
  });
  assert.deepEqual(plan.additions.map((item) => item.sourceId).sort(), ['EN-BADGE', 'EN-SUBMIT', 'EN-SYNC']);
  assert.equal(plan.additions.some((item) => item.sourceId === 'EN-HIDDEN'), false);
  assert.ok(plan.records.some((item) => item.kind === 'skipped-invisible' && item.name === 'btn/hidden'));
  assert.ok(plan.absent.some((item) => item.sourceId === 'CN-CLOSE'));
  const submit = plan.additions.find((item) => item.sourceId === 'EN-SUBMIT');
  assert.equal(submit.interaction, 'reused');
  assert.equal(submit.action.type, 'close-modal');
  assert.equal(submit.lang, 'en');
  assert.ok(plan.additions.every((item) => item.hostDomId === pageDomId('pc', instance)));
  const rendered = renderVariantFragments(plan, 'en');
  const html = rendered.hosts[0].html;
  assert.match(html, /data-action/);
  assert.match(html, /data-lang-variant-node="EN-SUBMIT"/);
  assert.match(html, /data-lang-variant-lang="en"/);
  assert.match(html, /data-lang-variant-node="EN-BADGE"/);
  assert.ok(Object.values(rendered.actions).some((item) => item.type === 'close-modal'));
});

test('SC-A1 基础语种顶栏隐藏显式 @lang 外语分隔元素，普通 A8 换图不误伤', () => {
  const node = (id, extra) => ({
    id, scope: 'page', status: 'determined', designVisible: true, role: 'img', type: 'INSTANCE',
    name: id, pageBox: { x: 0, y: 0, w: 10, h: 10 }, ancestorIds: [], ...extra,
  });
  const nodes = [
    node('divider', { name: 'img/分隔线@lang=en,jp', langs: ['en', 'jp'] }),
    node('normal', { name: 'img/普通图', langs: ['cn', 'en'] }),
    node('shape', { role: 'panel', name: 'line/装饰@lang=jp', langs: ['jp'] }),
  ];
  const byEnd = { pc: new Map(nodes.map((item) => [item.id, item])) };
  const meta = { ends: ['pc'], baseLanguage: 'cn' };
  const cn = localeHiddenNodes({ byEnd, meta, lang: 'cn', scopeLanguages: ['cn', 'en', 'jp'] });
  assert.equal(cn.hiddenNodes.has('pc:divider'), true);
  assert.equal(cn.hiddenNodes.has('pc:normal'), false);
  assert.equal(cn.hiddenNodes.has('pc:shape'), true);
  const en = localeHiddenNodes({ byEnd, meta, lang: 'en', scopeLanguages: ['cn', 'en', 'jp'] });
  assert.equal(en.hiddenNodes.has('pc:divider'), false);
  assert.equal(en.hiddenNodes.has('pc:shape'), true);
  assert.equal(en.hiddenNodes.has('pc:normal'), false);
});

test('SC-A1 外语装饰节点严格归属所在 sec，不串屏且不错误回退首屏', () => {
  const box = { x: 0, y: 0, w: 100, h: 40 };
  const base = (id, extra) => ({
    id, scope: 'page', type: 'FRAME', status: 'determined', designVisible: true,
    pageBox: box, parentBox: box, ancestorIds: [], ...extra,
  });
  const inventory = {
    nodes: [
      base('sec-1', { role: 'sec', label: '1', name: 'sec/1' }),
      base('sec-2', { role: 'sec', label: '2', name: 'sec/2' }),
      base('box-2', { role: 'list', name: 'list/装饰盒', ancestorIds: ['sec-2'], parentId: 'sec-2' }),
      base('f-missing', { role: 'grp', name: 'grp/无宿主', langs: ['en'], ancestorIds: ['sec-2'], parentId: 'sec-2' }),
      base('f-hosted', { role: 'grp', name: 'grp/同屏', langs: ['en'], ancestorIds: ['sec-2', 'box-2'], parentId: 'box-2' }),
    ],
    attachments: { componentSets: [] },
    relations: [],
  };
  const meta = {
    ends: ['pc'], baseLanguage: 'cn',
    nodes: [
      { end: 'pc', role: 'sec', nodeId: 'sec-1', domId: 'sec-dom-1', scope: 'page', designBox: { x: 0, y: 0, w: 1920, h: 1080 } },
      { end: 'pc', role: 'list', nodeId: 'box-2', domId: 'box-dom-2', scope: 'page', designBox: { x: 0, y: 0, w: 100, h: 40 } },
    ],
  };
  const plan = planForeignNodes({
    end: 'pc', lang: 'en', baseLanguage: 'cn', languages: ['cn', 'en'], inventory, meta,
    obligations: { obligations: [] }, translations: { matched: [], pending: [] },
    fileKey: 'FIXTURE', fontFamily: 'Fixture Sans', tag: 'en',
  });
  const missing = plan.records.find((row) => row.nodeId === 'f-missing');
  assert.equal(missing.inserted, false);
  assert.equal(missing.hostDomId, null);
  assert.equal(missing.screenDomId, null, '所在 sec 无 trace 时不得回退 sections[0]');
  const hosted = plan.records.find((row) => row.nodeId === 'f-hosted');
  assert.equal(hosted.inserted, true);
  assert.equal(hosted.hostDomId, 'box-dom-2');
  assert.equal(hosted.screenDomId, null);
  const fragment = plan.fragments.find((row) => row.hostDomId === 'box-dom-2');
  assert.ok(fragment);
  assert.match(fragment.html, /data-lang-variant-node="f-hosted"/);
  assert.match(fragment.html, /data-lang-variant-lang="en"/);
});

test('SC-A3 多工作表 unwrap 合并、rowMeta 偏移、空表与 digest', () => {
  const raw = {
    sheets: [
      { name: 'sheet-a', values: [['简中', '英语'], ['甲', 'Alpha']], rowMeta: { 1: { confirmed: true } } },
      { name: 'sheet-empty', values: [] },
      {
        name: 'sheet-b', sheetId: 'b-2',
        values: [['英语', '简中'], ['Beta', '乙']],
        rowMeta: { 1: { confirmed: false, sourceVersion: 'v1' } },
      },
    ],
    source: { range: 'multi' },
  };
  const unwrapped = unwrapSnapshot(raw);
  assert.equal(unwrapped.multiSheet, true);
  assert.equal(unwrapped.values.length, 4);
  assert.deepEqual(unwrapped.sheets.map((sheet) => [sheet.name, sheet.rowOffset, sheet.rowCount]), [
    ['sheet-a', 0, 2], ['sheet-empty', 2, 0], ['sheet-b', 2, 2],
  ]);
  assert.deepEqual(unwrapped.rowMeta, {
    1: { confirmed: true },
    3: { confirmed: false, sourceVersion: 'v1' },
  });
  assert.equal(unwrapSnapshot([{ name: 'only', values: [['简中', '英语']] }]).multiSheet, false);
  assert.equal(unwrapSnapshot({ sheets: [{ name: 'bad' }] }), null);
  const digestA = snapshotDigest(raw);
  const digestB = snapshotDigest({ ...raw, sheets: [{ ...raw.sheets[0], name: 'renamed' }, raw.sheets[1], raw.sheets[2]] });
  assert.notEqual(digestA, digestB);
});

test('SC-A3 多工作表识别：无歧义自动直通，有歧义照旧出卡，单表行为不变', () => {
  const values = [
    ['简中', '英语'],
    ['甲', 'Alpha'],
    ['简中', '英语'],
    ['乙', 'Beta'],
  ];
  const multi = identifyLanguageColumns(values, null, { targetLanguages: ['en'], multiSheet: true });
  assert.equal(multi.ok, true);
  assert.equal(multi.segmented, true);
  assert.equal(multi.segments.length, 2);
  const single = identifyLanguageColumns(values, null, { targetLanguages: ['en'] });
  assert.equal(single.ok, false);
  assert.equal(single.need, 'l10n-columns');
  const ambiguous = identifyLanguageColumns([
    ['简中', '英语', '备注'],
    ['甲', 'Alpha', 'x'],
    ['简中', '英语'],
    ['乙', 'Beta', 'y'],
  ], null, { targetLanguages: ['en'], multiSheet: true });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.need, 'l10n-columns');
  const missingLang = identifyLanguageColumns([
    ['简中', '英语'],
    ['甲', 'Alpha'],
    ['简中', '日语'],
    ['乙', 'Beta'],
  ], null, { targetLanguages: ['en', 'kr'], multiSheet: true });
  assert.equal(missingLang.ok, false);
});

test('SC-A3 多工作表 collectB2 端到端与空表显式报错', () => {
  const box = (x, y, w, h) => ({ x, y, width: w, height: h });
  const snapshot = {
    fileKey: 'TESTFILEKEY',
    fileVersion: '4242',
    document: {
      id: '1:2', name: '合成页', type: 'CANVAS',
      children: [{
        id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
        children: [{
          id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: box(0, 0, 1920, 1080),
          children: [
            { id: '10:3', name: 'title/标题', type: 'FRAME', absoluteBoundingBox: box(0, 0, 400, 300), children: [] },
            {
              id: '10:9', name: '说明', type: 'TEXT', characters: '乙',
              absoluteBoundingBox: box(0, 0, 80, 20), style: { fontFamily: 'FakeSans', fontWeight: 400 },
            },
            { id: '10:4', name: 'btn/下一屏@sec=next', type: 'FRAME', absoluteBoundingBox: box(0, 0, 80, 20), children: [] },
          ],
        }],
      }],
    },
  };
  const scope = { platform: 'pc', languages: ['cn', 'en'], baseLanguage: 'cn' };
  const sheet = {
    sheets: [
      { name: 'sheet-a', values: [['简中', '英语'], ['甲', 'Alpha']] },
      { name: 'sheet-empty', values: [] },
      {
        name: 'sheet-b',
        values: [['英语', '简中'], ['Beta', '乙']],
        rowMeta: { 1: { confirmed: true } },
      },
    ],
  };
  const result = collectB2({ snapshot, scope, config: {}, l10nSnapshot: sheet });
  assert.equal(result.questions.some((card) => card.type === 'l10n-columns'), false);
  assert.equal(result.translations.matched.find((row) => row.nodeId === '10:9')?.byLang?.en, 'Beta');
  const empty = collectB2({
    snapshot, scope, config: {},
    l10nSnapshot: {
      sheets: [
        { name: 'a', values: [['简中', '英语']] },
        { name: 'b', values: [['简中', '英语']] },
      ],
    },
  });
  assert.equal(empty.problems.some((item) => item.code === 'L10N_EMPTY_TABLE'), true);
});

test('SC-A3 默认白名单模板为空，覆盖合并与源语残留扫描正反例', () => {
  const template = JSON.parse(readFileSync(DEFAULT_LANG_WHITELIST_PATH, 'utf8'));
  assert.equal(template.global.length, 0);
  assert.equal(Object.keys(template.byLang).length, 0);
  const whitelist = loadLangWhitelist();
  assert.deepEqual(whitelist, { version: 1, global: [], byLang: {} });
  const merged = loadLangWhitelist({
    inline: { global: ['保留词'], byLang: { en: ['BrandX'] } },
  });
  assert.deepEqual(merged.global, ['保留词']);
  assert.deepEqual(merged.byLang.en, ['BrandX']);

  const en = scanSourceLanguageResiduals({
    entries: [{ text: '这是正文', domId: 'a' }, { text: 'Hello', domId: 'b' }],
    lang: 'en', baseLanguage: 'cn', whitelist,
  });
  assert.equal(en.ok, false);
  assert.equal(en.count, 1);
  assert.equal(en.residuals[0].reason, 'cjk-in-non-han-locale');
  assert.equal(en.residuals[0].domId, 'a');

  const kr = scanSourceLanguageResiduals({
    entries: [{ text: '汉字残留' }], lang: 'kr', baseLanguage: 'cn',
  });
  assert.equal(kr.count, 1);

  const enWhitelisted = scanSourceLanguageResiduals({
    entries: [{ text: '保留词 Hello' }], lang: 'en', baseLanguage: 'cn', whitelist: merged,
  });
  assert.equal(enWhitelisted.ok, true);

  const jp = scanSourceLanguageResiduals({
    entries: [
      { text: '这是说明' },
      { text: 'これは説明です' },
      { text: '漢字', sourceText: '漢字' },
    ],
    lang: 'jp', baseLanguage: 'cn',
  });
  assert.equal(jp.count, 2);
  assert.ok(jp.residuals.every((item) => item.reason === 'source-han-residual-in-jp'));

  const tw = scanSourceLanguageResiduals({
    entries: [{ text: '这个说明' }, { text: '這個內容' }],
    lang: 'tw', baseLanguage: 'cn',
  });
  assert.equal(tw.count, 1);
  assert.equal(tw.residuals[0].reason, 'simplified-han-in-tw');

  const hidden = scanSourceLanguageResiduals({
    entries: [{ text: '这是正文', visible: false }],
    lang: 'en', baseLanguage: 'cn',
  });
  assert.equal(hidden.ok, true);

  const otherBase = scanSourceLanguageResiduals({
    entries: [
      { text: 'Untranslated', sourceText: 'Untranslated' },
      { text: '翻译结果', sourceText: 'Untranslated' },
    ],
    lang: 'jp', baseLanguage: 'en',
  });
  assert.equal(otherBase.count, 1);
  assert.equal(otherBase.residuals[0].reason, 'untranslated-source-text');

  const html = '<html><body><p>这是正文</p><div hidden>隐藏汉字</div><button inert>惰性汉字</button>'
    + '<script>var a="汉字";</script><style>.x{content:"汉字"}</style>'
    + '<template><p>模板汉字</p></template><!-- 注释汉字 --><p>Hello</p></body></html>';
  const htmlScan = scanHtmlSourceResiduals({ html, lang: 'en', baseLanguage: 'cn' });
  assert.equal(htmlScan.count, 1);
  assert.equal(htmlScan.residuals[0].text, '这是正文');
  const clean = scanHtmlSourceResiduals({
    html: '<html><body><p>Hello</p><div hidden>汉字</div><div style="display:none">隐藏简体</div><span aria-hidden="true">辅助隐藏</span><script>汉字</script></body></html>',
    lang: 'en', baseLanguage: 'cn',
  });
  assert.equal(clean.ok, true);
  assert.equal(scanSourceLanguageResiduals({ entries: [{ text: '这是正文' }], lang: 'cn', baseLanguage: 'cn' }).ok, true);

  // review1 MEDIUM-1: tw 简体检测、jp 假名混简体检测、jp 合法词不误报、可见 placeholder 属性扫描
  assert.equal(scanSourceLanguageResiduals({
    entries: [{ text: '简体中文欢迎来到', sourceText: '简体中文欢迎来到' }],
    lang: 'tw', baseLanguage: 'cn',
  }).ok, false, 'tw 不得漏报简体残余');
  assert.equal(scanSourceLanguageResiduals({
    entries: [{ text: '常见问题', sourceText: '常见问题' }],
    lang: 'tw', baseLanguage: 'cn',
  }).ok, false, 'tw 不得漏报「常见问题」简体残余');
  assert.equal(scanSourceLanguageResiduals({
    entries: [{ text: 'これは说明です' }, { text: 'これは常见问题です' }],
    lang: 'jp', baseLanguage: 'cn',
  }).count, 2, 'jp 含假名仍须检出简体专属字（含见/问/题）');
  assert.equal(scanSourceLanguageResiduals({
    entries: [
      { text: '料金は据え置きです' },
      { text: '学生です' },
      { text: '写真です' },
      { text: '地区です' },
      { text: '医療です' },
      { text: '一万円' },
      { text: '夢が叶う' },
    ],
    lang: 'jp', baseLanguage: 'cn',
  }).ok, true, 'jp 合法日文新字体（据/学/写/区/医/万/叶）不得误报');
  const attrScan = scanHtmlSourceResiduals({
    html: '<html><body><input placeholder="请输入邮箱"></body></html>',
    lang: 'en', baseLanguage: 'cn',
  });
  assert.equal(attrScan.count, 1, '可见 placeholder 源语残留必须检出');
});

test('review1 回归（HIGH-3/HIGH-4/MEDIUM-2/LOW-1/2）：ref 与 open-link 解析、mobile dropmenu 全局唯一注入、>400 行多表头与坏 sheet 拦截', async () => {
  const { attachLocaleVariantDom } = await import('../src/e-multilang/locale-variant-dom.mjs');
  const { variantForeignDropmenus } = await import('../src/e-multilang/locale-foreign-nodes.mjs');
  const { parseConfig } = await import('../src/e-multilang/locale-html.mjs');

  // HIGH-3 + LOW-1: attachLocaleVariantDom 将变体注入按钮的 Figma ref action 解析为字符串 DOM id，并同步 open-link url 到 config.links
  const instance = { id: 'INST-MODAL', name: 'grp/弹窗操作', type: 'INSTANCE', role: 'grp', scope: 'page', componentId: 'V-CN', box: { x: 0, y: 0, w: 400, h: 80 } };
  const inv = {
    fileKey: 'TESTFILEKEY',
    nodes: [instance],
    attachments: {
      componentSets: [{
        id: 'SET-MODAL',
        name: 'grp/弹窗操作',
        componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'en'] } },
        variants: [
          { id: 'V-CN', name: 'lang=cn', componentProperties: { lang: { value: 'cn' } }, nodes: [{ id: 'V-CN', type: 'COMPONENT', box: { x: 0, y: 0, w: 400, h: 80 } }] },
          {
            id: 'V-EN', name: 'lang=en', componentProperties: { lang: { value: 'en' } },
            nodes: [
              { id: 'V-EN', type: 'COMPONENT', box: { x: 0, y: 0, w: 400, h: 80 } },
              {
                id: 'EN-OPEN', parentId: 'V-EN', name: 'btn/继续', type: 'FRAME', role: 'btn', visible: true,
                box: { x: 10, y: 10, w: 120, h: 40 },
                action: { type: 'open-modal', targets: [{ id: 'MODAL-NEXT', scope: 'page' }], langTargets: { en: { id: 'MODAL-NEXT-EN', scope: 'page' } } },
              },
              { id: 'EN-OPEN-T', parentId: 'EN-OPEN', type: 'TEXT', characters: 'Continue', box: { x: 20, y: 18, w: 100, h: 24 } },
              {
                id: 'EN-LINK', parentId: 'V-EN', name: 'btn/外链', type: 'FRAME', role: 'btn', visible: true,
                box: { x: 150, y: 10, w: 120, h: 40 },
                action: { type: 'open-link', key: 'help-link', url: 'https://example.invalid/help' },
              },
              { id: 'EN-LINK-T', parentId: 'EN-LINK', type: 'TEXT', characters: 'Help', box: { x: 160, y: 18, w: 100, h: 24 } },
            ],
          },
        ],
      }],
    },
  };
  const hostDomId = pageDomId('pc', instance);
  const byEnd = { pc: new Map([[instance.id, instance]]) };
  const precomputed = [planLocaleVariantDom({ end: 'pc', lang: 'en', baseLanguage: 'cn', inventory: inv, byId: byEnd.pc })];
  const attached = attachLocaleVariantDom({
    html: `<div id="${hostDomId}"></div>`,
    configSource: 'window.OnePageConfig = JSON.parse("{}");',
    locale: { lang: 'en', tag: 'en', byEnd },
    b3: { payloads: new Map() },
    meta: {
      ends: ['pc'],
      baseLanguage: 'cn',
      nodes: [
        { end: 'pc', nodeId: 'MODAL-NEXT', scope: 'page', domId: 'modal-next-dom' },
        { end: 'pc', nodeId: 'MODAL-NEXT-EN', scope: 'page', domId: 'modal-next-en-dom' },
      ],
    },
    precomputedPlans: precomputed,
  });
  const parsedCfg = parseConfig(attached.configSource);
  const btnDomId = precomputed[0].additions.find((item) => item.sourceId === 'EN-OPEN').domId;
  assert.deepEqual(parsedCfg.actions[btnDomId].targets, ['modal-next-dom']);
  assert.equal(parsedCfg.actions[btnDomId].langTargets.en, 'modal-next-en-dom');
  assert.equal(parsedCfg.links['help-link'], 'https://example.invalid/help', 'open-link 动作须同步写入 config.links');

  // HIGH-4 + LOW-2: mobile fix/顶部导航栏具 on/off 变体的 dropmenu 由 variantForeignDropmenus 接管且全局恰好 1 份
  const navInst = { id: 'INST-NAV', name: 'fix/顶部导航栏', type: 'INSTANCE', role: 'fix', scope: 'page', status: 'determined', visible: true, designVisible: true, componentId: 'NAV-CN', box: { x: 0, y: 0, w: 390, h: 64 } };
  const navInv = {
    fileKey: 'TESTFILEKEY',
    nodes: [navInst],
    relations: [{ kind: 'instance-uses-variant', status: 'determined', from: { id: 'DM-EN', scope: 'component-set:SET-NAV' }, to: { componentSetId: 'SET-DM' } }],
    attachments: {
      componentSets: [
        {
          id: 'SET-NAV', name: 'fix/顶部导航栏',
          componentPropertyDefinitions: { lang: { type: 'VARIANT', variantOptions: ['cn', 'en'] } },
          variants: [
            { id: 'NAV-CN', name: 'lang=cn', componentProperties: { lang: { value: 'cn' } }, nodes: [{ id: 'NAV-CN', type: 'COMPONENT', visible: true, designVisible: true, box: { x: 0, y: 0, w: 390, h: 64 } }] },
            {
              id: 'NAV-EN', name: 'lang=en', componentProperties: { lang: { value: 'en' } },
              nodes: [
                { id: 'NAV-EN', type: 'COMPONENT', visible: true, designVisible: true, box: { x: 0, y: 0, w: 390, h: 64 } },
                { id: 'DM-EN', parentId: 'NAV-EN', scope: 'component-set:SET-NAV', name: 'dropmenu/语言', role: 'dropmenu', type: 'INSTANCE', visible: true, designVisible: true, box: { x: 300, y: 12, w: 70, h: 40 } },
              ],
            },
          ],
        },
        {
          id: 'SET-DM', name: 'dropmenu/语言',
          variants: [
            { id: 'DM-OFF', name: 'state=off', componentProperties: { state: { value: 'off' } }, nodes: [{ id: 'DM-OFF', type: 'COMPONENT', visible: true, designVisible: true, box: { x: 0, y: 0, w: 70, h: 40 } }] },
            { id: 'DM-ON', name: 'state=on', componentProperties: { state: { value: 'on' } }, nodes: [{ id: 'DM-ON', type: 'COMPONENT', visible: true, designVisible: true, box: { x: 0, y: 0, w: 70, h: 120 } }] },
          ],
        },
      ],
    },
  };
  const navPlan = planLocaleVariantDom({ end: 'mobile', lang: 'en', baseLanguage: 'cn', inventory: navInv, byId: new Map([[navInst.id, navInst]]) });
  const foreignDropmenus = variantForeignDropmenus({ inventory: navInv, baseLanguage: 'cn' });
  assert.equal(navPlan.additions.some((item) => item.sourceId === 'DM-EN'), false, 'mobile on/off dropmenu 不得与 variantForeignDropmenus 双份注入');
  assert.equal(navPlan.records.some((rec) => rec.kind === 'language-menu-delegated-to-foreign-nodes'), true);
  assert.equal(foreignDropmenus.length, 1, 'foreign 通道必须实际接管且全局恰好 1 份');
  assert.deepEqual(foreignDropmenus[0].langs, ['en']);

  // MEDIUM-2: >400 行多工作表表头识别 + 非法 sheet / 非法 rowMeta key 显式拦截
  const bigSheet1 = [['简中', '英语'], ...Array.from({ length: 410 }, (_, i) => [`文案${i}`, `Copy ${i}`])];
  const bigSheet2 = [['英语', '简中'], ['Tail Copy', '尾表文案']];
  const bigUnwrapped = unwrapSnapshot({ sheets: [{ name: 's1', values: bigSheet1 }, { name: 's2', values: bigSheet2 }] });
  const bigIdentified = identifyLanguageColumns(bigUnwrapped.values, null, { targetLanguages: ['en'], multiSheet: true });
  assert.equal(bigIdentified.ok, true, '超过 400 行的第二张工作表表头必须被全量扫描识别');
  assert.equal(bigIdentified.segments.length, 2);
  assert.equal(unwrapSnapshot({ sheets: [{ name: 'good', values: [['简中', '英语']] }, { name: 'bad' }] }), null, '缺 values 的坏 sheet 必须显式失败');
  assert.equal(unwrapSnapshot({ sheets: [{ name: 'bad-meta', values: [['简中', '英语'], ['一', 'One']], rowMeta: { '99': { confirmed: false, sourceVersion: 'v1' } } }] }), null, '越界 rowMeta key 必须显式失败');
});

test('review2 回归（P2-1）：权威 OpenCC + JIS Level 1 字表覆盖全部常用 UI 简体字且不误报繁中与 JIS 合法新字体', () => {
  const scUiWords = [
    '谢谢', '用户', '还过', '样式', '汉字', '会员', '发现', '间隔', '免费', '价格',
    '记录', '识别', '订阅', '阅读', '解决', '软件', '咨询', '红包', '礼包', '余额',
    '官网', '优惠', '优秀', '复制', '恢复', '什么', '怎么', '听歌', '厂商', '好坏',
    '天气', '推荐', '极速', '结构', '惊喜', '清洁', '适合', '胜利', '差异', '怀念',
    '接触', '儿子', '愿望', '打扰', '赶快', '扑克', '呼吁', '可怜', '淀粉',
    '冷却', '冷却中', '仆人', '卧室', '均匀', '夸大', '叙述', '并且', '杠杆', '僵尸', '咏唱',
    '合伙', '雇佣', '发霉', '开辟', '涌现',
    '触', '踊', '党', '蚕', '淀', '痒',
  ];
  for (const word of scUiWords) {
    assert.equal(
      scanSourceLanguageResiduals({ entries: [{ text: word, sourceText: word }], lang: 'tw', baseLanguage: 'cn' }).ok,
      false,
      `tw 必须检出常用 UI 简体词/字：${word}`,
    );
  }
  const jpScWords = [
    '天气', '推荐', '儿子', '赶快', '可怜', '愿望', '淀粉', '呼吁',
    '尸体', '并且', '杠杆', '咏唱', '卧室', '佣人', '匀称', '粽子', '虱子', '霉菌', '灶台',
    '谢谢', '用户', '还过', '样式', '汉字', '会员', '发现', '间隔', '免费', '价格',
    '记录', '识别', '订阅', '阅读', '解决', '软件', '咨询', '红包', '余额',
    '官网', '优惠', '优秀', '复制', '恢复', '什么', '怎么', '听歌', '厂商', '好坏',
  ];
  for (const word of jpScWords) {
    assert.equal(
      scanSourceLanguageResiduals({ entries: [{ text: `これは${word}です` }], lang: 'jp', baseLanguage: 'cn' }).ok,
      false,
      `jp 必须检出夹杂常用简体词：${word}`,
    );
  }
  for (const jpMixed of ['无限に遊べる', '官网です', '从今から']) {
    assert.equal(
      scanSourceLanguageResiduals({ entries: [{ text: jpMixed }], lang: 'jp', baseLanguage: 'cn' }).ok,
      false,
      `jp 必须检出混合简体残留：${jpMixed}`,
    );
  }
  const twValidWords = [
    '謝謝', '用戶', '樣式', '漢字', '會員', '發現', '間隔', '免費', '價格',
    '記錄', '識別', '訂閱', '閱讀', '解決', '軟體', '諮詢', '紅包', '禮包', '餘額', '常見問題',
    '游泳', '游標', '拮据', '天氣', '推薦', '極速', '結構', '驚喜', '清潔', '適合',
    '勝利', '差異', '懷念', '接觸', '兒子', '願望', '打擾', '趕快', '撲克', '呼籲', '可憐', '澱粉',
    '伙食', '伙伴', '伙計', '大伙', '前仆後繼', '仆倒', '長吁短嘆', '尸位素餐',
    '山峰', '秘密', '社群', '床鋪', '辟邪', '復辟', '東涌', '夸父', '佣金',
    '倒霉', '霉菌', '痴迷', '痴心', '痴情', '痴呆', '凄美', '凄苦', '厘清', '厘米', '毫厘', '精辟', '防晒',
  ];
  assert.equal(
    scanSourceLanguageResiduals({ entries: twValidWords.map((text) => ({ text })), lang: 'tw', baseLanguage: 'cn' }).ok,
    true,
    '繁体合法 UI 词（含 倒霉/霉菌/痴迷/凄美/厘清/精辟/防晒 等）不得误报',
  );
  const jpValidWords = [
    '触る', '踊る', '政党', '蚕', '淀む', '痒い',
    '料金は据え置きです', '学生です', '写真です', '地区です', '医療です', '一万円', '夢が叶う',
    '無料', '価格', '記録', '識別', '解決', '会員', 'お礼', '公式サイト', '詳細を見る',
  ];
  assert.equal(
    scanSourceLanguageResiduals({ entries: jpValidWords.map((text) => ({ text })), lang: 'jp', baseLanguage: 'cn' }).ok,
    true,
    '日文 JIS 合法词与新字体（含 触/踊/党/蚕/淀/痒）不得误报',
  );
});

test('review2 回归（P2-2）：--l10n-snapshot 逗号多路径在 b:supplement 与 b:answer 经段落卡回答回放全闭环', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { runAScope } = await import('../src/a-scope.mjs');
  const { runBExtract } = await import('../src/b-extract.mjs');
  const { runBSupplement } = await import('../src/b-supplement.mjs');
  const { runBAnswer } = await import('../src/b-answer.mjs');

  const tmp = mkdtempSync(join(tmpdir(), 'wave1a-multisheet-answer-'));
  try {
    const fileKey = 'TESTFILEKEY';
    const nodeId = '1:2';
    const url = `https://www.figma.com/design/${fileKey}/Demo?node-id=1-2`;
    const canvasDoc = {
      name: 'Demo', lastModified: '2026-12-01T00:00:00Z', version: '1',
      nodes: {
        [nodeId]: {
          document: {
            id: nodeId, name: '规范页', type: 'CANVAS',
            children: [{
              id: '10:1', name: 'cn_pc', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 },
              children: [{
                id: '10:2', name: 'sec/1-首页', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 },
                children: [
                  { id: '10:3', name: 'title/标题', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 200, height: 40 }, children: [] },
                  { id: '10:9', name: '说明', type: 'TEXT', characters: '活动说明', absoluteBoundingBox: { x: 0, y: 50, width: 200, height: 30 }, style: { fontFamily: 'FakeSans', fontWeight: 400 } },
                  { id: '10:10', name: '次表文案', type: 'TEXT', characters: '次表按钮', absoluteBoundingBox: { x: 0, y: 90, width: 200, height: 30 }, style: { fontFamily: 'FakeSans', fontWeight: 400 } },
                  { id: '10:4', name: 'btn/下一屏@sec=next', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 140, width: 120, height: 40 }, children: [] },
                ],
              }],
            }],
          },
        },
      },
    };
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => canvasDoc });
    const firstA = await runAScope({
      runRoot: tmp, url, languages: 'cn,en', baseLanguage: 'cn', platform: 'pc',
      tokenValue: 'stub-token', fetchImpl,
    });
    assert.equal(firstA.ok, true, firstA.message);
    const confirmedA = await runAScope({
      runRoot: tmp, runDir: firstA.runDir, url, languages: 'cn,en', baseLanguage: 'cn', platform: 'pc',
      shownFp: firstA.fingerprintPrefix, confirmQuote: '确认范围', confirmSource: 'cindy-card',
      tokenValue: 'stub-token', fetchImpl,
    });
    assert.equal(confirmedA.ok, true, confirmedA.message);
    const b1 = await runBExtract({
      runRoot: tmp, runDir: confirmedA.runDir, tokenValue: 'stub-token', fetchImpl,
    });
    assert.equal(b1.result, 'pass', 'B1 须通过');

    const sheetAPath = join(tmp, 'sheet-a.json');
    const sheetBPath = join(tmp, 'sheet-b.json');
    writeFileSync(sheetAPath, JSON.stringify({
      name: 'SheetA',
      values: [
        ['简中', '英语'],
        ['', '', '段落甲'],
        ['活动说明', 'Event Guide'],
        ['', '', '段落乙'],
        ['活动说明', 'Other Guide'],
      ],
    }));
    writeFileSync(sheetBPath, JSON.stringify({
      name: 'SheetB',
      values: [
        ['英语', '简中'],
        ['', '', '段落丙'],
        ['Secondary Button', '次表按钮'],
      ],
    }));
    const multiPath = `${sheetAPath},${sheetBPath}`;
    const opts = { runRoot: tmp, runDir: confirmedA.runDir, tokenValue: 'stub-token', l10nSnapshot: multiPath };
    const sup1 = await runBSupplement(opts);
    const batchCard = sup1.questions.find((card) => card.type === 'l10n-batches');
    assert.ok(batchCard, '多路径多工作表含多段落标题时应出段落卡');
    assert.equal(batchCard.options.length, 3);

    const answersPath = join(tmp, 'answers.json');
    writeFileSync(answersPath, JSON.stringify({
      answers: [{ id: batchCard.id, fingerprint: batchCard.fingerprint, value: { batches: ['batch-1', 'batch-3'] } }],
      confirmSource: 'cindy-card', confirmQuote: '确认选段落甲与段落丙', confirmedAt: '2026-12-01T00:00:00Z',
    }));
    const answered = await runBAnswer({ ...opts, answers: answersPath });
    assert.equal(answered.answered, true, 'b:answer 传入逗号分隔多路径不得报 l10n-missing');
    const trans = JSON.parse(readFileSync(answered.translationsPath, 'utf8'));
    assert.equal(trans.matched.find((row) => row.nodeId === '10:9')?.byLang?.en, 'Event Guide');
    assert.equal(trans.matched.find((row) => row.nodeId === '10:10')?.byLang?.en, 'Secondary Button');
    const replay = await runBSupplement(opts);
    assert.equal(replay.questions.some((card) => card.type === 'l10n-batches'), false, '回答后二次复查回放稳定不再重出段落卡');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
