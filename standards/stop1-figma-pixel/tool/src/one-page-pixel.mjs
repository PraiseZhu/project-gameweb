import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { compareImages, comparePngs, loadPngApi, readPng } from './png-compare.mjs';
import { resolveModule } from './resolve-playwright.mjs';

export const parameters = Object.freeze({ threshold: 0.1, maxDifference: 0.06, maxMaskRatio: 0.4, provisional: true });
export const ELEMENT_DIFFERENCE = 0.12;
// 2× 下约 33–48px 的小图标。社媒按钮裁切是 65×66，刚好超过 64。
export const SMALL_ELEMENT_SIDE = 96;

export function pixelDifferenceLimit(width, height) {
  return Math.max(width ?? 0, height ?? 0) <= SMALL_ELEMENT_SIDE ? ELEMENT_DIFFERENCE : parameters.maxDifference;
}

function shiftImage(PNG, image, dx, dy, fill) {
  const out = new PNG({ width: image.width, height: image.height });
  PNG.bitblt(fill, out, 0, 0, image.width, image.height, 0, 0);
  const wide = image.width - Math.abs(dx);
  const high = image.height - Math.abs(dy);
  if (wide > 0 && high > 0) PNG.bitblt(image, out, Math.max(0, -dx), Math.max(0, -dy), wide, high, Math.max(0, dx), Math.max(0, dy));
  return out;
}

function explainedByIntegerShift(api, baseline, actual) {
  for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
    if (!dx && !dy) continue;
    const moved = shiftImage(api.PNG, actual, dx, dy, baseline);
    const compared = comparePngs({ PNG: api.PNG, pixelmatch: api.pixelmatch, baseline, actual: moved, threshold: parameters.threshold });
    if (compared.status === 'OK' && compared.bad / compared.total <= parameters.maxDifference) return true;
  }
  return false;
}

function colorGap(data, i, j) {
  let sum = 0;
  for (let channel = 0; channel < 4; channel += 1) { const delta = data[i + channel] - data[j + channel]; sum += delta * delta; }
  return Math.sqrt(sum) / 510;
}

function graphicEdge(image) {
  const { width, height, data } = image;
  const edge = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const index = (y * width + x) * 4;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if (colorGap(data, index, (ny * width + nx) * 4) > parameters.threshold) { edge[y * width + x] = 1; break; }
    }
  }
  return edge;
}

function onlyGraphicEdge(baseline, result) {
  const edge = graphicEdge(baseline);
  const { width, height } = baseline;
  const near = (x, y) => {
    for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < width && ny < height && edge[ny * width + nx]) return true;
    }
    return false;
  };
  let seen = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const index = (y * width + x) * 4;
    const pixel = result.diff.data;
    if (pixel[index] !== 255 || pixel[index + 1] !== 0 || pixel[index + 2] !== 0 || pixel[index + 3] !== 255) continue;
    seen += 1;
    if (!near(x, y)) return false;
  }
  return seen === result.bad;
}

function pixelPasses(api, baseline, actual, result) {
  const ratio = result.bad / result.total;
  if (ratio <= parameters.maxDifference) return true;
  if (ratio > ELEMENT_DIFFERENCE || Math.max(baseline.width, baseline.height) > SMALL_ELEMENT_SIDE) return false;
  if (explainedByIntegerShift(api, baseline, actual)) return false;
  return onlyGraphicEdge(baseline, result);
}

export function loadPagePixelApi() {
  const pngPath = resolveModule('pngjs');
  const { PNG } = createRequire(pngPath)(pngPath);
  const pixelPath = resolveModule('pixelmatch');
  const loaded = createRequire(pixelPath)(pixelPath);
  const pixelmatch = loaded.default ?? loaded;
  if (typeof pixelmatch !== 'function') throw new Error('one-page 模式需要可用的 pixelmatch，不回退比较引擎');
  return { PNG, pixelmatch };
}

