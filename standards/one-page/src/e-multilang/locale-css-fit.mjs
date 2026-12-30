// 外语排版适配链政策（2026-12-13 用户决定，规范见 ef-multilanguage-plan §2 与
// 各 skill DESIGN.md localeFitPolicy）：
// 第 0 步 设计上限撑大——容器链上有 maxWidth/maxHeight 的按上限撑，没有的保持设计盒；
// 第 1 步 semantic-wrap 换行（仅折行空间有效的场景）；
// 第 2 步 letter-spacing 收紧 0.02em（保守：拉丁 CJK 混排在 -0.02em 字形不粘连、
//   11px 小字绝对值 -0.22px 仍可辨；上限 -0.06em 留给人工锁，自动链只用一档）；
// 第 3 步字号缩放（沿用既有底线 max(.75, 12/fontPx)：12px 是中文正文可读经验下限，
//   .75 防止大标题缩到失真）。四步耗尽仍溢出才停下来报人。
export const FIT_POLICY = Object.freeze({
  letterSpacingStepEm: 0.02,
  letterSpacingMaxEm: 0.06,
  fontScaleFloorPx: 12,
  captionScaleFloorPx: 10,
  fontScaleFloorRatio: 0.75,
});

export const SLOT_KIND = Object.freeze({
  UNBOUNDED_WRAP: 'unbounded-wrap',
  HARD_SINGLE_LINE: 'hard-single-line',
  STANDARD: 'standard',
});

const SLOT_KINDS = new Set(Object.values(SLOT_KIND));
const HARD_SINGLE_LINE_NAME = /(?:^|\/)(?:btn|button|badge|tag|pill|nav|tab)(?:\/|$)/i;
const UNBOUNDED_WRAP_NAME = /(?:^|\/)(?:desc|description|body|note|intro|summary|caption)(?:\/|$)|(?:说明|說明|描述|正文|备注|備註|简介|簡介|摘要)/i;

export function classifyTypographySlot(row) {
  const declared = row?.slotKind;
  if (typeof declared === 'string' && SLOT_KINDS.has(declared)) return declared;
  const rawName = String(row?.name || '').replace(/@[^/\s]*/g, '').trim();
  if (row?.rotated === true || row?.insideBtn === true || row?.hardSingleLine === true || row?.singleLine === true
    || ['btn', 'nav', 'tab'].includes(row?.role) || row?.parentRole === 'nav'
    || HARD_SINGLE_LINE_NAME.test(rawName)) {
    return SLOT_KIND.HARD_SINGLE_LINE;
  }
  if (row?.unboundedHeight === true || row?.layoutSizingVertical === 'HUG'
    || row?.fontGeometry?.autoResize === 'HEIGHT' || row?.autoResize === 'HEIGHT'
    || (row?.descriptionSlot === true && row?.ceiling?.h == null && row?.maxLines == null)
    || UNBOUNDED_WRAP_NAME.test(rawName)) {
    return SLOT_KIND.UNBOUNDED_WRAP;
  }
  return SLOT_KIND.STANDARD;
}

export function readableFloorPxForEnd(end) {
  return end === 'mobile' ? 10 : 12;
}

function lockKeyValue(value) {
  if (value == null) return null;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    if (typeof value.key === 'string' || typeof value.key === 'number') return String(value.key);
    try { return JSON.stringify(value); } catch { return null; }
  }
  return null;
}

export function groupLockKey(row) {
  const end = row?.end ?? '';
  const candidates = [
    ['groupLock', row?.groupLock],
    ['switchGroup', row?.switchGroup ?? row?.parentSwitchId],
    ['navColumnGroup', row?.navColumnGroup],
    ['cardRowGroup', row?.cardRowGroup],
  ];
  for (const [kind, candidate] of candidates) {
    const value = lockKeyValue(candidate);
    if (value != null && value !== '') return kind + ':' + end + ':' + value;
  }
  return null;
}

