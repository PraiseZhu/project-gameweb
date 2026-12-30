export const RAIL_END_QUADRANT_RATIO = 0.7;

export function isEndQuadrant(center, width, ratio = RAIL_END_QUADRANT_RATIO) {
  return width > 0 && center > width * ratio;
}

function layoutMode(node) {
  return node?.layout?.layoutMode ?? ({ row: 'HORIZONTAL', column: 'VERTICAL', grid: 'GRID' }[node?.dataBinding?.layout?.mode]);
}

function horizontal(node) {
  const layout = node?.layout ?? {};
  return layoutMode(node) === 'HORIZONTAL' && layout.layoutWrap !== 'WRAP' && layout.primaryAxisAlignItems !== 'SPACE_BETWEEN';
}

function childrenOf(node, nodes) {
  return nodes.filter((item) => item.parentId === node.id && item.scope === node.scope);
}

function splitContainer(group, rail, nodes) {
  if (!group.pageBox || !rail.pageBox || group.pageBox.w >= rail.pageBox.w * 0.7) return true;
  const kids = childrenOf(group, nodes).filter((child) => child.pageBox);
  const inner = kids.filter((child) => horizontal(child) && child.pageBox.w < group.pageBox.w * 0.8);
  return inner.length >= 2;
}

export function tightHorizontalGroup(node, parent, nodes) {
  if (!node?.pageBox || !parent?.pageBox || node.scope !== parent.scope || node.parentId === parent.id) return null;
  if (node.layout?.layoutPositioning === 'ABSOLUTE') return null;
  const byId = new Map(nodes.filter((item) => item.scope === node.scope).map((item) => [item.id, item]));
  const between = [];
  for (let cursor = byId.get(node.parentId); cursor && cursor.id !== parent.id; cursor = byId.get(cursor.parentId)) between.push(cursor);
  if (!between.length || byId.get(between.at(-1).parentId)?.id !== parent.id) return null;
  return between.find((group) => horizontal(group) && !splitContainer(group, parent, nodes)) ?? null;
}

export function railControlGroups(inventory, end) {
  const nodes = inventory?.nodes ?? [];
  const rails = nodes.filter((node) => node.role === 'fix' && node.pageBox && node.parentId
    && nodes.some((host) => host.id === node.parentId && host.role === 'sec' && host.box
      && Math.abs(node.pageBox.x) <= 1 && node.pageBox.w >= host.box.w * 0.98));
  const groups = [];
  for (const rail of rails) {
    const host = nodes.find((node) => node.id === rail.parentId && node.role === 'sec');
    const promoted = nodes.filter((node) => node.scope === rail.scope && node.pageBox && (node.ancestorIds ?? []).includes(rail.id) && node.parentId !== rail.id
      && ['btn', 'tab'].includes(node.role));
    const seen = new Set();
    for (const node of promoted) {
      const group = tightHorizontalGroup(node, rail, nodes);
      if (!group || seen.has(group.id)) continue;
      seen.add(group.id);
      const members = promoted.filter((item) => tightHorizontalGroup(item, rail, nodes)?.id === group.id)
        .sort((left, right) => left.pageBox.x - right.pageBox.x);
      if (members.length < 2) continue;
      const center = group.pageBox.x - rail.pageBox.x + group.pageBox.w / 2;
      groups.push({
        end, railId: rail.id, screenId: host.id, groupId: group.id,
        quadrant: isEndQuadrant(center, rail.pageBox.w) ? 'end' : center >= rail.pageBox.w * 0.3 ? 'center' : 'start',
        span: group.pageBox.w,
        railWidth: rail.pageBox.w,
        edge: group.pageBox.x - rail.pageBox.x,
        edgeRight: rail.pageBox.x + rail.pageBox.w - (group.pageBox.x + group.pageBox.w),
        members: members.map((item, index) => ({
          nodeId: item.id,
          gap: index ? item.pageBox.x - (members[index - 1].pageBox.x + members[index - 1].pageBox.w) : 0,
        })),
      });
    }
  }
  return groups;
}
