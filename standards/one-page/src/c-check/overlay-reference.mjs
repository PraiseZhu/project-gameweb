// issue #251：弹窗参考合成。Figma 弹窗参考图是弹层帧整帧（通常半透明背景遮罩 +
// 不透明内容），浏览器截图是「底层页面 + 60% 黑遮罩 + 弹层内容」。C3 按锁定规则
// 合成期望图：截弹层打开前的底层页面截图作为唯一实测底，叠上遮罩/实底，再按
// PNG alpha 合成 Figma 参考图。全屏弹窗（overlay-fullscreen）底层是 CSS 不透明
// 实底 #0a0b10（与设计实底同规则），不看底层页面；普通弹窗底层页面统一乘 0.4
// （rgba(0,0,0,.6) 遮罩的等价合成）。
// 合成输入全部可追溯：Figma 参考图 sha256（references.json 锁定）、底层截图
// sha256、放置坐标与 fullscreen 判定，全部写进 D04 证据 detail。

import { createRequire } from 'node:module';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

export const OVERLAY_COMPOSITE_RULE = Object.freeze({
  version: 'overlay-composite/v1',
  scrim: Object.freeze({ rgb: [0, 0, 0], alpha: 0.6 }),
  fullscreenBackdrop: Object.freeze([0x0a, 0x0b, 0x10]),
});

function loadPng() {
  const path = resolveModule('pngjs');
  return createRequire(path)(path).PNG;
}

const dim = (value) => Math.round(value * (1 - OVERLAY_COMPOSITE_RULE.scrim.alpha));

/**
 * 合成期望的弹窗打开态视口截图。
 * @param baseScreenshot 底层页面（弹层未开）整视口截图 PNG bytes（非 fullscreen 必需）
 * @param overlayPng Figma 弹窗参考图 PNG bytes（尺寸 = 视口）
 * @param placement { x, y } 参考图在视口内的放置坐标（布局居中后的整数落点）
 * @param fullscreen 是否 overlay-fullscreen（实底 #0a0b10，不需要底层截图）
 */
export function compositeOverlayReference({ baseScreenshot, overlayPng, placement, viewport, fullscreen }) {
  if (![viewport?.width, viewport?.height].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new Error('弹窗合成缺整数视口尺寸');
  }
  if (![placement?.x, placement?.y].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw new Error('弹窗合成缺整数放置坐标');
  }
  const PNG = loadPng();
  const overlay = PNG.sync.read(overlayPng);
  if (overlay.width > viewport.width || overlay.height > viewport.height) throw new Error('弹窗参考图越出视口');
  if (placement.x + overlay.width > viewport.width || placement.y + overlay.height > viewport.height) {
    throw new Error('弹窗参考图放置越出视口');
  }
  let canvas;
  if (fullscreen) {
    canvas = new PNG({ width: viewport.width, height: viewport.height });
    const [r, g, b] = OVERLAY_COMPOSITE_RULE.fullscreenBackdrop;
    for (let index = 0; index < canvas.width * canvas.height; index += 1) {
      const at = index * 4;
      canvas.data[at] = r;
      canvas.data[at + 1] = g;
      canvas.data[at + 2] = b;
      canvas.data[at + 3] = 255;
    }
  } else {
    if (!baseScreenshot?.length) throw new Error('非全屏弹窗合成缺底层页面截图');
    canvas = PNG.sync.read(baseScreenshot);
    if (canvas.width !== viewport.width || canvas.height !== viewport.height) {
      throw new Error('底层页面截图尺寸与视口不符');
    }
    for (let index = 0; index < canvas.width * canvas.height; index += 1) {
      const at = index * 4;
      canvas.data[at] = dim(canvas.data[at]);
      canvas.data[at + 1] = dim(canvas.data[at + 1]);
      canvas.data[at + 2] = dim(canvas.data[at + 2]);
      canvas.data[at + 3] = 255;
    }
  }
  // Figma 直出 PNG 是非预乘 alpha：over 合成 C = Cs + Cd·(1-αs)，按通道取整。
  // 与浏览器合成器的逐像素误差在阈值 0.1 / 6% 容差内（像素比对沿用 sec 口径）。
  for (let row = 0; row < overlay.height; row += 1) {
    for (let column = 0; column < overlay.width; column += 1) {
      const source = (row * overlay.width + column) * 4;
      const alpha = overlay.data[source + 3] / 255;
      if (alpha === 0) continue;
      const target = ((placement.y + row) * canvas.width + placement.x + column) * 4;
      if (alpha === 1) {
        canvas.data[target] = overlay.data[source];
        canvas.data[target + 1] = overlay.data[source + 1];
        canvas.data[target + 2] = overlay.data[source + 2];
        canvas.data[target + 3] = 255;
      } else {
        const inverse = 1 - alpha;
        for (let channel = 0; channel < 3; channel += 1) {
          canvas.data[target + channel] = Math.round(overlay.data[source + channel] * alpha + canvas.data[target + channel] * inverse);
        }
        canvas.data[target + 3] = 255;
      }
    }
  }
  return PNG.sync.write(canvas);
}

/**
 * 弹窗布局的期望放置坐标：overlay 全视口 grid 居中（宽方向必然居中，
 * 高方向普通弹窗居中、全屏弹窗顶锚拉伸）。返回整数落点。
 */
export function overlayPlacement({ frameWidth, frameHeight, viewport, fullscreen }) {
  const x = Math.round((viewport.width - frameWidth) / 2);
  const y = fullscreen ? 0 : Math.round((viewport.height - frameHeight) / 2);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}
