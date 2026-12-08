import { foregroundAnchor } from '../../../one-page/src/foreground-layout.mjs';

export function foregroundWarnings(nodes = [], stage = null) {
  return nodes.filter((node) => node?.part === 'foreground').flatMap((node) => {
    const boxes = (node.children ?? []).map((child) => child.box ?? child.parentBox).filter((box) => box?.w > 0 && box?.h > 0);
    if (boxes.length < 2) return [];
    const apart = boxes.every((box, index) => boxes.every((other, otherIndex) => otherIndex === index || box.x + box.w <= other.x || other.x + other.w <= box.x || box.y + box.h <= other.y || other.y + other.h <= box.y));
    if (!apart) return [];
    const host = node.stage ?? stage ?? { w: Math.max(...boxes.map((box) => box.x + box.w), 1), h: Math.max(...boxes.map((box) => box.y + box.h), 1) };
    const anchors = boxes.map((box) => foregroundAnchor(box, host, 0));
    const edges = new Set(anchors.map((item) => item.hAnchor + ':' + item.vAnchor));
    return edges.size >= 2 ? [{ id: node.id, warning: '靠不同边的前景应拆成独立节点' }] : [];
  });
}
