import { lstatSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createSafeStaticServer } from '../../../stop1-figma-pixel/tool/src/safe-server.mjs';
import { checkAssets } from '../assets-manifest.mjs';
import { checkPage } from '../c-page-check.mjs';
import { readRegular } from '../c-check/evidence.mjs';
import { auditG1BrowserPage } from '../c-check/gate-browser.mjs';
import { G1_REQUIRED_INTERACTIONS, G1_REQUIRED_MENU_KINDS, OVERLAY_EXCLUSION_REASONS } from '../c-check/gate-contract.mjs';
import { canonicalJson, sha256Hex } from '../canonical.mjs';
import { checkDesignApproved } from '../d-proof.mjs';
import { byteDigest, checkHandoff, endFile, isDigest, safeRelative, PACK_FILES } from '../handoff-check.mjs';
import { allNodesOf } from '../../../figma-naming/tool/src/inventory.mjs';
import { computeLocaleHiddenDomIds } from '../locale-visibility.mjs';
import { checkedLocale, localeTags } from './locale-copy-audit.mjs';
import { verifyLocaleForeignNodes } from './locale-foreign-nodes.mjs';
import { parseVariationSettings, sameVariationAxes, matchesPlatformFontResource } from '../font-instance.mjs';
import { evaluateAlignDrift } from './locale-css-fit.mjs';
import { auditDecoratedTitleCentering, auditRenderedLineBreaks } from './locale-typography.mjs';
import { assertFontsReadyZeroFallback, verifyFontsReadyZeroFallback } from '../c-check/font-ready-gate.mjs';

export const E_KIND = 'e-multilang';
export const E_SCHEMA = 'onepage-e-multilang/v1';
export const E_MANIFEST = 'e-manifest.json';
export const E_STAGE = 'stage-record.json';
export const E_BROWSER_RULE = 'onepage-e-browser/v1';
export { OVERLAY_EXCLUSION_REASONS };
export const equal = (left, right) => canonicalJson(left) === canonicalJson(right);
export const need = (condition, message) => { if (!condition) throw new Error(message); };
export const readJson = (root, path) => JSON.parse(readRegular(root, path));

/** gw #10 外语图可见性判定（纯函数）：缺图占位、未加载、空源、零尺寸任一即失败；隐藏项放行。
 * previewMissing=true 仅用于构建预览：且只豁免精确登记的缺图占位（untranslatedImage），
 * 其他坏图（未加载、空源、零尺寸）照旧拦下。 */
export function judgeLocaleImages(facts = []) {
  const failures = [];
  for (const fact of facts ?? []) {
    if (!fact || !fact.visible) continue;
    const id = fact.id ?? 'img';
    if (fact.untranslatedImage) {
      if (fact.previewMissing === true) continue;
      failures.push({ id, reason: '外语图缺切图占位' });
    }
    else if (!fact.src) failures.push({ id, reason: '外语图缺图片地址' });
    else if (!fact.loaded) failures.push({ id, reason: '外语图未加载或解码失败' });
    else if (!(fact.width > 0 && fact.height > 0)) failures.push({ id, reason: '外语图渲染尺寸为零' });
  }
  return { ok: failures.length === 0, failures };
}

// issue #251 后续批：外语分流弹窗像素核验义务的读取与校验。
// C3 报告体 deferredOverlayProofs 是机器可核的义务清单（C3 已完成结构核验，像素核验移交 E）。
// 老版 C3 报告没有该字段——向后兼容视为无义务；字段一旦存在必须逐行合式。
export function readC3Report(check) {
  need(typeof check === 'string' && basename(check) === 'stage-record.json', 'C3 验收入口必须是 stage-record.json');
  return { report: JSON.parse(readRegular(dirname(check), 'check-report.json')), root: dirname(check) };
}

export function validateDeferredRow(row) {
  return Boolean(row) && typeof row === 'object'
    && typeof row.overlayId === 'string' && /^modal-[\w-]+$/.test(row.overlayId)
    && typeof row.end === 'string' && typeof row.nodeId === 'string'
    && Array.isArray(row.languages) && row.languages.every((lang) => typeof lang === 'string' && lang)
    && isDigest(row.figmaReferenceSha256) && isDigest(row.referenceSha256)
    && [row.viewport?.width, row.viewport?.height].every((value) => Number.isSafeInteger(value) && value > 0)
    // verifyOn 存在时必须是非空合法语言码数组；旧版 C3 义务（无 verifyOn 字段）由
    // obligationTargets 兜底展开为全 targets，不判不合式。
    && (row.verifyOn === undefined || (Array.isArray(row.verifyOn) && row.verifyOn.length > 0
      && row.verifyOn.every((lang) => lang === 'direct' || typeof lang === 'string' && Object.hasOwn(localeTags, lang))));
}

// 义务的验证语言展开：优先 verifyOn（路由义务=分流语言；回落义务=全 scope 目标），
// verifyOn 缺失或为空时兜底全 targets。任何情况下绝不允许零次迭代——一条义务必须
// 至少在某个外语页被核验，否则闭环闸变真空通过。languages 仅作窄化：verifyOn 里
// 的语言码必须在 targets（本批要产出的语言）内才算数。
export function obligationTargetLanguages(row, targets) {
  const hasDeclared = Array.isArray(row.verifyOn) && row.verifyOn.length > 0;
  // 篡改/错配闸：C3 写入 verifyOn 的规则是——路由义务=languages 去掉 'direct'（分流语言），
  // 回落义务=全 scope 目标。verifyOn 声明了语言、却与义务自身分流语言（languages 去掉 direct）
  // 零交集，说明义务行被改写或来源错误：拒绝，绝不让它走「scope 外跳过」的静默通道。
  if (hasDeclared) {
    const routing = new Set((row.languages ?? []).filter((lang) => lang !== 'direct'));
    if (routing.size && !row.verifyOn.some((lang) => lang !== 'direct' && routing.has(lang))) {
      throw new Error('外语弹窗核验义务 verifyOn 与分流语言不符（数据矛盾）：' + row.overlayId);
    }
  }
  const declared = hasDeclared ? row.verifyOn : targets;
  const expanded = [...new Set(declared.filter((lang) => lang !== 'direct' && targets.includes(lang)))];
  // verifyOn 声明的语言一个都不在本批 targets：该义务验证所需语言未上架，本批无从验证，
  // 不属于本批闭环范围（数据矛盾闸在 D 级：有义务而没有任何外语目标才拒绝）。
  if (hasDeclared && !expanded.length) return [];
  // 兜底：verifyOn 缺失/为空（旧版 C3）时绝不允许零迭代——按全 targets 展开。
  return expanded.length ? expanded : [...targets];
}

export function deferredOverlayObligations(check) {
  const { report } = readC3Report(check);
  if (report.deferredOverlayProofs === undefined) return [];
  need(Array.isArray(report.deferredOverlayProofs) && report.deferredOverlayProofs.every(validateDeferredRow),
    'C3 外语弹窗核验义务清单不合式');
  return report.deferredOverlayProofs;
}

// 从 B3 包与 meta 重建各目标语言的真实隐藏 domId 集合（与 E build 同一真相源）。
// 缺任一必需输入即返回 null，由调用方按「真相源缺失」严格拒绝语言隐藏排除。
export function resolveHiddenDomIdsByLang({ b3, meta, targets }) {
  if (!b3?.payloads?.get || !meta?.ends || !Array.isArray(meta?.nodes)) return null;
  const byEnd = {};
  for (const end of meta.ends) {
    const bytes = b3.payloads.get(endFile(end));
    if (bytes == null) return null;
    let inventory;
    try { inventory = JSON.parse(bytes).inventory; } catch { return null; }
    if (!inventory) return null;
    byEnd[end] = new Map(allNodesOf(inventory).map((node) => [node.id, node]));
  }
  const scopeLanguages = b3.manifest?.scope?.languages ?? null;
  const result = {};
  for (const lang of targets ?? []) {
    result[lang] = new Set(computeLocaleHiddenDomIds({ byEnd, meta, lang, scopeLanguages }).hiddenDomIds);
  }
  return result;
}

