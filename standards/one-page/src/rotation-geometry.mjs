// 旋转几何真源：把 Figma 的局部尺寸 / 旋转（弧度）/ relativeTransform 解析成
// 可验证的仿射几何，锚定到 pageBox(AABB)，并在真实父链上组合。只做纯计算，
// 不修改输入节点或原有 box/trace。

export const GEOMETRY_EPS = 1e-9;
export const ROTATION_ZERO_EPS = 1e-6;
export const LINEAR_IDENTITY_EPS = 1e-6;

export function geometryKey(nodeOrRef) {
  const scope = nodeOrRef?.scope ?? 'page';
  return scope + '\0' + nodeOrRef?.id;
}

function fail(message) {
  throw new Error('旋转几何无效：' + message);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export function parseLocalSize(node) {
  const local = node?.localSize;
  if (local !== undefined && local !== null) {
    if (!finite(local.w) || !finite(local.h)) fail('localSize 非有限（' + node?.id + '）');
    if (local.w < 0 || local.h < 0) fail('localSize 为负（' + node?.id + '）');
    return { w: local.w, h: local.h };
  }
  const size = node?.size;
  if (size !== undefined && size !== null) {
    if (!finite(size.x) || !finite(size.y)) fail('size 非有限（' + node?.id + '）');
    if (size.x < 0 || size.y < 0) fail('size 为负（' + node?.id + '）');
    return { w: size.x, h: size.y };
  }
  return null;
}

export function parseRotation(node) {
  if (node?.rotation === undefined || node?.rotation === null) return 0;
  const rotation = Number(node.rotation);
  if (!Number.isFinite(rotation)) fail('rotation 非有限（' + node?.id + '）');
  return rotation;
}

export function parseRelativeTransform(node) {
  const rt = node?.relativeTransform;
  if (rt === undefined || rt === null) return null;
  if (!Array.isArray(rt) || rt.length < 2 || !Array.isArray(rt[0]) || !Array.isArray(rt[1])
    || rt[0].length < 3 || rt[1].length < 3) fail('relativeTransform 形状无效（' + node?.id + '）');
  const values = [rt[0][0], rt[0][1], rt[0][2], rt[1][0], rt[1][1], rt[1][2]].map(Number);
  if (!values.every(Number.isFinite)) fail('relativeTransform 非有限（' + node?.id + '）');
  const [a, c, e, b, d, f] = values;
  return { a, b, c, d, e, f };
}

export function linearOf(node) {
  const rt = parseRelativeTransform(node);
  let linear;
  if (rt) linear = { a: rt.a, b: rt.b, c: rt.c, d: rt.d };
  else {
    const rotation = parseRotation(node);
    if (Math.abs(rotation) <= ROTATION_ZERO_EPS) linear = { a: 1, b: 0, c: 0, d: 1 };
    else {
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      linear = { a: cos, b: sin, c: -sin, d: cos };
    }
  }
  if (![linear.a, linear.b, linear.c, linear.d].every(Number.isFinite)) fail('线性矩阵非有限（' + node?.id + '）');
  const det = linear.a * linear.d - linear.b * linear.c;
  if (!Number.isFinite(det) || Math.abs(det) <= GEOMETRY_EPS) fail('线性矩阵奇异（' + node?.id + '）');
  return linear;
}

export function isIdentityLinear(linear) {
  return Math.abs(linear.a - 1) <= LINEAR_IDENTITY_EPS && Math.abs(linear.b) <= LINEAR_IDENTITY_EPS
    && Math.abs(linear.c) <= LINEAR_IDENTITY_EPS && Math.abs(linear.d - 1) <= LINEAR_IDENTITY_EPS;
}

export function multiplyLinear(left, right) {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
  };
}

