import { indicatorPlans, replayIndicatorEvidence } from './indicator-reference.mjs';
import { assertNavigationRegions, navigationLayerPlans, replayNavigationProof } from './navigation-reference.mjs';
import { arrowLayerPlan, compositeRegion } from './reference-layers.mjs';
import { createRequire } from 'node:module';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { sha256Hex } from '../canonical.mjs';
import { dirname, basename, resolve } from 'node:path';
import { byteDigest } from '../handoff-check.mjs';
import { assertSeparated, readRegular } from './evidence.mjs';
import { caseTargetRegion, criticalModules, initialPaginationPages, overlayCases, overlayExceptions, overlayViewport, panelGeometry, pixelScope, REFERENCE_VIEWPORTS, targetRegion } from './pixel-scope.mjs';
import { canonicalJson } from '../canonical.mjs';
import { approvedDesignRegions } from '../c-patch-design.mjs';
import { finding } from './static-audit.mjs';

export const disabledArrowRule = Object.freeze({ version:'disabled-pagination/v2', authored:'same-version-layer', brightness:0.7, opacity:0.55, grayscale:[0.2126,0.7152,0.0722] });

export const layeredDisabledArrowRule = Object.freeze({...disabledArrowRule,version:'disabled-pagination/v3',
  premultipliedChannelError:2,geometry:'locked-layout-area-sampling'});

export function composeLayeredDisabledArrows(bytes, layers, readSource) {
  const pngPath = resolveModule('pngjs');
  const { PNG } = createRequire(pngPath)(pngPath);
  const source = PNG.sync.read(bytes);
  const seen = new Set();
  for (const { region, scale, stack } of layers) {
    const [x,y,w,h] = region;
    if (![x,y,w,h].every(Number.isSafeInteger) || x < 0 || y < 0 || w <= 0 || h <= 0
      || x+w > source.width || y+h > source.height) throw new Error('独立合成裁框越出原图');
    for (let j=y;j<y+h;j++) for (let i=x;i<x+w;i++) {
      const key=j*source.width+i;
      if (seen.has(key)) throw new Error('独立合成裁框重叠');
      seen.add(key);
    }
    compositeRegion({source,layers:stack.map(layer => ({...layer,image:PNG.sync.read(readSource(layer))})),
      scale,region,rule:layeredDisabledArrowRule});
  }
  return PNG.sync.write(source);
}

export function composeDisabledArrows(source, background, layers) {
  const pngPath = resolveModule('pngjs');
  const { PNG } = createRequire(pngPath)(pngPath);
  const bright = PNG.sync.read(source);
  const base = PNG.sync.read(background);
  if (base.width !== bright.width || base.height !== bright.height) throw new Error('禁用箭头缺同尺寸独立底图');
  const seen = new Set();
  for (const { region, arrow, authored } of layers) {
    const [x,y,w,h] = region;
    const ink = PNG.sync.read(arrow);
    const replacement = authored ? PNG.sync.read(authored) : null;
    if (![x,y,w,h].every(Number.isSafeInteger) || x < 0 || y < 0 || w !== ink.width || h !== ink.height
      || (replacement && (w !== replacement.width || h !== replacement.height)) || x+w > bright.width || y+h > bright.height) throw new Error('禁用箭头独立图层几何不符');
    let visible = false;
    for (let dy=0;dy<h;dy++) for (let dx=0;dx<w;dx++) {
      const index = (y+dy)*bright.width+x+dx;
      if (seen.has(index)) throw new Error('禁用箭头图层区域重叠');
      seen.add(index);
      const dst=index*4, src=(dy*w+dx)*4;
      if (base.data[dst+3] !== 255 || bright.data[dst+3] !== 255) throw new Error('禁用箭头底图须为不透明独立绘制');
      const alpha=ink.data[src+3]/255;
      visible ||= alpha > 0;
      const rgb=ink.data.subarray(src,src+3);
      const gray=disabledArrowRule.grayscale.reduce((sum, weight, channel)=>sum+weight*rgb[channel],0);
      const over=(value,channel)=>Math.round(value*alpha+base.data[dst+channel]*(1-alpha));
      for (let channel=0;channel<3;channel++) {
        const expected = over(rgb[channel],channel);
        if (bright.data[dst+channel] !== expected) throw new Error(
          '亮态独立图层无法复现同版原图：区域 [' + region + ']，像素 (' + (x+dx) + ',' + (y+dy)
          + ') 通道 ' + channel + '，同版原图 ' + bright.data[dst+channel] + '，独立合成 ' + expected);
        const weight = replacement ? replacement.data[src+3]/255 : alpha*disabledArrowRule.opacity;
        const value = replacement ? replacement.data[src+channel] : gray*disabledArrowRule.brightness;
        bright.data[dst+channel]=Math.round(value*weight+base.data[dst+channel]*(1-weight));
      }
    }
    if (!visible) throw new Error('缺可见亮态箭头图层');
  }
  return PNG.sync.write(bright);
}

