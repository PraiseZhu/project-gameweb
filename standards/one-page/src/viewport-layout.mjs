export function viewportRail(node, host) {
  const box = node.parentBox;
  const stage = host?.box;
  if (node.role !== 'fix' || host?.role !== 'sec' || !box || !stage || !(stage.w > 0 && stage.h > 0)
    || Math.abs(box.x) > 1
    || Math.abs(box.x + box.w - stage.w) > 1 || !(box.h > 0)) return null;
  if (Math.abs(box.y) <= 1) return 'top';
  if (Math.abs(box.y + box.h - stage.h) <= 1) return 'bottom';
  return null;
}

export function selectedIndicator(children) {
  const selected = children.filter(node => node.type === 'VECTOR'
    && /(?:^|[-/_\s])(?:selected|active|on|选中|激活)$/iu.test(node.name ?? '') && node.parentBox?.w > 0 && node.parentBox?.h > 0);
  return selected.length === 1 ? selected[0] : null;
}