/**
 * 闭环闸：属于 targets 语言的每条 deferred 义务必须在 overlayProofs 观测里有 pass 结论，
 * 或在 overlayExclusions 中有显式排除原因（unreachable-parent / not-target-locale /
 * unreachable-modal / locale-hidden）。locale-hidden 必须与真实隐藏清单交叉核验，
 * 未被语言隐藏的弹层不得冒用该原因绕过像素核验。
 */
export function assertOverlayProofCoverage({ obligations, targets, overlayProofs, overlayExclusions = [], hiddenDomIdsByLang = null }) {
  const proofs = overlayProofs ?? [];
  const exclusions = overlayExclusions ?? [];
  for (const row of obligations) {
    for (const lang of obligationTargetLanguages(row, targets)) {
      const proof = proofs.find((item) => item.overlayId === row.overlayId && item.lang === lang);
      if (proof) {
        need(proof.status === 'pass', '外语弹窗像素核验未通过：' + row.overlayId + ' / ' + lang
          + (proof.detail?.reason ? '（' + proof.detail.reason + '）' : '')
          + (proof.detail?.differingPixels != null ? '（diff ' + proof.detail.differingPixels + ' / ' + proof.detail.effectivePixels + ' px）' : ''));
        continue;
      }
      const excluded = exclusions.find((item) => item.overlayId === row.overlayId && item.lang === lang);
      if (excluded) {
        need(excluded.status === 'excluded' && OVERLAY_EXCLUSION_REASONS.includes(excluded.reason),
          '外语弹窗排除记录不合式：' + row.overlayId + ' / ' + lang);
        if (row.end && excluded.end !== undefined) {
          need(excluded.end === row.end, '外语弹窗排除记录端别与义务不符：' + row.overlayId + ' / ' + lang);
        }
        if (row.nodeId && excluded.nodeId !== undefined) {
          need(excluded.nodeId === row.nodeId, '外语弹窗排除记录节点与义务不符：' + row.overlayId + ' / ' + lang);
        }
        if (excluded.reason === 'locale-hidden') {
          need(excluded.end === row.end && excluded.nodeId === row.nodeId,
            '外语弹窗语言隐藏排除记录缺端别或节点：' + row.overlayId + ' / ' + lang);
          const hidden = hiddenDomIdsByLang != null && Object.hasOwn(hiddenDomIdsByLang, lang)
            ? hiddenDomIdsByLang[lang] : null;
          need(hidden instanceof Set || Array.isArray(hidden),
            '外语弹窗语言隐藏排除记录缺少可核验的 hiddenDomIds 真相源：' + row.overlayId + ' / ' + lang);
          const hiddenSet = hidden instanceof Set ? hidden : new Set(hidden);
          need(hiddenSet.has(row.overlayId),
            '外语弹窗语言隐藏排除记录与真实隐藏清单不符：' + row.overlayId + ' / ' + lang);
        }
        continue;
      }
      need(false, '外语弹窗核验义务未覆盖：' + row.overlayId + ' / ' + lang);
    }
  }
}

export function checkInputs(options) {
  const { approval, approvalVersion, pagePack, pageVersion, check, checkVersion, scopeVersion, handoffPack,
    handoffVersion, consumerContract, assetsPack, assetsVersion, assetsSha256 } = options;
  const approved = checkDesignApproved(approval, { expectedStage:'D', expectedOutputVersion:approvalVersion,
    pagePack, pageVersion, check, checkVersion, scopeVersion });
  need(approved.ok, approved.reason);
  const built = checkPage({ pack:pagePack, expectVersion:pageVersion, scopeVersion });
  need(built.ok, built.reason);
  const b3 = checkHandoff({ pack:handoffPack, expectVersion:handoffVersion, scopeVersion, consumerContract }, { includePayloads:true });
  need(b3.ok, b3.message ?? b3.reason);
  const c1 = checkAssets({ pack:assetsPack, expectVersion:assetsVersion, scopeVersion });
  need(c1.ok, c1.message);
  const { manifest:meta } = built;
  need(c1.stage.output.digest === assetsSha256 && meta.c1.version === c1.manifest.version && meta.c1.digest === assetsSha256
    && meta.b3.version === b3.version && meta.b3.digest === b3.manifestSha256
    && equal(c1.manifest.b3, { version:b3.version, scopeVersion, manifestSha256:b3.manifestSha256 })
    && meta.baseLanguage === c1.manifest.baseLanguage && meta.baseLanguage === b3.manifest.scope.baseLanguage
    && equal(meta.ends, b3.ends) && equal(meta.files, approved.manifest.binding.files), 'D、B3、C1 未绑定同一成品、范围和基础语言');
  b3.manifest.scope.languages.forEach(checkedLocale);
  const targets = b3.manifest.scope.languages.filter((lang) => lang !== meta.baseLanguage);
  // 数据矛盾闸：C3 移交了外语弹窗核验义务（langTargets 存在外语分流弹窗）
  // 而范围却没有任何外语目标，义务永远无人消费——必须拒，不得静默漏验。
  const obligations = deferredOverlayObligations(check);
  need(!(obligations.length && !targets.length), '外语弹窗核验义务存在但范围无外语目标语言');
  const inputs = [approved.record.output, c1.stage.output, { kind:'b-handoff', version:b3.version, digest:b3.manifestSha256 }]
    .map(({ kind, version, digest }) => ({ kind, version, digest, scopeVersion }));
  return { meta, targets, b3, inputs, overlayObligations: obligations };
}

export function fileHashes(root, prefix = '') {
  need(lstatSync(join(root, prefix)).isDirectory(), 'E 只接受实际目录');
  const entries = [];
  for (const name of readdirSync(join(root, prefix)).sort()) {
    const path = prefix + name;
    need(safeRelative(path), 'E 路径不合法');
    const stat = lstatSync(join(root, path));
    if (stat.isDirectory()) {
      const children = fileHashes(root, path + '/');
      need(Object.keys(children).length, 'E 存在空目录：' + path);
      entries.push(...Object.entries(children));
    } else {
      const bytes = readRegular(root, path);
      entries.push([path, { bytes:bytes.length, sha256:byteDigest(bytes) }]);
    }
  }
  return Object.fromEntries(entries);
}

