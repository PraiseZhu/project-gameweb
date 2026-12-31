import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../../figma-naming/tool/src/figma.mjs';
import { allNodesOf, findNode } from '../../figma-naming/tool/src/inventory.mjs';
import { ASSET_MANIFEST, ASSET_SCHEMA, ASSET_STAGE, AssetError, RETENTION, assetInputs, checkAssets,
  describeFile, measureAssets, requireAssets, retainedFilesUnder } from './assets-manifest.mjs';
import { sha256Hex } from './canonical.mjs';
import { fetchFigmaRender, fetchFigmaRenderBatch, fetchFigmaSnapshot } from './figma-access.mjs';
import { c1AssetPlan, PACK_FILES, checkHandoff, endFile } from './handoff-check.mjs';
import { buildStageRecord } from './stage-record-builder.mjs';
import { StoppedError } from './stopped.mjs';
import { svgFallbackReason } from './svg-eligibility.mjs';
import { indexVisualFingerprints } from './visual-fingerprint.mjs';
import { inspectImage } from './webp-encoder.mjs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';
const checkedRead = (input, path) => JSON.parse(input.payloads.get(path));

function write(root, path, bytes) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  // 内容寻址路径（assets/<sha>.<ext> 与 retained/original/figma/<sha>.png）在多端/多语言
  // 变体像素完全一致时天然同名。C1 靠 dedupeStored 事后归并，但 E 阶段是在已经铺好
  // cn 成品的副本上重导出外语图，同名文件早已存在——同内容重写不是冲突，幂等通过；
  // 不同内容撞同名仍是真冲突（sha 碰撞或计划错乱），照旧拒绝。
  const payload = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try {
    writeFileSync(file, payload, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') {
      let existing;
      try { existing = readFileSync(file); } catch { /* fall through to rethrow */ }
      if (existing && existing.equals(payload)) return describeFile(root, path);
    }
    throw error;
  }
  return describeFile(root, path);
}

export function dedupeStored(root, assets) {
  const cache = new Map();
  const point = (entry) => {
    if (!entry?.sha256 || !entry.path) return entry;
    const prior = cache.get(entry.sha256);
    if (!prior) { cache.set(entry.sha256, entry.path); return entry; }
    if (prior !== entry.path) rmSync(join(root, entry.path), { force: true });
    return { ...entry, path: prior };
  };
  return assets.map((asset) => asset.original ? { ...point(asset), original: point(asset.original) } : point(asset));
}

function inLanguage(node, byId, baseLanguage) {
  requireAssets(node, 'B3 资产或字体未定位到清单节点');
  for (let current = node; current; current = byId.get(current.parentId)) {
    if (current.langs?.length && !current.langs.includes(baseLanguage)) return false;
  }
  return true;
}

export function copyFonts(input, nodes, root) {
  const { baseLanguage } = input.manifest.scope;
  const { faces, resources } = checkedRead(input, PACK_FILES.fonts);
  const selected = new Map();
  const add = (key, face, order) => {
    const stacks = selected.get(key) ?? new Map();
    stacks.set(face, Math.min(order, stacks.get(face) ?? Number.POSITIVE_INFINITY));
    selected.set(key, stacks);
  };
  for (const face of faces) {
    if (!face.locations.some((loc) => loc.characters?.trim() && inLanguage(nodes[loc.end].get(loc.nodeId), nodes[loc.end], baseLanguage))) continue;
    const key = face.langs[baseLanguage].resource;
    if (key) add(key, face.key, 0);
    for (const [index, fallback] of (face.substitution?.fallbacks ?? []).entries()) add(fallback.resource, face.key, index + 1);
  }
  const includeStackPositions = faces.some((face) => face.substitution?.fallbacks?.length);
  return [...selected].sort(([left], [right]) => left.localeCompare(right)).map(([key, stacks]) => {
    const info = resources[key];
    const basename = info.sha256 + '.' + info.format;
    const file = write(root, 'css/font/' + basename, input.payloads.get(info.path));
    requireAssets(file.sha256 === info.sha256, '字体复制后 SHA-256 不符');
    const license = write(root, 'css/font/' + basename + '.license.txt', info.license);
    return { ...file, faces: [...stacks.keys()].sort(), ...(includeStackPositions ? { faceStacks: [...stacks].map(([face, order]) => ({ face, order })) } : {}),
      source: info.source, language: baseLanguage, license };
  });
}

