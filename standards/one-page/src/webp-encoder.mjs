import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { StoppedError } from './stopped.mjs';

const helper = fileURLToPath(new URL('./c-assets-image.py', import.meta.url));

export function inspectImage(mode, source, { target, forceLossless = false, python = 'python3' } = {}) {
  const args = ['svg', 'png'].includes(mode) ? [source] : [source, target, String(forceLossless)];
  const result = spawnSync(python, ['-B', helper, mode, ...args], { encoding: 'utf8', timeout: 120_000 });
  if (result.error?.code === 'ENOENT' || result.status === 3) {
    throw new StoppedError('encoder-unavailable', 'C1 需要现有 Python 3 和支持 WebP 的 Pillow，未发布素材包。');
  }
  if (result.status === 2 && mode === 'svg') return null;
  if (result.status !== 0) throw new StoppedError('image-invalid', '素材格式、像素保真或编码校验失败。');
  return JSON.parse(result.stdout);
}

/** 扫描条带背景图内烘焙的竖分隔线（2026-12-16 Lead 裁定）：不可见容器放宽的
 * 横向边界需要把分隔线当可见元素。返回 [{x, width, deviation}]（图内像素坐标）。 */
export function scanDividers(source, { python = 'python3' } = {}) {
  const result = spawnSync(python, ['-B', helper, 'dividers', source], { encoding: 'utf8', timeout: 120_000 });
  if (result.error?.code === 'ENOENT' || result.status === 3) return { dividers: [] };
  if (result.status !== 0) return { dividers: [] };
  try { return JSON.parse(result.stdout); } catch { return { dividers: [] }; }
}

/**
 * 外语图母版重采样到已批准简中成品像素宽高（2026-12-14 Lead 裁定）。
 * scaleMode 取自稿上图节点的 IMAGE 填充：FILL → cover 居中裁切；FIT → contain 居中透明垫。
 * 编码链与 inspectImage('webp') 相同（alpha 无损、非 alpha q90），产物尺寸即已批准布局像素。
 */
export function resampleImage(source, target, { width, height, scaleMode = 'FILL', python = 'python3' } = {}) {
  const mode = scaleMode === 'FIT' ? 'contain' : 'cover';
  const result = spawnSync(python, ['-B', helper, 'resample', source, target, String(width), String(height), mode], { encoding: 'utf8', timeout: 120_000 });
  if (result.error?.code === 'ENOENT' || result.status === 3) {
    throw new StoppedError('encoder-unavailable', 'E 需要现有 Python 3 和支持 WebP 的 Pillow，未发布素材包。');
  }
  if (result.status !== 0) throw new StoppedError('image-invalid', '外语图重采样失败。');
  return JSON.parse(result.stdout);
}
