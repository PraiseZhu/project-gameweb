// Wave 2-D 动态状态审计：静态扫描 CSS 脆性直接子代状态选择器 +
// 真实 Chromium 成对正反态（active / inactive 双向）校验。
// 纯通用实现，不含任何业务名称或外部链接。

const STATE_TOKENS = [
  '[data-nav-control]', '[data-menu]', '[data-tab-group]', '[data-state',
  '[data-overlay]', '[data-menu-open', '[aria-current', '[aria-selected',
  '[aria-expanded', '[data-selected-art]', '[data-variant-value',
  '[data-modal-stack', '[data-modal-parent',
];

function splitSelectorList(prelude) {
  const parts = [];
  let depth = 0;
  let quote = '';
  let current = '';
  for (const char of prelude) {
    if (quote) {
      current += char;
      if (char === quote) quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function extractCssSelectors(cssText) {
  const text = String(cssText ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [];
  let index = 0;
  let buffer = '';
  let depth = 0;
  let quote = '';
  while (index < text.length) {
    const char = text[index];
    if (quote) {
      buffer += char;
      if (char === quote && text[index - 1] !== '\\') quote = '';
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
      index += 1;
      continue;
    }
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth = Math.max(0, depth - 1);
    if (char === ';' && depth === 0) {
      buffer = '';
      index += 1;
      continue;
    }
    if (char === '{') {
      const prelude = buffer.trim();
      buffer = '';
      if (prelude && !prelude.startsWith('@')) selectors.push(...splitSelectorList(prelude));
      if (prelude.startsWith('@')) {
        index += 1;
        continue;
      }
      const end = text.indexOf('}', index);
      index = end < 0 ? text.length : end + 1;
      continue;
    }
    if (char === '}') {
      buffer = '';
      index += 1;
      continue;
    }
    buffer += char;
    index += 1;
  }
  return selectors;
}

function hasTopLevelChildCombinator(selector) {
  let depth = 0;
  let quote = '';
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (quote) {
      if (char === quote && selector[index - 1] !== '\\') quote = '';
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '(' || char === '[') {
      depth += 1;
      continue;
    }
    if (char === ')' || char === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (char === '>' && depth === 0) return true;
  }
  return false;
}

function isBrittleStateSelector(selector) {
  if (!hasTopLevelChildCombinator(selector)) return false;
  if (!STATE_TOKENS.some((token) => selector.includes(token))) return false;
  // 弹窗关闭按钮的定位规则允许直接子代几何（Wave 1-B B3 / SC-D2 保留）。
  if (/^\.overlay\s*>\s*\[data-dialog-close\]$/.test(selector.trim())) return false;
  return true;
}

export function auditDynamicStateSelectors(cssText) {
  const selectors = extractCssSelectors(cssText);
  const violations = [];
  for (const selector of selectors) {
    if (!isBrittleStateSelector(selector)) continue;
    violations.push({ selector, reason: 'brittle-direct-child-state-selector' });
  }
  return { ok: violations.length === 0, violations };
}

const DEFAULT_STATE = {
  nav: { attr: 'aria-current', active: 'true', inactive: 'false', property: 'visibility', activeValue: 'visible', inactiveValue: 'hidden' },
  dropmenu: { attr: 'aria-selected', active: 'true', inactive: 'false', property: 'visibility', activeValue: 'visible', inactiveValue: 'hidden' },
  switch: { attr: 'aria-selected', active: 'true', inactive: 'false', property: 'opacity', activeValue: '1', inactiveValue: '0' },
  modal: { attr: 'hidden', syncInert: true, active: 'false', inactive: 'true', boolean: true },
};

async function setState(page, item) {
  await page.evaluate(({ selector, attrs, attr, value, bool }) => {
    const element = document.querySelector(selector);
    if (!element) return;
    const list = attrs ?? [attr];
    for (const name of list) {
      if (bool) {
        if (value === 'true') element.setAttribute(name, '');
        else element.removeAttribute(name);
      } else element.setAttribute(name, value);
    }
  }, item);
}

async function inspectTargets(page, targets) {
  return page.evaluate((selectors) => selectors.map((selector) => {
    const element = document.querySelector(selector);
    if (!element) return { selector, found: false, visible: false, propertyValue: null };
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const hidden = Boolean(element.closest('[hidden],[inert]'));
    return {
      selector,
      found: true,
      visible: !hidden && style.display !== 'none' && style.visibility !== 'hidden'
        && Number(style.opacity) > 0 && box.width > 0 && box.height > 0,
      propertyValue: style.visibility,
      opacity: style.opacity,
      display: style.display,
    };
  }), targets);
}

export async function auditPairedStateTransitions(page, cases = []) {
  const results = [];
  for (const entry of cases) {
    const kind = entry.kind ?? 'generic';
    const preset = DEFAULT_STATE[kind] ?? { attr: 'aria-selected', active: 'true', inactive: 'false' };
    const rootSelector = entry.root ?? entry.selector;
    const stateSelector = entry.stateSelector ?? rootSelector;
    const attr = entry.attr ?? preset.attr;
    const syncInert = entry.syncInert ?? preset.syncInert ?? false;
    const attrs = entry.attrs ?? preset.attrs ?? (syncInert ? [attr, 'inert'] : [attr]);
    const activeValue = String(entry.activeValue ?? preset.active ?? 'true');
    const inactiveValue = String(entry.inactiveValue ?? preset.inactive ?? 'false');
    const bool = entry.boolean ?? preset.boolean ?? false;
    const targets = (entry.targets ?? (entry.target ? [entry.target] : []))
      .map((target) => typeof target === 'string' ? { selector: target } : target);
    const checks = [];
    const originalState = await page.evaluate(({ selector, attrs }) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      return attrs.map((name) => ({ attr: name, hadAttr: element.hasAttribute(name), originalValue: element.getAttribute(name) }));
    }, { selector: stateSelector, attrs });
    const apply = (value) => setState(page, { selector: stateSelector, attrs, attr, value, bool });
    const verify = async (phase, expectVisible) => {
      const observed = await inspectTargets(page, targets.map((target) => target.selector));
      for (const row of observed) {
        const target = targets.find((item) => item.selector === row.selector);
        const property = target?.property ?? preset.property;
        const activeValueExpected = target?.active ?? preset.activeValue;
        const inactiveValueExpected = target?.inactive ?? preset.inactiveValue;
        let ok = row.found && row.visible === expectVisible;
        if (property === 'visibility' || property === 'opacity' || property === 'display') {
          const expected = expectVisible ? activeValueExpected : inactiveValueExpected;
          const actual = property === 'opacity' ? row.opacity : property === 'visibility' ? row.propertyValue : row.display;
          if (expected != null) ok = ok && String(actual) === String(expected);
        }
        checks.push({ phase, selector: row.selector, expectVisible, ok, observed: row });
      }
    };
    try {
      await apply(activeValue);
      await verify('active', true);
      await apply(inactiveValue);
      await verify('inactive', false);
      await apply(activeValue);
      await verify('active-return', true);
      await apply(inactiveValue);
      await verify('inactive-return', false);
    } finally {
      if (originalState) {
        await page.evaluate(({ selector, originalState }) => {
          const element = document.querySelector(selector);
          if (!element) return;
          for (const item of originalState) {
            if (item.hadAttr) element.setAttribute(item.attr, item.originalValue ?? '');
            else element.removeAttribute(item.attr);
          }
        }, { selector: stateSelector, originalState });
      }
    }
    results.push({
      name: entry.name ?? entry.id ?? kind,
      kind,
      ok: checks.every((check) => check.ok),
      checks,
    });
  }
  return { ok: results.every((result) => result.ok), results };
}
