// 原生外语弹窗识别（issue #376）：只按纯结构化规则判定，不同于 hiddenInLocales。
// 规则：1) 显式 langTargets 分流且无基础语言入口；2) 弹窗命名语言前缀；
// 3) 触发器传递归属（所有触发器都在已归入原生外语弹窗的子树内，迭代至收敛）。
// 返回 Map<end, Map<modalId, Set<lang>>>，只包含非 baseLanguage 的原生外语弹窗。
export function nativeForeignModalLangs({ byEnd, ends, baseLanguage = 'cn' }) {
  const result = new Map();
  const targetId = (target) => (typeof target === 'string' ? target : target?.id);
  const actionTargets = (action) => {
    const ids = [];
    for (const target of [...(action?.targets ?? []), ...(action?.target ? [action.target] : [])]) {
      const id = targetId(target);
      if (id) ids.push(id);
    }
    return ids;
  };
  for (const end of ends || []) {
    const nodes = byEnd?.[end];
    if (!nodes) continue;
    const modals = new Map();
    const baseReferenced = new Set();
    const langTargetsByModal = new Map(); // modalId -> Set(lang)
    const triggersByModal = new Map(); // modalId -> [triggerNode]
    for (const node of nodes.values()) {
      const action = node.action;
      if (action?.type !== 'open-modal') continue;
      const direct = actionTargets(action);
      const hasLangTargets = action.langTargets && Object.keys(action.langTargets).length > 0;
      if (!hasLangTargets) {
        for (const id of direct) baseReferenced.add(id);
      } else {
        const baseTargetId = targetId(action.langTargets?.[baseLanguage]);
        if (baseTargetId) baseReferenced.add(baseTargetId);
      }
      for (const [lang, target] of Object.entries(action.langTargets ?? {})) {
        const id = targetId(target);
        if (!id) continue;
        if (!langTargetsByModal.has(id)) langTargetsByModal.set(id, new Set());
        langTargetsByModal.get(id).add(lang);
        if (!triggersByModal.has(id)) triggersByModal.set(id, []);
        triggersByModal.get(id).push(node);
      }
      for (const id of direct) {
        if (!triggersByModal.has(id)) triggersByModal.set(id, []);
        triggersByModal.get(id).push(node);
      }
    }
    for (const node of nodes.values()) {
      if (node.role !== 'modal') continue;
      const key = node.id;
      // 规则 1：显式 action.langTargets 来源。
      const langs = langTargetsByModal.get(key);
      if (langs?.size && !baseReferenced.has(key) && !langs.has(baseLanguage)) {
        const foreign = new Set([...langs].filter((lang) => lang !== baseLanguage));
        if (foreign.size) {
          if (!modals.has(key)) modals.set(key, new Set());
          for (const lang of foreign) modals.get(key).add(lang);
        }
      }
    }
    for (const node of nodes.values()) {
      if (node.role !== 'modal') continue;
      if (baseReferenced.has(node.id)) continue;
      // 规则 2：弹窗命名语言前缀来源。
      const baseName = String(node.name || '').split('@')[0].trim();
      const match = /^modal\/(?:(?:pc|mobile)[_-])?(cn|tw|en|jp|kr)(?![a-zA-Z])/i.exec(baseName);
      if (!match) continue;
      const lang = match[1].toLowerCase();
      if (lang === baseLanguage) continue;
      if (!modals.has(node.id)) modals.set(node.id, new Set());
      modals.get(node.id).add(lang);
    }
    // 规则 4：保守纯非基语脚本兜底（仅 baseLanguage=cn）：无触发器/无命名前缀时，
    // 子树文本全不含汉字且含谚文→kr、含假名→jp；纯拉丁/英文绝不归入。
    if (baseLanguage === 'cn') {
      const subtreeTexts = new Map(); // modalId -> [text]
      for (const node of nodes.values()) {
        if (node.type !== 'TEXT') continue;
        const text = String(node.text?.characters ?? node.characters ?? '').trim();
        if (!text) continue;
        const chain = [node.id, ...(node.ancestorIds ?? [])];
        let cursor = node.parentId ? nodes.get(node.parentId) : null;
        const guard = new Set();
        while (cursor && !guard.has(cursor.id)) {
          guard.add(cursor.id);
          chain.push(cursor.id);
          cursor = cursor.parentId ? nodes.get(cursor.parentId) : null;
        }
        for (const id of chain) {
          if (nodes.get(id)?.role !== 'modal') continue;
          if (!subtreeTexts.has(id)) subtreeTexts.set(id, []);
          subtreeTexts.get(id).push(text);
        }
      }
      for (const node of nodes.values()) {
        if (node.role !== 'modal' || modals.has(node.id)) continue;
        const texts = subtreeTexts.get(node.id) ?? [];
        if (!texts.length) continue;
        const allText = texts.join('\n');
        if (/\p{Script=Han}/u.test(allText)) continue;
        const langs = new Set();
        if (/\p{Script=Hangul}/u.test(allText)) langs.add('kr');
        if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(allText)) langs.add('jp');
        if (langs.size) modals.set(node.id, langs);
      }
    }
    // 规则 3：触发器传递归属，迭代至收敛。
    const modalIds = [...nodes.values()].filter((node) => node.role === 'modal').map((node) => node.id);
    const langsOfTrigger = (trigger) => {
      const out = new Set();
      for (const id of [trigger.id, ...(trigger.ancestorIds ?? [])]) {
        for (const lang of modals.get(id) ?? []) out.add(lang);
      }
      return out;
    };
    for (;;) {
      let changed = false;
      for (const modalId of modalIds) {
        if (modals.has(modalId)) continue;
        const triggers = triggersByModal.get(modalId) ?? [];
        if (!triggers.length) continue;
        const allInside = triggers.every((trigger) => langsOfTrigger(trigger).size > 0);
        if (!allInside) continue;
        const union = new Set();
        for (const trigger of triggers) for (const lang of langsOfTrigger(trigger)) union.add(lang);
        if (union.size) {
          modals.set(modalId, union);
          changed = true;
        }
      }
      if (!changed) break;
    }
    result.set(end, modals);
  }
  return result;
}

