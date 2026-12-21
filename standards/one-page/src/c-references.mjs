import { indicatorPlans, indicatorRule, replayIndicatorEvidence } from './c-check/indicator-reference.mjs';
import { assertNavigationRegions, navigationDerivation, navigationLayerPlans, navigationRule, replayNavigationProof } from './c-check/navigation-reference.mjs';
import { composeLayeredDisabledArrows, layeredDisabledArrowRule } from './c-check/references.mjs';
import { arrowLayerPlan } from './c-check/reference-layers.mjs';
import { authoredDisabledArrow } from './c2-contract.mjs';
import { sha256Hex } from './canonical.mjs';
import { createRequire } from 'node:module';
import { resolveModule } from '../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import pathModule, { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { prepareEnv } from './a-scope.mjs';
import { fetchFigmaRenderBatch } from './figma-access.mjs';
import { byteDigest, checkHandoff, endFile, HANDOFF_CONSUMER, isDigest, PACK_FILES, safeRelative } from './handoff-check.mjs';
import { caseTargetRegion, criticalModules, initialPaginationPages, overlayCases, overlayExceptions, overlayViewport, panelGeometry, pixelScope, REFERENCE_VIEWPORTS } from './c-check/pixel-scope.mjs';
import { allNodesOf } from '../../figma-naming/tool/src/inventory.mjs';
import { scopeNodes } from './inventory-walk.mjs';

export { REFERENCE_VIEWPORTS };

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// worktree 中 .env 不入库：优先本仓 standards/figma-naming/tool/.env，
// 逐级向上回退到主仓同名文件；显式 --env-file / envDir 优先，行为不变。
function prepareEnvWithFallback({ envFile, envDir } = {}) {
  if (envFile || envDir) return prepareEnv({ envFile, envDir });
  for (let dir = resolve(PACKAGE_ROOT, '../..'), depth = 0; depth < 12; depth += 1, dir = dirname(dir)) {
    const toolDir = join(dir, 'standards', 'figma-naming', 'tool');
    if (existsSync(join(toolDir, '.env'))) return prepareEnv({ envDir: toolDir });
  }
  return prepareEnv({});
}

function fail(message, code = 'c-references-invalid') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

// 弹窗参考图合成工具（ref/ 排除导出）：透明画布上原位 alpha-over 叠生产子层。
// 输入 PNG 均为非预乘 alpha，与 compositeOverlayReference 同一合成口径。
function loadPngCtor() {
  const path = resolveModule('pngjs');
  return createRequire(path)(path).PNG;
}

// 标准非预乘 source-over：outA = sA + dA(1-sA)，
// outRGB = (sRGB·sA + dRGB·dA(1-sA)) / outA。两层半透明重叠处逐通道四舍五入，
// 与浏览器 canvas 合成口径一致（差异 ≤1 色阶，源于浏览器内部的预乘取整路径）。
export function alphaOver(canvas, layer, ox, oy) {
  for (let row = 0; row < layer.height; row += 1) {
    for (let column = 0; column < layer.width; column += 1) {
      const source = (row * layer.width + column) * 4;
      const sA = layer.data[source + 3] / 255;
      if (sA === 0) continue;
      const target = ((oy + row) * canvas.width + ox + column) * 4;
      const dA = canvas.data[target + 3] / 255;
      if (dA === 0 || sA === 1) {
        canvas.data[target] = layer.data[source];
        canvas.data[target + 1] = layer.data[source + 1];
        canvas.data[target + 2] = layer.data[source + 2];
        canvas.data[target + 3] = sA === 1 ? 255 : Math.max(canvas.data[target + 3], layer.data[source + 3]);
        continue;
      }
      const outA = sA + dA * (1 - sA);
      for (let channel = 0; channel < 3; channel += 1) {
        canvas.data[target + channel] = Math.round(
          (layer.data[source + channel] * sA + canvas.data[target + channel] * dA * (1 - sA)) / outA);
      }
      canvas.data[target + 3] = Math.min(255, Math.round(outA * 255));
    }
  }
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(`${label} 不存在或不是合法 JSON：${path}`);
  }
}