export function checkedReferences(path, digest, meta, pack, findings, tweaks = [], fileVersion, config, inventories, obligations, translations = null) {
  if (!path) {
    for (const { screen, caseId } of pixelScope(meta)) findings.push(finding('D04', screen.domId + ':' + caseId, 'not_run', '缺同版必验视觉状态参考图；请先运行 npm run c:references 生成 references.json 并传入 --references/--references-sha256'));
    return [];
  }
  const directory = dirname(resolve(path));
  assertSeparated(directory, pack);
  const bytes = readRegular(directory, basename(path));
  if (byteDigest(bytes) !== digest) throw new Error('参考索引必须匹配外传 SHA-256');
  const index = JSON.parse(bytes);
  if (index.schema !== 'onepage-pixel-reference/v1' || index.baseLanguage !== meta.baseLanguage || index.scopeVersion !== meta.scopeVersion
    || index.b3Digest !== meta.b3.digest || (meta.c4?.deltaDigest && index.b4Digest !== meta.c4.deltaDigest)
    || (meta.c4?.designDigest && index.c4DesignDigest !== meta.c4.designDigest)
    || !Array.isArray(index.screens) || !index.screens.length) throw new Error('参考索引缺同语言、范围或来源版本绑定');
  const required = pixelScope(meta);
  const same = (a,b) => canonicalJson(a) === canonicalJson(b);
  if (required.some((row) => row.evidenceType) && (!fileVersion || index.fileVersion !== String(fileVersion))) {
    throw new Error('参考索引缺当前 Figma fileVersion');
  }
  const cases = [];
  // issue #251：弹窗参考条目独立校验。可打开弹窗清单由 C2 集中配置的 open-modal
  // 动作权威推导，references.json 必须为每一个弹窗出图——缺条目不是「没有弹窗」
  // 而是 not_run，绝不能静默当作通过。
  const expectedOverlays = overlayCases(meta, config ?? {});
  const overlayRefs = [];
  const overlayItems = index.screens.filter((item) => typeof item?.overlayId === 'string');
  const seenOverlays = new Set();
  for (const item of overlayItems) {
    const expected = expectedOverlays.find((row) => row.end === item.end && row.overlayId === item.overlayId);
    if (!expected || seenOverlays.has(item.overlayId) || item.nodeId !== expected.nodeId
      || !/^modal-/.test(item.overlayId) || item.caseId !== 'overlay') throw new Error('弹窗参考条目越出范围或重复');
    seenOverlays.add(item.overlayId);
    const viewport = overlayViewport(expected, REFERENCE_VIEWPORTS);
    if (!same(item.viewport, viewport) || item.viewport.width !== viewport.width) throw new Error('弹窗参考视口与设计缩放不符');
    if (!same(item.languages, expected.languages) || item.verifyIn !== expected.verifyIn
      || !same(item.designBox, expected.designBox)) throw new Error('弹窗参考缺同版语言分流绑定');
    const reference = readRegular(directory, item.path);
    if (byteDigest(reference) !== item.sha256) throw new Error('弹窗参考图 SHA-256 不符');
    if (reference.length < 33 || reference.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
      || reference.toString('ascii', 12, 16) !== 'IHDR'
      || reference.readUInt32BE(16) !== viewport.width || reference.readUInt32BE(20) !== viewport.height) {
      throw new Error('弹窗参考图 PNG 尺寸与视口不符');
    }
    overlayRefs.push({ ...item, reference, domId: item.overlayId, screenId: item.overlayId, caseId: 'overlay',
      viewport, frameWidth: viewport.width, frameHeight: viewport.height,
      scopeTargets: translations?.targetLanguages ?? [] });
  }
  for (const row of expectedOverlays) {
    if (!seenOverlays.has(row.overlayId)) {
      findings.push(finding('D04', row.overlayId + ':overlay', 'not_run',
        '缺同版弹窗参考图；请先运行 npm run c:references 生成 references.json 并传入 --references/--references-sha256'));
    }
  }
  for (const item of index.screens) {
    if (typeof item?.overlayId === 'string') continue;
    const state = item.state ?? null;
    const entry = required.find(({ screen, tab, caseId, evidenceType }) => screen.end === item.end && screen.nodeId === item.nodeId
      && (evidenceType ? caseId === item.caseId && evidenceType === item.evidenceType : state ? state.kind === 'tab' && tab?.nodeId === state.tabId : !tab));
    const { screen, tab: trigger, panel, caseId } = entry ?? {};
    if (!screen || cases.some((row) => row.domId === screen.domId && row.caseId === caseId) || !/^[\w-]+$/.test(screen.domId)
      || ![item.viewport?.width, item.viewport?.height].every((value) => Number.isSafeInteger(value) && value > 0)
      || (meta.ends.length === 2 && (item.viewport.width >= 1025) !== (item.end === 'pc'))) throw new Error('参考屏重复、越出范围或缺外传视口');
    const reference = readRegular(directory, item.path);
    if (byteDigest(reference) !== item.sha256) throw new Error('参考图 SHA-256 不符');
    if (meta.obligations && entry.evidenceType && config) {
      const disabled = criticalModules(meta,screen,entry).filter((node) => initialPaginationPages(node.domId,item.end,meta,config) === 1
        && caseTargetRegion(meta,entry,node,item.viewport) && !overlayExceptions(meta,entry).some((row) => row.control === node.domId));
      if (!same(disabled.map((node) => node.domId).sort(), (item.disabledArrows?.layers ?? []).map((row) => row.domId).sort())) {
        throw new Error('单页箭头缺同版独立派生证明：' + item.nodeId);
      }
    }
    let rebuilt;
    let placeArrows;
    if (item.disabledArrows) {
      const proof = item.disabledArrows;
      const verifySource = (row) => {
        const bytes = readRegular(directory,row.path);
        if (byteDigest(bytes) !== row.sha256) throw new Error('禁用箭头源图摘要不符');
        return bytes;
      };
      const layered = proof.ruleDigest === sha256Hex(layeredDisabledArrowRule);
      if (proof.fileVersion !== String(fileVersion) || !layered && proof.ruleDigest !== sha256Hex(disabledArrowRule)
        || proof.source.nodeId !== item.nodeId || !proof.layers.length || proof.layers.some((layer) =>
          !item.local?.some((target) => target.domId === layer.domId && same(target.region,layer.region))
          || !meta.nodes.some((node) => node.domId === layer.domId && node.nodeId === layer.nodeId
            && (node.disabledArrowNodeId ?? null) === (layer.authored?.nodeId ?? layer.stack?.find(row => row.stage === 'authored')?.nodeId ?? null)))
        || !layered && !meta.nodes.some((node) => node.end === item.end && node.module === item.nodeId && node.role === 'bg' && node.nodeId === proof.background?.nodeId)) {
        throw new Error('禁用箭头派生引用缺同版身份');
      }
      if (layered) {
        if (!inventories?.[item.end]) throw new Error('独立分层合成缺同版 B3 层级');
        for (const layer of proof.layers) {
          const plan = arrowLayerPlan(inventories[item.end],screen,layer.nodeId,layer.region,item.viewport,
            layer.stack?.find(row => row.stage === 'authored')?.nodeId);
          if (!same(plan,{scale:layer.scale,stack:layer.stack?.map(({path,sha256,...row}) => row)})) {
            throw new Error('独立分层合成与同版 B3 层级或坐标不符');
          }
        }
      }
      placeArrows = (base) => layered ? composeLayeredDisabledArrows(base ?? verifySource(proof.source),proof.layers,verifySource)
        : composeDisabledArrows(base ?? verifySource(proof.source),verifySource(proof.background),
          proof.layers.map((layer) => ({region:layer.region,arrow:verifySource(layer),authored:layer.authored ? verifySource(layer.authored) : null})));
    }
    const navigationPlans=navigationLayerPlans({meta,state:entry,viewport:item.viewport,inventories,obligations});
    if (Boolean(navigationPlans.length)!==Boolean(item.navigationSelection)) throw new Error('参考索引缺已确认导航派生或含未经确认的覆盖');
    if (item.navigationSelection) {
      assertNavigationRegions(navigationPlans,(item.disabledArrows?.layers??[]).map(layer=>layer.region));
      if (item.disabledArrows && item.disabledArrows.source.sha256!==item.navigationSelection.source.sha256) {
        throw new Error('派生图未使用同一锁版原图');
      }
      rebuilt=replayNavigationProof(item.navigationSelection,navigationPlans,screen,fileVersion,rel=>readRegular(directory,rel),rebuilt);
    }
    if (placeArrows) rebuilt=placeArrows(rebuilt);
    const indicators=indicatorPlans({meta,state:entry,viewport:item.viewport,config,inventories,obligations});
    if (Boolean(indicators.length)!==Boolean(item.indicatorEvidence)) throw new Error('参考索引缺单页指示条证明或含未经确认的派生');
    if (item.indicatorEvidence) {
      assertNavigationRegions(indicators,[...navigationPlans,...(item.disabledArrows?.layers??[])].map(layer=>layer.region));
      if ([item.disabledArrows,item.navigationSelection].some(layer=>layer && layer.source.sha256!==item.indicatorEvidence.source.sha256)) {
        throw new Error('指示条派生没有使用相同锁版原图');
      }
      rebuilt=replayIndicatorEvidence(item.indicatorEvidence,indicators,screen,fileVersion,rel=>readRegular(directory,rel),rebuilt);
    }
    if (rebuilt && byteDigest(rebuilt)!==item.sha256) throw new Error('派生参考与独立合成结果不匹配');
    const variant = entry.evidenceType === 'variant-panel';
    if (variant) {
      const geometry = panelGeometry(entry,item.viewport);
      if (item.panelDomId !== panel.domId || item.variantNodeId !== panel.nodeId
        || !same(item.activator,entry.activator) || !same(item.panelSize,geometry.panelSize)
        || !same(item.expectedScreenBox,geometry.expectedScreenBox)
        || reference.length < 33 || reference.subarray(0,8).toString('hex') !== '89504e470d0a1a0a'
        || reference.toString('ascii',12,16) !== 'IHDR'
        || reference.readUInt32BE(16) !== geometry.panelSize.width || reference.readUInt32BE(20) !== geometry.panelSize.height) {
        throw new Error('面板参考与指定变体或 PNG 尺寸不符');
      }
    }
    const hiddenOverlays = overlayExceptions(meta,entry);
    if (!same(item.hiddenOverlays ?? [],hiddenOverlays) || !same(item.capturePreconditions ?? [],entry.capturePreconditions ?? [])) {
      throw new Error('隐藏例外与参考前置条件缺精确同版绑定');
    }
    const local = item.local ?? [];
    const textMasks = item.textMasks ?? [];
    const keyModules = criticalModules(meta, screen, entry);
    const skipped = item.skippedLocal ?? [];
    if (!Array.isArray(local) || new Set(local.map((row) => row.domId)).size !== local.length
      || local.some((row) => !Array.isArray(row.region) || !meta.nodes.some((node) => node.end === item.end && node.module === item.nodeId && node.domId === row.domId))) throw new Error('关键模块复比范围不匹配');
    if (!Array.isArray(skipped) || new Set(skipped).size !== skipped.length
      || skipped.some((domId) => typeof domId !== 'string' || local.some((row) => row.domId === domId)
        || !keyModules.some((node) => node.domId === domId))) throw new Error('视口外关键模块清单非法或重复');
    if (!Array.isArray(textMasks) || new Set(textMasks.map((row) => row.domId)).size !== textMasks.length) throw new Error('遮罩范围非法或重复');
    for (const target of local) {
      const node = meta.nodes.find((row) => row.domId === target.domId);
      if (!keyModules.some((row) => row.domId === target.domId) || hiddenOverlays.some((row) => row.control === target.domId)) {
        throw new Error('局部框不属于当前可验状态：' + target.domId);
      }
      const visible = caseTargetRegion(meta, entry, node, item.viewport);
      if (!visible) throw new Error('视口外关键模块不得提供局部复比框：' + target.domId);
      if (JSON.stringify(target.region) !== JSON.stringify(visible.region)
        || (target.clipped === true) !== visible.clipped) throw new Error('局部框须与裁剪后的权威设计框一致：' + target.domId);
      const { edges } = visible;
      target.edges = edges;
    }
    for (const domId of skipped) {
      const node = meta.nodes.find((row) => row.domId === domId);
      if (caseTargetRegion(meta, entry, node, item.viewport)) throw new Error('可见关键模块不得标记为视口外：' + domId);
    }
    if (variant && textMasks.length) throw new Error('面板复比不接受文字遮罩');
    const approved = approvedDesignRegions(tweaks, screen, caseId, item.viewport).map((approval) => {
      const node = meta.nodes.find((row) => row.domId === approval.domId);
      if (!local.some((target) => target.domId === approval.domId)) throw new Error('精确确认仍须提供完整局部几何锚点');
      return { ...approval, edges:targetRegion(meta,screen,node,item.viewport).edges };
    });
    cases.push({ ...item, reference, domId: screen.domId, local, textMasks, caseId, approved,
      selectedTabs: entry.selectedTabs,
      requiredLocal: keyModules.filter((node) => !skipped.includes(node.domId) && !hiddenOverlays.some((row) => row.control === node.domId)).map((node) => node.domId),
      skippedLocal: skipped,
      hiddenOverlays, siblingPanels:entry.siblingPanels,
      activation: trigger ? { trigger: trigger.domId, panel: panel.domId } : null });
  }
  for (const { screen, caseId } of required) if (!cases.some((item) => item.domId === screen.domId && item.caseId === caseId)) {
    findings.push(finding('D04', screen.domId + ':' + caseId, 'not_run', '缺同版必验视觉状态参考图；请先运行 npm run c:references 生成 references.json 并传入 --references/--references-sha256'));
  }
  cases.overlayRefs = overlayRefs;
  return cases;
}
