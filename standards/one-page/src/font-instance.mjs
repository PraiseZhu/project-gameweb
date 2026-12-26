/**
 * 可变字体命名实例解析（纯函数，无 I/O）。
 * 只消费 C1 已选定同一资源经 inspectFontBytes 得到的身份；
 * 不按字形宽度反推轴值，不搜索其他资源。
 */

export class FontInstanceError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = 'FontInstanceError';
    this.code = code;
    this.detail = detail;
  }
}

export function normalizeFontInstanceName(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s_\-.]+/gu, '');
}

function fixedToNumber(value) {
  return typeof value === 'number' ? value / 65536 : Number.NaN;
}

function roundCoord(value) {
  return Number(value.toFixed(6));
}

export function formatVariationValue(value) {
  if (!Number.isFinite(value)) throw new FontInstanceError('FONT_INSTANCE_INVALID', '可变字体轴坐标非有限值：' + value);
  const normalized = Math.abs(value) < 1e-9 ? 0 : Number(value.toFixed(6));
  return String(normalized);
}

export function variationSettingsOf(axes) {
  return Object.entries(axes)
    .map(([tag, value]) => JSON.stringify(tag) + ' ' + formatVariationValue(value))
    .join(', ');
}

export function parseVariationSettings(value) {
  const out = {};
  const text = String(value ?? '').trim();
  if (!text || text === 'normal') return out;
  const re = /(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9 ]{4}))\s+(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/gi;
  let match;
  let consumed = 0;
  while ((match = re.exec(text))) {
    const tag = match[1] ?? match[2] ?? match[3];
    const number = Number(match[4]);
    if (!tag || tag.length !== 4 || !Number.isFinite(number)) continue;
    out[tag] = number;
    consumed += 1;
  }
  if (!consumed && text !== 'normal') {
    // 计算样式也可能是无引号 tag 与数字的组合，上面的正则兼容；仍解析失败时返回空。
    return {};
  }
  return out;
}

export function sameVariationAxes(expected, actual, tolerance = 0.01) {
  const left = expected ?? {};
  const right = actual ?? {};
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    if (leftKeys[i] !== rightKeys[i]) return false;
    const l = Number(left[leftKeys[i]]);
    const r = Number(right[rightKeys[i]]);
    if (!Number.isFinite(l) || !Number.isFinite(r) || Math.abs(l - r) > tolerance) return false;
  }
  return true;
}

function axisEntries(identity) {
  const axes = identity?.axes;
  if (!axes || typeof axes !== 'object') return [];
  return Object.entries(axes).map(([tag, axis]) => ({
    tag,
    min: Number(axis?.min),
    default: Number(axis?.default),
    max: Number(axis?.max),
  }));
}

function validateAxes(axes, tags) {
  for (const axis of axes) {
    if (!Number.isFinite(axis.min) || !Number.isFinite(axis.default) || !Number.isFinite(axis.max)
      || !(axis.min <= axis.default && axis.default <= axis.max)) {
      throw new FontInstanceError('FONT_INSTANCE_INVALID', 'fvar 轴范围无效：' + axis.tag);
    }
  }
  const all = Object.fromEntries(tags.map((tag) => [tag, axes.find((axis) => axis.tag === tag)]));
  return all;
}

function instanceCoords(instance, axisList) {
  const out = {};
  for (const axis of axisList) {
    const raw = instance?.coordinates?.[axis.tag];
    const value = typeof raw === 'number' ? fixedToNumber(raw) : instance?.coordsByTag?.[axis.tag];
    if (!Number.isFinite(value)) {
      throw new FontInstanceError('FONT_INSTANCE_INVALID', '命名实例缺少轴坐标：' + axis.tag);
    }
    if (value < axis.min || value > axis.max) {
      throw new FontInstanceError('FONT_INSTANCE_INVALID', '命名实例轴坐标越界：' + axis.tag + '=' + value);
    }
    out[axis.tag] = value;
  }
  return out;
}

