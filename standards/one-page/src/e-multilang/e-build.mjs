import { cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadEnv } from '../../../figma-naming/tool/src/figma.mjs';
import { launchChromium } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { exportSelectedAssets } from '../c-assets.mjs';
import { ASSET_MANIFEST } from '../assets-manifest.mjs';
import { readRegular } from '../c-check/evidence.mjs';
import { sha256Hex } from '../canonical.mjs';
import { scopeNodes } from '../inventory-walk.mjs';
import { byteDigest, endFile, PACK_FILES } from '../handoff-check.mjs';
import { revisionTargets } from '../fonts-b2.mjs';
import { buildStageRecord } from '../stage-record.mjs';
import { assertOverlayProofCoverage, checkEEntry, checkInputs, E_BROWSER_RULE, E_KIND, E_MANIFEST, E_SCHEMA, E_STAGE, equal, fileHashes, languageFilterCases, measureCnSlots, measureFlexPin, measureLocale, need, obligationTargetLanguages } from './e-check.mjs';
import { measureOverlayProofs } from './overlay-proof.mjs';
import { previousLocaleLocks } from '../f-locale-locks.mjs';
import { fitGroup, fitGroups, localeSelector, FIT_POLICY } from './locale-css-fit.mjs';
import { masterPartOf, variantInstanceLayout, variantClusterLayout } from './locale-variant-fit.mjs';
import { isRotatedNode } from './locale-hug-fit.mjs';
import { localeConfig, localeHtml, localeRuntime, parseConfig, payloadJson, prepareLocale, regionalActions } from './locale-html.mjs';
import { attachLocaleVariantDom, planLocaleVariantDom, toAssetExportPlans } from './locale-variant-dom.mjs';
import { flexFrameRules } from './locale-flex-frames.mjs';
import { assertTranslationTableContract, checkedLocale } from './locale-copy-audit.mjs';
import { SLOT_KIND, auditGroupLockConsistency, buildSlotShortenReport, buildVerticalCenterRules, classifyTypographySlot, enrichLocaleRowsTypography, groupLockKey, readableFloorPxForEnd, semanticWrapCssForLang } from './locale-typography.mjs';
import { READABLE_FONT_FLOOR_PX, renderCopyShortenMarkdown } from '../b-copy-shorten.mjs';
import { extractDesignContracts } from '../b-design-contracts.mjs';
import { aspectDeviation, imageScaleMode, matchesBasePixels, pruneSupersededMasters, resampleLocaleImage } from './locale-image-resample.mjs';
import { attachForeignNodesToHtml, auditForeignObligations, foreignAssetPathMap, mergeForeignConfig, planForeignNodes, serializeConfig } from './locale-foreign-nodes.mjs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';
function write(root, path, bytes, flag = 'wx') {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive:true });
  writeFileSync(target, bytes, { flag });
}

function contains(parent, child) {
  const offset = relative(parent, child);
  return !isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep);
}

export function isolatedOutputRoot(output, inputs) {
  let ancestor = resolve(output);
  const missing = [];
  for (;;) {
    try { lstatSync(ancestor); break; }
    catch (error) {
      if (error.code !== 'ENOENT' || ancestor === dirname(ancestor)) throw error;
      missing.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
  const physical = realpathSync(ancestor);
  need(lstatSync(physical).isDirectory(), 'E 运行目录祖先必须是实际目录');
  const target = join(physical, ...missing);
  for (const input of inputs) {
    const source = realpathSync(input);
    need(!contains(source, target) && !contains(target, source), '成品和证据必须物理分离');
  }
  return target;
}

function hasConstrainedWidthRule(rules, selector) {
  const prefix = selector + '{';
  for (const rule of rules) {
    if (!rule.startsWith(prefix) || !rule.endsWith('}')) continue;
    const body = rule.slice(prefix.length, -1);
    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':');
      if (colon < 0) continue;
      const prop = decl.slice(0, colon).trim().toLowerCase();
      const val = decl.slice(colon + 1).replace(/!important\s*$/i, '').trim().toLowerCase();
      if (prop === 'max-width' && val && val !== 'none') return true;
      if (prop === 'width' && val && !['max-content', 'auto', 'initial', 'unset', 'inherit'].includes(val)) return true;
    }
  }
  return false;
}

// 外语排版适配链（2026-12-13 用户决定，FIT_POLICY 数值与理由见 locale-css-fit.mjs）：
// 每组按序推进 box-grow → semantic-wrap → letter-spacing → font-scale，
// 每一步只在上一步用尽后启用；步间不回头。四步耗尽仍溢出才停下来报人。
// semantic-wrap 排在撑大之后：撑大是设计稿明示的上限空间（设计师已预留），
// 换行改的是行数与视觉节奏，破坏性更强；排在字距/字号前是因为保住原字号原字距
// 的换行比缩字形更接近设计意图（行长上限本来就是排版规则，不是破坏）。
// E 发布前逐视口最终自检（对齐 f-proof.mjs 逐视口核验）：任一记录行未通过即禁止发布。
export function assertBrowserObservationsClean(observations, targets) {
  for (const lang of targets) {
    const records = observations?.[lang];
    need(Array.isArray(records), 'E 浏览器实测报告缺语言记录：' + lang);
    for (const record of records) {
      need(Array.isArray(record?.rows), 'E 浏览器实测报告缺视口行列表：' + lang);
      for (const row of record.rows) {
        need(row?.fontLoaded === true && row?.overflow === false && row?.occluded === false,
          'E 浏览器实测存在未通过行，禁止发布：' + lang + ' ' + (record.end ?? '?') + ' ' + (record.width ?? '?') + 'x' + (record.height ?? '?') + ' ' + (record.state ?? '?') + ' ' + (row?.id ?? 'unknown'));
        const lineBreaks = Array.isArray(row?.lineBreakViolations) ? row.lineBreakViolations : [];
        need(!lineBreaks.length,
          'E 浏览器实测多语断行门禁未通过，禁止发布：' + lang + ' ' + (row?.id ?? 'unknown') + ' '
          + lineBreaks.map((item) => item.type + ':' + item.message).join('；'));
      }
      const locked = record.rows.filter((row) => row && groupLockKey(row) != null);
      if (locked.length) {
        const audit = auditGroupLockConsistency(locked);
        need(audit.ok, 'E 浏览器实测同组同尺一致性未通过，禁止发布：' + lang + ' '
          + audit.violations.slice(0, 6).map((item) => item.key + '/' + item.field + ' ' + item.expected + '!=' + item.actual).join('；'));
      }
      const injectedBreaks = Array.isArray(record?.injectedLineBreakViolations) ? record.injectedLineBreakViolations : [];
      need(!injectedBreaks.length, 'E 浏览器实测注入文本断行门禁未通过，禁止发布：' + lang + ' '
        + injectedBreaks.map((item) => item.type + '@' + (item.selector ?? '?') + ':' + item.message).join('；'));
      const decoratedTitle = Array.isArray(record?.decoratedTitleViolations) ? record.decoratedTitleViolations : [];
      need(!decoratedTitle.length, 'E 浏览器实测装饰标题组垂直居中门禁未通过，禁止发布：' + lang + ' '
        + decoratedTitle.map((item) => (item.selector ?? '?') + ' Δ' + Number(item.maxDeltaPx).toFixed(2) + 'px').join('；'));
    }
    // 跨 tab / 隐藏 panel 聚合：同一语言同一视口维度下把不同 state 的 rows 合在一起再核一次，
    // 防止同 switchGroup 的标题在不同 tab 中以不同字号/行高/字距漏网。
    const viewportBuckets = new Map();
    for (const record of records) {
      const key = [record?.end ?? '', record?.width ?? '', record?.height ?? ''].join('|');
      const bucket = viewportBuckets.get(key) ?? [];
      bucket.push(...(record?.rows ?? []));
      viewportBuckets.set(key, bucket);
    }
    for (const [bucketKey, rows] of viewportBuckets) {
      const locked = rows.filter((row) => row && groupLockKey(row) != null);
      if (!locked.length) continue;
      const audit = auditGroupLockConsistency(locked);
      need(audit.ok, 'E 浏览器实测跨状态同组同尺一致性未通过，禁止发布：' + lang + ' '
        + bucketKey + ' '
        + audit.violations.slice(0, 6).map((item) => item.key + '/' + item.field + ' ' + item.expected + '!=' + item.actual).join('；'));
    }
  }
}

function buildHardSingleShortenReport(locale, rows) {
  const list = (rows ?? []).filter(Boolean);
  if (!list.length) return null;
  const fresh = buildSlotShortenReport({
    rows: list.map((row) => ({
      ...row,
      forceShortenFlag: true,
      baseFontSizePx: row.baseFontSizePx ?? row.fontSource ?? row.designFontPx ?? row.fontPx,
      targetText: row.targetText ?? row.text ?? row.translation ?? '',
      sourceText: row.sourceText ?? row.source ?? '',
      end: row.end ?? list[0].end,
      lang: row.lang ?? locale.lang,
      box: row.box,
      ceiling: row.ceiling,
    })),
    lang: locale.lang,
    end: list[0].end ?? 'desktop',
    floors: READABLE_FONT_FLOOR_PX,
  });
  locale.lists ??= {};
  const existing = locale.lists.copyShortenRecommendations ?? null;
  const itemsByKey = new Map();
  for (const item of [...(existing?.items ?? []), ...(fresh?.items ?? [])]) {
    if (!item) continue;
    const key = `${item.end ?? ''}|${item.nodeId ?? item.id ?? ''}|${item.targetLang ?? ''}`;
    itemsByKey.set(key, item);
  }
  const checkedKeys = locale.__copyShortenCheckedKeys ??= new Set();
  for (const item of [...(existing?.items ?? []), ...(fresh?.items ?? [])]) {
    if (!item) continue;
    checkedKeys.add(`${item.end ?? ''}|${item.nodeId ?? item.id ?? ''}|${item.targetLang ?? ''}`);
  }
  const items = [...itemsByKey.values()];
  const merged = {
    schema: fresh.schema,
    floors: fresh.floors,
    totalChecked: checkedKeys.size,
    flaggedCount: items.length,
    items,
  };
  merged.markdown = renderCopyShortenMarkdown(merged);
  locale.lists.copyShortenRecommendations = merged;
  return merged;
}

export function applyHardSingleNowrapRules(locale) {
  for (const row of locale?.rows ?? []) {
    if (!row || classifyTypographySlot(row) !== SLOT_KIND.HARD_SINGLE_LINE) continue;
    locale.rules.add(localeSelector(locale.tag, row.id) + '{white-space:nowrap}');
  }
}

export function applyUnboundedWrapBaselineRules(locale) {
  for (const row of locale?.rows ?? []) {
    if (!row || row.flexAuto || classifyTypographySlot(row) !== SLOT_KIND.UNBOUNDED_WRAP) continue;
    locale.rules.add(localeSelector(locale.tag, row.id) + '{' + semanticWrapCssForLang(locale.tag) + ';height:auto}');
  }
}