export function checkEEntry(recordPath, { expectedStage, expectedOutputVersion, scopeVersion, beforePublish, check, b3, meta, obligations, targets: obligationTargets, hiddenDomIdsByLang } = {}) {
  try {
    const root = dirname(recordPath);
    need(basename(recordPath) === E_STAGE && expectedStage === 'E' && isDigest(expectedOutputVersion) && isDigest(scopeVersion)
      && (beforePublish || !basename(root).startsWith('.e-writing-')), 'E 验包必须提供已发布成果的阶段、版本和范围');
    const bytes = readRegular(root, E_MANIFEST);
    const { version, ...body } = JSON.parse(bytes);
    const { version:recordVersion, ...record } = readJson(root, E_STAGE);
    const files = fileHashes(root);
    delete files[E_MANIFEST];
    delete files[E_STAGE];
    need(body.schema === E_SCHEMA && version === expectedOutputVersion && sha256Hex(body) === version
      && body.scopeVersion === scopeVersion && equal(files, body.files)
      && recordVersion === sha256Hex(record) && record.result === 'pass' && record.stage === 'E'
      && equal(record.inputs, body.inputs)
      && equal(record.output, { kind:E_KIND, version, path:E_MANIFEST, digest:byteDigest(bytes) }), 'E 清单、文件 SHA-256 或阶段记录不一致');
    // 闭环闸（issue #251 后续批）：调用方传入 C3 stage-record 且报告移交了外语弹窗
    // 核验义务时，browser-screenshots.json 必须逐条有 pass 结论，缺/fail 即验包失败。
    // 未传 check 或 C3 报告无 deferredOverlayProofs（旧版 C3）不校验，向后兼容。
    if (body.foreignObligations !== undefined) {
      need(Array.isArray(body.foreignObligations)
        && body.foreignObligations.every((row) => row && typeof row.id === 'string' && row.status === 'pass')
        && new Set(body.foreignObligations.map((row) => row.lang + ':' + row.id)).size === body.foreignObligations.length,
      'E 外语专属义务清单不合式或存在未通过条目');
    }
    if (Array.isArray(obligationTargets) && obligationTargets.length && (b3 || obligations)) {
      let rows = null;
      if (obligations) rows = Array.isArray(obligations) ? obligations : (obligations.obligations ?? []);
      else if (b3?.payloads?.get) {
        const bytes = b3.payloads.get(PACK_FILES.obligations);
        if (bytes) rows = (JSON.parse(Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes))).obligations ?? [];
      }
      if (Array.isArray(rows)) {
        const expected = new Map();
        for (const row of rows) {
          const langs = row?.evidence?.effectiveLangs;
          if (!Array.isArray(langs) || !langs.length || langs.includes(body.baseLanguage)) continue;
          for (const lang of obligationTargets) if (langs.includes(lang)) expected.set(lang + ':' + row.id, row.id);
        }
        if (expected.size) {
          const actual = new Map((body.foreignObligations ?? []).map((row) => [row.lang + ':' + row.id, row]));
          for (const key of expected.keys()) {
            need(actual.get(key)?.status === 'pass', 'E 外语专属义务覆盖缺失或未通过：' + key);
          }
        }
      }
    }
    if (check) {
      const obligations = deferredOverlayObligations(check);
      if (obligations.length) {
        need(Array.isArray(obligationTargets) && obligationTargets.length, '校验外语弹窗义务必须提供目标语言清单');
        const shots = readJson(root, 'browser-screenshots.json');
        const resolvedHidden = hiddenDomIdsByLang ?? ((shots.overlayExclusions ?? []).some((item) => item?.reason === 'locale-hidden')
          ? resolveHiddenDomIdsByLang({ b3, meta, targets: obligationTargets }) : null);
        assertOverlayProofCoverage({ obligations, targets: obligationTargets, overlayProofs: shots.overlayProofs,
          overlayExclusions: shots.overlayExclusions, hiddenDomIdsByLang: resolvedHidden });
      }
    }
    return { ok:true, manifest:{ version, ...body }, record:{ version:recordVersion, ...record } };
  } catch (error) {
    return { ok:false, reason:'E 验包失败：' + error.message };
  }
}

const viewports = {
  pc:[[1280,720],[1366,768],[1440,810],[1440,900],[1840,1000],[1920,1080],[2560,1440],[2560,1080],[2560,720]],
  mobile:[[320,568],[375,667],[375,812],[390,844],[812,375],[844,390],[690,829],[768,1024],[1024,768]],
};

const dataKey = { cn:'zh_CN',tw:'zh_TW',en:'en_US',jp:'ja_JP',kr:'ko_KR' };
const valueAt = (value, path) => path.reduce((part, key) => part != null && typeof key !== 'object' && Object.hasOwn(part, key) ? part[key] : undefined, value);

export function languageFilterCases({ fields, samples, config, meta, lang }) {
  const donor = samples.find((sample) => sample.id === 'success-full' && sample.testData === true);
  const cases = [];
  for (const field of fields.filter((row) => row.language === 'by-language' && row.languageMissing === 'hide-item')) {
    for (const loc of field.locations) {
      const trace = meta.nodes.find((row) => row.end === loc.end && row.nodeId === loc.nodeId);
      const binding = trace && config.bindings[trace.domId]?.fields?.field;
      const index = binding?.path?.findIndex((token) => typeof token === 'object' && token?.itemOf) ?? -1;
      if (index < 0) continue;
      const owner = meta.nodes.find((row) => row.end === loc.end && row.nodeId === binding.path[index].itemOf);
      need(owner && config.bindings[owner.domId]?.data?.kind === 'list' && donor, 'H31 缺 B3 绑定的数据样例或列表宿主');
      need(equal(binding.path.slice(0,index), config.bindings[owner.domId].data.path)
        && binding.path.slice(index + 1).length && binding.path.slice(index + 1).every((key) => typeof key === 'string'),
      'H31 字段路径未绑定列表：' + trace.domId);
      const data = structuredClone(donor.data);
      const rows = valueAt(data, binding.path.slice(0,index));
      need(Array.isArray(rows) && rows.length > 0, 'H31 缺非空数据样例：' + owner.domId);
      for (const row of rows) {
        const path = binding.path.slice(index + 1);
        const parent = valueAt(row, path.slice(0,-1));
        const key = path.at(-1);
        need(parent && typeof key === 'string' && Object.hasOwn(parent,key), 'H31 无法定位已声明的语种字段：' + trace.domId);
        parent[key] = { ...(typeof parent[key] === 'object' && parent[key] !== null ? parent[key] : {}),
          [dataKey[lang]]:undefined };
      }
      cases.push({ end:loc.end, owner:owner.domId, target:trace.domId, path:binding.path, data });
    }
  }
  return cases;
}

// cn 墨迹槽位测量（2026-12-17 对称分栏裁定）：稿面真实几何里 copy 的盒位由
// grid/flex 摊平链推导，设计 x 与 css x 不是原点一致的线性映射——居中 pass 不能
// 用设计坐标直接换算期望 css 中心。cn 成品的墨迹中心就是设计师意图槽位：
// 在 cn 页实测墨迹中心（比例随视口线性缩放，1280/1920 实证一致），外语行墨迹
// 中心对齐同 DOM 的 cn 槽位（按墨迹不按文本框）。
export async function measureCnSlots(browser, root, ids, width = 1280) {
  if (!ids.length) return {};
  const server = createSafeStaticServer(root);
  const origin = await server.listen();
  try {
    const context = await browser.newContext({ viewport: { width, height: 720 }, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const page = await context.newPage();
      await page.goto(origin + '/cn.html');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      return await page.evaluate((targets) => {
        const out = {};
        for (const id of targets) {
          const el = document.getElementById(id);
          if (!el || !el.getClientRects().length || el.closest('[hidden],[inert]')) continue;
          const range = document.createRange();
          range.selectNodeContents(el.querySelector('[data-slogan-ink]') ?? el);
          const ink = range.getBoundingClientRect();
          out[id] = { cx: (ink.left + ink.right) / 2, width: ink.width };
        }
        return out;
      }, ids);
    } finally { await context.close(); }
  } finally { await server.close(); }
}

// flex 说明区钉底缘测量（2026-12-17 Lead 裁定第 3 条）：
// 量每个 flex frame 的内容底缘（cn 页同槽位末行 copy 底缘做基准槽位）。
// 必须走真实交互路径打开弹窗（点击日历按钮）——强制显隐的弹窗不经过运行时定位，
// 几何与真实打开态不同，量不出有效偏差（v34 实证）。
export async function measureFlexPin(browser, root, page, targets, width = 1280, height = 720) {
  // targets: [{ frameId, cnCopyId, end }] —— 外语页按 frameId 查 wrapper，cn 页按 cnCopyId 查末行 copy
  if (!targets.length) return {};
  const server = createSafeStaticServer(root);
  const origin = await server.listen();
  try {
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const pg = await context.newPage();
      pg.setDefaultTimeout(6000);
      await pg.goto(origin + '/' + page + '.html');
      await pg.waitForTimeout(1100);
      // 真实打开日历订阅弹窗：与截图链同径
      await pg.evaluate(() => {
        const btns = [...document.querySelectorAll('button[data-action]')];
        const cal = btns.find((b) => b.getClientRects().length && !b.closest('[hidden],[inert]') && /日历|日曆/.test(b.getAttribute('aria-label') ?? ''));
        if (cal) { cal.scrollIntoView({ block: 'center' }); cal.click(); }
      });
      await pg.waitForTimeout(600);
      await pg.evaluate(() => document.fonts.ready.then(() => undefined));
      return await pg.evaluate((items) => {
        const out = {};
        for (const item of items) {
          const wrapper = document.querySelector('[data-flex-frame="' + item.frameId + '"]');
          const copy = document.getElementById(item.cnCopyId);
          const outOfView = (el) => { const r = el.getBoundingClientRect(); return r.bottom < -1 || r.top > innerHeight + 1; };
          // pc / mobile 各弹窗在对应 device 分支；当前视口下非活跃端的弹窗不在视口内，跳过
          for (const [kind, el] of [['wrapper', wrapper], ['copy', copy]]) {
            if (!el || !el.getClientRects().length) continue;
            if (outOfView(el)) continue;
            const range = document.createRange();
            range.selectNodeContents(el.querySelector('[data-slogan-ink]') ?? el);
            const ink = range.getBoundingClientRect();
            out[item.frameId] = { bottom: Math.max(el.getBoundingClientRect().bottom, ink.bottom), kind };
            break;
          }
        }
        return out;
      }, targets);
    } finally { await context.close(); }
  } finally { await server.close(); }
}