function sourceWeight(text) {
  const weight = Number(text?.fontWeight);
  return Number.isFinite(weight) ? weight : null;
}

function weightMatches(instanceValue, source, wghtAxis) {
  if (!wghtAxis || source == null) return true;
  if (!Number.isFinite(instanceValue)) return false;
  return Math.abs(instanceValue - source) <= 0.01;
}

function instanceStyleNames(instance) {
  const names = [];
  for (const value of [instance.subfamilyName, ...(instance.aliases ?? []), ...(instance.localizedNames ?? []).map((row) => row.value)]) {
    const normalized = normalizeFontInstanceName(value);
    if (normalized && !names.includes(normalized)) names.push(normalized);
  }
  return names;
}

function instancePostScriptNames(instance) {
  const names = [];
  for (const value of [instance.postScriptName, ...(instance.postScriptAliases ?? []), ...(instance.localizedPostScriptNames ?? []).map((row) => row.value)]) {
    if (typeof value === 'string' && value.trim() && !names.includes(value.trim())) names.push(value.trim());
  }
  return names;
}

function styleMatches(instance, style) {
  const wanted = normalizeFontInstanceName(style);
  if (!wanted) return false;
  return instanceStyleNames(instance).includes(wanted);
}

function knownFamilyPrefixes(identity, text) {
  const prefixes = [];
  for (const family of [identity?.family, text?.fontFamily, identity?.fullName]) {
    if (typeof family !== 'string' || !family.trim()) continue;
    const stripped = family.trim().replace(/\s+/gu, '');
    if (stripped && !prefixes.some((item) => item.toLowerCase() === stripped.toLowerCase())) prefixes.push(stripped);
  }
  // 长前缀优先，避免短族名误切。
  return prefixes.sort((left, right) => right.length - left.length);
}

function subfamilyFromPostScript(ps, identity, text) {
  const value = String(ps ?? '').trim();
  if (!value) return null;
  for (const prefix of knownFamilyPrefixes(identity, text)) {
    if (!value.toLowerCase().startsWith(prefix.toLowerCase() + '-')) continue;
    const rest = value.slice(prefix.length + 1);
    if (!rest) continue;
    return rest;
  }
  return null;
}

function matchByStyle(instances, text, axisList, wghtAxis) {
  const matches = instances.filter((instance) => styleMatches(instance, text.fontStyle));
  if (!matches.length) return { status: 'none', matches: [] };
  const source = sourceWeight(text);
  const withCoords = matches.map((instance) => ({ instance, coords: instanceCoords(instance, axisList) }));
  if (source != null && wghtAxis) {
    const weightOk = withCoords.filter(({ coords }) => weightMatches(coords.wght, source, wghtAxis));
    if (!weightOk.length) {
      throw new FontInstanceError('FONT_INSTANCE_WEIGHT_MISMATCH',
        '字体样式匹配到命名实例，但实例 wght 与源字重不一致：' + text.fontStyle + ' / ' + source,
        { matches: matches.map((item) => ({ subfamilyNameID: item.subfamilyNameID, postScriptName: item.postScriptName })) });
    }
    if (weightOk.length > 1) {
      throw new FontInstanceError('FONT_INSTANCE_AMBIGUOUS',
        '字体样式与字重匹配到多个命名实例，无法唯一解析：' + text.fontStyle,
        { matches: weightOk.map(({ instance }) => ({ subfamilyNameID: instance.subfamilyNameID, postScriptName: instance.postScriptName })) });
    }
    return { status: 'matched', instance: weightOk[0].instance, coords: weightOk[0].coords };
  }
  if (withCoords.length > 1) {
    throw new FontInstanceError('FONT_INSTANCE_AMBIGUOUS',
      '字体样式匹配到多个命名实例，无法唯一解析：' + text.fontStyle,
      { matches: withCoords.map(({ instance }) => ({ subfamilyNameID: instance.subfamilyNameID, postScriptName: instance.postScriptName })) });
  }
  return { status: 'matched', instance: withCoords[0].instance, coords: withCoords[0].coords };
}