function containsDirectory(parent, child) {
  const distance = relative(parent, child);
  return !isAbsolute(distance) && distance !== '..' && !distance.startsWith('..' + sep);
}

function retain(root, retainedDir, run) {
  if (!retainedDir) return [];
  const sourceRoot = resolve(retainedDir);
  requireAssets(lstatSync(sourceRoot).isDirectory(), '素材根目录必须是普通目录');
  const input = realpathSync.native(sourceRoot);
  const runRoot = realpathSync.native(run);
  requireAssets(!containsDirectory(runRoot, input) && !containsDirectory(input, runRoot), 'H23 输入必须与发布目录分离');
  const assigned = new Set();
  return retainedFilesUnder(input).sort().map((source) => {
    const [kind, ...parts] = source.split('/');
    requireAssets(RETENTION.includes(kind) && parts.length, 'H23 素材必须归入 original、backup 或 history');
    requireAssets(!['manifest.json', ASSET_STAGE].includes(parts.at(-1)), 'H23 输入不是历史清单或环节记录');
    const format = extname(source).slice(1).toLowerCase();
    const extension = /^[a-z0-9]{1,16}$/.test(format) ? '.' + format : '';
    const stem = 'assets/retained/' + kind + '/h23-' + sha256Hex(source);
    let path = stem + extension;
    for (let serial = 1; assigned.has(path); serial++) path = stem + '-' + serial + extension;
    assigned.add(path);
    return { ...write(root, path, readFileSync(join(input, source))), kind, source, format };
  });
}

function moduleOf(node, byId) {
  for (let current = node; current; current = byId.get(current.parentId)) {
    if (current.role === 'sec') return current.id;
  }
  return node.scope;
}

function matchesDim(actual, pos, size) {
  if (actual === Math.round(size)) return true;
  if (!Number.isInteger(pos) || !Number.isInteger(size)) {
    const raster = Math.ceil(pos + size) - Math.floor(pos);
    if (actual === raster || actual === Math.ceil(size) || actual === Math.floor(size)) return true;
  }
  return false;
}

function matchesBox(image, box, format, sourceNode = null) {
  if (format === 'svg') return Math.abs(image.width - box.w) <= 0.01 && Math.abs(image.height - box.h) <= 0.01;
  if (matchesDim(image.width, box.x, box.w) && matchesDim(image.height, box.y, box.h)) return true;
  const rb = sourceNode?.absoluteRenderBounds;
  if (rb && Number.isFinite(rb.width) && Number.isFinite(rb.height)) {
    if (matchesDim(image.width, rb.x, rb.width) && matchesDim(image.height, rb.y, rb.height)) return true;
  }
  return false;
}

export async function exportAssets(input, nodes, root, options) {
  const scope = input.manifest.scope;
  const inventories = Object.fromEntries(input.ends.map((end) => [end,checkedRead(input,endFile(end)).inventory]));
  const fonts = checkedRead(input, PACK_FILES.fonts);
  const plans = c1AssetPlan(inventories, fonts, scope.baseLanguage);
  const plannedFontTexts = new Set(plans.filter((item) => item.fontExportText)
    .map((item) => item.end + ':' + item.scope + ':' + item.nodeId));
  const plansByNode = new Map(plans.map((item) => [item.end + ':' + item.nodeId, item]));
  for (const face of fonts.exports ?? []) for (const target of face.nodes ?? []) {
    if (!plannedFontTexts.has(target.end + ':' + target.scope + ':' + target.nodeId)) continue;
    const node = nodes[target.end]?.get(target.nodeId);
    requireAssets(node?.text?.characters === target.alt, '按图片导出的字体节点文字与 B3 不一致：' + target.nodeId);
    const byId = nodes[target.end];
    const owner = [...(node.ancestorIds ?? [])].reverse().map((id) => byId.get(id))
      .find((ancestor) => ancestor?.role === 'img' && plansByNode.has(target.end + ':' + ancestor.id));
    requireAssets(owner, '按图片导出的字体节点缺少 img/ 素材宿主：' + target.nodeId);
  }
  return exportSelectedAssets({ scope, plans, nodes, root, options });
}