// 语言可见性标注（issue #253，B2 人确认通道）：inventory 节点 hiddenInLocales 命中
// 当前语言即该语言不出现。归并规则：
// 1) 标注节点隐藏；2) open-modal 触发器全隐藏的弹层连带隐藏（任一仍在的触发器能开它就不藏）；
// 3) 隐藏节点/弹层内的内容（文案/图片）不做外语制作也不计缺译文缺图——外语核验按「不该出现」验。
// 简中字节不变：标注含基础语言或范围外语言都是数据矛盾，直接拒。
export function localeHiddenNodes({ byEnd, meta, lang, scopeLanguages }) {
  const targets = scopeLanguages ?? null;
  const hiddenNodes = new Set();
  const triggers = new Map(); // modalNodeKey -> [triggerNode]
  const LANG_GATE_ROLES = new Set(['btn', 'hot', 'grp', 'dropmenu']);
  for (const end of meta.ends) {
    for (const node of byEnd[end].values()) {
      if (Array.isArray(node.hiddenInLocales) && node.hiddenInLocales.length) {
        if (node.hiddenInLocales.includes(meta.baseLanguage)) throw new Error('语言可见性标注包含基础语言（数据矛盾）：' + end + ' / ' + node.id);
        if (targets && node.hiddenInLocales.some((l) => !targets.includes(l))) throw new Error('语言可见性标注超出范围语言（数据矛盾）：' + end + ' / ' + node.id);
        if (node.hiddenInLocales.includes(lang)) hiddenNodes.add(end + ':' + node.id);
      }
      // 适龄徽章专项（2026-12-14 用户决定、2026-12-17 Lead 重申为既有裁定不需再裁定）：
      // 「外语页隐藏适龄徽章和它的弹窗」。CADPA 适龄是中国强制标识，外语页不该出现。
      // 既有通道是 hiddenInLocales 按 node id 绑定，但徽章在两个阶段是不同 id 的独立
      // 画框实例（1944:12251 vs 1944:12322），按 id 写的答案只对写答案那一阶段生效，
      // 另一阶段静默漏藏、剥图后残留空黑框（Lead 实审发现）。按节点名 btn/年龄 +
      // @lang=cn 声明 + 无 lang 变体锚定隐藏，弹窗经 open-modal 传递隐藏通道连带。
      if (lang !== meta.baseLanguage && node.role === 'btn' && /^btn\/年龄/.test(node.name ?? '')
        && Array.isArray(node.langs) && node.langs.length === 1 && node.langs[0] === meta.baseLanguage) {
        hiddenNodes.add(end + ':' + node.id);
      }
      // 通用 @lang 出现语言门：作用于 @lang 适用角色（btn/hot/grp/dropmenu），以及
      // 显式带 @lang= 标记的节点（如外语专属分隔线/装饰）和纯外语节点（langs 不含基础语言）。
      // 仅豁免普通 A8 img/ 换图实例（langs 含基础语言且名称不含 @lang=）。
      const nodeName = node.name ?? '';
      const hasExplicitLangMarker = nodeName.includes('@lang=');
      const isPureForeign = Array.isArray(node.langs) && node.langs.length && !node.langs.includes(meta.baseLanguage);
      const isCopyText = node.role === 'copy' || node.type === 'TEXT';
      if (Array.isArray(node.langs) && node.langs.length && !node.langs.includes(lang)
        && (LANG_GATE_ROLES.has(node.role) || (!isCopyText && (hasExplicitLangMarker || isPureForeign)))) {
        hiddenNodes.add(end + ':' + node.id);
      }
      const action = node.action;
      if (action?.type === 'open-modal') {
        for (const target of [...(action.targets ?? []), ...(action.target ? [action.target] : []), ...Object.values(action.langTargets ?? {})]) {
          if (!target?.id) continue;
          const key = end + ':' + target.id;
          if (!triggers.has(key)) triggers.set(key, []);
          triggers.get(key).push(node);
        }
      }
    }
  }
  // 内容继承：祖先链含隐藏节点即隐藏（弹层内 copy/img 跟着豁免）。
  const isHidden = (end, node) => hiddenNodes.has(end + ':' + node.id)
    || (node.ancestorIds ?? []).some((aid) => hiddenNodes.has(end + ':' + aid));
  // 弹层传递隐藏，迭代到收敛（弹层内触发器被藏会连锁藏它开的弹层）。
  for (;;) {
    let changed = false;
    for (const end of meta.ends) {
      const modals = [...byEnd[end].values()].filter((node) => node.role === 'modal');
      for (const modal of modals) {
        const key = end + ':' + modal.id;
        if (hiddenNodes.has(key)) continue;
        const owners = triggers.get(key) ?? [];
        if (owners.length && owners.every((trigger) => isHidden(end, trigger))) { hiddenNodes.add(key); changed = true; }
      }
    }
    if (!changed) break;
  }
  return { hiddenNodes, isHidden };
}