function matchByPostScriptFull(instances, text, axisList) {
  const ps = String(text?.fontPostScriptName ?? '').trim();
  if (!ps) return { status: 'none', matches: [] };
  const matches = instances.filter((instance) => instancePostScriptNames(instance).includes(ps));
  return { status: matches.length ? 'matched' : 'none', matches };
}

function validateCandidate(instance, axisList, text, wghtAxis) {
  const coords = instanceCoords(instance, axisList);
  const source = sourceWeight(text);
  if (source != null && wghtAxis && !weightMatches(coords.wght, source, wghtAxis)) {
    throw new FontInstanceError('FONT_INSTANCE_WEIGHT_MISMATCH',
      '命名实例 wght 与源字重不一致：' + String(text?.fontStyle ?? text?.fontPostScriptName ?? '') + ' / ' + source,
      { subfamilyNameID: instance.subfamilyNameID, postScriptName: instance.postScriptName });
  }
  return coords;
}

export function resolveFontInstance({ identity, resource = null, text = {}, faceFamily = null } = {}) {
  const sourceText = faceFamily && !text.fontFamily ? { ...text, fontFamily: faceFamily } : text;
  if (!identity || typeof identity !== 'object') {
    return { applied: false, mode: 'css', source: 'no-identity', variationSettings: '', css: '', axes: {}, instance: null };
  }
  if (resource?.sha256 && identity.sha256 && resource.sha256 !== identity.sha256) {
    throw new FontInstanceError('FONT_INSTANCE_RESOURCE_MISMATCH', '字体身份与 C1 已选资源摘要不一致');
  }
  if (identity.fvarCorrupt) {
    throw new FontInstanceError('FONT_INSTANCE_INVALID', 'fvar 表损坏，无法解析可变字体轴');
  }
  if (identity.ok === false) {
    throw new FontInstanceError('FONT_INSTANCE_INVALID', '字体身份无效，无法解析命名实例');
  }
  const axes = axisEntries(identity);
  const axisMap = validateAxes(axes, axes.map((axis) => axis.tag));
  const axisList = axes.map((axis) => axisMap[axis.tag]);
  const wghtAxis = axisList.some((axis) => axis.tag === 'wght');
  const multiAxis = axisList.some((axis) => axis.tag !== 'wght');
  if (!multiAxis) {
    // 静态字体与仅 wght 可变字体保留既有 CSS（@font-face 描述符 + font-weight）。
    return {
      applied: false,
      mode: 'css',
      source: 'css',
      variationSettings: '',
      css: '',
      axes: Object.fromEntries(axisList.map((axis) => [axis.tag, axis.default])),
      instance: null,
    };
  }
  const named = Array.isArray(identity.namedInstances) ? identity.namedInstances : [];
  const instances = named.map((instance) => instance);

  let chosen = null;
  let chosenCoords = null;
  let source = 'default';

  const psFull = matchByPostScriptFull(instances, sourceText, axisList);
  if (psFull.matches.length > 1) {
    throw new FontInstanceError('FONT_INSTANCE_AMBIGUOUS', '完整 PostScript 名匹配到多个命名实例：' + sourceText.fontPostScriptName,
      { matches: psFull.matches.map((item) => ({ subfamilyNameID: item.subfamilyNameID, postScriptName: item.postScriptName })) });
  }
  let styleResult = { status: 'none', matches: [] };
  if (sourceText.fontStyle) styleResult = matchByStyle(instances, sourceText, axisList, wghtAxis);

  if (psFull.matches.length === 1) {
    const psInstance = psFull.matches[0];
    const psCoords = validateCandidate(psInstance, axisList, sourceText, wghtAxis);
    if (styleResult.status === 'matched' && styleResult.instance !== psInstance) {
      throw new FontInstanceError('FONT_INSTANCE_CONFLICT', 'PostScript 名与字体样式指向不同命名实例，无法唯一解析',
        { postScriptName: sourceText.fontPostScriptName, fontStyle: sourceText.fontStyle });
    }
    chosen = psInstance;
    chosenCoords = psCoords;
    source = 'postscript';
  } else if (styleResult.status === 'matched') {
    chosen = styleResult.instance;
    chosenCoords = styleResult.coords;
    source = 'style';
  } else if (!sourceText.fontStyle && sourceText.fontPostScriptName) {
    const sub = subfamilyFromPostScript(sourceText.fontPostScriptName, identity, sourceText);
    if (sub) {
      const wanted = normalizeFontInstanceName(sub);
      const matches = instances.filter((instance) => instanceStyleNames(instance).includes(wanted));
      if (matches.length > 1) {
        const withCoords = matches.map((instance) => ({ instance, coords: instanceCoords(instance, axisList) }));
        const sourceW = sourceWeight(sourceText);
        const ok = sourceW != null && wghtAxis
          ? withCoords.filter(({ coords }) => weightMatches(coords.wght, sourceW, wghtAxis))
          : withCoords;
        if (ok.length === 1) {
          chosen = ok[0].instance;
          chosenCoords = ok[0].coords;
          source = 'postscript-subfamily';
        } else {
          throw new FontInstanceError('FONT_INSTANCE_AMBIGUOUS', 'PostScript 子名匹配到多个命名实例：' + sourceText.fontPostScriptName);
        }
      } else if (matches.length === 1) {
        chosen = matches[0];
        chosenCoords = validateCandidate(chosen, axisList, sourceText, wghtAxis);
        source = 'postscript-subfamily';
      }
    }
  }

  if (!chosen) {
    // 多轴且没有命名的合法依据：fvar 默认值 + 合法源 weight。
    chosenCoords = {};
    for (const axis of axisList) chosenCoords[axis.tag] = axis.default;
    const wght = axisList.find((axis) => axis.tag === 'wght');
    const source = sourceWeight(sourceText);
    if (wght && source != null && source >= wght.min && source <= wght.max) chosenCoords.wght = source;
  }

  const validated = {};
  for (const axis of axisList) {
    const value = chosenCoords[axis.tag];
    if (!Number.isFinite(value) || value < axis.min || value > axis.max) {
      throw new FontInstanceError('FONT_INSTANCE_INVALID', '轴坐标非有限或越界：' + axis.tag + '=' + value);
    }
    validated[axis.tag] = roundCoord(value);
  }
  const variationSettings = variationSettingsOf(validated);
  return {
    applied: true,
    mode: 'variation',
    source,
    variationSettings,
    css: 'font-variation-settings:' + variationSettings + ';',
    axes: validated,
    instance: chosen ? {
      subfamilyNameID: chosen.subfamilyNameID,
      subfamilyName: chosen.subfamilyName ?? null,
      postScriptNameID: chosen.postScriptNameID ?? null,
      postScriptName: chosen.postScriptName ?? null,
    } : null,
  };
}