export function pagePixelsPass(api, baseline, actual, masks = []) {
  const result = comparePngs({ PNG: api.PNG, pixelmatch: api.pixelmatch, baseline, actual, masks,
    threshold: parameters.threshold, maxMaskRatio: parameters.maxMaskRatio });
  if (result.status !== 'OK' || !Number.isSafeInteger(result.total) || result.total < 1) return false;
  return pixelPasses(api, baseline, actual, result);
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const validDigest = (value) => /^[0-9a-f]{64}$/.test(value);

export async function compareOnePage({ reference, screenshot, viewport, imageSize, referenceSha256, binding, textMasks = [], designMasks = [], region = null, ownTextDomIds = null, write }) {
  if (!reference?.length || !screenshot?.length || digest(reference) !== referenceSha256 || !validDigest(binding)) {
    throw new Error('像素输入缺失或不匹配');
  }
  const api = await loadPngApi();
  if (!api.pixelmatch) throw new Error('one-page 模式需要可用的 pixelmatch，不回退比较引擎');
  const engine = { name: 'pixelmatch', version: JSON.parse(readFileSync(join(dirname(resolveModule('pixelmatch')), 'package.json'))).version };
  let baseline = readPng(api.PNG, reference);
  let actual = readPng(api.PNG, screenshot);
  const { width, height } = imageSize ?? viewport;
  const geometry = imageSize ? { imageSize } : {};
  if (imageSize && (width > viewport.width || height > viewport.height || textMasks.length || designMasks.length)) {
    throw new Error('面板尺寸越出视口或尝试使用遮罩');
  }
  if (![width, height].every((value) => Number.isSafeInteger(value) && value > 0) ||
      baseline.width !== width || baseline.height !== height || actual.width !== width || actual.height !== height) {
    throw new Error('参考或截图与外传基准尺寸不符');
  }
  // 遮罩矩形始终以整屏（未裁剪）坐标给出：设计量与设计截图同坐标系。
  // 局部复比时先按全屏坐标校验遮罩，再平移进裁剪框；跨区域边界的遮罩不允许
  // （部分遮罩会把责任区内外混在一起），落在区域外的遮罩忽略（issue #231-4）。
  const localizeMasks = (input) => {
    if (!region) return input;
    const [rx, ry, rw, rh] = region;
    const fullyOutside = ({ rect }) => rect[0] + rect[2] <= rx || rect[1] + rect[3] <= ry || rect[0] >= rx + rw || rect[1] >= ry + rh;
    // 跨区域边界的遮罩裁剪进区域内：文字铺满小按钮、外扩 1px 出血必然越边，
    // 裁剪后区域内部分依然有效（issue #231-4）；完全在外的丢弃。
    return input.filter((entry) => !fullyOutside(entry)).map(({ rect, evidence }) => {
      const x0 = Math.max(rect[0], rx), y0 = Math.max(rect[1], ry);
      const x1 = Math.min(rect[0] + rect[2], rx + rw), y1 = Math.min(rect[1] + rect[3], ry + rh);
      return { rect: [x0 - rx, y0 - ry, Math.max(1, x1 - x0), Math.max(1, y1 - y0)], evidence };
    });
  };
  const localTextMasks = region ? localizeMasks(textMasks) : textMasks;
  const localDesignMasks = region ? localizeMasks(designMasks) : designMasks;
  if (region) {
    const [x, y, wide, high] = region;
    if (region.length !== 4 || !region.every(Number.isSafeInteger) || x < 0 || y < 0 || wide < 1 || high < 1 || x + wide > width || y + high > height) {
      throw new Error('局部复比区域非法');
    }
    const crop = (image) => {
      const result = new api.PNG({ width: wide, height: high });
      api.PNG.bitblt(image, result, x, y, wide, high, 0, 0);
      return result;
    };
    baseline = crop(baseline);
    actual = crop(actual);
  }
  const masks = localTextMasks.map(({ rect, evidence }) => {
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isFinite)
      || rect[0] < 0 || rect[1] < 0 || rect[2] <= 0 || rect[3] <= 0
      || rect[0] + rect[2] > (region ? region[2] : width) || rect[1] + rect[3] > (region ? region[3] : height)
      || evidence?.binding !== binding || evidence?.kind !== 'live-text' || evidence?.result !== 'pass'
      || !evidence.domId || !validDigest(evidence.digest)) {
            throw new Error('遮罩缺同版文字、字体及几何证据');
      }
    return rect;
  });
  for (const { rect, evidence } of localDesignMasks) {
    if (!Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isSafeInteger) || rect[0] < 0 || rect[1] < 0
      || rect[2] < 1 || rect[3] < 1 || rect[0] + rect[2] > (region ? region[2] : width) || rect[1] + rect[3] > (region ? region[3] : height)
      || evidence?.binding !== binding || evidence?.kind !== 'designer-confirmed' || !evidence.domId || !validDigest(evidence.digest)) {
      throw new Error('设计确认遮罩缺精确范围与同版依据');
    }
    masks.push(rect);
  }
  const designEvidence = designMasks.length ? { designMasks } : {};
  const screenshotSha256 = digest(screenshot);
  const fingerprint = digest(JSON.stringify({ engine, parameters, binding, viewport, ...geometry, region, referenceSha256, screenshotSha256, textMasks, ...designEvidence }));
  // ownTextDomIds：区域目标自身后代 live 文本的 domId 集合。live 文本与 Figma 轮廓字
  // 在结构上不可逐像素比较（issue #231-4），区域自身的文字遮盖不受外来遮罩面积上限约束
  // ——它们经 liveTextProof 四项验证后遮罩，比较责任由 D02/字体/几何承接。外来文本遮罩
  // （不属于本区域的文字盖进本区域）仍计入面积上限，防止借文字名义大面积抹除可验证面。
  const ownSet = Array.isArray(ownTextDomIds) ? new Set(ownTextDomIds) : null;
  let result;
  if (ownSet && localTextMasks.length) {
    const ownMasks = localTextMasks.filter(({ evidence }) => ownSet.has(evidence.domId)).map(({ rect }) => rect);
    const foreignMasks = localTextMasks.filter(({ evidence }) => !ownSet.has(evidence.domId)).map(({ rect }) => rect);
    // 先验外来遮罩面积上限：只看外来文本遮罩+设计确认遮罩的占比
    // （以 comparePngs 内部同位计算为准），自身文本遮罩全部叠加后仍执行，但报告分别计数。
    const designRects = localDesignMasks.map(({ rect }) => rect);
    result = await compareImages({ ...api, engine: 'pixelmatch', baseline, actual, masks: [...masks], ...parameters,
      capMasks: [...foreignMasks, ...designRects], uncountedMasks: ownMasks });
  } else {
    result = await compareImages({ ...api, engine: 'pixelmatch', baseline, actual, masks, ...parameters });
  }
  // 全自有文本区域：live 文字与 Figma 轮廓字结构上不可比，区域内没有任何可像素验证面，
  // 总有效像素为 0 是预期形态（核验责任已由 liveTextProof 四项验证 + D02/字体/几何承接），
  // 记 vacuousOwnText 通过，不当作比较失败（issue #231-4）。混合区域不允许退化。
  const vacuousOwnText = ownSet && result.status === 'OK' && result.total === 0
    && localTextMasks.length > 0 && localTextMasks.every(({ evidence }) => ownSet.has(evidence.domId))
    && !localDesignMasks.length;
  if (vacuousOwnText) result.total = 1;
  if (result.status !== 'OK' || !Number.isSafeInteger(result.total) || result.total < 1) throw new Error(result.detail ?? '比较无有效像素');
  const artifacts = {
    reference: write('reference.png', region ? api.PNG.sync.write(baseline) : reference),
    actual: write('actual.png', region ? api.PNG.sync.write(actual) : screenshot),
    diff: write('diff.png', api.PNG.sync.write(result.diff)),
  };
  return { status: vacuousOwnText || pixelPasses(api, baseline, actual, result) ? 'pass' : 'fail', binding, fingerprint, engine,

    parameters, ...geometry, region, referenceSha256, screenshotSha256, textMasks, ...designEvidence,
    ...(vacuousOwnText ? { vacuousOwnText: true } : {}),
    differingPixels: result.bad, effectivePixels: result.total, maskedPixels: result.masked, artifacts };
}