// 外语目标实际字体 CDP 与声明栈核验（与 C3 同口径局部复用）：首资源必须 loaded，
// 实际平台字体必须 custom+glyph>0 且按族+PS 命中声明资源；补字只能来自已声明顺序栈
// 且必须承担主资源缺的字；拒绝系统/未声明/同族错 PS/首资源缺失被整段替换。
export async function verifyLocaleFontRows(page, context, rows) {
  const targetRows = [];
  for (const row of rows ?? []) {
    // 未翻译占位行按原合同不做目标字体加载/覆盖/CDP 检查；但可见已译生产行丢
    // targetFont/alias 不得静默跳过。
    if (row?.untranslated === true) continue;
    if (!row?.targetFont?.alias) throw new Error('外语已译行缺目标字体证据：' + (row?.id ?? '?'));
    targetRows.push(row);
  }
  if (!targetRows.length) return [];
  const session = await context.newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const proofs = [];
    for (const row of targetRows) {
      const target = row.targetFont;
      const resources = Array.isArray(target.resources) ? target.resources : [];
      need(resources.length > 0, '外语目标字体缺已声明资源栈：' + row.id);
      for (const resource of resources) {
        need(typeof resource.alias === 'string' && typeof resource.family === 'string'
          && Array.isArray(resource.postscriptAliases) && Array.isArray(resource.coveredChars),
        '外语目标字体资源缺别名/覆盖依据：' + row.id);
        if (resource.familyAliases !== undefined) {
          need(Array.isArray(resource.familyAliases) && resource.familyAliases.length > 0
            && resource.familyAliases.every((item) => typeof item === 'string' && item.trim()),
          '外语目标字体资源缺别名/覆盖依据：' + row.id);
        }
      }
      const textChars = [...new Set([...String(row.text ?? '')].filter((ch) => ![10, 13, 32, 0x2060].includes(ch.codePointAt(0))))];
      const declaredCoverage = new Set(resources.flatMap((resource) => resource.coveredChars));
      need(textChars.every((ch) => declaredCoverage.has(ch)),
        '外语目标已声明资源栈不覆盖显示文字：' + row.id + ' / ' + textChars.join(''));
      const selector = '#' + row.id;
      const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      need(Boolean(nodeId), '外语目标字体节点缺失：' + row.id);
      const loaded = await page.locator(selector).evaluate((node, alias) => {
        const style = getComputedStyle(node);
        const loadedFont = [...document.fonts].some((face) => {
          const [min, max = min] = face.weight.split(' ').map(Number);
          const family = face.family.replace(/["']/g, '').trim();
          return family === alias && face.status === 'loaded'
            && Number(style.fontWeight) >= min && Number(style.fontWeight) <= max;
        });
        return { loaded: loadedFont, fontWeight: Number(style.fontWeight) };
      }, target.alias);
      need(loaded.loaded, '外语目标首资源字体未加载：' + row.id + ' / ' + target.alias);
      if (Number.isFinite(target.expectedWeight)) {
        need(Number.isFinite(loaded.fontWeight) && Math.abs(loaded.fontWeight - target.expectedWeight) <= 0.01,
          '外语目标字体字重与预期不符：' + row.id + ' / ' + loaded.fontWeight + ' != ' + target.expectedWeight);
      }
      let { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
      // atomic-flow / atomic-token 包裹文本：合并宿主与全部 atomic 子 span 的 CDP 字体结果。
      const { nodeIds: atomicNodeIds } = await session.send('DOM.querySelectorAll', {
        nodeId, selector: '[data-atomic-flow], [data-atomic-token]',
      });
      if (Array.isArray(atomicNodeIds) && atomicNodeIds.length) {
        const mergedFonts = [];
        const seenFonts = new Set();
        const collect = (items) => {
          for (const item of items ?? []) {
            const key = JSON.stringify(item);
            if (seenFonts.has(key)) continue;
            seenFonts.add(key);
            mergedFonts.push(item);
          }
        };
        collect(fonts);
        for (const atomicNodeId of atomicNodeIds) {
          if (atomicNodeId === nodeId) continue;
          const nested = await session.send('CSS.getPlatformFontsForNode', { nodeId: atomicNodeId });
          collect(nested?.fonts);
        }
        fonts = mergedFonts;
      }
      need(Array.isArray(fonts) && fonts.length, '外语目标 CDP 未报告实际字体：' + row.id);
      const matched = [];
      // 严格 100% 零系统回退：CDP 报告的每一个平台字体都必须是自定义字体且有字形。
      for (const font of fonts) {
        need(font.isCustomFont, '外语目标发生系统字体回退：' + row.id);
        need(Number(font.glyphCount) > 0, '外语目标实际字体没有字形：' + row.id);
        const index = resources.findIndex((resource) => matchesPlatformFontResource(resource, font));
        need(index >= 0, '外语目标字体身份不匹配（未声明或同族错 PS）：' + row.id + ' / ' + JSON.stringify(font));
        matched.push(index);
      }
      const primary = resources[0];
      const primaryChars = new Set(primary.coveredChars);
      const primaryUsed = matched.includes(0);
      const fallbackUsed = matched.filter((index) => index > 0);
      if (primaryChars.size > 0) need(primaryUsed, '外语目标首字体未加载被整段替换：' + row.id);
      if (textChars.every((ch) => primaryChars.has(ch))) {
        need(!fallbackUsed.length, '外语目标主资源可覆盖却使用补字资源：' + row.id);
      }
      for (const index of fallbackUsed) {
        need(resources[index].coveredChars.some((ch) => !primaryChars.has(ch)),
          '外语目标使用未承担补字的声明回退：' + row.id + ' / ' + resources[index].alias);
      }
      proofs.push({ id: row.id, alias: target.alias, matched: matched.map((index) => resources[index].alias), platformFonts: fonts });
    }
    // 最小单点挂接零回退门禁；单元测试的 mock page 没有 evaluate，保持既有 mock 契约。
    if (typeof page?.evaluate === 'function') {
      const gate = await verifyFontsReadyZeroFallback(page, { selectors: targetRows.map((row) => '#' + row.id) });
      assertFontsReadyZeroFallback(gate);
    }
    return proofs;
  } finally {
    await session.detach();
  }
}

// 外语目标字体局部核验：目标多轴必须 computed 轴与目标资源预期一致；静态/仅 wght
// 必须清掉基础语多轴残留；首字族必须是已选目标 locale 别名。供 measureLocale 与单测复用。
export function judgeLocaleFontRow(row, fact) {
  if (row?.untranslated === true) return { ok: true, skipped: true, untranslated: true };
  const target = row?.targetFont;
  if (!target?.alias) throw new Error('外语已译行缺目标字体证据：' + (row?.id ?? '?'));
  const firstFamily = String(fact?.computedFontFamily ?? '').split(',')[0].replace(/["']/g, '').trim();
  need(firstFamily === target.alias, '外语目标字族与已选目标资源不符：' + row.id + ' / ' + firstFamily + ' != ' + target.alias);
  if (Number.isFinite(target.expectedWeight) && fact?.computedFontWeight != null) {
    const actualWeight = Number(fact.computedFontWeight);
    need(Number.isFinite(actualWeight) && Math.abs(actualWeight - target.expectedWeight) <= 0.01,
      '外语目标字体字重与预期不符：' + row.id + ' / ' + actualWeight + ' != ' + target.expectedWeight);
  }
  const actualAxes = parseVariationSettings(fact?.computedVariation);
  if (target.styleApplied) {
    need(sameVariationAxes(target.expectedAxes, actualAxes),
      '外语目标多轴 computed 轴与预期不符：' + row.id + ' / ' + JSON.stringify({ expected: target.expectedAxes, actual: actualAxes }));
  } else {
    need(Object.keys(actualAxes).length === 0,
      '外语目标静态/仅 wght 未清除基础语多轴残留：' + row.id + ' / ' + JSON.stringify(actualAxes));
  }
  return { ok: true, actualAxes, firstFamily };
}

export async function measureLocale(browser, root, locale, meta, capture, options = {}) {
  const server = createSafeStaticServer(root);
  const origin = await server.listen();
  const results = [];
  const problems = [];
  const fontProofCache = new Map();
  const matrix = options.viewports ?? viewports;
  const runG1 = options.g1 === true;
  const requiredInteractions = options.requiredInteractions ?? G1_REQUIRED_INTERACTIONS;
  const requiredMenuKinds = options.requiredMenuKinds ?? G1_REQUIRED_MENU_KINDS;
  const requireOverlayStackMarkers = options.requireOverlayStackMarkers === true;
  try {
    for (const end of meta.ends) for (const [width, height] of matrix[end]) {
      const context = await browser.newContext({ viewport:{ width, height }, reducedMotion:'reduce', serviceWorkers:'block' });
      try {
        await context.route('**/*', (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        page.on('pageerror', (error) => problems.push(error.message));
        await page.goto(origin + '/' + locale.lang + '.html');
        const device = page.locator('[data-device="' + end + '"]');
        const active = device.locator('.screen.is-current');
        await active.waitFor({ state:'visible' });
        need(await page.locator('html').getAttribute('lang') === locale.tag, '运行时语言错误');
        // 语言可见性（issue #253）：本语言排除的节点必须真的 hidden+inert 出现在成品里，
        // 核验语义是「不该出现」——隐藏失效（漏写/被运行时剥掉）就是破坏，要拦。
        const absentFacts = await page.evaluate((ids) => {
          const scopes = [document, ...[...document.querySelectorAll('template')].map((t) => t.content)];
          return ids.map((id) => {
            const el = scopes.flatMap((scope) => [...scope.querySelectorAll('#' + CSS.escape(id))])[0] ?? null;
            return { id, found:Boolean(el), hidden:Boolean(el?.hidden), inert:Boolean(el?.inert) };
          });
        }, locale.excluded ?? []);
        for (const fact of absentFacts) {
          need(!fact.found || (fact.hidden && fact.inert), '外语隐藏失效（应按「不该出现」验）：' + fact.id);
        }
        const measure = async (state, scopeId = null) => {
          await page.evaluate(() => document.fonts.ready.then(() => undefined));
          const { facts, localeImages } = await page.evaluate(({ rows, scopeId }) => {
            const scope = scopeId ? document.getElementById(scopeId) : null;
            if (scopeId && !scope) return { facts: [], localeImages: [] };
            const imageFacts = [...document.querySelectorAll('img[data-locale-image], img[data-untranslated-image]')]
              .filter((el) => !scope || scope.contains(el))
              .map((el) => {
                const style = getComputedStyle(el);
                const hiddenAncestor = Boolean(el.closest('[hidden],[inert]'));
                const rect = el.getBoundingClientRect();
                const ownVisible = Boolean(el.getClientRects().length && !hiddenAncestor
                  && style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number(style.opacity) > 0);
                // gw #10 B1：locale-html 对缺切图占位删掉 src 后，生成页 `.is-enhanced img:not([src]){visibility:hidden}`
                // 会把 img 自身藏成 visibility:hidden；只要宿主容器真的可见，这张“可见宿主上的缺图”
                // 仍必须参与核验（与 overlay-proof 底页沉降同口径）。宿主真隐藏时不计入，放行。
                const placeholder = el.hasAttribute('data-untranslated-image') && !el.hasAttribute('src') && !el.getAttribute('data-src');
                const missingSlot = el.getAttribute('data-locale-image') === 'missing' || placeholder;
                // gw #10 PR432 B2：replaced 图带 src 时走原有正常加载/已加载判定（不扩修原 P2）；
                // 永久无 src（只有 data-src 或两者都无）会被 `.is-enhanced img:not([src])` 藏起来，
                // 只要宿主可见就仍参与核验；真隐藏宿主放行。
                const replacedPermanent = el.getAttribute('data-locale-image') === 'replaced' && !el.getAttribute('src');
                const hostFallback = missingSlot || replacedPermanent;
                const hostVisible = (() => {
                  if (!hostFallback || style.display === 'none' || Number(style.opacity) <= 0) return false;
                  const host = el.parentElement;
                  if (!host) return false;
                  for (let cur = host; cur; cur = cur.parentElement) {
                    if (cur.hidden || cur.inert) return false;
                    const s = getComputedStyle(cur);
                    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse' || Number(s.opacity) <= 0) return false;
                  }
                  return Boolean(host.getClientRects().length);
                })();
                const visible = Boolean(ownVisible || hostVisible);
                const box = visible ? rect : { width: 0, height: 0 };
                return {
                  id: el.id || el.getAttribute('src') || el.getAttribute('data-src') || 'img',
                  anchorId: el.closest('[id]')?.id ?? el.id ?? '',
                  placeholder,
                  untranslatedImage: el.hasAttribute('data-untranslated-image'),
                  loaded: Boolean(el.complete && el.naturalWidth > 0),
                  width: box.width,
                  height: box.height,
                  visible,
                  src: el.getAttribute('src') || el.currentSrc || el.getAttribute('data-src') || ''
                };
              });
            const rowsOut = rows.flatMap((row) => {
              const item = document.getElementById(row.id);
              if (!item || (scope && !scope.contains(item)) || !item.getClientRects().length || item.closest('[hidden],[inert]')) return [];
              // cover 裁切模型（2026-12-13 用户决定）：PC 恒宽缩放，扁视口下首屏底部按比例
              // 出视口是版式刻意的裁切，不是文案排版问题。整盒出视口的行不参与量测
              // （与 hidden/inert 同义：当前视口不可见不可交互）；部分出视口的行视口条款豁免，
              // 文案自盒适配（ink vs box）照常计入。
              const rect0 = item.getBoundingClientRect();
              // 宽度缩放模型下元素水平位置与视口等比，横向出视口只会是破坏（非裁切），必须照常测量。
              const whollyOutside = rect0.bottom < -1 || rect0.top > innerHeight + 1;
              if (whollyOutside) return [];
              const style = getComputedStyle(item);
              const computedVariation = style.fontVariationSettings;
              const computedFontFamily = style.fontFamily;
              const computedFontWeight = Number(style.fontWeight);
              const range = document.createRange();
              range.selectNodeContents(item.querySelector('[data-slogan-ink]') ?? item);
              const box = item.getBoundingClientRect();
              const ink = range.getBoundingClientRect();
              // pointer-events:none 的 copy 永远不进 elementsFromPoint 命中栈（真数据 copy-982664fd9a9ce026
              // 被误判遮挡）——与 C3 同型：探测前临时开命中，栈里命中元素自身即未被遮挡。
              const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
              const unit = rootPx / 200;
              // 弹窗宽度面板的 .overlay-layout 会设置 CSS zoom；getBoundingClientRect() 与
              // range.getBoundingClientRect() 返回的是已乘 zoom 的视觉视口坐标，而 unit 是
              // 未缩放的设计单位换算（返回给上层用于 fontPx/unit 还原设计 px，必须保持未缩放）。
              // 比较视觉像素上限时必须同口径乘上元素当前生效的 CSS zoom，否则放大后的墨迹
              // 会被未缩放的设计上限误判溢出。
              const cssZoom = (() => {
                if (typeof item.currentCSSZoom === 'number' && Number.isFinite(item.currentCSSZoom) && item.currentCSSZoom > 0) {
                  return item.currentCSSZoom;
                }
                let zoom = 1;
                for (let current = item; current && current.nodeType === 1; current = current.parentElement) {
                  const value = Number.parseFloat(getComputedStyle(current).zoom);
                  if (Number.isFinite(value) && value > 0) zoom *= value;
                }
                return zoom;
              })();
              const visualUnit = unit * cssZoom;
              const occlusionFacts = (() => {
                const pe = item.style.getPropertyValue('pointer-events');
                const priority = item.style.getPropertyPriority('pointer-events');
                item.style.setProperty('pointer-events', 'auto', 'important');
                try {
                  let total = 0, covered = 0, coveredOutside = 0;
                  const ownBox = item.getBoundingClientRect();
                  // issue #359：box-grow 撑大 CSS 盒后，超出原设计盒压到下方兄弟的墨迹仍属溢出驱动遮挡；
                  // 参考盒必须内收回原始设计盒边界（与 ownBox 取交集，绝不放大），否则撑大后的
                  // ownBox 会把原设计盒外被遮的墨行误判为盒内遮挡（occludedOutsideRects 归零）。
                  // 原设计盒内被遮仍为 coveredOutside === 0 的真 z-order 压字，门禁不放宽。
                  let refLeft = ownBox.left, refRight = ownBox.right, refTop = ownBox.top, refBottom = ownBox.bottom;
                  if (row.grown) {
                    const designH = Number.isFinite(row.box?.h) && row.box.h > 0 ? row.box.h * visualUnit : null;
                    refTop = ownBox.top;
                    refBottom = designH != null ? Math.min(ownBox.bottom, ownBox.top + designH) : ownBox.bottom;
                    const designW = Number.isFinite(row.box?.w) && row.box.w > 0 ? row.box.w * visualUnit : null;
                    let designLeft = null, designRight = null;
                    if (designW != null) {
                      if (row.hug?.direction === 'both') {
                        designLeft = (ownBox.left + ownBox.right) / 2 - designW / 2;
                        designRight = designLeft + designW;
                      } else if (row.hug?.direction === 'left') {
                        designRight = ownBox.right;
                        designLeft = designRight - designW;
                      } else {
                        designLeft = ownBox.left;
                        designRight = designLeft + designW;
                      }
                    }
                    if (designLeft != null) refLeft = Math.max(ownBox.left, designLeft);
                    if (designRight != null) refRight = Math.min(ownBox.right, designRight);
                  }
                  for (const rect of range.getClientRects()) {
                    const x = (rect.left + rect.right) / 2;
                    const y = (rect.top + rect.bottom) / 2;
                    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
                    total += 1;
                    let hitCovered = false;
                    for (const hit of document.elementsFromPoint(x,y)) {
                      if (item.contains(hit) || hit.contains(item)) { hitCovered = false; break; }
                      const paint = getComputedStyle(hit);
                      if (Number(paint.opacity) > 0 && (hit.matches('img,svg,video,canvas,button,input') || paint.backgroundImage !== 'none'
                        || !['transparent','rgba(0, 0, 0, 0)'].includes(paint.backgroundColor))) { hitCovered = true; break; }
                    }
                    if (hitCovered) {
                      covered += 1;
                      // 墨迹超出参考盒（未撑大时为自身盒，已撑大时为原设计盒）的被遮（2026-12-16 组级闸细化）：
                      // 溢出驱动遮挡——行数超出 cn 行数后溢出盒外的墨行压到邻居。盒内被遮才是 z 序问题。
                      if (rect.bottom > refBottom + 1 || rect.top < refTop - 1
                        || rect.right > refRight + 1 || rect.left < refLeft - 1) coveredOutside += 1;
                    }
                  }
                  return { occluded: covered > 0, occludedRects: covered, occludedOutsideRects: coveredOutside, visibleRects: total };
                } finally {
                  if (!pe && !priority) item.style.removeProperty('pointer-events');
                  else item.style.setProperty('pointer-events', pe, priority);
                }
              })();
              const occluded = occlusionFacts.occluded;
              const fontPx = Number.parseFloat(style.fontSize);
              // 设计字号（设计 px）：CSS 变量 --font-size 用 rem 表示设计单位字号，
              // 乘当前视口 rootPx 即设计单位字面大小——与 vw 缩放解耦。fallback 用实测换算。
              const remFont = Number.parseFloat((style.getPropertyValue('--font-size') || '').replace('rem','')) || null;
              // rem = 设计坐标字号 / 100（10vw 基准），乘 100 即设计单位字号——与视口宽度无关。
              const designFontPx = remFont != null && Number.isFinite(remFont) ? remFont * 100 : null;
              const fontLoaded = row.untranslated || [...document.fonts].some((face) => style.fontFamily.includes(face.family) && face.status === 'loaded');
              // 适配链 box-grow 生效的行，溢出阈值按设计上限（ceiling）量，不按原设计盒
              //（2026-12-13 用户决定：上限内撑大是设计稿明示空间）。未撑的行仍按设计盒。
              // HUG 行（2026-12-15 Lead 裁定）：宽度上限恒取包络上限——HUG 就是稿上
              // 明说可以长，不依赖 box-grow 是否已应用（未撑时简中快照宽同样不是硬顶，
              // 但用 ceiling 而非 Infinity 保证不越过 FIXED 祖先与相邻占位）。
              const hugged = row.hug?.maxWidth != null;
              // 实例行用变体框时 ceiling 与 hug 不同源（cn 边距推导被变体框否决）——
              // hugged 恒真只在其上限确实并进 ceiling 的行成立：ceiling.w 大于 hug 推导
              // 说明设计师显式放行，等于变体框上限；ceiling.w == hug.maxWidth 说明 hug 生效。
              // 无 ceiling 时 FIXED 语义不变。
              const hugEffective = hugged && row.ceiling?.w != null;
              const limitW = ((row.grown || hugEffective) && row.ceiling?.w != null ? row.ceiling.w : row.box?.w) ?? Infinity;
              const limitH = ((row.grown || hugged) && row.ceiling?.h != null ? row.ceiling.h : row.box?.h) ?? Infinity;
              // 位置越界（2026-12-17 Lead「闸为什么放行」终审修复）：居中增长（direction both）
              // 的行，墨迹绕盒中心对称外扩——宽度达标不代表没越过较近一侧边界。上限的含义
              // 是「离中心±maxWidth/2 以内」，墨迹任一侧超出即排版失败。实证：pc 时间组
              // en 标题单行 534 设计宽 < 未收紧上限 687 放行，但 ink 中心偏包络右侧，
              // 两标题墨迹在中线相碰 25px，宽度闸全程绿灯。
              // flexAuto 自然折行仅豁免非硬单行行；flex frame 内硬单行 nowrap 行仍按真实溢出进入链。
              const flexWrapExempt = Boolean(row.flexAuto && row.slotKind !== 'hard-single-line');
              // 所有槽位（含 flexAuto 非硬单行）都检查真实 scrollWidth 溢出；flexWrapExempt 仅豁免设计盒宽/位置与 overflowH。
              const scrollOverflowW = item.scrollWidth > item.clientWidth + 1;
              const baseOverflowW = scrollOverflowW || (!flexWrapExempt && (ink.width > limitW * visualUnit + 1
                || ink.left < -1 || ink.right > innerWidth + 1 || box.x < -1 || box.right > innerWidth + 1));
              // flexAuto 行（弹窗 flex frame 内，2026-12-17 Lead (c) 裁定）：flex 自然换行
              // + HUG 高度合法增长，宽高溢出判定豁免；遮挡判定照常保留。
              // 无限高说明槽位（unbounded-wrap）：不按原单行固定盒高判 overflowH，保留 overflowW 与 occluded 门禁。
              const unboundedSlot = row.slotKind === 'unbounded-wrap';
              const overflowH = !flexWrapExempt && !unboundedSlot && ink.height > limitH * visualUnit + 1;
              const lineHeightPx = Number.parseFloat(style.lineHeight) || fontPx * 1.2;
              const letterSpacingPx = style.letterSpacing === 'normal' ? 0 : (Number.parseFloat(style.letterSpacing) || 0);
              return [{ ...row, fontPx, unit, designFontPx, fontLoaded, occluded, computedVariation, computedFontFamily, computedFontWeight,
                lineHeightPx, letterSpacingPx,
                occludedRects: occlusionFacts.occludedRects, occludedOutsideRects: occlusionFacts.occludedOutsideRects,
                visibleRects: occlusionFacts.visibleRects,
                // 墨迹绝对位置（css px，当前视口）：对称分栏居中 pass 用墨迹中心与
                // 分隔线/条带边缘的偏差算 margin 偏移（按墨迹不按文本框居中）。
                inkLeft: ink.left, inkRight: ink.right, inkWidth: ink.width, inkTop: ink.top, inkHeight: ink.height, inkLines: range.getClientRects().length,
                overflowH, __alignGeom: { boxX: box.x, boxWidth: box.width, visualUnit, baseOverflowW, scrollOverflowW } }];
            });
            return { facts: rowsOut, localeImages: imageFacts };
          }, { rows: locale.rows.filter((row) => row.end === end), scopeId });
          const imageVerdict = judgeLocaleImages(localeImages.map((fact) => {
            // 仅构建预览：精确匹配当前端已登记 missingImages 的 domId（锚点 id）且页面确为缺图占位时，
            // 才标 previewMissing 保留提示；measureLocale 默认（未传 options）始终严格拒绝。
            const registered = fact.placeholder === true && fact.visible && fact.untranslatedImage
              && (options.previewMissingImages ?? []).some((row) => row && row.end === end && typeof row.id === 'string'
                && row.id.length > 0 && row.id === fact.anchorId);
            return registered ? { ...fact, previewMissing: true } : fact;
          }));
          need(imageVerdict.ok, '外语图不可见或未加载：' + JSON.stringify(imageVerdict.failures));
          for (const [index, raw] of facts.entries()) {
            const { __alignGeom: geom, ...fact } = raw;
            const { centerBreach, alignDrift } = evaluateAlignDrift({
              row: fact,
              box: { x: geom.boxX, width: geom.boxWidth },
              ink: { left: fact.inkLeft, right: fact.inkRight, width: fact.inkWidth },
              visualUnit: geom.visualUnit,
            });
            const flexWrapExempt = Boolean(fact.flexAuto && fact.slotKind !== 'hard-single-line');
            const overflowW = geom.scrollOverflowW || (!flexWrapExempt && (geom.baseOverflowW || centerBreach || alignDrift));
            facts[index] = { ...fact, centerBreach, alignDrift, overflowW, overflow: overflowW || fact.overflowH };
          }
          for (const fact of facts) judgeLocaleFontRow(fact, fact);
          for (const fact of facts) {
            if (fact.untranslated === true || fact.hidden === true) continue;
            if (!(Number(fact.inkLines) >= 2)) continue;
            const audited = await auditRenderedLineBreaks(page, {
              selectors: ['#' + fact.id],
              lang: locale.tag ?? locale.lang ?? '',
              ignoreOverflow: true,
            });
            const relevant = audited.violations.filter((item) => ['orphan', 'kr-word-split', 'atomic-token-split'].includes(item.type));
            if (relevant.length) fact.lineBreakViolations = relevant;
          }
          // 注入文本（变体/外语专属）也纳入断行核验：当前视口/scope 下可见注入节点一并检。
          const injectedSelectors = await page.evaluate((scopeId) => {
            const scope = scopeId ? document.getElementById(scopeId) : document;
            if (!scope) return [];
            const nodes = [...scope.querySelectorAll(
              '[data-lang-variant-node], [data-foreign-lang-node], .copy.variant-injected, .copy.foreign-injected, .copy.foreign-dyn')];
            const out = [];
            const seen = new Set();
            for (const el of nodes) {
              if (!el.id || seen.has(el.id)) continue;
              if (!el.getClientRects().length || el.closest('[hidden],[inert]')) continue;
              if (scopeId && !scope.contains(el)) continue;
              if (!(el.textContent ?? '').trim()) continue;
              // 只审叶子注入文本节点（允许内部仅有 data-atomic-token span），跳过含按钮/子 span/隐藏面板的复合宿主。
              const childElements = [...el.children];
              if (childElements.some((child) => !child.matches('[data-atomic-flow],[data-atomic-token]'))) continue;
              seen.add(el.id);
              out.push('#' + CSS.escape(el.id));
            }
            return out;
          }, scopeId);
          const injectedLineBreakViolations = [];
          for (const selector of injectedSelectors) {
            const audited = await auditRenderedLineBreaks(page, {
              selectors: [selector],
              lang: locale.tag ?? locale.lang ?? '',
              ignoreOverflow: true,
            });
            const relevant = audited.violations.filter((item) => ['orphan', 'kr-word-split', 'atomic-token-split'].includes(item.type));
            if (relevant.length) injectedLineBreakViolations.push(...relevant);
          }
          if (injectedLineBreakViolations.length) {
            locale.lists = locale.lists ?? {};
            locale.lists.injectedLineBreakViolations = [
              ...(locale.lists.injectedLineBreakViolations ?? []), ...injectedLineBreakViolations];
          }
          // 装饰标题组垂直居中核验（生产门禁）：.flex-frame 行内左右非文本装饰夹中间文本，或显式标记组。
          const decoratedGroups = await page.evaluate((scopeId) => {
            const scope = scopeId ? document.getElementById(scopeId) : document;
            if (!scope) return [];
            const out = [];
            const candidates = [...scope.querySelectorAll('.flex-frame, [data-decorated-title-group]')];
            for (const el of candidates) {
              if (!el.getClientRects().length || el.closest('[hidden],[inert]')) continue;
              if (scopeId && !scope.contains(el)) continue;
              const explicit = el.hasAttribute('data-decorated-title-group');
              const style = getComputedStyle(el);
              if (!explicit && !(style.display === 'flex' && style.flexDirection === 'row')) continue;
              const children = [...el.children].filter((child) => child.getClientRects().length && !child.closest('[hidden],[inert]'));
              if (children.length < 3) continue;
              const textIndex = children.findIndex((child) => (child.textContent ?? '').trim().length > 0);
              if (textIndex <= 0 || textIndex >= children.length - 1) continue;
              const left = children[textIndex - 1];
              const title = children[textIndex];
              const right = children[textIndex + 1];
              if ((left.textContent ?? '').trim() || (right.textContent ?? '').trim()) continue;
              const rect = (node) => {
                const r = node.getBoundingClientRect();
                return { top: r.top, bottom: r.bottom, height: r.height };
              };
              out.push({
                selector: el.id ? '#' + el.id : '[data-decorated-title-group]',
                geometry: { left: rect(left), title: rect(title), right: rect(right) },
              });
            }
            return out;
          }, scopeId);
          const decoratedTitleViolations = [];
          for (const group of decoratedGroups) {
            const audit = auditDecoratedTitleCentering(group.geometry, { tolerancePx: 2 });
            if (!audit.ok) {
              decoratedTitleViolations.push({
                type: 'decorated-title-centering',
                selector: group.selector,
                ...audit,
              });
            }
          }
          const pendingFontRows = [];
          for (const fact of facts) {
            if (fact.untranslated === true) continue;
            if (!fact.targetFont?.alias) throw new Error('外语已译行缺目标字体证据：' + fact.id);
            const key = [fact.id, fact.targetFont.alias, fact.text ?? '', fact.computedFontFamily, fact.computedVariation, fact.computedFontWeight].join('\u0000');
            if (!fontProofCache.has(key)) pendingFontRows.push({ row: fact, key });
          }
          if (pendingFontRows.length) {
            const proofs = await verifyLocaleFontRows(page, context, pendingFontRows.map((item) => item.row));
            for (const [index, item] of pendingFontRows.entries()) fontProofCache.set(item.key, proofs[index]);
          }
          results.push({ end, width, height, state, rows:facts,
            ...(injectedLineBreakViolations.length ? { injectedLineBreakViolations } : {}),
            ...(decoratedTitleViolations.length ? { decoratedTitleViolations } : {}) });
        };
        const ids = await device.locator('[data-screen]').evaluateAll((nodes) => nodes.map((node) => node.id));
        for (const [index, id] of ids.entries()) {
          if (index) await page.keyboard.press('PageDown');
          const screen = page.locator('#' + id + '.is-current');
          await screen.waitFor({ state:'visible' });
          const checkState = async (state) => {
            await measure(state);
            const actions = await device.locator('[data-action]').evaluateAll((nodes) => nodes.flatMap((node) => {
              const action = window.OnePageConfig.actions[node.dataset.originalAction ?? node.id];
              // 语言分流弹层按 config.language 解析目标；未命中即该语言无动作（issue #231）。
              // config.language 是 BCP-47、langTargets 键是五码——与运行时同型归一（2026-12-17）。
              const langNorm = { 'zh-tw': 'tw', ko: 'kr', 'zh-cn': 'cn', ja: 'jp', en: 'en' }[String(window.OnePageConfig.language ?? '').toLowerCase()]
                ?? String(window.OnePageConfig.language ?? '').toLowerCase().slice(0, 2);
              const target = action?.langTargets ? action.langTargets[window.OnePageConfig.language] ?? action.langTargets[langNorm] ?? null : action?.targets?.[0];
              const bounds = node.getBoundingClientRect();
              const cropped = bounds.bottom < -1 || bounds.top > innerHeight + 1 || bounds.right < -1 || bounds.left > innerWidth + 1;
              return !cropped && !node.closest('[hidden],[inert]') && node.getClientRects().length && ['open-modal','open-menu','toggle-menu'].includes(action?.type)
                ? [{ id:node.id, target }] : [];
            }));
            for (const action of actions) {
              if (!action.target) {
                // 语言未命中：点击必须不开任何弹层（用户决定，如 cn 不弹预约）
                await page.locator('#' + action.id).click();
                await page.waitForTimeout(150);
                const opened = await device.locator('.overlay:not([hidden])').count();
                need(opened === 0, '语言未命中弹层却打开：' + action.id);
                continue;
              }
              await page.locator('#' + action.id).click();
              const target = page.locator('#' + action.target);
              await target.waitFor({ state:'visible' });
              await measure(state + ':' + action.id, action.target);
              await page.keyboard.press('Escape');
              await target.waitFor({ state:'hidden' });
            }
          };
          await checkState(id);
          if (capture && index === 0 && width === matrix[end][0][0] && height === matrix[end][0][1]) {
            await page.evaluate(async () => {
              await document.fonts.ready;
              if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
              const images = [...document.images].filter((img) => img.getClientRects().length);
              await Promise.all(images.map(async (img) => {
                if (!(img.complete && img.naturalWidth > 0)) {
                  await new Promise((resolve) => {
                    img.addEventListener('load', resolve, { once: true });
                    img.addEventListener('error', resolve, { once: true });
                    setTimeout(resolve, 2000);
                  });
                }
                if (typeof img.decode === 'function') await img.decode().catch(() => {});
              }));
              await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            });
            await page.waitForTimeout(80);
            await capture({ end, width, height, state:id }, await page.screenshot({ timeout:5000 }));
          }
          const tabs = await screen.locator('[data-tab-group]').evaluateAll((nodes) => {
            const seen = new Set();
            const list = [];
            for (const node of nodes) {
              if (node.closest('[hidden],[inert]')) continue;
              const group = node.dataset.tabGroup || '';
              const target = node.dataset.tabTarget || '';
              const key = group && target ? group + '|' + target : node.id;
              if (seen.has(key)) continue;
              seen.add(key);
              list.push({ id:node.id, group, target });
            }
            return list;
          });
          for (const tab of tabs) {
            const liveTabId = () => screen.locator('[data-tab-group]').evaluateAll((nodes, item) => {
              const hit = nodes.find((node) => !node.closest('[hidden],[inert]') && (item.group && item.target
                ? node.dataset.tabGroup === item.group && node.dataset.tabTarget === item.target
                : node.id === item.id));
              return hit?.id ?? null;
            }, tab);
            const activeId = await liveTabId();
            need(activeId, 'TAB 不可见：' + tab.id);
            await page.locator('#' + activeId).click();
            const entered = await screen.evaluate((el, item) => {
              const panel = item.target ? el.ownerDocument.getElementById(item.target) : null;
              const panelOk = !item.target || Boolean(panel && !panel.closest('[hidden],[inert]') && panel.getClientRects().length);
              const selected = [...el.querySelectorAll('[data-tab-group]')].some((node) => !node.closest('[hidden],[inert]')
                && node.getAttribute('aria-selected') === 'true'
                && (item.group && item.target ? node.dataset.tabGroup === item.group && node.dataset.tabTarget === item.target : node.id === item.id));
              return panelOk && selected;
            }, tab);
            need(entered, 'TAB 未进入：' + tab.id);
            await checkState(id + ':' + tab.id);
          }
        }
        if (runG1) {
          await page.goto(origin + '/' + locale.lang + '.html');
          await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'));
          const surface = await auditG1BrowserPage(page, { language: locale.lang, tag: locale.tag, end, width, height,
            requiredInteractions, requiredMenuKinds, requireOverlayStackMarkers });
          results.push({ end, width, height, state: 'G1:' + width + 'x' + height, rows: [], g1: surface });
        }
      } finally { await context.close(); }
    }
    for (const sample of locale.filterCases ?? []) {
      const [width,height] = matrix[sample.end][0];
      const context = await browser.newContext({ viewport:{ width,height }, reducedMotion:'reduce', serviceWorkers:'block' });
      try {
        const endpoint = origin + '/__onepage_e_sample__';
        await context.addInitScript((address) => {
          Object.defineProperty(window,'OnePageConfig',{ configurable:true, set(value) {
            value.dataUrl = address;
            Object.defineProperty(window,'OnePageConfig',{ value, configurable:true });
          } });
        }, endpoint);
        await context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) return route.abort();
          if (url.pathname === '/__onepage_e_sample__') return route.fulfill({ json:sample.data });
          return route.continue();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(5000);
        await page.goto(origin + '/' + locale.lang + '.html');
        await page.waitForFunction(() => ['ready','unavailable','unpublished'].includes(document.documentElement.dataset.dataState));
        const fact = await page.evaluate(({ owner }) => {
          const list = document.getElementById(owner);
          const paging = Object.entries(window.OnePageConfig.bindings).find(([,binding]) => binding.pagination?.list === owner);
          const empty = [...document.querySelectorAll('[data-empty-for]')].filter((node) => [owner,paging?.[0]].includes(node.dataset.emptyFor));
          return { dataState:document.documentElement.dataset.dataState,
            items:list?.querySelectorAll(':scope > [data-carousel-item]').length,
            empty:empty.length > 0 && empty.every((node) => !node.hidden) };
        }, { owner:sample.owner });
        need(fact.dataState === 'ready' && fact.items === 0 && fact.empty, 'H31 语言过滤归零失败：' + sample.end + ' / '
          + sample.owner + ' / ' + sample.target + ' / ' + JSON.stringify(fact));
        results.push({ end:sample.end,width,height,state:'H31:' + sample.owner, rows:[], ...fact });
      } finally { await context.close(); }
    }
    if (locale.foreignNodeCatalog?.length) {
      const foreignChecked = await verifyLocaleForeignNodes(browser, root, locale);
      if (foreignChecked.length) {
        locale.lists = locale.lists ?? {};
        locale.lists.foreignBrowserChecks = foreignChecked;
        locale.foreignBrowserFacts = foreignChecked;
      }
    }
    need(!problems.length && !server.requestedPaths().some(({ status }) => status >= 400), '外语页有运行时错误或本地资源缺失：' + problems.join('；'));
    return results;
  } finally { await server.close(); }
}
