import { scanDynamicCandidates, buildDynamicRenamePlan } from '../../figma-naming/tool/src/onepage/dynamic-wizard.mjs';

function documentFromInventory(inventory) {
  if (!inventory?.scope?.pageId || !Array.isArray(inventory.nodes)) throw new Error('B2 需要 Figma 快照或已编译清单');
  function restore(nodes) {
    const byId = new Map(nodes.map(node => {
      const box = node.box ?? node.pageBox;
      return [node.id, {
        id: node.id, name: node.name, type: node.type, children: [],
        ...(box ? { absoluteBoundingBox: { x: box.x, y: box.y, width: box.w, height: box.h } } : {}),
        ...(node.text ? { characters: node.text.characters } : {}),
        ...(node.componentId ? { componentId: node.componentId } : {}),
        ...(node.componentProperties ? { componentProperties: node.componentProperties } : {}),
        ...(node.layout?.layoutMode ? { layoutMode: node.layout.layoutMode } : {}),
        ...(node.why === 'invisible' ? { visible: false } : {}),
      }];
    }));
    const roots = [];
    for (const item of nodes) {
      const parent = byId.get(item.parentId);
      if (parent) parent.children.push(byId.get(item.id));
      else roots.push(byId.get(item.id));
    }
    return roots;
  }
  const roots = restore(inventory.nodes);
  const page = roots.find(node => node.id === inventory.scope.pageId) ?? {
    id: inventory.scope.pageId, type: 'FRAME', name: inventory.page?.name ?? 'page', children: roots,
  };
  const definitions = [...(inventory.attachments?.components ?? []), ...(inventory.attachments?.componentSets ?? [])];
  for (const definition of definitions) {
    const nodes = restore(definition.nodes ?? []);
    const root = nodes.find(node => node.id === definition.id) ?? {
      id: definition.id, type: definition.type, name: definition.name, children: nodes,
    };
    if (definition.componentPropertyDefinitions) root.componentPropertyDefinitions = definition.componentPropertyDefinitions;
    page.children.push(root);
  }
  return { document: page, fileKey: inventory.fileKey, sectionId: page.id };
}

/** Separate B2 entry for opt-in dynamic naming. Existing static-copy cards keep their answer protocol. */
export function collectB2DynamicNaming({ snapshot, inventory, ...options } = {}) {
  const input = snapshot ?? documentFromInventory(inventory);
  const requestedNodeId = options.requestedNodeId ?? inventory?.scope?.pageId;
  const config = { ...options.config };
  delete config.meta;
  if (Object.hasOwn(config.dataContract ?? {}, 'c2')) {
    config.dataContract = { ...config.dataContract };
    delete config.dataContract.c2;
  }
  const settings = { ...options, config, requestedNodeId };
  return options.answers === undefined
    ? scanDynamicCandidates(input, settings)
    : buildDynamicRenamePlan(input, settings);
}
