import { scanDynamicCandidates, buildDynamicRenamePlan } from '../../figma-naming/tool/src/onepage/dynamic-wizard.mjs';
import { fingerprintOf } from './questions.mjs';

function documentFromInventory(inventory) {
  if (!inventory?.scope?.pageId || !Array.isArray(inventory.nodes)) throw new Error('B2 需要 Figma 快照或已编译清单');
  const byId = new Map();
  function restore(nodes) {
    for (const node of nodes) {
      if (byId.has(node.id)) continue;
      const box = node.box ?? node.pageBox;
      byId.set(node.id, {
        id: node.id, name: node.name, type: node.type, children: [],
        ...(box ? { absoluteBoundingBox: { x: box.x, y: box.y, width: box.w, height: box.h } } : {}),
        ...(node.text ? { characters: node.text.characters } : {}),
        ...(node.componentId ? { componentId: node.componentId } : {}),
        ...(node.componentProperties ? { componentProperties: node.componentProperties } : {}),
        ...(node.layout?.layoutMode ? { layoutMode: node.layout.layoutMode } : {}),
        ...(node.why === 'invisible' ? { visible: false } : {}),
      });
    }
    const roots = [];
    for (const item of nodes) {
      const parent = byId.get(item.parentId);
      if (parent) {
        if (!parent.children.some(node => node.id === item.id)) parent.children.push(byId.get(item.id));
      }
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
    const root = byId.get(definition.id) ?? {
      id: definition.id, type: definition.type, name: definition.name, children: nodes,
    };
    if (definition.componentPropertyDefinitions) root.componentPropertyDefinitions = definition.componentPropertyDefinitions;
    if (!inventory.nodes.some(node => node.id === definition.id)
        && !page.children.some(node => node.id === root.id)) page.children.push(root);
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

export const DYNAMIC_NAMING_CARD = 'dynamic-naming';

export function dynamicNamingRound(snapshot, scope, config, selected) {
  const settings = config.meta?.dynamicNaming;
  const questions = [];
  const outputs = {};
  const covered = new Set();
  if (settings?.enabled !== true) return { questions, outputs, covered };
  for (const { id, end } of selected) {
    const options = { snapshot, config, requestedNodeId: id, sectionId: scope.nodeId, apiSample: settings.apiSample,
      extraFields: settings.extraFields?.[end] };
    const scan = collectB2DynamicNaming(options);
    const answers = Object.create(null);
    const answeredCards = [];
    let pending = false;
    for (const candidate of scan.candidates) {
      if (candidate.kind === 'list' && candidate.existingData) continue;
      const nodeId = candidate.nodeId;
      covered.add(nodeId);
      const componentKey = `dynamic-naming:${end}:${nodeId}`;
      const card = {
        type: DYNAMIC_NAMING_CARD, componentKey, object: candidate.name || nodeId,
        locations: [{ end, nodeId, name: candidate.name, path: candidate.path, characters: candidate.characters ?? null }],
        options: (candidate.choices ?? ['static', 'dynamic']).map(choice => ({ id: choice, label: choice })),
        suggested: candidate.suggestedPath, prompt: '默认静态。确认是否由后台填值或控制显示。',
        candidate, apiPaths: scan.apiPaths,
      };
      const fingerprint = fingerprintOf(card);
      const question = { ...card, fingerprint };
      const saved = config.meta.answers?.[componentKey];
      if (saved?.status === 'active' && saved.fingerprint === fingerprint) {
        answers[nodeId] = saved.value;
        if (saved.value.choice !== 'static') answeredCards.push(question);
      } else {
        pending = true;
        questions.push(question);
      }
    }
    if (!pending && Object.keys(answers).length) {
      const output = collectB2DynamicNaming({ ...options, answers });
      outputs[end] = output;
      if (!output.preflight.ok || output.manualActions.length) questions.push(...answeredCards);
    }
  }
  return { questions, outputs, covered };
}

export function dynamicNamingFiles(outputs) {
  return Object.fromEntries(Object.entries(outputs).map(([end, result]) => [end, {
    markdown: { filename: 'renames.md', value: result.markdown, text: true },
    preflight: { filename: 'preflight.json', value: result.preflight },
    config: { filename: 'binding-config.json', value: result.config },
    ...(result.plan ? { plan: { filename: 'apply-plan.json', value: result.plan } } : {}),
    ...(result.suggested ? { suggested: { filename: 'suggested-interface.json', value: result.suggested } } : {}),
  }]));
}