export function multiplyAffine(left, right) {
  const linear = multiplyLinear(left, right);
  return {
    ...linear,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

export function invertAffine(matrix) {
  const det = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!Number.isFinite(det) || Math.abs(det) <= GEOMETRY_EPS) fail('仿射矩阵奇异');
  const inv = {
    a: matrix.d / det,
    b: -matrix.b / det,
    c: -matrix.c / det,
    d: matrix.a / det,
  };
  return {
    ...inv,
    e: -(inv.a * matrix.e + inv.c * matrix.f),
    f: -(inv.b * matrix.e + inv.d * matrix.f),
  };
}

export function applyAffine(matrix, x, y) {
  return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
}

export function applyLinear(linear, x, y) {
  return { x: linear.a * x + linear.c * y, y: linear.b * x + linear.d * y };
}

// 局部四角顺序固定：TL TR BR BL。
export function localCorners(size) {
  return [
    { x: 0, y: 0 },
    { x: size.w, y: 0 },
    { x: size.w, y: size.h },
    { x: 0, y: size.h },
  ];
}

// 无 localSize/size 时，从 pageBox(AABB) 与线性矩阵反解局部尺寸。
// 只在矩阵可逆且反解宽度/高度均为正有限值时成立，禁止把 AABB 当局部框再旋转。
export function deriveLocalSizeFromAabb(box, linear) {
  if (!box || ![box.w, box.h].every(finite) || box.w <= 0 || box.h <= 0) fail('AABB 无效，无法反解局部尺寸');
  if (!linear || ![linear.a, linear.b, linear.c, linear.d].every(finite)) fail('线性矩阵非有限，无法反解局部尺寸');
  const m00 = Math.abs(linear.a), m01 = Math.abs(linear.c);
  const m10 = Math.abs(linear.b), m11 = Math.abs(linear.d);
  const det = m00 * m11 - m01 * m10;
  if (!Number.isFinite(det) || Math.abs(det) <= GEOMETRY_EPS) fail('AABB 与线性矩阵不可逆，无法反解局部尺寸');
  const w = (box.w * m11 - m01 * box.h) / det;
  const h = (m00 * box.h - box.w * m10) / det;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) fail('反解出的局部尺寸不是正值');
  return { w, h };
}

export function resolveLocalSize(node, box, linear) {
  const explicit = parseLocalSize(node);
  if (explicit) return explicit;
  return deriveLocalSizeFromAabb(box, linear);
}

// 源 pageBox(AABB) 中心减去世界线性变换后的局部中心 = 世界原点。
export function computeWorldTransform(linear, size, box) {
  if (!box || ![box.x, box.y, box.w, box.h].every(finite)) fail('缺有效 pageBox(AABB)');
  if (!size || ![size.w, size.h].every((value) => finite(value) && value >= 0)) fail('局部尺寸非有限');
  const centerX = box.x + box.w / 2;
  const centerY = box.y + box.h / 2;
  const offset = applyLinear(linear, size.w / 2, size.h / 2);
  return {
    ...linear,
    e: centerX - offset.x,
    f: centerY - offset.y,
  };
}

function flattenInput(input) {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== 'object') return [];
  const out = [...(input.nodes ?? [])];
  for (const part of input.attachments?.modals ?? []) out.push(...(part.nodes ?? []));
  for (const part of input.attachments?.componentSets ?? []) out.push(...(part.nodes ?? []));
  for (const part of input.attachments?.components ?? []) out.push(...(part.nodes ?? []));
  return out;
}