export function planAdjustments(locale, observations, round) {
  const byId = new Map();
  for (const row of observations.flatMap((state) => state.rows)) {
    need(row.fontLoaded === true, 'Chromium 未加载目标语字体：' + row.id);
    // 遮挡不再是链前置硬闸（2026-12-16 实证决策）：遮挡常常是溢出驱动的——文案行数超出
    // cn 行数下压到下方按钮（modal 日历说明 en 5 行 vs cn 3 行压到下载按钮），缩字号/换行
    // 收敛后遮挡自愈。硬闸在链运行前 throw，链从未获得修复机会。改为：遮挡计入 broken
    // 参与链输入；链收敛后仍遮挡（溢出已消除、纯 z 序/美术压字）才在出口拦下报人。
    const old = byId.get(row.id);
    const rowOutside = row.occludedOutsideRects ?? 0;
    const rowZOrderOccluded = Boolean(row.occluded) && !(rowOutside > 0) && !row.overflow;
    byId.set(row.id, { ...row, overflow:Boolean(row.overflow) || !!old?.overflow,
      // byId 是单轮内跨视口/跨状态合并（非跨轮记忆）：任一视口的遮挡不得被后续正常视口覆盖，
      // 故 occluded / occludedOutsideRects / zOrderOccluded 均为粘滞聚合，与 f-proof.mjs 逐视口核验对齐。
      // 跨轮自愈靠每轮重新测量的 observations 传入，不依赖此处记忆。
      occluded:Boolean(row.occluded) || !!old?.occluded,
      occludedRects:Math.max(row.occludedRects ?? 0, old?.occludedRects ?? 0),
      occludedOutsideRects:Math.max(rowOutside, old?.occludedOutsideRects ?? 0),
      zOrderOccluded:rowZOrderOccluded || !!old?.zOrderOccluded,
      currentOverflowW:row.overflowW ?? row.overflow, currentOverflowH:row.overflowH ?? row.overflow,
      overflowW:(row.overflowW ?? row.overflow) || !!old?.overflowW, overflowH:(row.overflowH ?? false) || !!old?.overflowH,
      fontPx:Math.min(row.fontPx, old?.fontPx ?? Infinity), designFontPx:Math.min(row.designFontPx ?? Infinity, old?.designFontPx ?? Infinity), unit:Math.max(row.unit ?? 0, old?.unit ?? 0) || undefined });
  }
  const broken = [...byId.values()].filter((row) => row.overflow || row.occluded);
  if (!broken.length) return [];
  // 遮挡但无溢出：排版链修不了（z 序/美术压字/定位错）——按原硬闸语义拦下。
  // 有溢出的遮挡放行给链：缩字号/换行收敛溢出后重测，遮挡随溢出自愈则通过，
  // 收敛后仍遮挡会在下一轮以「遮挡但无溢出」形态在此拦下，语义不丢。
  // 遮挡分型闸（2026-12-16 三轮实证定稿）：
  // - 溢出驱动遮挡（墨迹溢出自身盒外被邻居遮，occludedOutsideRects>0）是排版病灶——
  //   ceiling 放宽让它不标 overflow（modal 日历说明 ceiling w3840/h168 形同虚设，
  //   5 行墨迹溢盒压按钮，唯一信号就是遮挡），必须进链修复（box-grow/缩字号收敛后自愈，
  //   v7 实证 E 通过）。
  // - 盒内遮挡（z 序/美术压字/定位错）排版修不了，维持原硬闸立即拦下。
  {
    const zOrderOccluded = broken.filter((row) => row.zOrderOccluded);
    need(!zOrderOccluded.length, '外语文案被遮挡：' + zOrderOccluded.map((row) => row.id).join(', '));
  }
  if (round >= 4) {
    const error = new Error('排版适配链四步用尽仍溢出（轮次耗尽）：' + broken.map((row) => row.id).join(', '));
    const hardBroken = broken.filter((row) => (row?.slotKind && Object.values(SLOT_KIND).includes(row.slotKind) ? row.slotKind : classifyTypographySlot(row)) === SLOT_KIND.HARD_SINGLE_LINE);
    if (hardBroken.length) error.copyShortenList = buildHardSingleShortenReport(locale, hardBroken);
    throw error;
  }
  locale.fitStep ??= new Map();
  const slotOf = (row) => {
    if (row?.slotKind != null && Object.values(SLOT_KIND).includes(row.slotKind)) return row.slotKind;
    // 兼容 issue #357 旧版纯 rotated 夹具（无 slotKind / 无显式 hardSingleLine）；
    // 经 enrichLocaleRowsTypography 或显式标为旋转角标硬单行时严格走 HARD_SINGLE_LINE。
    if (row?.rotated === true && row?.hardSingleLine !== true && row?.insideBtn !== true) return SLOT_KIND.STANDARD;
    return classifyTypographySlot(row);
  };
  // 链输入含溢出行与同组遮挡行（2026-12-16 两轮实证定稿）：遮挡行的排版病灶经常真实存在
  // 但 measure 的 ceiling 放行使它不标 overflow（modal 日历说明：纵向 ceiling 按「下方无物」
  // 放宽，5 行墨迹实际压到上方按钮——静态导出没有 reflow，行数增长无处安放，唯一出路是
  // box-grow 变宽减行数或缩字号）。v7 实证：遮挡行进链后 box-grow 收敛、遮挡自愈、E 通过；
  // 纯溢出过滤的 v8 反致同一行永卡硬闸。纯遮挡组（组内无任何溢出行）仍由上方硬闸拦下。
  const activeHardRows = (group) => {
    const hard = group.filter((row) => slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE);
    const active = hard.filter((row) => row.overflow || row.occluded);
    return active.length ? active : hard;
  };
  const canGrowBox = (row) => Boolean(row.ceiling && !row.flexAuto && !row.flexPushRow && !row.rotated
    && slotOf(row) !== SLOT_KIND.UNBOUNDED_WRAP
    && ((row.ceiling.w != null && row.box?.w && row.ceiling.w > row.box.w)
      || (row.ceiling.h != null && row.box?.h && row.ceiling.h > row.box.h)));
  let deferredFloorError = null;
  for (const group of fitGroups([...byId.values()]).filter((rows) => rows.some((row) => row.overflow || row.occluded)).map((rows) => rows.filter((row) => !row.flexAuto || slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE))) {
    if (!group.length) continue;
    need(!group.some((row) => row.locked), '排版组包含手调锁定对象：' + group.map((row) => row.id).join(', '));
    // 旋转节点保持既有 issue #357 适配链（semantic-wrap → letter-spacing → font-scale）；
    // 其余行按 Wave 2-C 槽位分流。
    const slotKinds = group.map(slotOf);
    const allUnbounded = slotKinds.every((kind) => kind === SLOT_KIND.UNBOUNDED_WRAP);
    const allHardSingle = slotKinds.every((kind) => kind === SLOT_KIND.HARD_SINGLE_LINE);
    for (const row of group) {
      if (slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE) {
        locale.rules.add(localeSelector(locale.tag, row.id) + '{white-space:nowrap}');
      }
    }
    // 组内同步推进：取组里最慢的步号（已推进过的行不重复应用）。
    const steps = group.map((row) => locale.fitStep.get(row.id) ?? -1);
    let step = Math.max(...steps) + 1;
    const applicable = (which) => {
      if (which === 0) return group.some(canGrowBox);
      // semantic-wrap 适用性（2026-12-16 Lead 复查发现的 starvation bug）：组内行全是
      // 纯高度溢出（宽度装得下）时换行步无可应用对象——行跳过但步号被标记已消耗，
      // 字距/字号永远走不到，链条死循环耗尽（移动端弹窗外语长句实证）。此时整步不适用，
      // 与「无 ceiling 跳过 box-grow」同型推进到下一步。
      // Wave 2-C 槽位分流：无限高说明槽位必须允许换行；硬单行槽位禁止折行。
      if (which === 1) {
        if (allUnbounded) return true;
        if (allHardSingle) return false;
        return group.some((row) => slotOf(row) === SLOT_KIND.UNBOUNDED_WRAP || !(row.overflowH && !row.currentOverflowW));
      }
      if (which === 2) return group.some((row) => (!row.flexAuto || slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE)
        && slotOf(row) !== SLOT_KIND.UNBOUNDED_WRAP);
      if (which === 3) return group.some((row) => (!row.flexAuto || slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE)
        && slotOf(row) !== SLOT_KIND.UNBOUNDED_WRAP);
      return true;
    };
    while (step <= 3 && !applicable(step)) step++;
    if (step > 3) {
      const error = new Error('排版适配链四步用尽仍溢出：' + group.map((row) => row.id).join(', '));
      const hardRows = activeHardRows(group);
      if (hardRows.length) {
        buildHardSingleShortenReport(locale, hardRows);
        deferredFloorError ??= error;
        continue;
      }
      throw error;
    }
    for (const row of group) locale.fitStep.set(row.id, step);
    if (step === 0) {
      for (const row of group) {
        if (!canGrowBox(row)) continue;
        const parts = [];
        const growW = row.ceiling.w != null && row.box?.w && row.ceiling.w > row.box.w;
        const growH = row.ceiling.h != null && row.box?.h && row.ceiling.h > row.box.h;
        if (growW) parts.push('width:calc(var(--width) * ' + Math.min(row.ceiling.w / row.box.w, 4).toFixed(4) + ')');
        if (growH) parts.push('height:calc(var(--height) * ' + Math.min(row.ceiling.h / row.box.h, 4).toFixed(4) + ')');
        if (!parts.length) continue;
        // 居中/左锚增长（2026-12-15 Lead 裁定 A）：width 是右向增量，margin-left 必须
        // 左移补偿才符合稿上对齐语义——both 各长一半（视觉居中保持），left 全量左移
        //（右缘不动向左长）。盒内 max-width:100% 对 copy 是 max-content/min-width 模型，
        // margin 左移只改定位不裁切，无文字剪辑风险。right 锚定照旧不写。
        const direction = row.hug?.direction;
        if ((direction === 'both' || direction === 'left') && growW) {
          const ratio = Math.min(row.ceiling.w / row.box.w, 4);
          if (ratio > 1) {
            const factor = direction === 'both' ? 0.5 : 1;
            parts.push('margin-left:calc(var(--margin-left, 0px) - (var(--width) * ' + ((ratio - 1) * factor).toFixed(4) + '))');
            parts.push(direction === 'both' ? 'text-align:center' : 'text-align:right');
          }
        }
        locale.rules.add(localeSelector(locale.tag, row.id) + '{' + parts.join(';') + '}');
        for (const original of locale.rows.filter((item) => item.id === row.id)) original.grown = true;
        locale.lists.adjustments.push({ id:row.id, kind:'box-grow', ceiling:row.ceiling });
      }
    } else if (step === 1) for (const row of group) {
      // semantic-wrap 只对「宽度装不下」的行启用（2026-12-14 修复）：单行盒宽已够
      //（box-grow 后变体框容得下墨迹）时强转 pre-wrap 会把单行折成两行，高度撑爆
      // 单行盒上限——真数据「Official Website」en：宽 335 够、高 60 单行盒，换行后
      // 两行 80px 溢出。纯高度溢出的行不归换行管，交给字距/字号。
      // flexAuto 行（弹窗 flex frame 内）按 Lead (c) 裁定整链豁免。
      if (row.flexAuto) continue;
      const slotKind = slotOf(row);
      if (slotKind === SLOT_KIND.HARD_SINGLE_LINE) continue; // 硬单行禁用折行
      const unbounded = slotKind === SLOT_KIND.UNBOUNDED_WRAP;
      if (!unbounded && row.overflowH && !row.currentOverflowW) continue; // 宽溢出行照写 pre-wrap（下行不变）
      const selector = localeSelector(locale.tag, row.id);
      // 旋转节点维持既有不写 width/height/margin-left 的约束（issue #357）；
      // 其余行仅在尚无有效宽度约束时覆盖 C2 遗留的 width:max-content。
      const widthDecl = row.rotated || hasConstrainedWidthRule(locale.rules, selector) ? '' : ';width:var(--width)';
      const heightDecl = unbounded ? ';height:auto' : '';
      locale.rules.add(selector + '{' + semanticWrapCssForLang(locale.tag) + heightDecl + widthDecl + '}');
      locale.lists.adjustments.push({ id:row.id, kind:'semantic-wrap', ...(unbounded ? { slotKind } : {}) });
    } else if (step === 2) for (const row of group) {
      if (row.flexAuto && slotOf(row) !== SLOT_KIND.HARD_SINGLE_LINE) continue;
      if (slotOf(row) === SLOT_KIND.UNBOUNDED_WRAP) continue;
      // 字距按字号相对值收紧（-0.02em），不猜测成品原有 letter-spacing 变量名；
      // 视觉上是 absolute 增量收紧，设计稿字距大于 0 时净效果仍为收紧 0.02em。
      locale.rules.add(localeSelector(locale.tag, row.id) + '{letter-spacing:calc(var(--font-size) * -' + FIT_POLICY.letterSpacingStepEm + ')}');
      locale.lists.adjustments.push({ id:row.id, kind:'letter-spacing', stepEm:FIT_POLICY.letterSpacingStepEm });
    } else {
      // 底线在设计 px 上判（2026-12-13 用户决定）：字号随 vw 缩放，渲染 px 随视口变小，
      // 用渲染 px 判绝对底线会随窄视口整段锁死适配。designFontPx 是 CSS --font-size 换算的
      // 设计坐标字号——它已经内嵌设计稿自身的容器缩放（uniformScaleFactor，如弹窗按钮缩放
      // 0.66× 的 caption）。因此绝对底线也要按同一 zoom 缩放才公平：ratio = fontSource/designFontPx
      // 给出容器缩放，zoom 后底线 = floor × ratio。比例底线 .75 不受影响（ratio 约去）。
      for (const row of group) {
        if (Number.isFinite(row.designFontPx)) {
          const zoomRatio = Number.isFinite(row.fontSource) && row.fontSource > 0 && row.designFontPx > 0
            ? Math.min(1, row.designFontPx / row.fontSource) : 1;
          row.fontPx = row.designFontPx;
          row.zoomRatio = zoomRatio;
        } else if (Number.isFinite(row.unit) && row.unit > 0) row.fontPx = row.fontPx / row.unit;
      }
        const scalable = group.filter((row) => (!row.flexAuto || slotOf(row) === SLOT_KIND.HARD_SINGLE_LINE)
          && slotOf(row) !== SLOT_KIND.UNBOUNDED_WRAP);
        let fontChanges;
        try {
          fontChanges = fitGroup(scalable);
        } catch (error) {
          if (/底线/.test(error?.message ?? '')) {
            const hardRows = activeHardRows(group);
            if (hardRows.length) {
              buildHardSingleShortenReport(locale, hardRows);
              deferredFloorError ??= error;
              continue;
            }
          }
          throw error;
        }
        const rowById = new Map(group.map((row) => [row.id, row]));
        let touchesFloor = false;
        for (const change of fontChanges) {
          const row = rowById.get(change.id);
          if (!row || slotOf(row) !== SLOT_KIND.HARD_SINGLE_LINE) continue;
          const floorPx = readableFloorPxForEnd(row.end ?? group[0].end) * (row.zoomRatio ?? 1);
          const scaledPx = change.scale * row.fontPx;
          if (scaledPx <= floorPx + 0.05) touchesFloor = true;
        }
        if (touchesFloor) {
          const hardRows = activeHardRows(group);
          if (hardRows.length) buildHardSingleShortenReport(locale, hardRows);
        }
        for (const change of fontChanges) {
        locale.rules.add(localeSelector(locale.tag, change.id) + '{font-size:calc(var(--font-size) * ' + change.scale + ')}');
        locale.lists.adjustments.push({ ...change, kind:'font-scale' });
      }
    }
  }
  if (deferredFloorError != null) {
    deferredFloorError.copyShortenList = locale.lists.copyShortenRecommendations ?? deferredFloorError.copyShortenList;
    throw deferredFloorError;
  }
  return broken;
}