function subtreeContainsAny(node, ids) {
  if (!node) return false;
  if (ids.has(node.id)) return true;
  return (node.children || []).some((child) => subtreeContainsAny(child, ids));
}

function renderContainedInLayout(sourceNode) {
  const layout = sourceNode?.absoluteBoundingBox;
  const ink = sourceNode?.absoluteRenderBounds;
  if (!layout || !Number.isFinite(layout.x) || !Number.isFinite(layout.y)
    || !(layout.width > 0) || !(layout.height > 0)) return false;
  if (!ink || !Number.isFinite(ink.x) || !Number.isFinite(ink.y)
    || !(ink.width > 0) || !(ink.height > 0)) return true;
  const precision = 0.01;
  return ink.x >= layout.x - precision
    && ink.y >= layout.y - precision
    && ink.x + ink.width <= layout.x + layout.width + precision
    && ink.y + ink.height <= layout.y + layout.height + precision;
}

function usesAbsoluteBounds(item, node, sourceNode) {
  return item.exportPolicy?.kind === 'button-artwork'
    || item.exportPolicy?.kind === 'hot-image'
    || (node.role === 'hot' && Boolean(item.sliceExport))
    || ['img', 'bg', 'kv'].includes(node.role)
    || renderContainedInLayout(sourceNode);
}

function collectNonTextSubtrees(sourceNode, excludeIds) {
  if (!sourceNode || (sourceNode.fills || []).some((f) => f.visible !== false)) return null;
  const excludeSet = new Set(excludeIds);
  const out = [];
  const visit = (node) => {
    for (const child of node.children || []) {
      if (child.visible === false || excludeSet.has(child.id)) continue;
      if (!subtreeContainsAny(child, excludeSet)) {
        const layout = child.absoluteBoundingBox;
        const ink = child.absoluteRenderBounds;
        // Figma's absolute export uses the layout crop. Use the ink crop only
        // when the layout box would cut off part of the rendered subtree.
        const useLayoutBounds = renderContainedInLayout(child);
        const b = useLayoutBounds ? layout : ink;
        if (b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.width > 0 && b.height > 0) {
          out.push({ id: child.id, useLayoutBounds, box: { x: b.x, y: b.y, w: b.width, h: b.height } });
        }
      } else {
        if ((child.fills || []).some((f) => f.visible !== false)) return false;
        if (visit(child) === false) return false;
      }
    }
    return true;
  };
  if (visit(sourceNode) === false || !out.length) return null;
  return out;
}

function compositeBounds(layout, layers) {
  const left = Math.min(0, ...layers.map(({ x }) => x));
  const top = Math.min(0, ...layers.map(({ y }) => y));
  const right = Math.max(Math.round(layout.w), ...layers.map(({ x, width }) => x + width));
  const bottom = Math.max(Math.round(layout.h), ...layers.map(({ y, height }) => y + height));
  return { x:left, y:top, w:right-left, h:bottom-top };
}