/**
 * 按当前目标状态返回可接受的族名别名（纯函数）。
 */
export function familyAliasesForResource({ identity } = {}) {
  const aliases = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed && !aliases.includes(trimmed)) aliases.push(trimmed);
  };
  if (!identity || typeof identity !== 'object') return aliases;
  add(identity.family);
  for (const alias of Array.isArray(identity.familyAliases) ? identity.familyAliases : []) add(alias);
  return aliases;
}

const REGULAR_SUBFAMILY_RE = /^(regular|normal|book|roman)$/i;
const MAX_NEAREST_STANDARD_WEIGHT_DIST = 100;

/**
 * 按当前目标状态返回可接受的 PostScript 名别名（纯函数）。
 * 静态字体严格只返回自身 PS；可变字体保留基础 PS 与族名 slug，并只追加
 * 精确匹配当前轴/字重的命名实例别名，严禁把全部 namedInstances 全量塞入。
 *
 * 两条通用规则：
 * 1) Regular 裸前缀：仅当当前目标字重/轴精确命中命名实例，该实例
 *    subfamilyName 为 Regular/Normal/Book/Roman，且若字体含 wght 轴则该实例
 *    wght 坐标必须为 400（无 wght 轴则不限）时，追加 nameID 25 变体 PS 前缀
 *    与去空格族名（如 NotoSerifKR）。非 Regular 实例（Medium/Bold 等）、
 *    Regular@700 之类畸形实例与最近邻回退一律不追加裸前缀，避免 400 的裸 PS
 *    泄漏到其他目标字重。
 * 2) 标准百位字重最近邻：仅严格 wght-only 字体（axisList 只有 wght 一个轴）
 *    且未提供多轴 axes 时，目标 weight 为 [100, 900] 内 100 的整数倍且落在
 *    fvar wght 范围内，若没有精确匹配的命名实例，则在 wght 落在轴范围
 *    [wghtMin - 0.01, wghtMax + 0.01] 内、且与目标的标准百位网格距离不超过
 *    MAX_NEAREST_STANDARD_WEIGHT_DIST（100，允许 0.01 浮点误差）的命名实例里，
 *    回退到距离最近的命名实例集合。非百位字重（如 550）、轴外越界字重与
 *    稀疏实例（距离 > 100）不触发最近邻。
 */