export function verifyLocaleImage(base, next, id) {
  need([base?.width,base?.height,base?.box?.w,base?.box?.h].every((value) => Number.isFinite(value) && value > 0)
    && next && base.width === next.width && base.height === next.height && base.box.w === next.box?.w && base.box.h === next.box?.h,
    '外语图尺寸或比例与已批准布局不符：' + id);
  return next.path;
}

// gw #10 PR432 B1：编译后清单是扁平节点表（根节点没有 children），稿上 IMAGE/FIT/FILL
// 可能写在目标变体子层。按同端同 scope + parentId 关联目标子树（只收目标自己的后代，
// 不串兄弟或其他变体），排除 why=invisible 的隐藏节点和整个隐藏父组分支（含 node
// visible:false / fill.visible:true 的备用层），保留 skipped/slice-child 的正常可见层；
// 交给 imageScaleMode：根自身 fills 优先，其次目标子树；缺省/FILL 口径不变。
function localeImageScaleMode(byEnd, plan) {
  const nodes = byEnd?.[plan?.end];
  const node = nodes?.get(plan?.nodeId);
  if (!node) return imageScaleMode(node);
  const scope = node.scope;
  const byParent = new Map();
  for (const item of nodes.values()) {
    if (!item || item.scope !== scope || !item.parentId) continue;
    const list = byParent.get(item.parentId) ?? [];
    list.push(item);
    byParent.set(item.parentId, list);
  }
  const expand = (item, seen) => {
    if (!item || seen.has(item.id)) return item;
    const next = new Set(seen);
    next.add(item.id);
    const children = (byParent.get(item.id) ?? [])
      .filter((child) => child.parentId === item.id && child.scope === scope && child.why !== 'invisible'
        && (!Array.isArray(child.ancestorIds) || child.ancestorIds.includes(item.id)))
      .map((child) => expand(child, next));
    return { ...item, children };
  };
  return imageScaleMode(expand(node, new Set()));
}

/**
 * 载入并校验外语弹窗参考图（issue #251 后续批闭环）。references.json 必须与 meta 同语言、
 * 同范围、同 B3 版本绑定，index screens 中每个弹窗条目 sha 与文件一致；返回
 * { overlayId → { ...obligation, reference(bytes) } } 。有义务而未传参考即 throw，绝不静默跳过。
 */
export function loadOverlayReferences({ options, meta, obligations }) {
  // 无义务时整段跳过（向后兼容）：不强制 references 参数。
  if (!obligations.length) return new Map();
  need(options.references && isDigestLike(options.referencesSha256), '有外语弹窗核验义务，必须提供 --references/--references-sha256');
  const bytes = readFileSync(resolve(options.references));
  need(byteDigest(bytes) === options.referencesSha256, '参考索引 SHA-256 不符');
  const index = JSON.parse(bytes);
  need(index.schema === 'onepage-pixel-reference/v1' && index.baseLanguage === meta.baseLanguage
    && index.scopeVersion === meta.scopeVersion && index.b3Digest === meta.b3.digest
    && Array.isArray(index.screens), '参考索引与成品未绑定同一语言、范围或 B3 版本');
  const root = dirname(resolve(options.references));
  const entries = new Map();
  for (const row of obligations) {
    const items = index.screens.filter((item) => typeof item?.overlayId === 'string' && item.overlayId === row.overlayId);
    need(items.length === 1 && items[0].end === row.end && items[0].nodeId === row.nodeId
      && items[0].sha256 === row.figmaReferenceSha256 && typeof items[0].path === 'string'
      && items[0].viewport?.width === row.viewport.width && items[0].viewport?.height === row.viewport.height,
      '外语弹窗参考条目缺失或与 C3 义务不符：' + row.overlayId);
    const reference = readRegular(root, items[0].path);
    need(byteDigest(reference) === items[0].sha256, '外语弹窗参考图 SHA-256 不符：' + row.overlayId);
    entries.set(row.overlayId, { ...row, reference, referencePath: items[0].path });
  }
  return entries;
}