// 按 scope/id 沿真实父链组合线性变换，并给每个节点锚定世界变换。
// 未旋转链保持原样（transformed=false，不做几何覆盖）；旋转祖先后代全部标记 transformed。
export function buildGeometryIndex(input) {
  const nodes = flattenInput(input);
  const byKey = new Map();
  for (const node of nodes) {
    if (!node || node.id === undefined || node.id === null) continue;
    const key = geometryKey(node);
    if (!byKey.has(key)) byKey.set(key, node);
  }
  const resolveParentKey = (node, key) => {
    if (node.parentId !== undefined && node.parentId !== null) {
      const parentKey = geometryKey({ scope: node.scope, id: node.parentId });
      if (parentKey === key && node.parentId === node.id) fail('父链循环（' + node.id + '）');
      if (byKey.has(parentKey)) return parentKey;
    }
    for (const ancestorId of [...(node.ancestorIds ?? [])].reverse()) {
      if (ancestorId === node.id) fail('父链循环（' + node.id + '）');
      const ancestorKey = geometryKey({ scope: node.scope, id: ancestorId });
      if (byKey.has(ancestorKey)) return ancestorKey;
    }
    return null;
  };
  const parentOf = new Map();
  for (const [key, node] of byKey) parentOf.set(key, resolveParentKey(node, key));
  // 只做结构环检查，不在这里解析或求逆任何节点矩阵；矩阵/尺寸按目标按需严格解算。
  const visitState = new Map();
  for (const startKey of byKey.keys()) {
    const stack = [];
    let current = startKey;
    while (current && visitState.get(current) !== 'done') {
      if (visitState.get(current) === 'visiting') fail('父链循环（' + byKey.get(current)?.id + '）');
      visitState.set(current, 'visiting');
      stack.push(current);
      current = parentOf.get(current) ?? null;
    }
    for (const key of stack) visitState.set(key, 'done');
  }
  const chainMemo = new Map();
  const chainInfo = (startKey) => {
    if (chainMemo.has(startKey)) return chainMemo.get(startKey);
    const stack = [];
    let current = startKey;
    while (current && !chainMemo.has(current)) {
      stack.push(current);
      current = parentOf.get(current) ?? null;
    }
    for (let i = stack.length - 1; i >= 0; i--) {
      const key = stack[i];
      const parentKey = parentOf.get(key);
      const parentInfo = parentKey
        ? chainMemo.get(parentKey) ?? { linear: { a: 1, b: 0, c: 0, d: 1 }, transformed: false }
        : { linear: { a: 1, b: 0, c: 0, d: 1 }, transformed: false };
      const own = linearOf(byKey.get(key));
      chainMemo.set(key, {
        ownLinear: own,
        linear: multiplyLinear(parentInfo.linear, own),
        transformed: parentInfo.transformed || !isIdentityLinear(own),
      });
    }
    return chainMemo.get(startKey);
  };
  const index = new Map();
  for (const [key, node] of byKey) {
    const entry = { key, scope: node.scope ?? 'page', id: node.id, node, parentKey: parentOf.get(key) ?? null };
    let transformedCache;
    let sizeCache;
    let worldCache;
    Object.defineProperties(entry, {
      ownLinear: { enumerable: true, get: () => chainInfo(key).ownLinear },
      linear: { enumerable: true, get: () => chainInfo(key).linear },
      transformed: { enumerable: true, get: () => {
        if (transformedCache === undefined) transformedCache = chainInfo(key).transformed;
        return transformedCache;
      } },
      size: { enumerable: true, get: () => {
        if (sizeCache !== undefined) return sizeCache;
        const isTransformed = entry.transformed;
        if (!isTransformed) { sizeCache = parseLocalSize(node); return sizeCache; }
        const box = node.pageBox ?? node.box;
        if (!box) fail('旋转节点缺 pageBox（' + node.id + '）');
        const size = resolveLocalSize(node, box, entry.linear);
        if (![size.w, size.h].every((value) => finite(value) && value >= 0)) fail('局部尺寸无效（' + node.id + '）');
        sizeCache = size;
        return sizeCache;
      } },
      world: { enumerable: true, get: () => {
        if (worldCache !== undefined) return worldCache;
        if (!entry.transformed) {
          const box = node.pageBox ?? node.box;
          worldCache = { a: 1, b: 0, c: 0, d: 1, e: finite(box?.x) ? box.x : 0, f: finite(box?.y) ? box.y : 0 };
          return worldCache;
        }
        const box = node.pageBox ?? node.box;
        if (!box) fail('旋转节点缺 pageBox（' + node.id + '）');
        worldCache = computeWorldTransform(entry.linear, entry.size, box);
        return worldCache;
      } },
    });
    index.set(key, entry);
  }
  return index;
}

