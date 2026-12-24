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
      // 通用 @lang 出现语言门：只作用于 @lang 适用角色（btn/hot/grp/dropmenu）。
      // img/ 语言换图实例的 langs 来自 A8 lang 轴变体，不是 A11 显隐门，绝不能隐藏。
      if (LANG_GATE_ROLES.has(node.role)
        && Array.isArray(node.langs) && node.langs.length && !node.langs.includes(lang)) {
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