// 实例级变体簇布局应用器（2026-12-16 Lead 裁定：原则 A 整体应用，先行于适配链）：
// 带 lang 变体的实例在外语页整体按变体布局——所有子元素位置/尺寸跟随变体，
// 实例尺寸与锚点不变（导航整实例 CENTER 占满屏宽，簇在实例内相对移动天然满足
// 「靠右锚向左扩」）。碰撞（变体布局后与未随簇移动的可见兄弟重叠）拦下报人。
// 定位口径与成品 CSS 一致：绝对定位元素按最近被 trace 的设计祖先上下文写 left/top
// 增量；copy（flow/grid 布局）用直接设计父上下文的 margin 增量。尺寸差改写为
// 变体绝对宽高的 rem（/200 口径，与成品根字号一致）。
function applyVariantClusterLayouts(locale, b3, meta) {
  if (locale.__clusterApplied) return [];
  locale.__clusterApplied = true;
  const applied = [];
  const domIdOf = new Map();
  for (const trace of meta.nodes ?? []) {
    if (trace.nodeId && trace.domId) domIdOf.set(trace.end + ':' + trace.nodeId, trace.domId);
  }
  const instanceIds = new Set();
  for (const trace of meta.nodes ?? []) {
    const m = /^I?([^;]+);/.exec(trace.nodeId ?? '');
    if (m) instanceIds.add(trace.end + ':' + m[1]);
  }
  for (const key of instanceIds) {
    // end 前缀与实例 id 用第一个冒号切分——实例 id 本身含冒号（figma node id 1944:12241），
    // split(':') 解构会把 id 截成 '1944' 导致变体查找恒 null（实证簇布局 0 条应用）。
    const sep = key.indexOf(':');
    const end = key.slice(0, sep);
    const instanceId = key.slice(sep + 1);
    locale.__variantInventories ??= {};
    if (!(end in locale.__variantInventories)) locale.__variantInventories[end] = payloadJson(b3, endFile(end)).inventory;
    const inventory = locale.__variantInventories[end];
    const byId = locale.byEnd?.[end];
    if (!byId) continue;
    // 整组替换实例（社媒，2026-12-17 Lead 裁定）跳过簇布局：cn 子元素全部隐藏、
    // 外语内容全部注入——没有可配对的主体，结构键错位配对只会把隐藏元素挪来挪去，
    // 还可能触发误碰撞拦停。宿主自身位置不变（稿上实例框不动）。
    const pageNode = scopeNodes(inventory).find((n) => n.id === instanceId);
    const hostSet = (inventory.attachments?.componentSets ?? []).find((set) => (set.variants ?? []).some((v) => v.id === pageNode?.componentId));
    if (hostSet?.name === 'list/社媒按钮' || hostSet?.name === 'list/日历按钮') continue;
    const layout = variantClusterLayout({ instanceId, inventory, byId, lang: locale.lang, baseLanguage: meta.baseLanguage,
      isTraced: (compositeId) => domIdOf.has(end + ':' + compositeId) });
    if (!layout) continue;
    if (layout.collisions.length) {
      throw Object.assign(new Error('实例级变体布局与未随簇移动的可见兄弟碰撞，须人工裁定：' + instanceId + '（' + locale.lang + '）'
        + layout.collisions.map((c) => c.nodeId + ' 撞 ' + c.withNodeId + ' 重叠 ' + c.overlap.toFixed(1) + ' 设计px').join('；')),
        { code: 'VARIANT_LAYOUT_COLLISION' });
    }
    let count = 0;
    for (const rule of layout.rules) {
      const domId = domIdOf.get(end + ':' + rule.nodeId);
      if (!domId) continue; // 未被 trace 的中间设计节点：无 DOM 元素，后代规则仍按各自上下文生效
      if (isRotatedNode(byId.get(rule.nodeId), byId)) continue; // 旋转节点不得被轴对齐 left/top/width/height 覆盖
      const parts = [];
      const dx = rule.dxRem, dy = rule.dyRem;
      const deltaClause = (value) => (value < 0 ? ' - ' + Math.abs(value).toFixed(6) + 'rem' : ' + ' + value.toFixed(6) + 'rem');
      // 统一绝对定位（2026-12-16 三轮实证终版）：成品里 copy 的 margin 变量链携带
      // 「被摊平祖先坐标系」的巨大偏移，与簇内 absolute 落位坐标系不同构——margin 增量
      // 叠加后 copy 飞出视口（实证 ink x 3032 @1920 视口）。统一 position:absolute +
      // 变体相对「最近被 trace 祖先」上下文的 left/top，margin 清零，坐标口径唯一。
      // left/top 用 design 坐标×缩放/200 的 rem（fix-unit 在 cap 未触顶时恒等于 1rem，
      // 触顶时元素等比缩、相对位置关系不变——实证 nav/modal 均收敛）。
      // 一律钉住：规则存在即说明该节点属于被布局的簇（尺寸/字号/位置其一有差异），
      // 而簇内祖先移动会让「自身未动」的节点在被摊平 margin 坐标系里脱离父元素——
      // 统一 absolute 坐标自带完备性，钉死变体位置与自身增量无关。
      parts.push('position:absolute',
        'left:' + rule.leftRem.toFixed(6) + 'rem', 'margin-left:0',
        'top:' + rule.topRem.toFixed(6) + 'rem', 'margin-top:0');
      // 尺寸/字号：fix-unit 与 rem 在成品里恒等（--fix-unit:1rem；16:9+ 媒体改 nav-unit
      // = min(100vw/19.2, 1.08rem) 而 rootPx = 100vw/19.2 → 1rem 同值）——直接写 rem 字面即可。
      if (rule.widthRem != null) parts.push('width:' + rule.widthRem.toFixed(6) + 'rem');
      if (rule.heightRem != null) parts.push('height:' + rule.heightRem.toFixed(6) + 'rem');
      if (rule.fontSizeRem != null) parts.push('font-size:' + rule.fontSizeRem.toFixed(6) + 'rem');
      if (!parts.length) continue;
      locale.rules.add(localeSelector(locale.tag, domId) + '{' + parts.join(';') + '}');
      count++;
    }
    if (count) {
      // 簇已覆盖的 copy 不再走逐条 copy 变体布局（2026-12-16 实证冲突）：簇规则按
      // 「最近被 trace 祖先」上下文绝对定位；逐条规则按变体根写 margin-left——同一行
      // 双写会把 margin 叠加到 absolute left 上、墨迹被推出视口右缘（en Official Website
      // inkRight 2095 > 1920）。簇是更完整的真源，逐条只在簇不覆盖的实例上兜底。
      locale.__clusterCovered ??= new Set();
      for (const rule of layout.rules) locale.__clusterCovered.add(end + ':' + rule.nodeId);
      for (const row of locale.rows) {
        if (row.end === end && locale.__clusterCovered.has(end + ':' + row.nodeId)) row.variantPositioned = true;
      }
      applied.push({ id: instanceId, kind: 'variant-cluster-layout', lang: locale.lang, end,
        rules: count, scale: layout.scale,
        evidence: '变体簇布局：' + count + ' 条位置/尺寸规则按 ' + locale.lang + ' 变体 × 实例缩放 ' + layout.scale.toFixed(4) });
    }
  }
  return applied;
}

// 实例级变体布局应用器（step 2）：对当前测量仍 broken 的行逐条尝试。
// 返回已应用规则的行（含证据字段）；一条都不适用返回空数组。
function applyVariantInstanceLayouts(locale, measured, b3, meta, { eager = false } = {}) {
  const brokenIds = new Set();
  if (!eager) {
    for (const state of measured ?? []) for (const row of state.rows) {
      if (row.overflow || row.occluded) brokenIds.add(row.end + ':' + row.id);
    }
    if (!brokenIds.size) return [];
  }
  const applied = [];
  for (const row of locale.rows) {
    if (row.rotated) continue;
    if (eager && row.__variantLayoutApplied) continue;
    if (!eager && !brokenIds.has(row.end + ':' + row.id)) continue;
    if (locale.__clusterCovered?.has(row.end + ':' + row.nodeId)) continue;
    if (!row.nodeId || !row.nodeId.includes(';')) continue;
    const instanceId = /^I?([^;]+);/.exec(row.nodeId)?.[1];
    const masterId = masterPartOf(row.nodeId);
    if (!instanceId || !masterId) continue;
    locale.__variantInventories ??= {};
    if (!(row.end in locale.__variantInventories)) locale.__variantInventories[row.end] = payloadJson(b3, endFile(row.end)).inventory;
    const inventory = locale.__variantInventories[row.end];
    const byId = locale.byEnd?.[row.end];
    if (!byId) continue;
    const layout = variantInstanceLayout({ masterId, instanceId, inventory, byId, lang: locale.lang, translation: row.text, baseLanguage: meta.baseLanguage });
    if (!layout) continue;
    if (layout.resizeNeeded) {
      // 实例尺寸/画稿几何需要调整：按裁定拦下报人，不做自动改实例的范围扩张。
      throw Object.assign(new Error('实例级变体布局需要调整实例尺寸或画稿几何（与相邻元素可能冲突），须人工裁定：' + row.id + '（' + row.nodeId + '，' + locale.lang + '）'),
        { code: 'VARIANT_LAYOUT_RESIZE' });
    }
    const parts = [
      'margin-left:' + layout.marginLeftRem.toFixed(6) + 'rem',
      'margin-top:' + layout.marginTopRem.toFixed(6) + 'rem',
      'width:' + layout.widthRem.toFixed(6) + 'rem',
      'height:' + layout.heightRem.toFixed(6) + 'rem',
    ];
    if (layout.fontSizeRem != null) parts.push('font-size:' + layout.fontSizeRem.toFixed(6) + 'rem');
    locale.rules.add(localeSelector(locale.tag, row.id) + '{' + parts.join(';') + '}');
    row.__variantLayoutApplied = true;
    row.variantPositioned = true;
    applied.push({ id: row.id, kind: 'variant-instance-layout', lang: locale.lang,
      variantBox: layout.copy, scale: layout.scale, evidence: '变体布局：margin/宽高/字号按 ' + locale.lang + ' 变体 × 实例缩放 ' + layout.scale.toFixed(4) });
  }
  return applied;
}

const isDigestLike = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function resolveDesignContracts(options, b3) {
  const fromOption = options?.designContracts ?? null;
  if (fromOption && typeof fromOption === 'object') return fromOption;
  if (typeof fromOption === 'string' && fromOption) {
    try { return JSON.parse(readFileSync(fromOption, 'utf8')); } catch { /* 回退 B3 payload / 库存推导 */ }
  }
  for (const [key, bytes] of b3?.payloads ?? []) {
    if (!/design-contracts\.json$/.test(String(key))) continue;
    try {
      const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
      const parsed = JSON.parse(text);
      if (parsed && Array.isArray(parsed.verticalCenterRegions)) return parsed;
    } catch { /* 忽略非 JSON payload */ }
  }
  // 最终兜底：直接从 B3 包内的双端 inventories 重新抽取设计契约（无需 handoff-check 新字段）。
  const inventories = {};
  const ends = Array.isArray(b3?.ends) && b3.ends.length ? b3.ends : ['pc', 'mobile'];
  for (const end of ends) {
    const bytes = b3?.payloads?.get?.(endFile(end));
    if (!bytes) continue;
    try {
      const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
      const parsed = JSON.parse(text);
      if (parsed?.inventory) inventories[end] = parsed.inventory;
    } catch { /* 跳过不可解析库存 */ }
  }
  if (Object.keys(inventories).length) {
    try { return extractDesignContracts({ inventories }); } catch { /* 兜底失败则不注入 */ }
  }
  return null;
}

// E 入口外语闸（纯函数，可单测）：B 阶段移交的外语问题不为空即硬拦。
// 字体映射修订豁免（2026-12-15 Lead 裁定，按 #263/4567f7d 已有语义）：
// revisionTargets 登记过的 family/weight|lang → resourceId，FONT_IDENTITY/FONT_FILE
// 类条目在「当前映射仍指向登记资源」时豁免——这正是修订的目的（区域变体身份本就
// 与稿面 family 不同）。豁免只覆盖用户批准过的登记条目，不做区域后缀通用放宽；
// 映射漂移（不再等于登记 ref）的条目不豁免。字形/字重/文件可用性在 B 阶段已按
// 目标字体核验过（revision gate 语义），E 消费端不重复验。
export function filterLocaleGateByRevisions(items, revisedTargets, currentFaces) {
  if (!Array.isArray(items) || !items.length || !revisedTargets?.size) return items ?? [];
  return items.filter((item) => {
    if (item?.kind !== 'font' || !['FONT_IDENTITY', 'FONT_FILE'].includes(item.code)) return true;
    const key = item.object + '|' + item.lang;
    const registered = revisedTargets.get(key);
    if (!registered) return true;
    // 当前映射必须与登记的 after 完全一致才豁免（漂移不豁免——#263 同一口径）
    const current = currentFaces?.[item.object]?.[item.lang];
    return current !== registered;
  });
}

export function assertLocaleGate(items) {
  if (!Array.isArray(items) || !items.length) return;
  const lines = items.slice(0, 6).map((item) => `  - [${item.code}] ${item.object}${item.lang ? ' (' + item.lang + ')' : ''}：${item.missing}`).join('\n');
  throw Object.assign(
    new Error(`E 入口外语闸未过：B 阶段移交了 ${items.length} 项外语问题，须先回 B 阶段解决（修字体映射/补语言变体）并重新出 B3 包。\n${lines}`),
    { code: 'LOCALE_GATE', items },
  );
}

export function modalSubscriptionActionForEnd({ inv, meta, end }) {
  const allNodes = scopeNodes(inv);
  const invNodes = new Map(allNodes.map((n) => [n.id, n]));
  for (const set of inv?.attachments?.componentSets ?? []) {
    if (set.name !== 'list/日历按钮') continue;
    const host = allNodes.find((n) => n.type === 'INSTANCE' && (set.variants ?? []).some((v) => v.id === n.componentId));
    if (!host) continue;
    let cur = invNodes.get(host.id);
    while (cur) {
      if (cur.role === 'modal') {
        const trace = (meta.nodes ?? []).find((t) => t.end === end && t.nodeId === cur.id);
        if (trace?.domId) return { type: 'open-modal', targets: [trace.domId] };
        break;
      }
      cur = invNodes.get(cur.parentId);
    }
  }
  return null;
}