// 盒子上限：节点自身与其祖先链 layout.maxWidth/maxHeight 中取最接近的一层
// （就近原则：外层上限约束整框，内层直接约束文本盒）。只认比设计盒大的上限，
// 比设计盒小的上限与设计稿矛盾，忽略并由溢出核验兜底。
export function boxCeiling(node, byId) {
  if (!node) return null;
  const chain = [node, ...(node.ancestorIds ?? []).map((id) => byId?.get(id)).filter(Boolean)];
  let maxW = null, maxH = null;
  for (const entry of chain) {
    if (maxW == null && Number.isFinite(entry.layout?.maxWidth)) maxW = entry.layout.maxWidth;
    if (maxH == null && Number.isFinite(entry.layout?.maxHeight)) maxH = entry.layout.maxHeight;
    if (maxW != null && maxH != null) break;
  }
  const w = node.box?.w;
  const h = node.box?.h;
  const out = {};
  if (maxW != null && Number.isFinite(w) && maxW > w) out.w = maxW;
  if (maxH != null && Number.isFinite(h) && maxH > h) out.h = maxH;
  return Object.keys(out).length ? out : null;
}

export function localeSelector(tag, id) {
  if (!/^[a-zA-Z-]+$/.test(tag) || !/^[\w-]+$/.test(id)) throw new Error('非法本地化样式锚点');
  return 'html:lang(' + tag + ') #' + id;
}

