import { canonicalJson } from './canonical.mjs';

const same = (left,right) => canonicalJson(left) === canonicalJson(right);
const need = (condition,message) => { if (!condition) throw new Error(message); };
const key = ({ end,scope,nodeId }) => JSON.stringify([end,scope,nodeId]);
const boxValid = (box) => box && ['x','y','w','h'].every((side) => Number.isFinite(box[side])) && box.w > 0 && box.h > 0;
const comparable = ({ pageBox,parentBox,box,absoluteBoundingBox,visualFingerprint,motion,text,...facts }) => ({ ...facts,
  text:text ? Object.fromEntries(Object.entries(text).filter(([field]) => field !== 'characters')) : null });

export function planLeafChanges({ page, delta, before, after }) {
  const facts = delta.evidence.nodeChanges;
  const edits = [];
  const assets = delta.affectedAssets;
  for (const fact of facts) {
    const original = before[fact.end]?.get(fact.nodeId);
    const next = after[fact.end]?.get(fact.nodeId);
    const matches = page.nodes.filter((row) => key(row) === key(fact));
    if (fact.kind === 'visual') continue;
    const oldText = original?.text?.characters;
    const newText = next?.text?.characters;
    if (!original || !next || !matches.length || !['copy','layout'].includes(fact.kind)) {
      if (fact.kind === 'visual' && matches.every((row) => row.role === 'sec')) continue;
      throw new Error('B4 未能局部定位节点变化：' + key(fact));
    }
    const [trace] = matches;
    need(matches.length === 1 && trace.module && !trace.asset && trace.text === oldText && typeof oldText === 'string' && oldText.trim()
      && typeof newText === 'string' && newText.trim() && /^[\w-]+$/.test(trace.domId) && same(trace.designBox,original.pageBox)
      && ![...before[fact.end].values()].some((node) => node.parentId === original.id)
      && ![...after[fact.end].values()].some((node) => node.parentId === next.id) && same(comparable(original),comparable(next)),
    'B4 叶节点结构或排版事实变化，不能安全局部处理：' + key(fact));
    const changedBox = !same(original.pageBox,next.pageBox);
    need(changedBox || oldText !== newText, 'B4 没有可应用的文案或布局变化：' + key(fact));
    need([original.pageBox,next.pageBox,original.parentBox,next.parentBox].every(boxValid), 'B4 缺权威几何：' + key(fact));
    if (changedBox) {
      need(original.parentId === trace.module && [original.parentBox,next.parentBox].every((box) => box.x >= 0 && box.y >= 0)
        && ['x','y','w','h'].every((side) => next.pageBox[side] - original.pageBox[side] === next.parentBox[side] - original.parentBox[side]),
      'B4 局部布局不是可定位的同屏直接子节点：' + key(fact));
    }
    if (fact.previousFingerprint) need(fact.previousFingerprint === original.visualFingerprint, 'B4 旧节点指纹不匹配');
    const inBlueprint = (original.ancestorIds ?? []).some((id) => {
      const ancestor = before[fact.end].get(id);
      return ancestor?.template || ancestor?.params?.template;
    });
    edits.push({ end:fact.end,scope:fact.scope,nodeId:fact.nodeId,domId:trace.domId,fromText:oldText,toText:newText,
      fromBox:original.pageBox,toBox:next.pageBox,fromParent:original.parentBox,toParent:next.parentBox, changedBox,
      ...(inBlueprint ? { inBlueprint:true } : {}) });
  }
  need(edits.length > 0 && facts.every((fact) => edits.some((row) => key(row) === key(fact)) || (fact.kind === 'visual'
    && [...edits,...assets].some((row) => row.end === fact.end && (key(row) === key(fact)
      || before[row.end].get(row.nodeId)?.ancestorIds?.includes(fact.nodeId))))), 'B4 含未定位且未应用的节点变化，请走完整生成链');
  return edits;
}

export function verifyLeaves(page, delta, edits) {
  need(new Set(edits.map(key)).size === edits.length && edits.every((edit) =>
    delta.evidence.nodeChanges.some((fact) => key(fact) === key(edit) && ['copy','layout'].includes(fact.kind))
    && [edit.fromBox,edit.toBox,edit.fromParent,edit.toParent].every(boxValid)
    && page.nodes.some((row) => key(row) === key(edit) && row.domId === edit.domId && row.text === edit.toText && same(row.designBox,edit.toBox))),
  'B4 局部节点结果与成品追溯不符');
}