// 组件实例文本的独立世界变换：owner 世界线性 × inverse(variantRoot 世界线性) × master 世界线性，
// 将 master 中心相对 variant 根的偏移绕 owner 中心变换，投影局部四角得到实例 AABB 与原点。
export function instanceTextWorld({ ownerWorld, ownerSize, variantWorld, variantSize, masterWorld, masterSize }) {
  for (const [name, world] of [['owner', ownerWorld], ['variant', variantWorld], ['master', masterWorld]]) {
    if (!world || ![world.a, world.b, world.c, world.d, world.e, world.f].every(finite)) fail(name + ' 世界变换非有限');
  }
  for (const [name, size] of [['owner', ownerSize], ['variant', variantSize], ['master', masterSize]]) {
    if (!size || !finite(size.w) || !finite(size.h) || size.w <= 0 || size.h <= 0) fail(name + ' 尺寸无效');
  }
  const ownerCenter = applyAffine(ownerWorld, ownerSize.w / 2, ownerSize.h / 2);
  const variantCenter = applyAffine(variantWorld, variantSize.w / 2, variantSize.h / 2);
  const masterCenter = applyAffine(masterWorld, masterSize.w / 2, masterSize.h / 2);
  const ownerLinear = { a: ownerWorld.a, b: ownerWorld.b, c: ownerWorld.c, d: ownerWorld.d };
  const variantLinear = { a: variantWorld.a, b: variantWorld.b, c: variantWorld.c, d: variantWorld.d };
  const masterLinear = { a: masterWorld.a, b: masterWorld.b, c: masterWorld.c, d: masterWorld.d };
  const variantInverse = invertAffine({ ...variantLinear, e: 0, f: 0 });
  const linear = multiplyLinear(ownerLinear, multiplyLinear(variantInverse, masterLinear));
  const offset = { x: masterCenter.x - variantCenter.x, y: masterCenter.y - variantCenter.y };
  const rotated = applyLinear(ownerLinear, offset.x, offset.y);
  const center = { x: ownerCenter.x + rotated.x, y: ownerCenter.y + rotated.y };
  const mappedHalf = applyLinear(linear, masterSize.w / 2, masterSize.h / 2);
  const world = { ...linear, e: center.x - mappedHalf.x, f: center.y - mappedHalf.y };
  const corners = localCorners(masterSize).map((point) => applyAffine(world, point.x, point.y));
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const box = { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
  return { world, linear, size: { w: masterSize.w, h: masterSize.h }, center, corners, box };
}

// 实际 DOM 父坐标系下的相对变换：inverse(parentWorld) * nodeWorld。
// domParent 缺省表示页面/设备根坐标系（恒等平移 0,0）。
export function relativeTransformIn(index, nodeKey, domParentKey = null) {
  const entry = index.get(nodeKey);
  if (!entry) fail('几何索引缺节点（' + nodeKey + '）');
  const parentWorld = domParentKey && index.has(domParentKey)
    ? index.get(domParentKey).world
    : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return multiplyAffine(invertAffine(parentWorld), entry.world);
}

// 烘焙/SVG 矩阵节点：外层元素本身不再叠加线性旋转，只按 AABB 摆放到指定世界位置。
export function uprightWorldTransform(box) {
  if (!box || ![box.x, box.y, box.w, box.h].every(finite)) fail('缺有效 AABB');
  return { a: 1, b: 0, c: 0, d: 1, e: box.x, f: box.y };
}

export function relativeUprightTransformIn(index, nodeKey, box, domParentKey = null) {
  const parentWorld = domParentKey && index.has(domParentKey)
    ? index.get(domParentKey).world
    : { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return multiplyAffine(invertAffine(parentWorld), uprightWorldTransform(box));
}