export function fitGroups(rows) {
  const groups = new Map();
  for (const row of rows) {
    // 同组同尺（Wave 2-C）：显式组锁优先跨卡/跨轮播/跨导航列成组；
    // 其次保持既有对称分栏 splitGroup；最后回退原有布局分组。
    const locked = groupLockKey(row);
    const key = locked != null
      ? JSON.stringify(['lock', locked])
      : row.splitGroup
        ? JSON.stringify(['split', row.end, row.splitGroup.key, row.splitGroup.band])
        : JSON.stringify([row.end, row.screen, row.parent, row.role,
          classifyTypographySlot(row) === SLOT_KIND.HARD_SINGLE_LINE ? 'hard' : 'other']);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function minimumScale(row) {
  if (!Number.isFinite(row.fontPx) || row.fontPx <= 0) throw new Error('缺文字实测字号：' + row.id);
  // 字号底线（2026-12-13 用户决定）：正文与标题（设计字号 ≥12px）沿用绝对 12px 底线
  // 与 .75 比例底线的较严者，行为与既有口径完全一致；设计稿本身就小于 12px 的
  // 小字caption（真实稿子存在 11.4px 按钮小字）若沿用 12px 绝对底线将永远缩不动，
  // 此类行绝对底线降为 10px——10px 是拉丁/CJK UI 小字的可读下限，且比例底线 .75
  // 仍是主导约束（11.4px 设计最多缩到 10px，约 12% 余量）。三步用尽仍写不下才停。
  // 绝对底线按容器缩放折回（zoomRatio = 成品字号/清单原字号；内嵌缩放的设计小字
  // 若按全尺寸底线判会永远缩不动——真实稿弹窗按钮缩放 0.66×，其 caption 成品字号
  // 9.34px，10px 全尺寸底线 = floor 1.07 锁死；折回后 floor = 10×0.66/9.34 = 0.707，
  // 比例底线 .75 起主导作用，保留缩放余地）。
  const zoomRatio = Number.isFinite(row.zoomRatio) && row.zoomRatio > 0 ? row.zoomRatio : 1;
  const slotKind = classifyTypographySlot(row);
  const end = row.end;
  const absoluteFloor = slotKind === SLOT_KIND.HARD_SINGLE_LINE && ['mobile', 'pc', 'desktop'].includes(end)
    ? readableFloorPxForEnd(end) * zoomRatio
    : (row.fontPx / zoomRatio >= FIT_POLICY.fontScaleFloorPx ? FIT_POLICY.fontScaleFloorPx : FIT_POLICY.captionScaleFloorPx) * zoomRatio;
  return Math.max(FIT_POLICY.fontScaleFloorRatio, absoluteFloor / row.fontPx);
}

export function fitGroup(group) {
  const broken = group.filter((row) => row.overflow || (row.occluded && row.occludedOutsideRects > 0));
  if (!broken.length) return [];
  if (group.some((row) => row.locked)) throw new Error('排版组包含手调锁定对象：' + group.map((row) => row.id).join(', '));
  const scale = Math.max(...group.map(minimumScale));
  if (scale >= 1) {
    throw new Error('排版组不能在字号底线内缩小：' + group.map((row) => row.id).join(', '));
  }
  return group.map(({ id, fontPx }) => ({ id, scale, originalPx:fontPx }));
}

// issue #379：C2 对非旋转单行非 flex 文本输出 width:max-content + margin-left 左锚，
// 译文比设计盒宽时盒模型纯向右撑大、视觉中心右偏；测量端需按原设计盒中心判定
// centerBreach，并在 max-content 撑大且 hug 方向为 both/left 时报告 alignDrift 驱动
// box-grow 补偿居中。纯几何函数，无 DOM 依赖。
export function evaluateAlignDrift({ row, box, ink, visualUnit }) {
  const designW = Number.isFinite(row?.box?.w) && row.box.w > 0 && Number.isFinite(visualUnit) && visualUnit > 0
    ? row.box.w * visualUnit : null;
  const unpositionedByOverride = !row?.grown && !row?.flexAuto && !row?.flexPushRow
    && !row?.rotated && !row?.locked && !row?.variantPositioned;
  const maxContentExpanded = Boolean(unpositionedByOverride && designW != null
    && Number.isFinite(box?.width) && box.width > designW + 1);
  const centerBreach = (() => {
    if (row?.hug?.direction !== 'both' || row?.hug?.maxWidth == null) return false;
    const inkCx = (ink.left + ink.right) / 2;
    const boxCx = maxContentExpanded ? box.x + designW / 2 : box.x + box.width / 2;
    const half = row.hug.maxWidth * visualUnit / 2;
    return inkCx - boxCx !== 0 && Math.abs(inkCx - boxCx) > 1
      && (ink.width / 2 + Math.abs(inkCx - boxCx)) > half + 1;
  })();
  const alignDrift = (() => {
    if (!maxContentExpanded) return false;
    if (row?.hug?.direction !== 'both' && row?.hug?.direction !== 'left') return false;
    const driftPx = row.hug.direction === 'both' ? (box.width - designW) / 2 : (box.width - designW);
    return driftPx > 1;
  })();
  return { maxContentExpanded, centerBreach, alignDrift };
}

export function readLocaleLocks(css, tag, rows) {
  const starts = [...css.matchAll(/\/\* localeOverrides:start \*\//g)];
  const ends = [...css.matchAll(/\/\* localeOverrides:end \*\//g)];
  if (!starts.length && !ends.length) return [];
  if (starts.length !== 1 || ends.length !== 1 || starts[0].index >= ends[0].index) throw new Error('localeOverrides 边界不完整');
  const body = css.slice(starts[0].index + starts[0][0].length, ends[0].index).trim();
  const locks = [];
  let remaining = body;
  while (remaining) {
    const match = /^html:lang\(([a-zA-Z-]+)\) #([\w-]+)\s*\{([^{}]+)\}/.exec(remaining);
    if (!match) throw new Error('localeOverrides 只接受精确语言与对象锚点');
    if (match[1] === tag) {
      if (!rows.some((row) => row.id === match[2]) || locks.includes(match[2])) throw new Error('localeOverrides 含未知或重复对象：' + match[2]);
      locks.push(match[2]);
    }
    remaining = remaining.slice(match[0].length).trim();
  }
  return locks;
}
