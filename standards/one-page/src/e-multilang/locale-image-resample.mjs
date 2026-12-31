import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
import { byteDigest } from '../handoff-check.mjs';
import { resampleImage } from '../webp-encoder.mjs';
import { need } from './e-check.mjs';

// 外语变体图重采样（2026-12-14 Lead 裁定，回 report z2ilgok09vgq4idm4nbf32a9）：
// 页面框是稿上定的，变体只是同一张图的高分辨率母版；以设计稿为准，不要求设计师重做。
// 但 verifyLocaleImage 硬闸语义不放宽——外语图必须与已批准简中图像素宽高相同。
// 因此重采样发生在导出环节：外语变体导出后，按该图节点在 Figma 里的 scaleMode
// 重采样到简中成品的像素宽高。FILL 用 cover 居中裁切，FIT 用 contain，没有 scaleMode 按 FILL。
// 布局不动，P 预算也不会被 2800×910 / 3840×1024 母版膨胀。
//
// 纵横比阈值：FILL（含缺省 cover 裁切）严格保留 1% 拦断（SKILL.md Lead 裁定，防止 10:1 图
// 进 1:1 框静默裁掉 90% 内容）；仅 FIT（contain 居中缩放、零裁切）允许 >1% 按实例框重采样。
export const LOCALE_IMAGE_ASPECT_TOLERANCE = 0.01;

/** 目标像素宽高是否与已批准简中成品一致 */
export function matchesBasePixels(base, next) {
  return Boolean(base && next && base.width === next.width && base.height === next.height);
}

/** 纵横比偏差（像素比），无有限值返回 null */
export function aspectDeviation(base, next) {
  const bw = base?.width, bh = base?.height, nw = next?.width, nh = next?.height;
  if (![bw, bh, nw, nh].every((value) => Number.isFinite(value) && value > 0)) return null;
  return Math.abs(nw / nh - bw / bh) / (bw / bh);
}

/** 稿上节点的 IMAGE 填充 scaleMode：节点自身 fills 优先，子树内首个 IMAGE 填充兜底，无则 FILL */
export function imageScaleMode(node) {
  const scan = (item) => {
    if (!item || typeof item !== 'object') return null;
    const fills = item.style?.fills ?? item.fills;
    if (Array.isArray(fills)) {
      const image = fills.find((fill) => fill?.type === 'IMAGE' && fill?.visible !== false);
      if (image?.scaleMode) return image.scaleMode;
    }
    if (Array.isArray(item.children)) {
      for (const child of item.children) {
        const found = scan(child);
        if (found) return found;
      }
    }
    return null;
  };
  return scan(node) ?? 'FILL';
}

/**
 * 按需重采样单张外语导出图。
 * 与简中像素一致 → 原样返回 verify 路径；不一致且（FIT 或偏差 ≤1%）→ 按 scaleMode 重采样到实例框，
 * 产物内容寻址 assets/rs-<sha256>.webp；FILL/default 偏差 >1%、尺寸非法或无母版原件返回 null 拦下。
 * 返回 { path, resampled } ；resampled 为 null 表示未动。
 */
export function resampleLocaleImage({ root, base, next, scaleMode, options = {} }) {
  if (matchesBasePixels(base, next)) return { path: next.path, resampled: null };
  const deviation = aspectDeviation(base, next);
  if (deviation === null) return { path: null, resampled: null };
  const fit = scaleMode === 'FIT' ? 'contain' : 'cover';
  if (fit !== 'contain' && deviation > LOCALE_IMAGE_ASPECT_TOLERANCE) return { path: null, resampled: null };
  // 母版 PNG 原件是唯一可靠的重采样来源；svg 或缺原件时不能缩放，保持原判（verify 拦截）。
  if (!next.original?.path || !existsSync(join(root, next.original.path))) return { path: null, resampled: null };
  const width = base.width, height = base.height;
  const tmp = mkdtempSync(join(tmpdir(), 'locale-rs-'));
  try {
    const staging = join(tmp, 'out.webp');
    const image = resampleImage(join(root, next.original.path), staging, { width, height, scaleMode, python: options.python });
    need(image.width === width && image.height === height, '外语图重采样产物尺寸异常');
    const bytes = readFileSync(staging);
    const path = 'assets/rs-' + byteDigest(bytes) + '.webp';
    const target = join(root, path);
    if (!existsSync(target)) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx' });
    }
    const resampled = { path, width, height, bytes: bytes.length, sha256: byteDigest(bytes),
      source: next.path, scaleMode: scaleMode === 'FIT' ? 'FIT' : 'FILL', fit,
      targetBox: base.box ? { w: base.box.w, h: base.box.h } : null,
      aspectDeviation: Math.round(deviation * 1e6) / 1e6, lossless: image.lossless, meanAbsoluteError: image.meanAbsoluteError };
    return { path, resampled };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * 重采样完成后清理不再被引用的母版导出文件（webp 与 retained 原件），避免 P 预算膨胀。
 * 引用口径：E 全程出口只用 resampled 路径；cn 成品文件的 sha 在元数据内受保护，不在此删除范围
 * （母版 path 与 cn 成品同路径说明字节一致、根本不会触发重采样，天然不在删除名单）。
 * 其它未被重采样的外语导出（同尺寸的组件集变体）仍引用各自文件，不受影响。
 */
export function pruneSupersededMasters({ root, exports, used, protected: protectedPaths }) {
  // 受保护路径（已批准 cn 成品清单 meta.files / 基础语言 manifest 引用的文件）不在
  // 删除范围——master 重采样后外语引用 rs- 副本，但母版文件本身可能仍是已批准成品
  // 的一部分（组件集变体母版在 C1/C2 已全量导出并入清单），删了就是「批准成品被改动」。
  const guarded = new Set([...(protectedPaths ?? [])].map((p) => String(p).replace(/^page\//, '')));
  const referenced = new Set();
  for (const asset of exports) {
    if (asset.resampled) continue;
    if (asset.path) referenced.add(asset.path);
    if (asset.original?.path) referenced.add(asset.original.path);
  }
  const removed = [];
  for (const asset of exports) {
    if (!asset.resampled) continue;
    for (const path of [asset.path, asset.original?.path].filter(Boolean)) {
      if (!referenced.has(path) && !guarded.has(path) && existsSync(join(root, path))) {
        rmSync(join(root, path), { force: true });
        removed.push(path);
      }
    }
    asset.supersededBy = asset.resampled.path;
  }
  return removed;
}
