import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveModule } from '../../../stop1-figma-pixel/tool/src/resolve-playwright.mjs';

export const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const require = createRequire(import.meta.url);

function tryResolve(name) {
  try { return resolveModule(name); } catch { return null; }
}

export const playwrightPath = tryResolve('playwright-core');
export const pngjsPath = tryResolve('pngjs');
export const hasPlaywright = Boolean(playwrightPath);
export const hasPngjs = Boolean(pngjsPath);

export function loadPngClass() {
  return pngjsPath ? require(pngjsPath).PNG : null;
}

export function skipWithoutPlaywright() {
  return hasPlaywright ? false : '需要本地 playwright-core / Chromium（CI 未安装）';
}

export function skipWithoutPngjs() {
  return hasPngjs ? false : '需要本地 pngjs（CI 未安装 stop1-figma-pixel/tool 依赖）';
}

export function skipWithoutLocalFixtures(...relPaths) {
  const missing = relPaths.find((rel) => !existsSync(join(repoRoot, rel)));
  return missing ? `需要本地实测产物（未入库）：${missing}` : false;
}

export function combineSkip(...reasons) {
  return reasons.find(Boolean) || false;
}

export function ensureTmpDir(...parts) {
  const dir = join(repoRoot, '_tmp', ...parts);
  mkdirSync(dir, { recursive: true });
  return dir;
}