function pngSize(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 33
    || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function assertManifestBinding(meta, handoff) {
  if (!handoff.ok) fail('B3 交接包校验失败：' + handoff.message);
  if (handoff.version !== meta.b3?.version || handoff.manifestSha256 !== meta.b3?.digest) {
    fail('C2 与 B3 不是同一版本，禁止导出参考图');
  }
  return handoff;
}

function viewportFor(end, designBox = null) {
  const viewport = REFERENCE_VIEWPORTS[end];
  if (!viewport) fail('未知端别：' + end);
  if (designBox?.w > 0 && designBox?.h > 0) {
    const scale = viewport.width / designBox.w;
    return { width: viewport.width, height: Math.round(designBox.h * scale), scale: viewport.scale };
  }
  return viewport;
}

function readPageConfig(packDir) {
  const file = join(packDir, 'page', 'js', 'config.js');
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8');
  const match = raw.match(/window\.OnePageConfig\s*=\s*JSON\.parse\(([\s\S]*)\);?\s*$/);
  if (!match) return null;
  try { return JSON.parse(JSON.parse(match[1])); } catch { return null; }
}

function referenceCases(meta, config = null) {
  if (!Array.isArray(meta.nodes) || !Array.isArray(meta.tabBindings) || !Array.isArray(meta.ends) || !meta.ends.length) {
    fail('C2 元数据缺 nodes/tabBindings/ends');
  }
  const seen = new Set();
  return pixelScope(meta).map((entry) => {
    const { screen, caseId } = entry;
    const viewport = viewportFor(screen.end, screen.designBox ?? screen.box);
    if (seen.has(screen.domId + ':' + caseId)) fail('必验视觉状态重复：' + screen.domId + ':' + caseId);
    seen.add(screen.domId + ':' + caseId);
    const key = screen.end + '-' + screen.domId + '-' + caseId;
    const local = [];
    const skippedLocal = [];
    const arrows = [];
    const hiddenOverlays = overlayExceptions(meta, entry);
    const panel = entry.evidenceType === 'variant-panel' ? entry.panel : null;
    for (const node of criticalModules(meta, screen, entry)) {
      const pages = initialPaginationPages(node.domId, screen.end, meta, config);
      if (pages === 0) continue;
      if (hiddenOverlays.some((row) => row.control === node.domId)) continue;
      const visible = caseTargetRegion(meta, entry, node, viewport);
      if (!visible) {
        skippedLocal.push(node.domId);
      } else {
        local.push({ domId: node.domId, region: visible.region, ...(visible.clipped ? { clipped: true } : {}) });
        if (pages === 1) {
          if (visible.clipped || panel) fail('单页箭头缺可独立合成的同版参考：' + node.domId);
          arrows.push({ domId:node.domId,nodeId:node.nodeId,region:visible.region,disabledNodeId:node.disabledArrowNodeId });
        }
      }
    }
    return {
      entry,
      key,
      arrows,
      item: {
        end: screen.end,
        nodeId: screen.nodeId,
        path: 'refs/' + key + '.png',
        viewport: { width: viewport.width, height: viewport.height },
        local,
        ...(entry.evidenceType ? { evidenceType:entry.evidenceType, caseId } : {}),
        ...(panel ? { panelDomId:panel.domId, variantNodeId:panel.nodeId, activator:entry.activator, ...panelGeometry(entry, viewport) } : {}),
        ...(entry.capturePreconditions?.length ? { capturePreconditions:entry.capturePreconditions } : {}),
        ...(hiddenOverlays.length ? { hiddenOverlays } : {}),
        ...(skippedLocal.length ? { skippedLocal } : {}),
        ...(entry.tab ? { state: { kind: 'tab', tabId: entry.tab.nodeId } } : {}),
      },
    };
  });
}

export function verifyInstanceReferences(meta, handoff) {
  for (const end of meta.ends) {
    const inventory = JSON.parse(handoff.payloads.get(endFile(end))).inventory;
    const nodes = allNodesOf(inventory);
    const byId = new Map(nodes.map((node) => [node.id,node]));
    const links = (inventory.relations ?? []).filter((row) => row.status === 'determined');
    const traces = meta.nodes.filter((row) => row.end === end);
    for (const trace of traces.filter((row) => row.disabledArrowNodeId)) {
      if (authoredDisabledArrow(inventory,byId.get(trace.nodeId))?.id !== trace.disabledArrowNodeId) {
        fail('禁用箭头图层缺同版 B3 组件关系：' + trace.domId);
      }
    }
    for (const trace of traces.filter((row) => row.capturePrecondition)) {
      const entry = trace.capturePrecondition;
      const source = byId.get(trace.nodeId);
      const variant = byId.get(entry.variantNodeId);
      if (source?.role !== 'dropmenu' || entry.ownerNodeId !== source.id
        || !(variant?.name ?? '').endsWith('=on') || entry.opener !== trace.domId + '-toggle' || entry.container !== trace.domId + '-expanded'
        || !links.some((row) => row.kind === 'instance-uses-variant' && row.from.id === source.id && row.from.scope === source.scope
          && row.to.id === variant.id && row.to.scope === variant.scope)) fail('展开捕获缺同版 B3 实例关系：' + trace.domId);
    }
    for (const trace of traces.filter((row) => row.panelState)) {
      const state = trace.panelState;
      const owner = traces.find((row) => row.domId === state.owner);
      const source = byId.get(owner?.nodeId);
      const panel = byId.get(trace.nodeId);
      const panelRef = source?.pagination?.panels?.[state.index];
      if (owner?.module !== trace.module || panel?.scope !== trace.scope || panelRef?.id !== panel?.id || panelRef?.scope !== panel?.scope
        || !links.some((row) => row.kind === 'component-set-has-variant' && row.to.id === panel.id && row.from.id === panel.parentId)
        || state.initial !== links.some((row) => row.kind === 'instance-uses-variant' && row.from.id === source.id && row.to.id === panel.id)
        || !['x','y','w','h'].every((side) => trace.pageDesignBox?.[side] === source.pageBox?.[side])) fail('面板捕获缺同版 B3 宿主关系：' + trace.domId);
    }
  }
}

function imageApiQuery({ ids, fileVersion, scale }) {
  return new URLSearchParams({
    ids: ids.join(','),
    version: String(fileVersion),
    format: 'png',
    scale,
    contents_only: 'true',
    use_absolute_bounds: 'true',
    svg_outline_text: 'true',
  });
}

async function fetchScaledBatch({ fileKey, fileVersion, nodeIds, scale, tokenValue, fetchImpl, timeoutMs, absoluteBounds = true }) {
  if (scale === '1') {
    return fetchFigmaRenderBatch({
      fileKey,
      fileVersion,
      nodeIds,
      format: 'png',
      absoluteBounds,
      tokenValue,
      fetchImpl,
      timeoutMs,
    });
  }
  if (!tokenValue) fail('缺 FIGMA_ACCESS_TOKEN，无法导出参考图', 'token-missing');
  const result = new Map();
  const chunks = [];
  for (let index = 0; index < nodeIds.length; index += 40) chunks.push(nodeIds.slice(index, index + 40));
  const downloads = [];
  for (const chunk of chunks) {
    const query = imageApiQuery({ ids: chunk, fileVersion, scale });
    const response = await fetchImpl('https://api.figma.com/v1/images/' + encodeURIComponent(fileKey) + '?' + query, {
      headers: { 'X-Figma-Token': tokenValue },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (!response?.ok) fail('Figma 批量导出失败（HTTP ' + (response?.status ?? 'network') + '）');
    const data = await response.json();
    if (data?.err) fail('Figma 批量导出返回错误：' + data.err);
    for (const id of chunk) {
      const url = data?.images?.[id];
      if (!(typeof url === 'string' && url.startsWith('https://'))) fail('Figma 没有返回有效导出地址：' + id);
      downloads.push([id, url]);
    }
  }
  let cursor = 0;
  async function worker() {
    while (cursor < downloads.length) {
      const [id, url] = downloads[cursor++];
      let lastError;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
          if (!response?.ok) throw new Error('HTTP ' + (response?.status ?? 'network'));
          result.set(id, Buffer.from(await response.arrayBuffer()));
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          await new Promise((done) => setTimeout(done, 400 * (attempt + 1)));
        }
      }
      if (lastError) throw lastError;
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, downloads.length) }, () => worker()));
  return result;
}