// 语言隐藏统一真相源（issue #385）：把 hiddenInLocales 归并出的节点键与原生外语弹窗
// 非目标语种隐藏合并到同一集合。E build、checkEEntry 与 f-proof 必须共用这里，
// 避免「构建过滤了义务但验包按原始清单重算」的两套口径。
export function resolveLocaleHiddenNodeKeys({ byEnd, meta, lang, scopeLanguages }) {
  const { hiddenNodes } = localeHiddenNodes({ byEnd, meta, lang, scopeLanguages });
  const nativeForeign = nativeForeignModalLangs({ byEnd, ends: meta.ends, baseLanguage: meta.baseLanguage });
  for (const endName of meta.ends ?? []) {
    for (const [modalId, langs] of nativeForeign.get(endName) ?? []) {
      if (!langs.has(lang)) hiddenNodes.add(endName + ':' + modalId);
    }
  }
  return { hiddenNodes, nativeForeign };
}

// 节点键是 end + ':' + nodeId，figma nodeId 自带冒号——必须按第一个冒号切分，
// 严禁 split(':') 把 nodeId 截断（否则 trace 永远查不到，隐藏列静默为空）。
export function hiddenNodeKeysToDomIds(hiddenNodeKeys, meta) {
  const domIds = [];
  const seen = new Set();
  for (const key of hiddenNodeKeys) {
    const sep = key.indexOf(':');
    if (sep < 0) continue;
    const end = key.slice(0, sep);
    const nodeId = key.slice(sep + 1);
    const trace = (meta.nodes ?? []).find((item) => item.end === end && item.nodeId === nodeId);
    if (trace?.domId && !seen.has(trace.domId)) {
      seen.add(trace.domId);
      domIds.push(trace.domId);
    }
  }
  return domIds;
}

export function computeLocaleHiddenDomIds({ byEnd, meta, lang, scopeLanguages }) {
  const { hiddenNodeKeys, hiddenDomIds } = (() => {
    const resolved = resolveLocaleHiddenNodeKeys({ byEnd, meta, lang, scopeLanguages });
    return { hiddenNodeKeys: resolved.hiddenNodes, hiddenDomIds: hiddenNodeKeysToDomIds(resolved.hiddenNodes, meta) };
  })();
  return { hiddenNodeKeys, hiddenDomIds };
}