export function postscriptAliasesForResource({ identity, weight = null, axes = null, instance = null } = {}) {
  const aliases = [];
  const add = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed && !aliases.includes(trimmed)) aliases.push(trimmed);
  };
  if (!identity || typeof identity !== 'object') return aliases;
  if (!identity.variable) {
    return typeof identity.postscript === 'string' && identity.postscript.trim() ? [identity.postscript] : [];
  }
  add(identity.postscript);
  const familySlug = typeof identity.family === 'string' && identity.family.trim()
    ? identity.family.trim().replace(/\s+/g, '-') : null;
  const psPrefix = typeof identity.variationsPostscriptPrefix === 'string' && identity.variationsPostscriptPrefix.trim()
    ? identity.variationsPostscriptPrefix.trim() : null;
  const familyCompact = typeof identity.family === 'string' && identity.family.trim()
    ? identity.family.trim().replace(/\s+/g, '') : null;
  if (familySlug) add(familySlug);
  const named = Array.isArray(identity.namedInstances) ? identity.namedInstances : [];
  const identityAxes = identity.axes && typeof identity.axes === 'object' ? identity.axes : {};
  const inAxisRange = (tag, value) => {
    const axis = identityAxes[tag];
    if (!axis || typeof axis !== 'object') return true;
    const min = Number(axis.min);
    const max = Number(axis.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return false;
    return value >= min - 0.01 && value <= max + 0.01;
  };
  const coordOf = (item, tag) => {
    const direct = item?.coordsByTag?.[tag];
    if (typeof direct === 'number' && Number.isFinite(direct)) {
      return inAxisRange(tag, direct) ? direct : Number.NaN;
    }
    const raw = item?.coordinates?.[tag];
    if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return Number.NaN;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric)) return Number.NaN;
    const value = numeric / 65536;
    return inAxisRange(tag, value) ? value : Number.NaN;
  };
  const axisList = Object.keys(identityAxes);
  let matched = [];
  if (axisList.length > 0 && axes && typeof axes === 'object' && Object.keys(axes).length > 0) {
    matched = named.filter((item) => axisList.every((tag) => {
      const target = Number(axes[tag]);
      const coord = coordOf(item, tag);
      return Number.isFinite(target) && Number.isFinite(coord) && Math.abs(coord - target) <= 0.01;
    }));
  } else if (identityAxes.wght && Number.isFinite(Number(weight))) {
    const wantedWeight = Number(weight);
    matched = named.filter((item) => {
      const wght = coordOf(item, 'wght');
      if (!Number.isFinite(wght) || Math.abs(wght - wantedWeight) > 0.01) return false;
      return axisList.every((tag) => {
        if (tag === 'wght') return true;
        const fallback = Number(identityAxes[tag]?.default);
        const coord = coordOf(item, tag);
        return Number.isFinite(fallback) && Number.isFinite(coord) && Math.abs(coord - fallback) <= 0.01;
      });
    });
  }
  const exactMatched = matched.length > 0;
  const usingAxes = axisList.length > 0 && axes && typeof axes === 'object' && Object.keys(axes).length > 0;
  if (!exactMatched && !usingAxes && axisList.length === 1 && axisList[0] === 'wght'
    && Number.isFinite(Number(weight))) {
    const wantedWeight = Number(weight);
    const wghtMin = Number(identityAxes.wght.min);
    const wghtMax = Number(identityAxes.wght.max);
    const standardWeight = Number.isInteger(wantedWeight) && wantedWeight >= 100 && wantedWeight <= 900
      && wantedWeight % 100 === 0;
    if (standardWeight && Number.isFinite(wghtMin) && Number.isFinite(wghtMax)
      && wantedWeight >= wghtMin && wantedWeight <= wghtMax) {
      const candidates = [];
      for (const item of named) {
        const wght = coordOf(item, 'wght');
        if (!Number.isFinite(wght)) continue;
        if (wght < wghtMin - 0.01 || wght > wghtMax + 0.01) continue;
        const distance = Math.abs(wght - wantedWeight);
        if (distance > MAX_NEAREST_STANDARD_WEIGHT_DIST + 0.01) continue;
        candidates.push({ item, distance });
      }
      if (candidates.length) {
        const minDist = Math.min(...candidates.map(({ distance }) => distance));
        matched = candidates
          .filter(({ distance }) => Math.abs(distance - minDist) <= 0.01)
          .map(({ item }) => item);
      }
    }
  }
  for (const item of matched) {
    add(item?.postScriptName);
    for (const alias of item?.postScriptAliases ?? []) add(alias);
    const subTrim = typeof item?.subfamilyName === 'string' ? item.subfamilyName.trim() : '';
    if (familySlug && subTrim) {
      add(familySlug + '-' + subTrim.replace(/\s+/g, '-'));
      if (/\s/.test(subTrim)) add(familySlug + '-' + subTrim.replace(/\s+/g, ''));
    }
    if (subTrim) {
      const subCompact = subTrim.replace(/\s+/g, '');
      for (const prefix of [psPrefix, familyCompact]) {
        if (!prefix || prefix === familySlug) continue;
        add(prefix + '-' + subCompact);
        if (/\s/.test(subTrim)) add(prefix + '-' + subTrim.replace(/\s+/g, '-'));
      }
    }
    if (exactMatched && REGULAR_SUBFAMILY_RE.test(subTrim)) {
      const hasWghtAxis = Boolean(identityAxes.wght);
      const wght = coordOf(item, 'wght');
      const regularAt400 = !hasWghtAxis || (Number.isFinite(wght) && Math.abs(wght - 400) <= 0.01);
      if (regularAt400) {
        for (const prefix of [psPrefix, familyCompact]) add(prefix);
      }
    }
  }
  void instance;
  return aliases;
}

export function matchesPlatformFontResource(resource, font) {
  if (!resource || !font) return false;
  if (typeof font.familyName !== 'string' || !font.familyName) return false;
  if (typeof font.postScriptName !== 'string' || !font.postScriptName) return false;
  const familyAliases = Array.isArray(resource.familyAliases) && resource.familyAliases.length
    ? resource.familyAliases
    : [resource.family].filter((v) => typeof v === 'string' && v.trim());
  if (!familyAliases.includes(font.familyName)) return false;
  const psAliases = Array.isArray(resource.postscriptAliases) && resource.postscriptAliases.length
    ? resource.postscriptAliases
    : [resource.postscript].filter((v) => typeof v === 'string' && v.trim());
  return psAliases.includes(font.postScriptName);
}