export async function runEBuild(options = {}) {
  let scratch;
  let lock;
  const guide = {};
  try {
    const { meta, targets, b3, inputs, overlayObligations = [] } = checkInputs(options);
    if (!targets.length) return { ok:true, result:'skipped', reason:'D 已确认的范围没有目标外语' };
    // 外语闸（2026-12-14 追加任务1）：B 阶段外语字形/变体问题不拦简中链，移交进 B3 包的
    // locale-gate 快照；E 是多语言阶段的入口，必须在这里硬拦——绝不能悄悄放过。
    const gateBytes = b3?.payloads?.get?.('production/locale-gate.json');
    let localeGateItems = [];
    if (gateBytes) {
      try { const parsed = JSON.parse(gateBytes.toString('utf8')); if (Array.isArray(parsed)) localeGateItems = parsed; } catch { /* 解析失败按无快照处理——checkHandoff 已验 SHA */ }
    }
    // 字体修订豁免（2026-12-15 Lead 裁定）：currentFaces 取 B3 包内 config（映射的
    // 生效快照，与移交项同源），fontMapRevisions 取当前 run 的项目配置（与 b-collect
    // liveMeta 同源——runs/<name>/b3.rN 上溯三级即仓库根，与 b-handoff 的 runRoot 推导同族）。
    let revisedTargets = new Map();
    let currentFaces = null;
    try {
      const packConfig = JSON.parse(b3?.payloads?.get?.('production/config.json')?.toString('utf8') ?? 'null');
      currentFaces = packConfig?.fonts?.faces ?? null;
      const repoRoot = dirname(dirname(dirname(resolve(options.handoffPack))));
      const projectDir = join(repoRoot, 'projects', String(b3.manifest.scope.fileKey).slice(0, 8) + '-' + String(b3.manifest.scope.nodeId).replace(/:/g, '-'));
      const liveConfig = JSON.parse(readFileSync(join(projectDir, 'config.json'), 'utf8'));
      revisedTargets = revisionTargets(liveConfig?.meta?.fontMapRevisions);
    } catch { /* 配置读取失败时按无修订处理——豁免是收窄不是放宽，失败侧从严 */ }
    assertLocaleGate(filterLocaleGateByRevisions(localeGateItems, revisedTargets, currentFaces));
    // 翻译表三态合同硬闸（issue #270 轨道 C）：临时表未确认译文必须带来源版本并在
    // 交接记录显式标出；空表/未确认无表严禁流入多语言制作，不得静默跳过文案门。
    // 正式包一定有 translations 载荷（checkHandoff 已验）；测试替身可能不含 payloads，
    // 缺载荷时跳过合同断言——收包检查已经拦住过缺失文件。
    const translationsBytes = b3?.payloads?.get?.(PACK_FILES.translations);
    if (translationsBytes) {
      const translationsPayload = JSON.parse(translationsBytes.toString('utf8'));
      assertTranslationTableContract(translationsPayload, { languages: targets });
    }
    // 外语弹窗核验义务（C3 deferred）：按语言分组并校验参考图——后续测量与闭环闸共用。
    const overlayRefs = loadOverlayReferences({ options, meta, obligations: overlayObligations });
    // 排期按 verifyOn 展开（与闭环闸 obligationTargetLanguages 同一口径）：路由义务在分流
    // 语言页验，direct-only 回落义务在 verifyOn 列出的目标语言页验；verifyOn 缺失/为空
    // 兜底全 targets，绝不允许义务无语言页可验后静默通过。
    const overlayJobs = new Map(targets.map((lang) => [lang, overlayObligations
      .filter((row) => obligationTargetLanguages(row, targets).includes(lang))
      .map((row) => overlayRefs.get(row.overlayId))]));
    // overlayJobs 的语言可见性过滤在 locales 归并后执行（见下），先占位声明。
    const locks = previousLocaleLocks(options, { meta, targets, inputs, b3 });
    need(typeof options.runDir === 'string' && options.runDir, '必须指定独立 E 运行目录');
    const root = isolatedOutputRoot(options.runDir,
      [options.pagePack, options.handoffPack, options.assetsPack, dirname(options.approval), dirname(options.check)]);
    if (options.previousE) {
      need(!contains(realpathSync(dirname(options.previousE)), root), 'E 运行目录不能等于或位于旧 E 包内');
    }
    mkdirSync(root, { recursive:true });
    need(lstatSync(root).isDirectory(), 'E 运行目录必须是实际目录');
    const nextLock = join(root, '.e-lock');
    mkdirSync(nextLock);
    lock = nextLock;
    const round = 1 + readdirSync(root).reduce((last, name) => Math.max(last, Number(/^e\.r([1-9][0-9]*)$/.exec(name)?.[1] ?? 0)), 0);
    need(Number.isSafeInteger(round), 'E 轮号非法');
    scratch = mkdtempSync(join(root, '.e-writing-'));
    for (const [path, hash] of Object.entries(meta.files)) {
      const bytes = readRegular(options.pagePack, path);
      need(equal(hash, { bytes:bytes.length, sha256:byteDigest(bytes) }), '批准成品在复制时漂移：' + path);
      write(scratch, path, bytes);
    }
    // 运行时代码重印（2026-12-17 Lead 裁定实证）：main.js 是 C2 构建时编译冻结的
    // c-page-runtime 快照——C 阶段源码修复（如 open-modal langTargets 五码归一）不会
    // 自动进外语构建。E 按当前源码重印运行时，与 C2 编译形态完全一致（同名 IIFE 包装）。
    {
      const currentRuntimeSource = readFileSync(new URL('../c-page-runtime.mjs', import.meta.url), 'utf8');
      const fnMatch = new RegExp('export function runtime\\(\\) \\{([\\s\\S]*)\\n\\}\\n?\\s*$').exec(currentRuntimeSource);
      need(fnMatch, 'c-page-runtime 源码形态不可识别');
      const restamped = '(function runtime() {' + fnMatch[1] + '\n})();\n';
      write(scratch, 'page/js/main.js', restamped, 'w');
    }
    const runtimeSource = readRegular(scratch, 'page/js/main.js').toString();
    const originalCss = locks(readRegular(scratch, 'page/css/locales.css').toString());
    const scopeLanguages = b3.manifest.scope.languages;
    const locales = targets.map((lang) => prepareLocale({ b3, meta: { ...meta, pageRoot: join(scratch, 'page') }, lang, runtimeSource, originalCss, scopeLanguages }));
    const designContracts = resolveDesignContracts(options, b3);
    for (const locale of locales) {
      // Wave 2-C 生产槽位/同组同尺派生，以及弯引号/原子词元预处理 + 字库覆盖同步。
      enrichLocaleRowsTypography(locale, { meta, designContracts, b3 });
      // 非旋转硬单行行写入基线 nowrap，防止高盒按钮按 .copy pre-wrap 折成多行。
      applyHardSingleNowrapRules(locale);
      applyUnboundedWrapBaselineRules(locale);
      // 韩语基线：整页 .copy 禁止词内折行（与语义换行规则双层保障）。
      if (/^(?:ko|kr)(?:-|$)/i.test(locale.tag || '')) {
        locale.rules.add('html:lang(' + locale.tag + ') .copy{word-break:keep-all;overflow-wrap:normal}');
      }
      // Wave 2-H @align=v-center 设计契约：为垂直居中区域注入 flex 居中规则。
      if (Array.isArray(designContracts?.verticalCenterRegions) && designContracts.verticalCenterRegions.length) {
        const domIdByNodeId = new Map();
        for (const trace of meta.nodes ?? []) {
          if (trace?.nodeId && trace?.domId) {
            domIdByNodeId.set(trace.end + ':' + trace.nodeId, trace.domId);
            if (!trace.end) domIdByNodeId.set(trace.nodeId, trace.domId);
            domIdByNodeId.set(trace.nodeId, trace.domId);
          }
        }
        for (const rule of buildVerticalCenterRules({
          tag: locale.tag,
          verticalCenterRegions: designContracts.verticalCenterRegions,
          domIdByNodeId,
          byEnd: locale.byEnd,
        })) locale.rules.add(rule);
      }
    }
    // 语言可见性（issue #385）：被 hiddenInLocales / 原生外语弹窗非目标语言隐藏的弹层，
    // 对对应语言显式写入 overlayExclusions（reason=locale-hidden），不再改写义务行或从
    // 原始义务清单上删除；闭环闸与下游验包按同一 hiddenDomIds 真相源交叉核验。
    const localeHiddenExclusions = [];
    const localeHiddenSeen = new Set();
    for (const row of overlayObligations) {
      for (const lang of obligationTargetLanguages(row, targets)) {
        const locale = locales.find((item) => item.lang === lang);
        if (!locale?.hiddenDomIds.includes(row.overlayId)) continue;
        const key = lang + '|' + row.overlayId;
        if (localeHiddenSeen.has(key)) continue;
        localeHiddenSeen.add(key);
        localeHiddenExclusions.push({
          lang,
          overlayId: row.overlayId,
          end: row.end,
          nodeId: row.nodeId,
          status: 'excluded',
          reason: 'locale-hidden',
          detail: {
            overlayId: row.overlayId,
            end: row.end,
            nodeId: row.nodeId,
            excluded: true,
            exclusionReason: 'locale-hidden',
            source: 'hiddenDomIds',
          },
        });
      }
    }
    const hiddenDomIdsByLang = Object.fromEntries(locales.map((locale) => [locale.lang, new Set(locale.hiddenDomIds)]));
    for (const [lang, jobs] of overlayJobs) {
      const locale = locales.find((item) => item.lang === lang);
      overlayJobs.set(lang, jobs.filter((ref) => !locale?.hiddenDomIds.includes(ref?.overlayId)));
    }
    for (const locale of locales) guide[locale.lang] = locale.lists;
    const baseAssets = JSON.parse(readRegular(scratch, 'page/' + ASSET_MANIFEST));
    // 变体 DOM 计划预计算（2026-12-17 集成）：计划只依赖 inventory 与语言，与 HTML 无关，
    // 必须先于素材导出算出——注入图片（社媒图标/日历按钮美术/语言菜单/折扣角标）要并入
    // exportSelectedAssets 落盘，注入节点的合成 id 注册进 byId 供几何/角色解析。
    // 订阅弹窗沿用（Lead 集成清单第 3 条）：Apple / Microsoft 365 行为按端给——
    // 弹窗 domId 从日历宿主实例的模态祖先动态推导（右阶段 id 不同，不写死）。
    const subscriptionActionOf = {};
    for (const end of meta.ends ?? []) {
      let inv = null;
      try { inv = payloadJson(b3, endFile(end))?.inventory ?? null; } catch { inv = null; }
      if (!inv) continue;
      const action = modalSubscriptionActionForEnd({ inv, meta, end });
      if (action) subscriptionActionOf[end] = action;
    }
    const calendarBehaviors = (end) => {
      const action = subscriptionActionOf[end];
      if (!action) return [];
      return [
        { text: 'Apple', action },
        { text: 'Microsoft 365', action },
      ];
    };
    const variantPlansByLocale = new Map();
    for (const locale of locales) {
      const plans = [];
      for (const end of meta.ends ?? []) {
        let inv = null;
        try { inv = payloadJson(b3, endFile(end))?.inventory ?? null; } catch { inv = null; }
        if (!inv || !locale.byEnd?.[end]) continue;
        const plan = planLocaleVariantDom({
          end, lang: locale.lang, baseLanguage: meta.baseLanguage ?? 'cn', inventory: inv,
          byId: locale.byEnd[end], linkConfig: options.variantLinks ?? null,
          behaviors: calendarBehaviors(end),
        });
        plans.push(plan);
        // 注册注入节点到 byId：exportSelectedAssets 按 nodeId 查角色/几何，
        // 注入节点在简中 inventory.nodes 里没有，不注册会 requireAssets 失败。
        for (const addition of plan.additions ?? []) {
          if (!locale.byEnd[end].has(addition.sourceId)) {
            locale.byEnd[end].set(addition.sourceId, {
              id: addition.sourceId, name: addition.name, type: 'INSTANCE', role: 'btn',
              scope: addition.sourceScope,
              box: addition.sourceBox ? { ...addition.sourceBox } : { x: 0, y: 0, w: 1, h: 1 },
            });
          }
        }
      }
      variantPlansByLocale.set(locale.lang, plans);
    }
    const variantExportPlans = [...new Map(
      [...variantPlansByLocale.values()].flatMap((plans) => plans.flatMap((plan) => toAssetExportPlans(plan, b3.manifest.scope?.fileKey)))
        .map((item) => [item.end + '|' + item.nodeId, item])).values()]
      // 注入节点与简中成品共用同一 master（mobile 折扣角标实证：nodeId 1944:13400 在
      // cn 变体隐藏但仍按母版切图、asset 已批准入包）时不得重复导出——内容寻址同路径
      // 覆盖会触发「批准成品被改动」。已批准的资产直接复用（同一 figma 节点同一像素）。
      .filter((item) => !baseAssets.assets.some((asset) => asset.end === item.end && asset.nodeId === item.nodeId));
    // 外语专属节点（@lang 非基础语言）素材计划：与变体注入同口径，按语言生成 DOM/CSS/动作；
    // 已由 C1 批准导出的同名同节点资产直接复用，不覆写不重复导出。
    const obligationsPayload = (() => { try { return payloadJson(b3, PACK_FILES.obligations); } catch { return null; } })();
    const translationsPayload = (() => { try { return payloadJson(b3, PACK_FILES.translations); } catch { return null; } })();
    const foreignPlansByLocale = new Map();
    for (const locale of locales) {
      const plans = [];
      const catalog = [];
      const fontFamily = locale.rules ? [...locale.rules].map((rule) => /font-family:([^,;}]+)/.exec(rule)?.[1]).find(Boolean) ?? null : null;
      for (const end of meta.ends ?? []) {
        let inv = null;
        try { inv = payloadJson(b3, endFile(end))?.inventory ?? null; } catch { inv = null; }
        if (!inv || !locale.byEnd?.[end]) continue;
        const plan = planForeignNodes({
          end, lang: locale.lang, baseLanguage: meta.baseLanguage ?? 'cn', languages: scopeLanguages,
          inventory: inv, meta, obligations: obligationsPayload, translations: translationsPayload,
          fileKey: b3.manifest.scope?.fileKey, fontFamily, tag: locale.tag,
        });
        plans.push(plan);
        catalog.push(...plan.catalog);
      }
      foreignPlansByLocale.set(locale.lang, plans);
      locale.foreignNodeCatalog = catalog;
    }
    const foreignExportPlans = [...new Map(
      [...foreignPlansByLocale.values()].flatMap((plans) => plans.flatMap((plan) => plan.exportPlans))
        .map((item) => [item.end + '|' + item.nodeId + '|' + (item.exportVariantKey ?? ''), item])).values()]
      .filter((item) => Boolean(item.exportVariantKey)
        || !baseAssets.assets.some((asset) => asset.end === item.end && asset.nodeId === item.nodeId));
    const selected = [...new Map(locales.flatMap(({ images }) => images).filter(({ plan }) => plan)
      .map(({ plan }) => [JSON.stringify([plan.end, plan.nodeId]), plan])).values()];
    const preliminaryAll = [...selected, ...variantExportPlans.filter((item) => !selected.some((base) => base.end === item.end && base.nodeId === item.nodeId))];
    const selectedAll = [...preliminaryAll, ...foreignExportPlans.filter((item) => Boolean(item.exportVariantKey)
      || !preliminaryAll.some((base) => base.end === item.end && base.nodeId === item.nodeId))];
    const allExportPlans = [...variantExportPlans, ...foreignExportPlans];
    // 注入按钮/节点美术是「文字独立成 DOM、画面只留图形」设计的固有形态（与 B3 既有
    // image-with-separate-text 同义），exportPolicy.excludeTextIds 来自变体真实文本节点，
    // 导出器仍以 collectNonTextSubtrees 非空硬校验——标志在此等价于设计事实的声明。
    const exportOptions = allExportPlans.some((item) => item.exportPolicy?.excludeTextIds?.length)
      ? { ...options, compositeTextExcluded: true } : options;
    const exports = selectedAll.length ? await exportSelectedAssets({ scope:b3.manifest.scope, plans:selectedAll,
      nodes:locales[0].byEnd, root:join(scratch, 'page'), options: exportOptions }) : [];
    // 外语变体图重采样（2026-12-14 Lead 裁定；gw #10 按 scaleMode 分口径）：母版与简中像素不同时，
    // 按语言变体切图 + 实例框（已批准简中像素宽高）与稿上 scaleMode 重采样：FILL cover 保持
    // ≤1% 纵横比硬闸，仅 FIT contain（零裁切）允许 >1% 适配；无母版原件或超阈值仍原样拦下。
    // 同一（end, nodeId）母版在 pc / mobile 可能服务不同批准尺寸，各自独立重采样、内容寻址去重。
    const resampleCache = new Map();
    for (const { images } of locales) for (const image of images.filter(({ plan }) => plan)) {
      const base = baseAssets.assets.find((asset) => asset.path === image.asset);
      const next = exports.find((asset) => asset.end === image.plan.end && asset.nodeId === image.plan.nodeId);
      if (next && !matchesBasePixels(base, next)) {
        const key = [next.end, next.nodeId, base?.width, base?.height].join('|');
        if (!resampleCache.has(key)) {
          const scaleMode = localeImageScaleMode(locales[0].byEnd, image.plan);
          resampleCache.set(key, resampleLocaleImage({ root: join(scratch, 'page'), base, next, scaleMode, options }));
        }
        const outcome = resampleCache.get(key);
        if (outcome.resampled) {
          next.resampled = next.resampled ?? outcome.resampled;
          if (next.resampled.path !== outcome.resampled.path) next.resampledAlternates = [...new Set([...(next.resampledAlternates ?? []), outcome.resampled.path])];
          need(outcome.resampled.width === base.width && outcome.resampled.height === base.height, '外语图重采样产物尺寸与已批准布局不符：' + image.id);
          need(Number.isFinite(base.box?.w) && Number.isFinite(base.box?.h) && base.box.w > 0 && base.box.h > 0, '外语图缺失已批准布局尺寸：' + image.id);
          image.replacement = outcome.resampled.path;
          continue;
        }
      }
      image.replacement = verifyLocaleImage(base, next, image.id);
    }
    pruneSupersededMasters({ root: join(scratch, 'page'), exports,
      protected: [...Object.keys(meta.files ?? {}), ...baseAssets.assets.flatMap((a) => [a.path, a.original?.path].filter(Boolean))] });
    const originalHtml = readRegular(scratch, 'page/' + meta.baseLanguage + '.html').toString();
    const originalConfig = readRegular(scratch, 'page/js/config.js').toString();
    const foreignAssetPaths = foreignAssetPathMap(exports, baseAssets);
    const { fields } = payloadJson(b3, PACK_FILES.dataContract);
    const { samples } = payloadJson(b3, PACK_FILES.samples);
    const config = parseConfig(originalConfig);
    for (const locale of locales) locale.filterCases = languageFilterCases({ fields,samples,config,meta,lang:locale.lang });
    const saveCss = () => write(scratch, 'page/css/locales.css', locales.flatMap((locale) => [...locale.rules]).join('\n') + '\n' + originalCss, 'w');
    const { browser } = await launchChromium(null, { headless:true });
    const observations = {};
    const screenshots = [];
    const overlayProofs = [];
    const overlayExclusions = [...localeHiddenExclusions];
    try {
      const context = await browser.newContext({ serviceWorkers:'block' });
      try {
        await context.route('**/*', (route) => route.abort());
        const page = await context.newPage();
        const written = new Map();
        for (const locale of locales) {
          // 语言可见性标注（issue #253）：hiddenInLocales 归并出的 domId（含连带隐藏弹层）
          // 与既有 social 地区按钮排除合并——两通道同一隐藏机制、同一「不该出现」核验。
          locale.excluded = [...new Set([...regionalActions(originalConfig, locale.tag), ...locale.hiddenDomIds])];
          const localizedRuntime = localeRuntime(runtimeSource, locale.filterCases);
          if (localizedRuntime) {
            write(scratch, 'page/js/main-' + locale.lang + '.js', localizedRuntime);
            locale.localizedRuntime = true;
          }
          // 外语变体 DOM 注入接入点。无新增元素时页面和配置保持原样。
          // 图片路径解析（2026-12-17 集成第 1 条）：imagePlan.path 是 .webp 占位，
          // 实物格式由 exportSelectedAssets 决定（矢量优先 svg）——按导出结果改写后再渲染 HTML。
          const localePlans = variantPlansByLocale.get(locale.lang) ?? [];
          for (const plan of localePlans) {
            for (const addition of plan.additions ?? []) {
              if (!addition.imagePlan) continue;
              const asset = exports.find((item) => item.end === addition.end && item.nodeId === addition.imagePlan.nodeId)
                ?? baseAssets.assets.find((item) => item.end === addition.end && item.nodeId === addition.imagePlan.nodeId);
              if (asset?.path) addition.imagePlan.path = asset.path;
            }
          }
          // 原则 A 整体替换的隐藏侧（2026-12-17 Lead 裁定）：社媒等整组替换列表的简中
          // 子元素在外语页隐藏。必须走与 hiddenInLocales 同一通道——localeHtml 写
          // hidden+inert 属性（核验语义「不该出现」验的是属性不是 CSS），所以在
          // localeHtml 调用之前把 absent domId 并入 locale.excluded。
          const domIdLookup = new Map();
          for (const trace of meta.nodes ?? []) {
            if (trace.nodeId && trace.domId) domIdLookup.set(trace.end + ':' + trace.nodeId, trace.domId);
          }
          for (const plan of localePlans) {
            for (const absent of plan.absent ?? []) {
              const compositeId = 'I' + absent.instanceId + ';' + absent.sourceId;
              const domId = domIdLookup.get((plan.end ?? absent.end ?? 'pc') + ':' + compositeId)
                ?? domIdLookup.get('pc:' + compositeId) ?? domIdLookup.get('mobile:' + compositeId);
              if (domId) locale.excluded.push(domId);
              else locale.lists.adjustments.push({ id: absent.sourceId, kind: 'variant-absent-unresolved',
                evidence: '整组替换隐藏目标无 DOM 痕迹：' + compositeId + '（可能简中页本就未编译）' });
            }
          }
          // 弹窗 auto-layout frame flex 化（2026-12-17 Lead (c) 裁定）：wrapper 与
          // children 中和规则先行写入 locales.css，DOM 包裹在 localeHtml evaluate 内完成。
          if (!locale.__flexRulesWritten && (locale.flexFrames ?? []).length) {
            locale.__flexRulesWritten = true;
            const hardSingleDomIds = new Set((locale.rows ?? [])
              .filter((row) => row?.slotKind === SLOT_KIND.HARD_SINGLE_LINE)
              .map((row) => row.id));
            for (const frame of locale.flexFrames) {
              for (const rule of flexFrameRules(locale.tag, frame, { hardSingleDomIds })) locale.rules.add(rule);
            }
          }
          const variantDom = attachLocaleVariantDom({
            html: await localeHtml(page, originalHtml, locale, checkedLocale(meta.baseLanguage)),
            configSource: originalConfig,
            locale, b3, meta,
            linkConfig: options.variantLinks ?? null,
            precomputedPlans: localePlans,
          });
          const foreignPlans = foreignPlansByLocale.get(locale.lang) ?? [];
          const foreignAttached = attachForeignNodesToHtml({ html: variantDom.html, plans: foreignPlans, assetPaths: foreignAssetPaths });
          let localeConfigSource = variantDom.configSource;
          if (foreignPlans.some((plan) => Object.keys(plan.actions ?? {}).length || Object.keys(plan.links ?? {}).length || Object.keys(plan.languageUrls ?? {}).length)) {
            localeConfigSource = serializeConfig(mergeForeignConfig(parseConfig(localeConfigSource), foreignPlans));
          }
          write(scratch, 'page/' + locale.lang + '.html', foreignAttached.html);
          write(scratch, 'page/js/config-' + locale.lang + '.js', localeConfigSource);
          for (const rule of variantDom.rules) locale.rules.add(rule);
          for (const plan of foreignPlans) for (const rule of plan.rules) locale.rules.add(rule);
          if (variantDom.records.length) locale.lists.variantDom = variantDom.records;
          if (variantDom.imagePlans.length) locale.lists.variantImagePlans = variantDom.imagePlans;
          if (foreignAttached.records.length) {
            locale.foreignNodeRecords = foreignAttached.records;
            locale.lists.foreignNodes = foreignAttached.records.map((record) => ({
              ...record,
              options: (record.options ?? []).map((item) => ({ domId: item.domId, nodeId: item.nodeId,
                actionType: item.actionType, expectedTarget: item.expectedTarget })),
            }));
          }
          for (const [path, data] of locale.files) {
            const digest = byteDigest(data);
            if (!written.has(path)) {
              if (!meta.files['page/' + path]) write(scratch, 'page/' + path, data);
              else need(meta.files['page/' + path].sha256 === digest, '外语字体与已批准资源名冲突');
              written.set(path, digest);
            } else need(written.get(path) === digest, '外语资源冲突：' + path);
          }
        }
      } finally { await context.close(); }
      saveCss();
      // 用户原则 A（2026-12-15 裁定；2026-12-16 Lead 扩展为整簇）：带 lang 变体的实例
      // 在外语页整体按变体布局——先行应用，不等四步链用尽。碰撞/结构对不上拦下报人。
      // 簇布局覆盖实例内所有子元素（含文本框），随后逐条 copy 的旧版变体布局对其跳过。
      for (const locale of locales) {
        const clusterApplied = applyVariantClusterLayouts(locale, b3, meta);
        if (clusterApplied.length) {
          locale.lists.adjustments.push(...clusterApplied);
          saveCss();
        }
        const eagerApplied = applyVariantInstanceLayouts(locale, null, b3, meta, { eager: true });
        if (eagerApplied.length) {
          locale.lists.adjustments.push(...eagerApplied);
          saveCss();
        }
      }
      // 全量诊断模式（2026-12-17 Lead 工作方式调整）：--diagnose 时不在第一个红停下——
      // 逐语言收集所有失败（溢出/遮挡/链穷尽/图片/字体），写 e-diagnostics.json 总表。
      // 只用于收集：产物不落正式包、build 最终以 stopped 收尾、诊断报告是唯一交付。
      const diagnostics = [];
      for (const locale of locales) {
        if (options.diagnose) locale.__diagnoseBroken = [];
        for (let attempt = 0; attempt <= 4; attempt++) {
          const pending = [];
          let measured;
          try {
            // gw #10 R1：构建预览仅对本语言 prepareLocale 已登记的缺图占位保留提示（结构化身份精确匹配），
            // 不能把整个 measureLocale 放宽：默认严格核验（缺图/未加载/零尺寸/未登记占位）在它内部照旧拦断。
            const previewMissingImages = (locale.lists?.missingImages ?? []).map((row) => ({
              end: row?.end, screen: row?.screen, nodeId: row?.nodeId, id: row?.id,
            }));
            measured = await measureLocale(browser, join(scratch, 'page'), locale, meta,
              (view, bytes) => { pending.push({ view, bytes }); }, { previewMissingImages });
          } catch (measureError) {
            if (!options.diagnose) throw measureError;
            diagnostics.push({ lang: locale.lang, phase: 'measure', message: String(measureError?.message ?? measureError).slice(0, 400) });
            break;
          }
          observations[locale.lang] = measured;
          // 对称分栏视觉居中（2026-12-17 Lead 时间组裁定第 2 条 + 2csspx 验收）：
          // 左右镜像卡绕分隔线严格对称——设计稿实证：cn 两标题盒心绕扫描分隔线
          // 精确等距（±235 设计 px），同事口径「视觉重心对齐分隔线」。因此每侧墨迹
          // 中心锚定到镜像槽位：divider ± |cn 槽心 - divider|（cn 槽位在 cn 页实测，
          // 含非线性布局推导，随视口线性缩放）。margin-left 总量记账重写不叠加。
          // 收敛后出口验收：两侧墨迹中心到分隔线的距离差 ≤2csspx，违则拦下报人。
          if ((locale.rows ?? []).some((row) => row.splitGroup)) {
            locale.__splitCenter ??= new Map();
            if (!locale.__cnSlots) {
              const ids = [...new Set((locale.rows ?? []).filter((row) => row.splitGroup).map((row) => row.id))];
              locale.__cnSlots = await measureCnSlots(browser, join(scratch, 'page'), ids, 1280);
            }
            const corrections = [];
            const drift = [];
            for (const state of measured) {
              const scale = state.width / 1280;
              const unit = state.width / 3840;
              // 配对组：按 pairId 找镜像对，divider 位置 = 配对 cn 槽位中点（严格
              // 定义：对称轴即配对槽位中点，摆脱扫描映射误差）。
              const splitRows = (state.rows ?? []).filter((row) => row.splitGroup && Number.isFinite(row.inkLeft));
              for (const row of splitRows) {
                if (corrections.some((c) => c.id === row.id)) continue;
                const slot = locale.__cnSlots?.[row.id];
                const pairSlot = locale.__cnSlots?.[row.splitGroup.pairId];
                if (!slot || !pairSlot) continue;
                const dividerCx = (slot.cx + pairSlot.cx) / 2 * scale;
                const dist = Math.abs(slot.cx - dividerCx / scale) * scale;
                const desiredCxCss = slot.cx * scale < dividerCx ? dividerCx - dist : dividerCx + dist;
                const inkCx = (row.inkLeft + row.inkRight) / 2;
                const deltaCss = desiredCxCss - inkCx;
                drift.push({ id: row.id, deltaCss });
                const prior = locale.__splitCenter.get(row.id) ?? 0;
                const deltaRem = (deltaCss / unit) / 200;
                const newTotal = prior + deltaRem;
                if (Math.abs(deltaCss) > 1.5) {
                  corrections.push({ id: row.id, deltaCss: +deltaCss.toFixed(1), totalRem: +newTotal.toFixed(4) });
                }
              }
            }
            if (corrections.length) {
              for (const c of corrections) {
                const sel = localeSelector(locale.tag, c.id);
                for (const rule of [...locale.rules]) {
                  if (rule.startsWith(sel + '{margin-left:calc(var(--margin-left) + ') || rule.startsWith(sel + '{margin-left:calc(var(--margin-left) - ')) {
                    locale.rules.delete(rule);
                  }
                }
                const sign = c.totalRem >= 0 ? '+' : '-';
                const abs = Math.abs(c.totalRem).toFixed(4);
                locale.rules.add(sel + '{margin-left:calc(var(--margin-left) ' + sign + ' ' + abs + 'rem)}');
                locale.__splitCenter.set(c.id, c.totalRem);
              }
              locale.lists.adjustments.push({ id: corrections.map((c) => c.id).join(','), kind: 'split-center',
                evidence: '对称分栏墨迹居中（镜像槽位锚定）：' + corrections.map((c) => c.id + ' ' + c.deltaCss + 'csspx').join(' / ') });
              saveCss();
              continue;
            }
            // 2csspx 验收（Lead 截图自审口径）：收敛后仍超差即拦下报人，不静默放行。
            // 阈值 1.5+ 余量：已修至 1.5 以内的行不再写规则，但仍可残留 1.5csspx 偏差；
            // 验收线 2csspx 与裁定一致。
            if (attempt >= 1) {
              const offenders = drift.filter((d) => Math.abs(d.deltaCss) > 2);
              if (offenders.length && !options.diagnose) {
                throw new Error('对称分栏墨迹居中验收失败（>2csspx）：' + offenders.map((d) => d.id + ' Δ' + d.deltaCss.toFixed(1)).join(', '));
              }
            }
          }
          // flex frame 钉位实测 pass（2026-12-17 Lead 裁定第 3 条两轮实证修正）：
          // 稿面钉的是 frame 顶缘（margin-top 照稿）——内容超高向下长、超出弹窗出纵向滚动，
          // 绝不能为对齐底缘向上顶（mobile 引言两行实证：钉底把 steps frame 顶进按钮网格 60csspx）。
          // 静态 margin-bottom 在 grid 零高轨道语义不成立；向上顶会侵入上方静态兄弟（按钮/标题）。
          // pass 只纠「wrapper 渲染顶缘偏离稿面顶缘」的偏差（应为 0——防御性收敛），不做内容对齐。
          if ((locale.flexFrames ?? []).length) {
            locale.__flexPinDone ??= false;
            if (!locale.__flexPinDone) {
              locale.__flexPinDone = true; // 顶缘照稿由 wrapper 静态 margin 保证，无需实测纠偏
            }
          }
          let broken;
          try {
            broken = planAdjustments(locale, measured, attempt);
            if (broken.length) process.stderr.write('[e] ' + locale.lang + ' attempt' + attempt + ' broken: ' + broken.map((r) => r.id + (r.overflowW ? 'W' : '') + (r.overflowH ? 'H' : '') + (r.occluded ? 'O' : '') + '@' + (locale.fitStep?.get(r.id) ?? '?')).join(',') + '\n');
          } catch (chainError) {
            // 实例级变体布局（step 2，2026-12-15 Lead 裁定两步授权之二）：
            // 链四步用尽仍溢出、或外语文案被遮挡的 copy，若母版属于带该语言变体的组件集，
            // 按变体布局重排（margin/宽高/字号按变体×实例缩放）。译文校验保险丝与
            // variantCopyCeiling 同型；实例需调整尺寸（resizeNeeded）或结构对不上时
            // 按原错误拦下报人，不静默扩大范围。只在链穷尽/遮挡这两类错误上触发——
            // 字体未加载、锁定行等其他错误必须原样暴露，不得被变体重排遮掩。
            const chainExhausted = /排版适配链四步用尽|外语文案被遮挡/.test(chainError?.message ?? '');
            if (chainExhausted) {
              const applied = applyVariantInstanceLayouts(locale, measured, b3, meta);
              if (applied.length) {
                locale.lists.adjustments.push(...applied);
                saveCss();
                continue;
              }
            }
            if (options.diagnose) {
              diagnostics.push({ lang: locale.lang, phase: 'adjust', attempt, message: String(chainError?.message ?? chainError).slice(0, 500),
                rows: (measured ?? []).flatMap((state) => (state.rows ?? [])
                  .filter((row) => row.overflow || row.occluded)
                  .map((row) => ({ id: row.id, end: state.end, overflowW: !!row.overflowW, overflowH: !!row.overflowH, occluded: !!row.occluded }))).slice(0, 40) });
              break;
            }
            throw chainError;
          }
          if (!broken.length) {
            for (const { view, bytes } of pending) {
              const path = 'browser-screenshots/' + locale.lang + '-' + view.end + '.png';
              write(scratch, path, bytes);
              screenshots.push({ lang:locale.lang, ...view, path, sha256:byteDigest(bytes) });
            }
            break;
          }
          saveCss();
          // 链未收敛不得静默 fall-through（2026-12-15 修复）：attempt 用尽仍 broken
          // 必须显式失败——否则截图证据缺失、F 入口再以「索引缺损」拦截，错误位置误导。
          if (attempt === 4) {
            const detail = broken.slice(0, 12).map((row) => row.id + (row.overflowW ? 'W' : '') + (row.overflowH ? 'H' : '') + (row.occluded ? '遮挡' : '')).join(', ');
            if (options.diagnose) {
              diagnostics.push({ lang: locale.lang, phase: 'chain-exhausted', message: '排版适配链五轮未收敛（' + broken.length + ' 行）：' + detail,
                rows: broken.slice(0, 40).map((row) => ({ id: row.id, overflowW: !!row.overflowW, overflowH: !!row.overflowH, occluded: !!row.occluded })) });
              break;
            }
            throw new Error('排版适配链五轮未收敛：' + locale.lang + ' 仍有 ' + broken.length + ' 行溢出/遮挡（' + detail + '）');
          }
        }
        // 外语弹窗像素核验（C3 deferred 义务消费）：必须在排版收敛（最终 CSS）后测量——
        // 排版调整会移动/缩放文字，拿旧排版截图当证据就是假绿。fail 即 build 失败，绝不含糊。
        const jobs = overlayJobs.get(locale.lang) ?? [];
        if (jobs.length) {
          const artifactFiles = new Map();
          const proofs = await measureOverlayProofs({ browser, pageRoot: join(scratch, 'page'), lang: locale.lang,
            deferredEntries: jobs, meta, locale,
            write: (entry, name, bytes) => {
              const path = 'browser-screenshots/overlay-' + locale.lang + '-' + entry.overlayId + '-' + name;
              artifactFiles.set(path, bytes);
              return path;
            } });
          for (const [path, bytes] of artifactFiles) write(scratch, path, bytes);
          for (const proof of proofs) {
            if (proof.status === 'excluded') {
              if (overlayExclusions.some((item) => item.lang === locale.lang && item.overlayId === proof.overlayId)) continue;
              overlayExclusions.push({ lang: locale.lang, overlayId: proof.overlayId, end: proof.detail.end, nodeId: proof.detail.nodeId,
                status: 'excluded', reason: proof.detail.exclusionReason, detail: proof.detail });
              continue;
            }
            overlayProofs.push({ lang: locale.lang, overlayId: proof.overlayId, end: proof.detail.end, nodeId: proof.detail.nodeId,
              status: proof.status, figmaReferenceSha256: proof.detail.figmaReferenceSha256,
              compositeSha256: proof.detail.compositeSha256 ?? null, fingerprint: proof.detail.fingerprint ?? null,
              artifacts: proof.artifacts ? Object.fromEntries(['reference', 'actual', 'diff']
                .map((role) => [role, 'browser-screenshots/overlay-' + locale.lang + '-' + proof.overlayId + '-' + role + '.png'])) : null,
              detail: proof.detail });
          }
        }
      }
      // 闭环闸：属于本批 targets 的每条义务必须已有 pass 结论或显式排除原因，缺一条即 build 失败。
      if (!options.diagnose) assertOverlayProofCoverage({ obligations: overlayObligations, targets, overlayProofs, overlayExclusions, hiddenDomIdsByLang });
      else {
        try { assertOverlayProofCoverage({ obligations: overlayObligations, targets, overlayProofs, overlayExclusions, hiddenDomIdsByLang }); }
        catch (coverageError) {
          diagnostics.push({ lang: null, phase: 'overlay-coverage', message: String(coverageError?.message ?? coverageError).slice(0, 500) });
        }
      }
    } finally { await browser.close(); }
    // 全量诊断收尾（2026-12-17 Lead）：收集模式不写正式产物——报告落 run 目录后即返。
    if (options.diagnose) {
      write(scratch, 'e-diagnostics.json', json({
        mode: 'diagnose', targets,
        failures: diagnostics,
        counts: { locales: targets.length, failures: diagnostics.length,
          byPhase: Object.fromEntries([...new Set(diagnostics.map((d) => d.phase))].map((p) => [p, diagnostics.filter((d) => d.phase === p).length])) },
      }));
      const reportDir = join(root, 'e-diagnostics-r' + round);
      renameSync(scratch, reportDir);
      scratch = undefined;
      return { ok: false, result: 'stopped', reason: '诊断模式完成：' + diagnostics.length + ' 项失败收入 ' + reportDir + '/e-diagnostics.json（不放行、不写正式产物）',
        diagnostics: reportDir, guide };
    }
    const foreignObligationResults = [];
    for (const locale of locales) {
      const records = locale.foreignNodeRecords ?? [];
      const localeConfig = parseConfig(readRegular(scratch, 'page/js/config-' + locale.lang + '.js').toString());
      const results = auditForeignObligations({
        b3, lang: locale.lang, foreignNodes: records, config: localeConfig, meta,
        browserFacts: locale.foreignBrowserFacts ?? [],
      });
      locale.foreignObligationResults = results;
      foreignObligationResults.push(...results.map((row) => ({ ...row, lang: locale.lang })));
    }
    const current = checkInputs(options);
    need(equal(current.inputs, inputs) && equal(current.meta.files, meta.files), '上游在制作中发生变化');
    assertBrowserObservationsClean(observations, targets);
    write(scratch, 'locale-guide.json', json(guide));
    write(scratch, 'locale-adjustments.json', json(Object.fromEntries(locales.map(({ lang, lists, locked }) => [lang, { locks:locked, adjustments:lists.adjustments }]))));
    write(scratch, 'browser-checks.json', json(observations));
    write(scratch, 'browser-screenshots.json', json({ rule:E_BROWSER_RULE, reportSha256:byteDigest(Buffer.from(json(observations))), screenshots,
      ...(overlayProofs.length ? { overlayProofs } : {}),
      ...(overlayExclusions.length ? { overlayExclusions } : {}) }));
    const files = fileHashes(scratch);
    for (const [path, hash] of Object.entries(meta.files)) if (path !== 'page/css/locales.css' && path !== 'page/js/main.js') need(equal(files[path], hash), '批准成品被改动：' + path);
    const foreignManifest = locales.flatMap((locale) => (locale.foreignNodeRecords ?? []).map((record) => ({
      lang: locale.lang, end: record.end, nodeId: record.nodeId, role: record.role, langs: record.langs,
      domId: record.domId, hostDomId: record.hostDomId, inserted: record.inserted,
      ...(record.options?.length ? { options: record.options.map((item) => ({ domId: item.domId, nodeId: item.nodeId, actionType: item.actionType, expectedTarget: item.expectedTarget })) } : {}),
    })));
    const body = { schema:E_SCHEMA, scopeVersion:options.scopeVersion, baseLanguage:meta.baseLanguage, targets, inputs, exports, files,
      ...(foreignManifest.length ? { foreignNodes: foreignManifest } : {}),
      ...(foreignObligationResults.length ? { foreignObligations: foreignObligationResults } : {}) };
    const version = sha256Hex(body);
    const manifest = json({ ...body, version });
    write(scratch, E_MANIFEST, manifest);
    write(scratch, E_STAGE, json(buildStageRecord({ stage:'E', round, inputs, result:'pass',
      output:{ kind:E_KIND, version, path:E_MANIFEST, digest:byteDigest(manifest) }, tools:[{ name:'e:build', version:E_SCHEMA, result:'pass' }] })));
    const verified = checkEEntry(join(scratch, E_STAGE), { expectedStage:'E', expectedOutputVersion:version, scopeVersion:options.scopeVersion, beforePublish:true,
      check: options.check, b3, meta, targets });
    need(verified.ok, verified.reason);
    const pack = join(root, 'e.r' + round);
    options.beforePublish?.(join(pack,E_STAGE),readRegular(scratch,E_STAGE));
    // Windows + OneDrive/杀毒索引对刚写完的目录句柄释放有延迟，rename 偶发 EPERM。
    // 窄门重试（仅 EPERM）；仍失败则 copy+remove 兜底——pack 字节级一致、stage-record
    // 已先行写死，搬运方式不影响证据链。与 P 阶段 DLL_INIT 重试同口径。
    {
      let lastError;
      for (let attempt = 0; attempt < 10; attempt++) {
        try { renameSync(scratch, pack); lastError = null; break; }
        catch (error) {
          if (error.code !== 'EPERM') throw error;
          lastError = error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300 * (attempt + 1));
        }
      }
      if (lastError) {
        cpSync(scratch, pack, { recursive:true });
        rmSync(scratch, { recursive:true, force:true });
      }
    }
    scratch = undefined;
    return { ok:true, result:'pass', pack, stagePath:join(pack, E_STAGE), version, targets };
  } catch (error) {
    return { ok:false, result:'stopped', reason:error.message, guide };
  } finally {
    // EBUILD_KEEP_SCRATCH=1 时保留 scratch 供事后查验生成的 locales.css/页面（排障用，不提交依赖）。
    if (scratch && !process.env.EBUILD_KEEP_SCRATCH) rmSync(scratch, { recursive:true, force:true });
    else if (scratch) console.error('[e-build] scratch kept at ' + scratch);
    if (lock) rmdirSync(lock);
  }
}

