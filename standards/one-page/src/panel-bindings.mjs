import { joinDataPath, parseDataPath } from '../../figma-naming/tool/src/onepage/paths.mjs';

export function panelBindingProjection(content, defaults) {
  const byParent = Map.groupBy(content, node => node.parentId);
  const definitions = content.filter(node => node.params?.data?.startsWith('slots:'));
  const defaultSlots = defaults.filter(node => node.dataBinding?.kind === 'slots');
  if (definitions.length !== 1 || defaultSlots.length !== 1) return null;
  const reference = defaultSlots[0].dataBinding;
  const root = definitions[0];
  const items = node => (byParent.get(node.id) ?? []).filter(child => child.role === 'item');
  const slots = items(root);
  if (!slots.length || slots.length !== reference.slots?.length || !['array-order','key'].includes(reference.mapping?.kind)
    || !['design-default','pending'].includes(reference.missing)) return null;
  const mapping = reference.mapping;
  if (mapping.kind === 'key' && (!Array.isArray(mapping.keys) || mapping.keys.length !== slots.length
    || new Set(mapping.keys).size !== slots.length)) return null;
  const fields = [];
  const nodeRef = node => ({id:node.id,scope:node.scope});
  const pushData = (node,data) => fields.push({node:nodeRef(node),data:{...data,source:'figma:name'}});
  function walk(node, context) {
    const raw = node.params?.data;
    if (raw) {
      const colon = raw.indexOf(':');
      const kind = raw.slice(0,colon);
      const path = joinDataPath(context,raw.slice(colon+1));
      const children = items(node);
      if (node === root && kind === 'slots') {
        if (context.length || !path.length) throw new Error('固定槽位路径无效');
        pushData(node,{kind,path,slots:children.map(nodeRef),mapping,missing:reference.missing});
        children.forEach((item,index) => walk(item,[...path,mapping.kind === 'key'
          ? {slotOf:node.id,field:parseDataPath(mapping.field).tokens,key:mapping.keys[index]}
          : {slotOf:node.id,index}]));
        return;
      }
      if (kind !== 'list' || node.role !== 'list' || !context.some(token => token?.slotOf)
        || !['HORIZONTAL','VERTICAL','GRID'].includes(node.layout?.layoutMode)) throw new Error('无确定的嵌套列表');
      const templates = children.filter(item => item.params?.template === true || item.template === true);
      if (templates.length !== 1) throw new Error('无唯一列表模板');
      pushData(node,{kind,path,template:nodeRef(templates[0])});
      for (const child of children) walk(child,[...path,{itemOf:node.id}]);
      return;
    }
    if (node.params?.field) {
      const target = node.role === 'copy' ? 'text' : node.role === 'img' ? 'image' : null;
      const path = joinDataPath(context,node.params.field);
      if (!target || !context.some(token => token?.itemOf) || !path.some(token => token?.itemOf)) throw new Error('字段缺列表上下文');
      fields.push({node:nodeRef(node),field:{path,target,raw:node.params.field,source:'figma:name'}});
    }
    for (const child of byParent.get(node.id) ?? []) walk(child,context);
  }
  try { walk(root,[]); } catch { return null; }
  const expected = content.filter(node => node.params?.data || node.params?.field);
  return fields.length === expected.length && fields.length > 1 ? {fields} : null;
}