function writeIndex(path, index) {
  const bytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
  writeFileSync(path, bytes, { flag: 'wx' });
  return { bytes, sha256: byteDigest(bytes) };
}

export function pathsOverlap(left, right, pathImpl = pathModule) {
  const contains = (parent, child) => {
    const offset = pathImpl.relative(parent, child);
    return !pathImpl.isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + pathImpl.sep);
  };
  return contains(left, right) || contains(right, left);
}

function resolvePhysicalTarget(targetPath) {
  let ancestor = resolve(targetPath);
  const missing = [];
  for (;;) {
    try {
      const stat = lstatSync(ancestor);
      if (stat.isSymbolicLink() && !existsSync(ancestor)) {
        fail('输出目录或其祖先包含悬空符号链接：' + targetPath);
      }
      break;
    } catch (error) {
      if (error.code !== 'ENOENT' || ancestor === dirname(ancestor)) throw error;
      missing.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    }
  }
  const physical = realpathSync(ancestor);
  if (!lstatSync(physical).isDirectory()) fail('输出目录祖先必须是实际目录：' + targetPath);
  return join(physical, ...missing);
}

// 弹窗直接可渲染的生产子层：排除 ref/ 说明子树、不可见层与零尺寸层。
export function overlayProductionChildrenOf(inventory, modalNodeId) {
  return scopeNodes(inventory).filter((node) => node.parentId === modalNodeId
    && node.visible !== false && !/^ref\//i.test(node.name ?? '')
    && node.box?.w > 0 && node.box?.h > 0);
}