const flags = { approval:'approval', 'approval-version':'approvalVersion', 'page-pack':'pagePack', 'page-version':'pageVersion', check:'check',
  'check-version':'checkVersion', 'scope-version':'scopeVersion', 'handoff-pack':'handoffPack', 'handoff-version':'handoffVersion',
  'consumer-contract':'consumerContract', 'assets-pack':'assetsPack', 'assets-version':'assetsVersion', 'assets-sha256':'assetsSha256', 'run-dir':'runDir',
  'locale-locks':'localeLocks', 'locale-locks-sha256':'localeLocksSha256', 'previous-e':'previousE', 'previous-e-version':'previousEVersion',
  'references':'references', 'references-sha256':'referencesSha256', 'design-contracts':'designContracts' };

export async function main(argv) {
  try {
    const { values } = parseArgs({ args:argv, options:{ ...Object.fromEntries(Object.keys(flags).map((flag) => [flag, { type:'string' }])), diagnose:{ type:'boolean' } } });
    loadEnv(fileURLToPath(new URL('../../../figma-naming/tool/', import.meta.url)));
    const mapped = Object.fromEntries(Object.entries(values).filter(([flag]) => flags[flag]).map(([flag, value]) => [flags[flag], value]));
    if (values.diagnose) mapped.diagnose = true;
    const result = await runEBuild(mapped);
    console.log(json(result).trimEnd());
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