function compositePngSubtrees(parentBox, layers, { python = 'python3' } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'onepage-c1-comp-'));
  try {
    const manifest = {
      width: Math.max(1, Math.round(parentBox.w)),
      height: Math.max(1, Math.round(parentBox.h)),
      layers: layers.map((layer, index) => {
        const file = join(work, `layer-${index}.png`);
        writeFileSync(file, layer.bytes);
        return { file, dx: layer.x - parentBox.x, dy: layer.y - parentBox.y };
      }),
      out: join(work, 'out.png'),
    };
    const specFile = join(work, 'spec.json');
    writeFileSync(specFile, JSON.stringify(manifest));
    const result = spawnSync(python, ['-B', '-c', `
import json, os, sys
try:
    from PIL import Image
except ImportError:
    sys.exit(3)
def fs_path(path):
    if os.name != 'nt':
        return path
    resolved = os.path.abspath(os.fspath(path))
    sep = chr(92)
    prefix = sep + sep + '?' + sep
    if resolved.startswith(prefix):
        return resolved
    if resolved.startswith(sep + sep):
        return prefix + 'UNC' + sep + resolved[2:]
    return prefix + resolved
spec = json.load(open(fs_path(sys.argv[1])))
canvas = Image.new("RGBA", (spec["width"], spec["height"]), (0, 0, 0, 0))
for layer in spec["layers"]:
    img = Image.open(fs_path(layer["file"])).convert("RGBA")
    dx, dy = layer["dx"], layer["dy"]
    sx = max(0, -dx)
    sy = max(0, -dy)
    tx = max(0, dx)
    ty = max(0, dy)
    cw = min(img.width - sx, spec["width"] - tx)
    ch = min(img.height - sy, spec["height"] - ty)
    if cw > 0 and ch > 0:
        crop = img.crop((sx, sy, sx + cw, sy + ch))
        canvas.alpha_composite(crop, (tx, ty))
if canvas.getextrema()[3][1] == 0:
    raise RuntimeError("composited asset is completely transparent")
canvas.save(fs_path(spec["out"]), format="PNG")
`, specFile], { encoding: 'utf8', timeout: 120_000, windowsHide: true });
    if (result.error?.code === 'ENOENT' || result.status === 3) {
      throw new StoppedError('encoder-unavailable', 'C1 需要现有 Python 3 和支持 WebP 的 Pillow，未发布素材包。');
    }
    if (result.error || result.status !== 0) {
      requireAssets(false, '含独立网页文字的素材无法只读分层导出；禁止以含字截图代替');
    }
    return readFileSync(manifest.out);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function assetExportPolicyKey(exportPolicy) {
  const exclude = Array.isArray(exportPolicy?.excludeTextIds)
    ? [...new Set(exportPolicy.excludeTextIds.filter(Boolean))].sort()
    : [];
  if (!exclude.length) return '';
  return sha256Hex({ mode: exportPolicy?.mode ?? 'image-with-separate-text', excludeTextIds: exclude });
}

export async function exportSelectedAssets({ scope, plans, nodes, root, options }) {
  if (!plans.length) return [];
  if (!options.compositeTextExcluded) {
    requireAssets(plans.every((item) => !item.exportPolicy?.excludeTextIds?.length), '含独立网页文字的素材无法只读分层导出；禁止以含字截图代替');
  }
  const request = { fileKey: scope.fileKey, fileVersion: scope.fileVersion, fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs ?? 120_000, tokenValue: options.tokenValue };
  const snapshot = await fetchFigmaSnapshot({ ...request, nodeId: scope.nodeId });
  requireAssets(snapshot.fileVersion === scope.fileVersion, 'Figma 快照版本与 B3 不符');
  const fingerprints = indexVisualFingerprints(snapshot.document);

  // Pre-validate & plan decompositions (and collect batch IDs for live Figma runs)
  const subtreesByItem = new Map();
  const batchSvgAbs = [];
  const batchSvgRel = [];
  const batchPngAbs = [];
  const batchPngRel = [];
  const useBatch = !options.fetchImpl && plans.length > 5;

  for (const item of plans) {
    const byId = nodes[item.end];
    const node = byId.get(item.nodeId);
    const sourceNode = findNode(snapshot.document, item.nodeId);
    requireAssets(sourceNode && item.fileKey === scope.fileKey && fingerprints.get(item.nodeId) === item.visualFingerprint, 'Figma 节点视觉指纹与导出计划不符');
    const excludeIds = item.exportPolicy?.excludeTextIds ?? [];
    if (excludeIds.length) {
      const subtrees = collectNonTextSubtrees(sourceNode, excludeIds);
      requireAssets(subtrees && subtrees.length > 0, '含独立网页文字的素材无法只读分层导出；禁止以含字截图代替');
      subtreesByItem.set(item, subtrees);
      if (useBatch) for (const st of subtrees) (st.useLayoutBounds ? batchPngAbs : batchPngRel).push(st.id);
      continue;
    }
    if (useBatch) {
      if (item.fontExportText) {
        batchPngRel.push(item.nodeId);
        continue;
      }
      const abs = usesAbsoluteBounds(item, node, sourceNode);
      const isSvg = !svgFallbackReason(sourceNode);
      if (isSvg) (abs ? batchSvgAbs : batchSvgRel).push(item.nodeId);
      (abs ? batchPngAbs : batchPngRel).push(item.nodeId);
    }
  }

  const prefetchedSvgAbs = useBatch && batchSvgAbs.length ? await fetchFigmaRenderBatch({ ...request, nodeIds: batchSvgAbs, format: 'svg', absoluteBounds: true }) : new Map();
  const prefetchedSvgRel = useBatch && batchSvgRel.length ? await fetchFigmaRenderBatch({ ...request, nodeIds: batchSvgRel, format: 'svg', absoluteBounds: false }) : new Map();
  const prefetchedPngAbs = useBatch && batchPngAbs.length ? await fetchFigmaRenderBatch({ ...request, nodeIds: batchPngAbs, format: 'png', absoluteBounds: true }) : new Map();
  const prefetchedPngRel = useBatch && batchPngRel.length ? await fetchFigmaRenderBatch({ ...request, nodeIds: batchPngRel, format: 'png', absoluteBounds: false }) : new Map();

  const assets = [];
  for (const item of plans) {
    const byId = nodes[item.end];
    const node = byId.get(item.nodeId);
    const sourceNode = findNode(snapshot.document, item.nodeId);
    const box = item.sliceExport?.box ?? node.pageBox ?? node.box;
    requireAssets([box?.x, box?.y, box?.w, box?.h].every(Number.isFinite) && box.w > 0 && box.h > 0, 'B3 缺少有效素材尺寸');
    const variantKey = typeof item.exportVariantKey === 'string' && item.exportVariantKey ? item.exportVariantKey : '';
    const id = item.end + '-' + sha256Hex(variantKey ? [item.scope, item.nodeId, variantKey] : [item.scope, item.nodeId]);
    const absoluteBounds = usesAbsoluteBounds(item, node, sourceNode);
    const getRender = async (nodeId, format, abs = absoluteBounds) => {
      const cache = format === 'svg' ? (abs ? prefetchedSvgAbs : prefetchedSvgRel) : (abs ? prefetchedPngAbs : prefetchedPngRel);
      if (cache.has(nodeId)) return cache.get(nodeId);
      return fetchFigmaRender({ ...request, nodeId, format, absoluteBounds: abs });
    };
    const facts = { end: item.end, module: moduleOf(node, byId), layer: node.name, nodeId: item.nodeId, box,
      visualFingerprint: item.visualFingerprint, source: { fileKey: scope.fileKey, fileVersion: scope.fileVersion },
      ...(variantKey ? { exportVariantKey: variantKey } : {}) };

    if (item.fontExportText) {
      const path = 'assets/' + id + '.png';
      const file = write(root, path, await getRender(item.nodeId, 'png', false));
      const image = inspectImage('png', join(root, path), options);
      requireAssets(matchesBox(image, box, 'png', sourceNode), '按字体面导出的 PNG 尺寸与原文字节点不符（' + item.nodeId + '）');
      assets.push({ ...facts, ...file, ...image, format: 'png', fallbackReason: null,
        fontExportText: { ...item.fontExportText, alt: item.fontExportText.alt } });
      continue;
    }

    if (subtreesByItem.has(item)) {
      const subtrees = subtreesByItem.get(item);
      const origin = sourceNode.absoluteBoundingBox;
      requireAssets(Number.isFinite(origin?.x) && Number.isFinite(origin?.y), 'Figma 分层素材缺布局原点');
      const layers = [];
      for (const st of subtrees) {
        const bytes = await getRender(st.id, 'png', Boolean(st.useLayoutBounds));
        requireAssets(bytes.length >= 33 && bytes.toString('hex',0,8) === '89504e470d0a1a0a'
          && bytes.toString('ascii',12,16) === 'IHDR', 'Figma 分层素材缺 PNG IHDR：' + st.id);
        const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
        requireAssets(matchesBox({ width, height }, st.box, 'png'),
          `Figma 分层素材尺寸与绘制边界不符 (${st.id}: ${width}x${height} vs ${st.box.w}x${st.box.h})`);
        layers.push({ bytes, width, height, x:Math.round(st.box.x-origin.x), y:Math.round(st.box.y-origin.y) });
      }
      const compBox = compositeBounds(box, layers);
      const composed = compositePngSubtrees(compBox, layers, { python: options.python });
      const artBox = { ...compBox, x:box.x+compBox.x, y:box.y+compBox.y };
      const original = write(root, 'assets/retained/original/figma/' + id + '.png', composed);
      const path = 'assets/' + id + '.webp';
      const image = inspectImage('webp', join(root, original.path), { ...options, target: join(root, path) });
      requireAssets(image.width === artBox.w && image.height === artBox.h, 'Figma 分层合成画布与位图尺寸不符：' + item.nodeId);
      assets.push({ ...facts, box:artBox, ...describeFile(root, path), ...image, format: 'webp', fallbackReason: 'text-excluded-composite',
        original: { ...original, format: 'png', lossless: true, width: image.width, height: image.height } });
      continue;
    }

    let fallbackReason = svgFallbackReason(sourceNode);
    if (!fallbackReason) {
      const path = 'assets/' + id + '.svg';
      let bytes;
      try { bytes = await getRender(item.nodeId, 'svg'); } catch (error) {
        if (error.code !== 'render-missing') throw error;
        fallbackReason = 'svg-render-unavailable';
      }
      if (bytes) {
        const file = write(root, path, bytes);
        const image = inspectImage('svg', join(root, path), options);
        if (image && matchesBox(image, box, 'svg')) {
          assets.push({ ...facts, ...file, ...image, format: 'svg', lossless: true, hasAlpha: null, fallbackReason: null });
          continue;
        }
        rmSync(join(root, path));
        fallbackReason = image ? 'svg-size-mismatch' : 'svg-outside-supported-subset';
      }
    }
    let pngBytes = await getRender(item.nodeId, 'png');
    if (!absoluteBounds && sourceNode?.clipsContent === false
      && pngBytes.length >= 33
      && pngBytes.toString('hex', 0, 8) === '89504e470d0a1a0a'
      && pngBytes.toString('ascii', 12, 16) === 'IHDR') {
      const width = pngBytes.readUInt32BE(16), height = pngBytes.readUInt32BE(20);
      if (!matchesBox({ width, height }, box, 'webp', sourceNode) && (width > box.w || height > box.h)) {
        pngBytes = await getRender(item.nodeId, 'png', true);
      }
    }
    const original = write(root, 'assets/retained/original/figma/' + id + '.png', pngBytes);
    const path = 'assets/' + id + '.webp';
    const image = inspectImage('webp', join(root, original.path), { ...options, target: join(root, path) });
    requireAssets(matchesBox(image, box, 'webp', sourceNode), `Figma 位图尺寸不符，未裁切或缩放 (${item.nodeId}: ${image.width}x${image.height} vs ${box.w}x${box.h})`);
    assets.push({ ...facts, ...describeFile(root, path), ...image, format: 'webp', fallbackReason,
      original: { ...original, format: 'png', lossless: true, width: image.width, height: image.height } });
  }
  return dedupeStored(root, assets);
}

// 只展示已知验包原因，避免把本机路径或解析异常直接带入交付提示。
function handoffHint({ location, message }) {
  if (location === 'consumer-contract') return '请检查消费者契约是否齐全、版本和能力是否匹配。';
  if (location === '调用参数') return '请补齐预期包版本和范围版本。';
  if (location === 'manifest.json' && message.includes('包版本与外部预期')) return '包版本不符，请使用本轮确认的 B3 包及对应版本。';
  if (location === 'manifest.json' && message.includes('范围或端别')) return '范围或端别不符，请核对本轮范围版本和目标端。';
  if (message.includes('缺文件') && Object.values(PACK_FILES).includes(location)) return '缺文件 ' + location + '，请重新导出完整的 B3 包。';
  return '请运行 handoff:check 查看具体原因，修复后重试。';
}

export async function runCAssets(options = {}) {
  let scratch;
  let lock;
  try {
    const { runDir, retainedDir } = options;
    const checked = checkHandoff(options, { includePayloads: true });
    if (!checked.ok) return { ok: false, result: 'stopped', code: 'b3-rejected', message: 'B3 验包未通过。' + handoffHint(checked) };
    requireAssets(typeof runDir === 'string' && runDir, '必须指定运行目录');
    const run = resolve(runDir);
    mkdirSync(run, { recursive: true });
    requireAssets(lstatSync(run).isDirectory(), '运行目录必须是普通目录');
    const candidateLock = join(run, '.c1-lock');
    try { mkdirSync(candidateLock); } catch (error) {
      if (error.code === 'EEXIST') throw new StoppedError('busy', 'C1 已有正在运行的发布事务。');
      throw error;
    }
    lock = candidateLock;
    const round = 1 + readdirSync(run).reduce((last, name) => Math.max(last, Number(/^c1\.r([1-9][0-9]*)$/.exec(name)?.[1] ?? 0)), 0);
    requireAssets(Number.isSafeInteger(round), 'C1 轮号超出可发布范围');
    const target = join(run, 'c1.r' + round);
    scratch = mkdtempSync(join(run, '.c1-writing-'));
    const nodes = Object.fromEntries(checked.ends.map((end) => [end,
      new Map(allNodesOf(checkedRead(checked, endFile(end)).inventory).map((node) => [node.id, node]))]));
    const assets = await exportAssets(checked, nodes, scratch, options);
    const fonts = copyFonts(checked, nodes, scratch);
    const retained = retain(scratch, retainedDir, run);
    const body = { schema: ASSET_SCHEMA, b3: { version: checked.version, scopeVersion: checked.scopeVersion,
      manifestSha256: checked.manifestSha256 }, baseLanguage: checked.manifest.scope.baseLanguage, assets, fonts, retained,
      measurement: measureAssets([...assets.flatMap((asset) => asset.original ? [asset, asset.original] : [asset]),
        ...fonts.flatMap((font) => [font, font.license]), ...retained]) };
    const version = sha256Hex(body);
    const manifest = write(scratch, ASSET_MANIFEST, json({ ...body, version }));
    const stage = buildStageRecord({ stage: 'C', round, inputs: assetInputs(body),
      output: { kind: 'c-assets', version, path: ASSET_MANIFEST, digest: manifest.sha256 }, result: 'pass',
      tools: [{ name: 'c:assets', version: ASSET_SCHEMA, result: 'pass' }] });
    write(scratch, ASSET_STAGE, json(stage));
    const verified = checkAssets({ pack: scratch, expectVersion: version, scopeVersion: checked.scopeVersion, beforePublish: true });
    requireAssets(verified.ok, 'C1 暂存包未通过完整性检查');
    const current = checkHandoff(options);
    requireAssets(current.ok && current.manifestSha256 === checked.manifestSha256, '生成期间 B3 输入发生变化');
    requireAssets(!readdirSync(run).includes('c1.r' + round), 'C1 本轮目录已存在，禁止覆盖');
    options.beforePublish?.(join(target,ASSET_STAGE),readFileSync(join(scratch,ASSET_STAGE)));
    renameSync(scratch, target);
    scratch = undefined;
    return { ok: true, result: 'pass', pack: target, stagePath: join(target, ASSET_STAGE), version,
      scopeVersion: checked.scopeVersion, manifestSha256: manifest.sha256, warnings: body.measurement.warnings };
  } catch (error) {
    const known = error instanceof StoppedError || error instanceof AssetError;
    return { ok: false, result: 'stopped', code: error instanceof StoppedError ? error.code : 'c-assets-invalid',
      message: known ? error.message : 'C1 生成失败，未发布素材包。' };
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    if (lock) rmdirSync(lock);
  }
}

export async function main(argv) {
  try {
    const { values } = parseArgs({ args: argv, options: { pack: { type: 'string' }, 'run-dir': { type: 'string' },
      'expect-version': { type: 'string' }, 'scope-version': { type: 'string' }, 'consumer-contract': { type: 'string' },
      'retained-dir': { type: 'string' }, 'composite-text-excluded': { type: 'boolean' }, help: { type: 'boolean' } } });
    if (values.help) {
      console.log('c:assets --pack <B3 包目录> --expect-version <B3 SHA-256> --scope-version <范围 SHA-256> --consumer-contract <JSON> --run-dir <运行目录> [--retained-dir <H23 素材目录>] [--composite-text-excluded]');
      return 0;
    }
    loadEnv(fileURLToPath(new URL('../../figma-naming/tool/', import.meta.url)));
    const result = await runCAssets({ pack: values.pack, runDir: values['run-dir'], retainedDir: values['retained-dir'],
      expectVersion: values['expect-version'], scopeVersion: values['scope-version'], consumerContract: values['consumer-contract'],
      compositeTextExcluded: Boolean(values['composite-text-excluded']) });
    console.log(JSON.stringify(result));
    return result.ok ? 0 : 1;
  } catch {
    console.log(JSON.stringify({ ok: false, result: 'stopped', message: 'C1 调用失败；请检查参数与运行目录。' }));
    return 1;
  }
}