export async function runCReferences(options = {}) {
  const handoffDir = options.handoff ? resolve(options.handoff) : null;
  const packDir = options.pack ? resolve(options.pack) : null;
  const outDir = options.out ? resolve(options.out) : null;
  if (!handoffDir || !packDir || !outDir) fail('必须提供 --handoff <B3目录>、--pack <C2目录>、--out <输出目录>');
  if (!existsSync(packDir) || !existsSync(handoffDir)) fail('B3 或 C2 目录不存在');
  const physicalOut = resolvePhysicalTarget(outDir);
  const physicalPack = realpathSync(packDir);
  const physicalHandoff = realpathSync(handoffDir);
  if (pathsOverlap(physicalOut, physicalPack) || pathsOverlap(physicalOut, physicalHandoff)) {
    fail('输出目录必须与 C2 成品物理分离，且不能覆盖 B3 包目录');
  }
  let outStat = null;
  try { outStat = lstatSync(physicalOut); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (outStat) fail('输出目录已存在，禁止覆盖：' + outDir);
  if (!existsSync(dirname(physicalOut))) fail('输出父目录不存在：' + dirname(outDir));
  const meta = readJson(join(packDir, 'c2-build-meta.json'), 'C2 构建元数据');
  if (!isDigest(meta.version) || !isDigest(meta.scopeVersion) || !isDigest(meta.b3?.digest)) fail('C2 元数据缺版本绑定');
  const consumer = options.consumerContract ?? HANDOFF_CONSUMER;
  const handoff = checkHandoff({ pack: handoffDir, expectVersion: meta.b3.version, scopeVersion: meta.scopeVersion, consumerContract: consumer }, { includePayloads:true });
  assertManifestBinding(meta, handoff);
  const scope = handoff.manifest?.scope ?? readJson(join(handoffDir, 'manifest.json'), 'B3 清单').scope;
  if (!scope?.fileKey || !scope?.fileVersion) fail('B3 范围缺 fileKey/fileVersion');
  const config = readPageConfig(packDir);
  verifyInstanceReferences(meta, handoff);
  const cases = referenceCases(meta, config);
  // issue #251：可打开弹窗（open-modal 动作 targets/langTargets 命中的 modal）逐一出
  // Figma 参考图，PC/手机各按自己的节点出图；语言分流弹层每个语言目标各一张
  // （它们本来就是不同的 modal 节点）。弹层帧在稿上就是屏尺寸/对话尺寸的一帧，
  // C3 用运行时 openOverlay 真开弹层后与之逐像素复比。截屏合成（遮罩、底层页面）
  // 由 C3 按锁定规则完成，不在导出期预合成。
  const overlayRows = overlayCases(meta, config ?? {}).map((row) => ({
    ...row, viewport: overlayViewport(row, REFERENCE_VIEWPORTS), key: row.end + '-' + row.overlayId + '-overlay' }));
  const inventories = Object.fromEntries(handoff.ends.map(end => [end,JSON.parse(handoff.payloads.get(endFile(end))).inventory]));
  const scaleGroups = new Map();
  const addRender = (scale,nodeId,bounds = 'layout') => {
    const key = scale + ':' + bounds;
    if (!scaleGroups.has(key)) scaleGroups.set(key,new Set());
    scaleGroups.get(key).add(nodeId);
  };
  const obligations = JSON.parse(handoff.payloads.get(PACK_FILES.obligations) ?? 'null');
  // ref/ 前缀子树是参考说明稿（spec：整个子树忽略，不交给前端做），绝不允许烘进
  // 弹窗参考图——整帧导出会把 ref/ 说明底图一并烧进去，与浏览器真实渲染（无 ref/）
  // 结构性不符。弹窗参考图改为逐个生产直接子层导出后在透明画布上原位 alpha 合成。
  const overlayProductionChildren = new Map();
  for (const row of overlayRows) {
    const inventory = inventories[row.end];
    const children = overlayProductionChildrenOf(inventory, row.nodeId);
    if (!children.length) fail('弹窗缺可渲染的生产子层（全部直接子层都是 ref/ 参考稿或不可见）：' + row.overlayId);
    overlayProductionChildren.set(row.nodeId, children);
    for (const child of children) addRender(viewportFor(row.end).scale, child.id);
  }
  for (const row of cases) {
    const {entry,item,arrows}=row;
    row.indicators=indicatorPlans({meta,state:entry,viewport:item.viewport,config,inventories,obligations});
    assertNavigationRegions(row.indicators,[...arrows,...(item.textMasks??[])].map(layer=>layer.region));
    if (row.indicators.length) {
      addRender(1,item.nodeId);
      for (const plan of row.indicators) for (const layer of [...plan.before,...plan.after]) addRender(layer.scale,layer.nodeId,layer.bounds);
    }
    row.navigation=navigationLayerPlans({meta,state:entry,viewport:item.viewport,inventories,obligations});
    assertNavigationRegions(row.navigation,[...row.indicators,...arrows,...(item.textMasks??[])].map(layer=>layer.region));
    for (const plan of row.navigation) for (const layer of [...plan.before,...plan.after]) addRender(layer.scale,layer.nodeId);
    addRender(viewportFor(item.end).scale,item.variantNodeId ?? item.nodeId);
    for (const arrow of arrows) {
      Object.assign(arrow,arrowLayerPlan(inventories[item.end],entry.screen,arrow.nodeId,arrow.region,item.viewport,arrow.disabledNodeId));
      for (const layer of arrow.stack) addRender(layer.scale,layer.nodeId);
    }
  }
  const timeoutMs = options.timeoutMs == null ? 120000 : Number(options.timeoutMs);
  const tokenValue = options.tokenValue ?? process.env.FIGMA_ACCESS_TOKEN;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const rendered = new Map();
  for (const [group, ids] of scaleGroups) {
    const [scale,bounds]=group.split(':');
    const batch = await fetchScaledBatch({
      fileKey: scope.fileKey,
      fileVersion: scope.fileVersion,
      nodeIds: [...ids],
      scale,
      absoluteBounds:bounds === 'layout',
      tokenValue,
      fetchImpl,
      timeoutMs,
    });
    for (const [id, bytes] of batch) {
      rendered.set(group + ':' + id, bytes);
    }
  }
  const scratch = mkdtempSync(join(dirname(physicalOut), '.c-references-writing-'));
  try {
    mkdirSync(join(scratch, 'refs'), { recursive: true });
    const screens = [];
    const compositionErrors = [];
    for (const { item, key, arrows, navigation, indicators } of cases) {
      const getImage = (nodeId) => rendered.get(viewportFor(item.end).scale + ':layout:' + nodeId);
      let bytes = getImage(item.variantNodeId ?? item.nodeId);
      const viewport = item.panelSize ?? item.viewport;
      if (!bytes?.length) fail('缺参考图：' + item.nodeId);
      const size = pngSize(bytes);
      if (!size || size.width !== viewport.width || size.height !== viewport.height) {
        fail(`参考图尺寸不符：${item.nodeId} 期望 ${viewport.width}x${viewport.height}，实际 ${size ? size.width + 'x' + size.height : '非 PNG'}`);
      }
      let disabledArrows;
      let navigationSelection;
      let indicatorEvidence;
      if (arrows.length || navigation.length || indicators.length) {
        const sourceBytes = new Map();
        const store = (nodeId, scale, suffix, bounds = 'layout') => {
          const source = rendered.get(scale + ':' + bounds + ':' + nodeId);
          if (!source?.length) fail('缺派生输入图：' + nodeId);
          const path = 'refs/' + key + '-' + suffix + '.png';
          writeFileSync(join(scratch,path),source,{flag:'wx'});
          sourceBytes.set(path,source);
          return { nodeId,path,sha256:byteDigest(source) };
        };
        const original=store(item.nodeId,viewportFor(item.end).scale,'original');
        if (arrows.length) disabledArrows = {fileVersion:String(scope.fileVersion),ruleDigest:sha256Hex(layeredDisabledArrowRule),
          source:original,
          layers:arrows.map(({disabledNodeId,stack,...row},index) => ({...row,stack:stack.map((layer,layerIndex) => ({
            ...layer,...store(layer.nodeId,layer.scale,'arrow-'+index+'-layer-'+layerIndex),
          }))}))};
        try {
          if (navigation.length) {
            const stored=new Map();
            const sourceLayer=layer=>{
              const id=layer.scale+':'+layer.nodeId;
              if (!stored.has(id)) stored.set(id,store(layer.nodeId,layer.scale,'nav-layer-'+stored.size));
              return {...layer,...stored.get(id)};
            };
            navigationSelection={derivedFrom:navigationDerivation,fileVersion:String(scope.fileVersion),
              ruleDigest:sha256Hex(navigationRule),source:original,plans:navigation.map(({before,after,...plan})=>({
                ...plan,before:before.map(sourceLayer),after:after.map(sourceLayer),
              }))};
            bytes=replayNavigationProof(navigationSelection,navigation,{nodeId:item.nodeId},scope.fileVersion,path=>sourceBytes.get(path),bytes);
          }
          if (disabledArrows) bytes = composeLayeredDisabledArrows(bytes,disabledArrows.layers,layer => sourceBytes.get(layer.path));
          if (indicators.length) {
            const stored=new Map();
            const sourceLayer=layer=>{
              const id=[layer.scale,layer.bounds,layer.nodeId].join(':');
              if (!stored.has(id)) stored.set(id,store(layer.nodeId,layer.scale,'ind-layer-'+stored.size,layer.bounds));
              return {...layer,...stored.get(id)};
            };
            indicatorEvidence={fileVersion:String(scope.fileVersion),ruleDigest:sha256Hex(indicatorRule),
              sampler:indicatorRule,source:original,native:store(item.nodeId,1,'ind-native'),
              plans:indicators.map(({before,after,...plan})=>({...plan,before:before.map(sourceLayer),after:after.map(sourceLayer)}))};
            bytes=replayIndicatorEvidence(indicatorEvidence,indicators,{nodeId:item.nodeId},scope.fileVersion,path=>sourceBytes.get(path),bytes,true);
          }
        } catch (error) {
          compositionErrors.push(item.end + '/' + item.nodeId + '：' + error.message);
          continue;
        }
      }
      const rel = item.path;
      if (!safeRelative(rel) || !rel.startsWith('refs/')) fail('非法参考图路径：' + rel);
      writeFileSync(join(scratch, rel), bytes, { flag: 'wx' });
      screens.push({ ...item, ...(disabledArrows ? {disabledArrows} : {}), ...(navigationSelection ? {navigationSelection} : {}), ...(indicatorEvidence ? {indicatorEvidence} : {}), sha256: byteDigest(bytes) });
    }
    for (const row of overlayRows) {
      const rel = 'refs/' + row.key + '.png';
      // 弹窗参考图 = 透明视口画布 + 生产直接子层原位 alpha 合成（ref/ 说明层已排除）。
      // 遮罩/底层页面不在导出期预合成，C3 按锁定规则在核验时合成。
      const scale = viewportFor(row.end).scale;
      const children = overlayProductionChildren.get(row.nodeId);
      const PNGCtor = loadPngCtor();
      const canvas = new PNGCtor({ width: row.viewport.width, height: row.viewport.height });
      for (const child of children) {
        const childBytes = rendered.get(scale + ':layout:' + child.id);
        if (!childBytes?.length) fail('缺弹窗子层参考图：' + row.overlayId + '（' + child.id + '）');
        const layer = PNGCtor.sync.read(childBytes);
        // designBox 来自 C2 meta（pageBox 页面坐标），子层偏移必须用同一坐标系：
        // inventory 子层 pageBox 与 designBox 同系，box 是画布绝对坐标，两者不可混用。
        const childBox = child.pageBox ?? child.box;
        const ox = Math.round((childBox.x - row.designBox.x) * scale);
        const oy = Math.round((childBox.y - row.designBox.y) * scale);
        const expectedW = Math.round(child.box.w * scale);
        const expectedH = Math.round(child.box.h * scale);
        if (Math.abs(layer.width - expectedW) > 1 || Math.abs(layer.height - expectedH) > 1) {
          fail('弹窗生产子层导出尺寸与设计盒不符：' + row.overlayId + '（' + child.name
            + '）期望 ' + expectedW + 'x' + expectedH + '，实际 ' + layer.width + 'x' + layer.height);
        }
        if (ox < 0 || oy < 0 || ox + layer.width > canvas.width || oy + layer.height > canvas.height) {
          fail('弹窗生产子层越出视口：' + row.overlayId + '（' + child.name + '）'
            + ' 落点 ' + ox + ',' + oy + ' 图层 ' + layer.width + 'x' + layer.height + ' 视口 ' + canvas.width + 'x' + canvas.height);
        }
        alphaOver(canvas, layer, ox, oy);
      }
      const bytes = PNGCtor.sync.write(canvas);
      if (!safeRelative(rel)) fail('非法参考图路径：' + rel);
      writeFileSync(join(scratch, rel), bytes, { flag: 'wx' });
      screens.push({ end: row.end, nodeId: row.nodeId, overlayId: row.overlayId, path: rel,
        viewport: row.viewport, caseId: 'overlay',
        languages: row.languages, verifyIn: row.verifyIn, designBox: row.designBox,
        sha256: byteDigest(bytes) });
    }
    if (compositionErrors.length) fail(compositionErrors.join('；'),'reference-layer-unreproducible');
    const index = {
      schema: 'onepage-pixel-reference/v1',
      baseLanguage: meta.baseLanguage,
      scopeVersion: meta.scopeVersion,
      b3Digest: meta.b3.digest,
      ...(cases.some(({ item }) => item.evidenceType) ? { fileVersion: String(scope.fileVersion) } : {}),
      ...(meta.c4?.deltaDigest ? { b4Digest: meta.c4.deltaDigest } : {}),
      ...(meta.c4?.designDigest ? { c4DesignDigest: meta.c4.designDigest } : {}),
      screens,
    };
    const written = writeIndex(join(scratch, 'references.json'), index);
    renameSync(scratch, physicalOut);
    return {
      ok: true,
      references: join(physicalOut, 'references.json'),
      referencesSha256: written.sha256,
      count: screens.length,
      screens: screens.map(({ end, nodeId, path, viewport, state }) => ({ end, nodeId, path, viewport, state: state ?? null })),
    };
  } catch (error) {
    rmSync(scratch, { recursive: true, force: true });
    throw error;
  }
}

export async function main(argv, extras = {}) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        handoff: { type: 'string' },
        pack: { type: 'string' },
        out: { type: 'string' },
        'timeout-ms': { type: 'string' },
        'env-file': { type: 'string' },
        help: { type: 'boolean' },
      },
    });
    if (values.help) {
      (extras.log ?? console.log)('c:references --handoff <B3目录> --pack <C2目录> --out <输出目录> [--timeout-ms <n>] [--env-file <path>]');
      return 0;
    }
    prepareEnvWithFallback({ envFile: values['env-file'], envDir: extras.envDir });
    const result = await runCReferences({
      handoff: values.handoff,
      pack: values.pack,
      out: values.out,
      timeoutMs: values['timeout-ms'] == null ? undefined : Number(values['timeout-ms']),
      tokenValue: extras.tokenValue,
      fetchImpl: extras.fetchImpl,
      consumerContract: extras.consumerContract,
    });
    (extras.log ?? console.log)(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    (extras.err ?? console.error)(error.message);
    (extras.log ?? console.log)(JSON.stringify({ ok: false, code: error.code ?? 'c-references-failed', message: error.message }, null, 2));
    return 1;
  }
}