const escapeText = (value) => value.replace(/[&<>"']/g, (char) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));

// Index source ranges in C2's explicitly closed markup. Keep the original
// bytes outside the edited text and keep each template in its own scope.
function markupScopes(html) {
  const root = { children: [], ids: new Map() };
  const stack = [root];
  const templates = [];
  const tokens = /<!--[\s\S]*?-->|<!(?:[^>"']|"[^"]*"|'[^']*')*>|<\/?[a-z][\w:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const voidTag = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
  for (let token; (token = tokens.exec(html));) {
    const tag = /^<(\/?)([a-z][\w:-]*)/i.exec(token[0]);
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    if (tag[1]) {
      const current = stack.pop();
      need(current?.name === name, '成品 HTML 标签未闭合：' + name);
      current.close = token.index;
      continue;
    }
    const parent = stack.at(-1);
    const scope = parent.content ?? parent.scope ?? root;
    const attrs = new Map([...token[0].slice(tag[0].length, -1)
      .matchAll(/([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g)]
      .map(([, key, double, single, bare]) => [key.toLowerCase(), double ?? single ?? bare ?? '']));
    const node = { name, parent, scope, attrs, children: [], start: token.index, open: tokens.lastIndex };
    parent.children.push(node);
    if (attrs.has('id')) {
      const id = attrs.get('id');
      if (!scope.ids.has(id)) scope.ids.set(id, []);
      scope.ids.get(id).push(node);
    }
    if (name === 'template') {
      node.content = { ids: new Map() };
      templates.push(node);
    }
    if (voidTag.test(name)) continue;
    stack.push(node);
    if (/^(?:script|style|textarea|title)$/.test(name)) {
      const closing = new RegExp('</' + name + '\\s*>', 'ig');
      closing.lastIndex = tokens.lastIndex;
      const end = closing.exec(html);
      need(end, '成品 HTML 标签未闭合：' + name);
      tokens.lastIndex = end.index;
    }
  }
  need(stack.length === 1, '成品 HTML 标签未闭合');
  return { root, templates };
}

// C2 emits a direct image and its noscript fallback per module. Never replace
// a shared path in an entire subtree: it can also appear in a child module.
export function applySharedImageMarkup(html, groups) {
  const { root } = markupScopes(html);
  const edits = [];
  for (const [path, owners] of groups) {
    const reason = '共享图引用无法唯一定位，请走完整生成链：' + owners.map((row) => row.end + '/' + row.nodeId).join(', ');
    // Unowned references (preloads, extra template copies, etc.) need a full build.
    need(html.split(path).length === owners.length * 2 + 1, reason);
    const seen = new Set();
    for (const { domId, to } of owners) {
      const matches = root.ids.get(domId) ?? [];
      need(matches.length === 1 && !seen.has(domId), reason);
      seen.add(domId);
      const [img, fallback] = matches[0].children;
      need(fallback?.name === 'noscript' && fallback.children.length === 1, reason);
      for (const [tag, attr] of [[img,'data-src'],[fallback.children[0],'src']]) {
        need(tag?.name === 'img' && tag.attrs.get(attr) === path, reason);
        const start = html.indexOf(path,tag.start);
        need(start >= tag.start && start + path.length <= tag.open, reason);
        if (to !== path) edits.push({ start, end:start + path.length, to });
      }
    }
  }
  for (const { start,end,to } of edits.sort((a,b) => b.start - a.start)) html = html.slice(0,start) + to + html.slice(end);
  return html;
}

export function applyLeafMarkup(html, edit) {
  if (edit.fromText === edit.toText) return html;
  const { root, templates } = markupScopes(html);
  const matches = root.ids.get(edit.domId) ?? [];
  need(matches.length === 1, '修改对象不属于唯一可核的正文原生文字');
  const leaves = [...matches];
  for (const template of templates) {
    const copies = template.content.ids.get(edit.domId) ?? [];
    const source = template.parent.children[template.parent.children.indexOf(template) + 1];
    const sourceLeaves = template.scope.ids.get(edit.domId) ?? [];
    const corresponding = sourceLeaves.filter((leaf) => {
      for (let node = leaf; node && node !== template.parent; node = node.parent) if (node === source) return true;
      return false;
    });
    if (!copies.length && !(corresponding.length && template.attrs.has('data-item-template'))) continue;
    const [blueprint] = template.children;
    need(template.attrs.has('data-item-template') && template.children.length === 1 && blueprint.attrs.get('id')
      && source?.attrs.get('id') === blueprint.attrs.get('id') && corresponding.length === 1 && copies.length === 1,
    '修改对象在模板蓝本中缺失、孤立或重号');
    leaves.push(copies[0]);
  }
  need(!edit.inBlueprint || leaves.length > 1, '修改对象在模板蓝本中缺失');
  const from = escapeText(edit.fromText);
  const to = escapeText(edit.toText);
  const ranges = leaves.map((leaf) => {
    need(/^(?:p|h[1-6])$/.test(leaf.name), '修改对象不属于唯一可核的原生文字');
    const [ink] = leaf.children;
    const target = leaf.children.length === 1 && ink.name === 'span' && ink.attrs.has('data-slogan-ink') ? ink : leaf;
    need(target.children.length === 0 && html.slice(target.open, target.close) === from, '已验文案锚点发生漂移');
    return target;
  });
  for (const { open, close } of ranges.sort((a, b) => b.open - a.open)) {
    html = html.slice(0, open) + to + html.slice(close);
  }
  return html;
}

export function applyLeafLayout(css, edit) {
  if (!edit.changedBox) return css;
  const pattern = new RegExp('\\.' + edit.domId + '\\{[^}]+\\}','g');
  const rules = [...css.matchAll(pattern)];
  need(rules.length === 1, '找不到唯一的局部布局规则');
  const [original] = rules[0];
  let updated = original;
  const axes = { 'width':'w','height':'h','margin-left':'x','margin-top':'y' };
  for (const [property,axis] of Object.entries(axes)) {
    const before = '--' + property + ':' + edit.fromParent[axis] / 200 + 'rem;';
    const after = '--' + property + ':' + edit.toParent[axis] / 200 + 'rem;';
    need(updated.split(before).length === 2, '已验布局规则不匹配：' + property);
    updated = updated.replace(before,after);
  }
  return css.replace(original,updated);
}
