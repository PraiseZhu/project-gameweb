import {
  G1_REQUIRED_INTERACTIONS,
  G1_REQUIRED_MENU_KINDS,
  WAVE1_G_RULE,
  judgeG1Geometry,
  judgeG1Interactions,
  judgeOverlayStackMarkers,
  localeTag,
} from './gate-contract.mjs';

const waitTick = (page, milliseconds = 15) => page.waitForTimeout(milliseconds);

function byId(page, id) {
  const escaped = String(id).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator('[id="' + escaped + '"]');
}

async function closeAllOverlays(page, end) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const openCount = await page.evaluate((end) => {
      const visible = (node) => {
        if (!node || node.closest('[hidden],[inert]')) return false;
        if (typeof node.checkVisibility === 'function'
          && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
      if (!device) return 0;
      return [...device.querySelectorAll('[data-overlay]')].filter((node) => !node.hidden && !node.inert && visible(node)).length;
    }, end);
    if (!openCount) return;
    await page.keyboard.press('Escape');
    await waitTick(page, 10);
  }
  throw new Error('G1 无法清空当前已打开的弹层');
}

async function currentScreenId(page, end) {
  return page.evaluate((end) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    if (!device) return null;
    return [...device.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current') && visible(node))?.id ?? null;
  }, end);
}

async function collectGeometry(page, end, width, height) {
  return page.evaluate(({ end, width, height }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const rectOf = (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const devices = [...document.querySelectorAll('[data-device]')].filter(visible);
    const device = devices.find((node) => node.dataset.device === end) ?? null;
    const screen = device ? [...device.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current') && visible(node)) : null;
    const covers = screen ? [...screen.querySelectorAll('img.cover,img[data-hero-background]')].filter(visible).map((node) => {
      const rect = rectOf(node);
      return { id: node.id || node.getAttribute('src') || 'cover', ...rect,
        pass: rect.left <= 2 && rect.right >= width - 2 && rect.top <= 2 && rect.bottom >= height - 2 };
    }) : [];
    const members = [];
    for (const node of device ? [...device.querySelectorAll('[data-viewport-side]')].filter(visible) : []) {
      const rect = rectOf(node);
      const anchor = node.getAttribute('data-fg-anchor') || '';
      const side = node.dataset.viewportSide || (anchor.startsWith('left') ? 'left' : anchor.startsWith('right') ? 'right'
        : rect.left + rect.width / 2 < width / 2 ? 'left' : 'right');
      members.push({ id: node.id || 'side-' + members.length, side, rect });
    }
    const foregroundGroups = new Map();
    const foregroundPieces = device ? [...device.querySelectorAll('[data-foreground-owner]')].filter(visible) : [];
    for (const piece of foregroundPieces) {
      const owner = piece.dataset.foregroundOwner || piece.id || 'foreground';
      const current = foregroundGroups.get(owner) ?? { id: owner, anchor: piece.getAttribute('data-fg-anchor') || '', rects: [] };
      current.rects.push(rectOf(piece));
      foregroundGroups.set(owner, current);
    }
    for (const group of foregroundGroups.values()) {
      const left = Math.min(...group.rects.map((rect) => rect.left));
      const right = Math.max(...group.rects.map((rect) => rect.right));
      const top = Math.min(...group.rects.map((rect) => rect.top));
      const bottom = Math.max(...group.rects.map((rect) => rect.bottom));
      const side = group.anchor.startsWith('left') ? 'left' : group.anchor.startsWith('right') ? 'right'
        : left + (right - left) / 2 < width / 2 ? 'left' : 'right';
      members.push({ id: group.id, side, rect: { left, right, top, bottom, width: right - left, height: bottom - top } });
    }
    const soloForeground = device ? [...device.querySelectorAll('[data-foreground]:not([data-foreground-owner])')].filter(visible) : [];
    for (const node of soloForeground) {
      const rect = rectOf(node);
      const anchor = node.getAttribute('data-fg-anchor') || '';
      const side = anchor.startsWith('left') ? 'left' : anchor.startsWith('right') ? 'right'
        : rect.left + rect.width / 2 < width / 2 ? 'left' : 'right';
      members.push({ id: node.id || 'foreground-' + members.length, side, rect });
    }
    const topRailNode = device ? [...device.querySelectorAll('[data-viewport-rail="top"]')].find(visible) : null;
    let topRail = { present: false, controls: [], rightMargin: null };
    if (topRailNode) {
      const controls = [...topRailNode.querySelectorAll('button,a[href],[data-action]')].filter(visible).map((node) => {
        const rect = rectOf(node);
        return { id: node.id || node.tagName.toLowerCase(), ...rect,
          inside: rect.left >= -1 && rect.right <= width + 1 && rect.top >= -1 && rect.bottom <= height + 1 };
      }).filter((control) => (control.left + control.right) / 2 > width / 2);
      topRail = { present: true, controls,
        rightMargin: controls.length ? width - Math.max(...controls.map((control) => control.right)) : null };
    }
    return {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      device: device?.dataset.device ?? null,
      visibleDeviceCount: devices.length,
      horizontalOverflow: Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0) > width + 1,
      covers,
      sideMembers: members,
      topRail,
    };
  }, { end, width, height });
}

async function collectLocaleVisibility(page, { language, tag }) {
  return page.evaluate(({ language, tag }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const foreignNodes = [...document.querySelectorAll('[data-foreign-lang-node]')].map((node) => {
      const languages = String(node.getAttribute('data-foreign-langs') || '').split(/[\s,]+/).filter(Boolean);
      const shown = visible(node);
      return { id: node.id || null, languages, visible: shown };
    });
    const violations = [];
    for (const row of foreignNodes) {
      if (row.visible && !row.languages.includes(language)) violations.push('foreign-visible:' + (row.id || 'unknown'));
    }
    const slots = new Map();
    for (const node of [...document.querySelectorAll('[data-variant-slot]')].filter(visible)) {
      const key = node.getAttribute('data-variant-slot') || '';
      if (key) slots.set(key, (slots.get(key) ?? 0) + 1);
    }
    for (const [slot, count] of slots) if (count !== 1) violations.push('variant-slot-visible-count:' + slot + ':' + count);
    return {
      ok: document.documentElement.lang === tag && violations.length === 0,
      htmlLang: document.documentElement.lang,
      expectedLang: tag,
      foreignNodes,
      visibleVariantSlots: Object.fromEntries(slots),
      violations,
    };
  }, { language, tag });
}

async function readVisibleActions(page, end, config) {
  return page.evaluate(({ end, actions }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    if (!device) return [];
    return [...device.querySelectorAll('[data-action]')].filter(visible).map((node) => {
      const actionId = node.dataset.originalAction || node.id;
      const action = actions[actionId] ?? null;
      return { domId: node.id, actionId, type: action?.type ?? null, targets: action?.targets ?? [],
        langTargets: action?.langTargets ?? null, value: action?.value ?? null, key: action?.key ?? null };
    });
  }, { end, actions: config.actions });
}

async function safeOutsidePoint(page) {
  return page.evaluate(() => {
    const blocked = '[data-action],button,a[href],input,select,textarea,label,[data-overlay],[data-menu]';
    for (let top = 24; top < window.innerHeight - 24; top += 40) {
      for (let left = 24; left < window.innerWidth - 24; left += 40) {
        const node = document.elementFromPoint(left, top);
        if (!node || node.closest(blocked)) continue;
        return { x: left, y: top };
      }
    }
    return { x: 2, y: 2 };
  });
}

async function menuState(page, toggle) {
  return page.evaluate(({ toggleId, panelId }) => {
    const toggleNode = document.getElementById(toggleId);
    const panel = document.getElementById(panelId);
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    return { expanded: toggleNode?.getAttribute('aria-expanded') === 'true',
      hidden: Boolean(panel?.hidden), inert: Boolean(panel?.inert), visible: visible(panel) };
  }, { toggleId: toggle.domId, panelId: toggle.panelId });
}

async function openMenu(page, toggle) {
  await closeAllOverlays(page, toggle.end);
  await byId(page, toggle.domId).click();
  await page.waitForFunction(({ panelId }) => {
    const panel = document.getElementById(panelId);
    return Boolean(panel && !panel.hidden && !panel.inert && panel.getClientRects().length);
  }, { panelId: toggle.panelId }, { timeout: 2000 });
  const state = await menuState(page, toggle);
  if (!state.expanded || state.hidden || state.inert || !state.visible) {
    throw new Error('G1 菜单展开状态错误：' + toggle.domId + ' ' + JSON.stringify(state));
  }
}

async function waitMenuClosed(page, toggle) {
  await page.waitForFunction(({ toggleId, panelId }) => {
    const toggleNode = document.getElementById(toggleId);
    const panel = document.getElementById(panelId);
    return toggleNode?.getAttribute('aria-expanded') === 'false' && panel?.hidden === true && panel?.inert === true;
  }, { toggleId: toggle.domId, panelId: toggle.panelId }, { timeout: 2000 });
  const state = await menuState(page, toggle);
  if (state.expanded || !state.hidden || !state.inert || state.visible) {
    throw new Error('G1 菜单收起状态错误：' + toggle.domId + ' ' + JSON.stringify(state));
  }
}

function actionAddress(config, key) {
  if (!key) return null;
  if (Object.hasOwn(config.languageUrls ?? {}, key)) return config.languageUrls[key];
  if (Object.hasOwn(config.links ?? {}, key)) return config.links[key];
  const social = config.social?.[key];
  return social && typeof social === 'object' ? social.url ?? null : null;
}

async function auditOneMenu(page, end, toggle, config, interactions) {
  const info = await page.evaluate(({ panelId, actions, languageUrls }) => {
    const panel = document.getElementById(panelId);
    if (!panel) return { missing: true };
    const options = [...panel.querySelectorAll('[data-action]')].map((node) => {
      const actionId = node.dataset.originalAction || node.id;
      const action = actions[actionId] ?? null;
      return { domId: node.id, actionId, type: action?.type ?? null, targets: action?.targets ?? [],
        value: action?.value ?? null, key: action?.key ?? null };
    }).filter((item) => ['menu-select', 'open-link'].includes(item.type));
    const language = options.some((item) => item.type === 'open-link'
      && (String(item.key ?? '').startsWith('language-') || Object.hasOwn(languageUrls ?? {}, item.key ?? '')));
    const areaCode = options.some((item) => item.type === 'menu-select' && /^\+\d/.test(String(item.value ?? '').trim()));
    return { missing: false, menuKind: language ? 'language' : areaCode ? 'area-code' : 'benefit',
      options, dismissOutside: panel.hasAttribute('data-dismiss-outside') };
  }, { panelId: toggle.panelId, actions: config.actions, languageUrls: config.languageUrls });
  if (info.missing) throw new Error('G1 菜单面板缺失：' + toggle.domId + ' -> ' + toggle.panelId);
  await closeAllOverlays(page, end);
  const initial = await menuState(page, toggle);
  if (initial.expanded || !initial.hidden || !initial.inert) {
    throw new Error('G1 菜单初始态不是关闭态：' + toggle.domId);
  }
  const representatives = [];
  for (const type of ['open-link', 'menu-select']) {
    const option = info.options.find((item) => item.type === type);
    if (option) representatives.push(option);
  }
  const tested = [];
  for (const option of representatives) {
    await openMenu(page, toggle);
    const before = await page.evaluate(({ ids, targets }) => ({
      openedCount: window.__g1Opened?.length ?? 0,
      texts: Object.fromEntries(targets.map((id) => [id, document.getElementById(id)?.textContent?.trim() ?? null])),
    }), { ids: [option.domId], targets: option.targets });
    await byId(page, option.domId).click();
    await waitMenuClosed(page, toggle);
    if (option.type === 'open-link') {
      const expected = actionAddress(config, option.key);
      const opened = await page.evaluate(() => window.__g1Opened ?? []);
      const fresh = opened.slice(before.openedCount);
      if (expected) {
        const hit = fresh.some((value) => {
          if (typeof value !== 'string') return false;
          return value === expected || value.endsWith('/' + expected)
            || (expected.startsWith('http') && value === new URL(expected).href);
        });
        if (!hit) throw new Error('G1 菜单链接动作未触发：' + option.domId + ' 期望 ' + expected);
      }
    } else if (option.value != null) {
      const afterTexts = await page.evaluate((targets) => Object.fromEntries(targets.map((id) => [id, document.getElementById(id)?.textContent?.trim() ?? null])), option.targets);
      for (const targetId of option.targets) {
        if (!String(afterTexts[targetId] ?? '').includes(String(option.value))) {
          throw new Error('G1 菜单选项未更新目标文案：' + option.domId + ' -> ' + targetId);
        }
      }
    }
    tested.push(option.domId);
    if (option.type === 'menu-select') {
      interactions.push({ kind: 'menu-select', menuId: toggle.panelId, optionId: option.domId,
        targets: option.targets, value: option.value, status: 'pass' });
    }
  }
  await openMenu(page, toggle);
  await page.keyboard.press('Escape');
  await waitMenuClosed(page, toggle);
  let outsideClosed = null;
  if (info.dismissOutside) {
    await openMenu(page, toggle);
    const point = await safeOutsidePoint(page);
    await page.mouse.click(point.x, point.y);
    await waitMenuClosed(page, toggle);
    outsideClosed = true;
  }
  interactions.push({ kind: 'menu-toggle', id: toggle.domId, panelId: toggle.panelId,
    menuKind: info.menuKind, optionCount: info.options.length, optionsTested: tested,
    escapeClosed: true, outsideClosed, status: 'pass' });
}

async function auditStatesOnCurrentScreen(page, end, config, interactions, seenHosts) {
  const hosts = await page.evaluate((end) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    if (!device) return [];
    return [...device.querySelectorAll('[data-state][data-state-host]')].filter(visible).map((node) => ({
      domId: node.id,
      state: node.dataset.state ?? null,
      faces: [...node.children].filter((child) => child.hasAttribute('data-variant-value')).map((child) => child.dataset.variantValue),
    }));
  }, end);
  const actions = await readVisibleActions(page, end, config);
  for (const host of hosts) {
    if (seenHosts.has(host.domId) || host.faces.length < 2) continue;
    const controls = actions.filter((item) => ['set-state', 'toggle-state'].includes(item.type) && item.targets.includes(host.domId));
    if (!controls.length) continue;
    seenHosts.add(host.domId);
    const initial = host.state;
    const observed = new Set([initial]);
    for (const control of controls) {
      const before = await page.evaluate((id) => document.getElementById(id)?.dataset.state ?? null, host.domId);
      const expected = control.type === 'set-state' ? String(control.value)
        : host.faces[(host.faces.indexOf(before) + 1 + host.faces.length) % host.faces.length];
      await byId(page, control.domId).click();
      await page.waitForFunction(({ id, expected }) => document.getElementById(id)?.dataset.state === expected,
        { id: host.domId, expected }, { timeout: 2000 });
      const fact = await page.evaluate((id) => {
        const node = document.getElementById(id);
        const children = [...node.children].filter((child) => child.hasAttribute('data-variant-value'));
        const visible = (child) => !child.hidden && !child.inert && child.getClientRects().length > 0
          && child.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
        return { state: node.dataset.state ?? null, visibleFaces: children.filter(visible).length,
          visibleValues: children.filter(visible).map((child) => child.dataset.variantValue),
          hiddenInertFaces: children.filter((child) => child.hidden && child.inert).length, faceCount: children.length };
      }, host.domId);
      if (fact.state !== expected || fact.visibleFaces !== 1 || fact.visibleValues[0] !== expected
        || fact.hiddenInertFaces !== fact.faceCount - 1) {
        throw new Error('G1 状态宿主切换不符：' + host.domId + ' ' + JSON.stringify(fact));
      }
      observed.add(fact.state);
      interactions.push({ kind: 'state-switch', hostId: host.domId, actionId: control.actionId,
        from: before, to: fact.state, visibleFaces: fact.visibleFaces, status: 'pass' });
    }
    if (observed.size < 2) throw new Error('G1 状态切换未覆盖前后态：' + host.domId);
    for (let attempt = 0; attempt < host.faces.length + 2; attempt += 1) {
      const current = await page.evaluate((id) => document.getElementById(id)?.dataset.state ?? null, host.domId);
      if (current === initial) break;
      const restore = actions.find((item) => item.type === 'set-state' && item.targets.includes(host.domId) && String(item.value) === initial)
        ?? actions.find((item) => item.type === 'toggle-state' && item.targets.includes(host.domId));
      if (!restore) throw new Error('G1 状态宿主无法恢复初始态：' + host.domId);
      await byId(page, restore.domId).click();
      await waitTick(page, 10);
    }
    const restored = await page.evaluate((id) => document.getElementById(id)?.dataset.state ?? null, host.domId);
    if (restored !== initial) throw new Error('G1 状态宿主恢复失败：' + host.domId);
  }
}

async function visitScreensAndAudit(page, end, config, interactions) {
  const screenCount = await page.locator('[data-device="' + end + '"] [data-screen]').count();
  const seenScreens = new Set();
  const seenMenus = new Set();
  const seenHosts = new Set();
  for (let index = 0; index < screenCount; index += 1) {
    await closeAllOverlays(page, end);
    const screenId = await currentScreenId(page, end);
    if (!screenId || seenScreens.has(screenId)) break;
    seenScreens.add(screenId);
    const toggles = await page.evaluate(({ end, actions }) => {
      const visible = (node) => {
        if (!node || node.closest('[hidden],[inert]')) return false;
        if (typeof node.checkVisibility === 'function'
          && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
      if (!device) return [];
      return [...device.querySelectorAll('[data-action][aria-expanded]')].filter(visible).map((node) => {
        const actionId = node.dataset.originalAction || node.id;
        const action = actions[actionId] ?? null;
        return { domId: node.id, end, actionId, type: action?.type ?? null,
          panelId: node.getAttribute('aria-controls') || action?.targets?.[0] || null };
      }).filter((item) => item.type === 'toggle-menu' && item.panelId);
    }, { end, actions: config.actions });
    for (const toggle of toggles) {
      if (seenMenus.has(toggle.domId)) continue;
      seenMenus.add(toggle.domId);
      await auditOneMenu(page, end, toggle, config, interactions);
    }
    await auditStatesOnCurrentScreen(page, end, config, interactions, seenHosts);
    if (index + 1 < screenCount) {
      const before = screenId;
      await page.keyboard.press('PageDown');
      await page.waitForFunction(({ end, before }) => {
        const visible = (node) => Boolean(node && !node.closest('[hidden],[inert]') && node.getClientRects().length > 0);
        const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
        const current = device ? [...device.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current') && visible(node)) : null;
        return Boolean(current && current.id !== before);
      }, { end, before }, { timeout: 2000 }).catch(() => {});
    }
  }
  await closeAllOverlays(page, end);
}

async function goToScreen(page, end, targetId) {
  if (!targetId) return;
  if (await currentScreenId(page, end) === targetId) return;
  const navControls = await readVisibleActions(page, end, await page.evaluate(() => ({
    actions: window.OnePageConfig?.actions ?? {},
  })));
  const direct = navControls.find((item) => item.type === 'go-section' && item.targets.includes(targetId));
  if (direct) {
    await byId(page, direct.domId).click();
  } else {
    const screenCount = await page.locator('[data-device="' + end + '"] [data-screen]').count();
    for (let attempt = 0; attempt < screenCount + 1; attempt += 1) {
      if (await currentScreenId(page, end) === targetId) break;
      await page.keyboard.press('PageDown');
      await waitTick(page, 20);
    }
  }
  await page.waitForFunction(({ end, targetId }) => {
    const visible = (node) => Boolean(node && !node.closest('[hidden],[inert]') && node.getClientRects().length > 0);
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    const current = device ? [...device.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current') && visible(node)) : null;
    return current?.id === targetId;
  }, { end, targetId }, { timeout: 2000 });
}

async function auditSecondaryOverlay(page, end, config, interactions, requireOverlayStackMarkers) {
  const candidates = await page.evaluate(({ end, actions }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    if (!device) return [];
    const actionNodes = [...device.querySelectorAll('[data-action]')].map((node) => {
      const actionId = node.dataset.originalAction || node.id;
      return { domId: node.id, actionId, node, action: actions[actionId] ?? null };
    }).filter((item) => item.action?.type === 'open-modal' && !item.node.closest('[data-overlay]'));
    const overlays = [...device.querySelectorAll('[data-overlay]:not([data-menu])')];
    for (const parent of overlays) {
      const parentAction = actionNodes.find((item) => (item.action.targets ?? []).includes(parent.id));
      if (!parentAction) continue;
      for (const child of overlays) {
        if (child === parent) continue;
        const childAction = [...device.querySelectorAll('[data-action]')].map((node) => {
          const actionId = node.dataset.originalAction || node.id;
          return { domId: node.id, actionId, node, action: actions[actionId] ?? null };
        }).find((item) => parent.contains(item.node) && item.action?.type === 'open-modal'
          && (item.action.targets ?? []).includes(child.id));
        if (!childAction) continue;
        return [{ parentId: parent.id, childId: child.id, parentOpenerDomId: parentAction.domId,
          childOpenerDomId: childAction.domId, parentScreenId: parentAction.node.closest('[data-screen]')?.id ?? null }];
      }
    }
    return [];
  }, { end, actions: config.actions });
  if (!candidates.length) return false;
  const candidate = candidates[0];
  await closeAllOverlays(page, end);
  await goToScreen(page, end, candidate.parentScreenId);
  await byId(page, candidate.parentOpenerDomId).click();
  await page.waitForFunction((id) => {
    const node = document.getElementById(id);
    return Boolean(node && !node.hidden && !node.inert && node.getClientRects().length);
  }, candidate.parentId, { timeout: 2000 });
  await byId(page, candidate.childOpenerDomId).click();
  await page.waitForFunction((id) => {
    const node = document.getElementById(id);
    return Boolean(node && !node.hidden && !node.inert && node.getClientRects().length);
  }, candidate.childId, { timeout: 2000 });
  const markers = await page.evaluate(({ parentId, childId }) => {
    const parent = document.getElementById(parentId);
    const child = document.getElementById(childId);
    const depthPresent = parent?.hasAttribute('data-modal-stack-depth') || child?.hasAttribute('data-modal-stack-depth');
    const parentPresent = child?.hasAttribute('data-modal-parent');
    return { present: Boolean(depthPresent || parentPresent),
      parentDepth: Number(parent?.getAttribute('data-modal-stack-depth')),
      childDepth: Number(child?.getAttribute('data-modal-stack-depth')),
      childParent: child?.getAttribute('data-modal-parent') ?? null };
  }, candidate);
  let markerVerdict = { ok: false, failures: ['overlay-stack-markers-missing'] };
  if (markers.present) {
    markerVerdict = judgeOverlayStackMarkers({ parentId: candidate.parentId, childId: candidate.childId, ...markers, present: true });
    if (!markerVerdict.ok) throw new Error('G1 弹窗层级栈标记不符：' + markerVerdict.failures.join(','));
  } else if (requireOverlayStackMarkers) {
    throw new Error('G1 弹窗缺少 data-modal-stack-depth / data-modal-parent 层级契约');
  }
  const closeControl = await page.evaluate(({ childId, actions }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const child = document.getElementById(childId);
    if (!child) return null;
    const actionNodes = [...child.querySelectorAll('[data-action]')].filter(visible).map((node) => ({
      domId: node.id, action: actions[node.dataset.originalAction || node.id] ?? null,
    }));
    const closeAction = actionNodes.find((item) => ['close-modal', 'close-menu'].includes(item.action?.type)
      && (item.action.targets ?? []).includes(childId));
    if (closeAction) return closeAction.domId;
    return [...child.querySelectorAll('[data-dialog-close]')].filter(visible)[0]?.id ?? null;
  }, { childId: candidate.childId, actions: config.actions });
  if (closeControl) await byId(page, closeControl).click();
  else await page.keyboard.press('Escape');
  await page.waitForFunction(({ parentId, childId }) => {
    const visible = (node) => Boolean(node && !node.hidden && !node.inert && node.getClientRects().length > 0);
    return document.getElementById(childId)?.hidden === true
      && document.getElementById(childId)?.inert === true && visible(document.getElementById(parentId));
  }, { parentId: candidate.parentId, childId: candidate.childId }, { timeout: 2000 }).catch(() => {});
  const after = await page.evaluate(({ parentId, childId, childOpenerDomId }) => {
    const parent = document.getElementById(parentId);
    const child = document.getElementById(childId);
    const opener = document.getElementById(childOpenerDomId);
    const visible = (node) => Boolean(node && !node.hidden && !node.inert && node.getClientRects().length > 0);
    return { parentVisibleAfterClose: visible(parent), childHiddenAfterClose: Boolean(child?.hidden && child?.inert),
      focusReturned: Boolean(opener && (document.activeElement === opener || opener.contains(document.activeElement))) };
  }, { parentId: candidate.parentId, childId: candidate.childId, childOpenerDomId: candidate.childOpenerDomId });
  if (!after.parentVisibleAfterClose || !after.childHiddenAfterClose || !after.focusReturned) {
    throw new Error('G1 次级弹窗关闭未正确返回上一层：' + JSON.stringify(after));
  }
  interactions.push({ kind: 'secondary-overlay-return', parentId: candidate.parentId, childId: candidate.childId,
    closeVia: closeControl ? closeControl : 'Escape', parentVisibleAfterClose: true, childHiddenAfterClose: true,
    focusReturned: true, markers: { present: markers.present, ok: markerVerdict.ok }, status: 'pass' });
  await closeAllOverlays(page, end);
  return true;
}

async function auditScreenNavOverlay(page, end, config, interactions) {
  await closeAllOverlays(page, end);
  const beforeScreen = await currentScreenId(page, end);
  const actions = await readVisibleActions(page, end, config);
  const nav = actions.find((item) => item.type === 'go-section' && item.targets.length
    && item.targets[0] !== beforeScreen);
  if (!nav) return false;
  const targetScreen = nav.targets[0];
  await byId(page, nav.domId).click();
  await page.waitForFunction(({ end, targetScreen }) => {
    const visible = (node) => Boolean(node && !node.closest('[hidden],[inert]') && node.getClientRects().length > 0);
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    const current = device ? [...device.querySelectorAll('[data-screen]')].find((node) => node.classList.contains('is-current') && visible(node)) : null;
    return current?.id === targetScreen;
  }, { end, targetScreen }, { timeout: 2000 });
  const navFacts = await page.evaluate(({ end, targetScreen, beforeScreen }) => {
    const visible = (node) => {
      if (!node || node.closest('[hidden],[inert]')) return false;
      if (typeof node.checkVisibility === 'function'
        && !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true, visibilityProperty: true })) return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end && visible(node));
    if (!device) return { ok: false, reason: 'device-missing' };
    const screens = [...device.querySelectorAll('[data-screen]')];
    const current = screens.find((node) => node.classList.contains('is-current') && visible(node));
    const previous = screens.find((node) => node.id === beforeScreen);
    const navControls = [...device.querySelectorAll('[data-action][data-nav-control]')].filter(visible).map((node) => {
      const actionId = node.dataset.originalAction || node.id;
      const action = window.OnePageConfig?.actions?.[actionId] ?? null;
      return { domId: node.id, targets: action?.targets ?? [], current: node.getAttribute('aria-current'),
        selected: node.classList.contains('is-selected') };
    });
    const active = navControls.filter((item) => item.targets.includes(targetScreen));
    const ok = current?.id === targetScreen && !current.hidden && !current.inert && current.getAttribute('aria-hidden') !== 'true'
      && (!previous || !previous.classList.contains('is-current'))
      && (!previous || (previous.inert === true && previous.getAttribute('aria-hidden') === 'true'))
      && active.length > 0 && active.every((item) => item.current === 'true' && item.selected)
      && navControls.filter((item) => !item.targets.includes(targetScreen)).every((item) => item.current !== 'true');
    return { ok, currentScreen: current?.id ?? null, navControls };
  }, { end, targetScreen, beforeScreen });
  if (!navFacts.ok) throw new Error('G1 切屏与 aria-current 状态错误：' + JSON.stringify(navFacts));
  const afterActions = await readVisibleActions(page, end, config);
  const overlayOpener = afterActions.find((item) => item.type === 'open-modal' && item.domId !== nav.domId)
    ?? afterActions.find((item) => ['open-menu', 'toggle-menu'].includes(item.type)
      && item.targets.length && item.domId !== nav.domId);
  if (!overlayOpener) return false;
  const isModal = overlayOpener.type === 'open-modal';
  await byId(page, overlayOpener.domId).click();
  await page.waitForFunction(({ end, isModal }) => {
    const visible = (node) => Boolean(node && !node.hidden && !node.inert && node.getClientRects().length > 0);
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end);
    const selector = isModal ? '[data-overlay]:not([data-menu])' : '[data-overlay]';
    return Boolean(device && [...device.querySelectorAll(selector)].some(visible));
  }, { end, isModal }, { timeout: 2000 });
  const overlayFact = await page.evaluate(({ end, isModal }) => {
    const visible = (node) => Boolean(node && !node.hidden && !node.inert && node.getClientRects().length > 0);
    const device = [...document.querySelectorAll('[data-device]')].find((node) => node.dataset.device === end);
    const selector = isModal ? '[data-overlay]:not([data-menu])' : '[data-overlay]';
    const opened = device ? [...device.querySelectorAll(selector)].filter(visible) : [];
    const node = opened.at(-1) ?? null;
    const layout = node?.querySelector('.overlay-layout');
    const rect = layout?.getBoundingClientRect();
    return { id: node?.id ?? null, role: node?.getAttribute('role'), ariaModal: node?.getAttribute('aria-modal'),
      hidden: Boolean(node?.hidden), inert: Boolean(node?.inert),
      layout: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height } : null,
      withinViewport: !rect || (rect.left >= -1 && rect.right <= innerWidth + 1 && rect.top >= -1 && rect.bottom <= innerHeight + 1),
      openOverlayCount: [...document.querySelectorAll('[data-device="' + end + '"] [data-overlay]:not([data-menu])')]
        .filter((item) => !item.hidden && !item.inert && item.getClientRects().length > 0).length };
  }, { end, isModal });
  if (!overlayFact.id || overlayFact.hidden || overlayFact.inert || !overlayFact.withinViewport
    || (isModal && (overlayFact.role !== 'dialog' || overlayFact.ariaModal !== 'true'))) {
    throw new Error('G1 切屏后导航弹层状态错误：' + JSON.stringify(overlayFact));
  }
  const overlayId = overlayFact.id;
  await page.keyboard.press('Escape');
  await page.waitForFunction((id) => {
    const node = document.getElementById(id);
    return Boolean(node?.hidden && node?.inert);
  }, overlayId, { timeout: 2000 });
  interactions.push({ kind: 'screen-nav-overlay', fromScreen: beforeScreen, toScreen: targetScreen,
    navControlId: nav.domId, ariaCurrent: true, overlayOpenerId: overlayOpener.domId,
    overlayId, overlayWithinViewport: true, status: 'pass' });
  return true;
}

export async function auditG1BrowserPage(page, {
  language,
  tag = localeTag(language),
  end,
  width,
  height,
  requiredInteractions = G1_REQUIRED_INTERACTIONS,
  requiredMenuKinds = G1_REQUIRED_MENU_KINDS,
  requireOverlayStackMarkers = false,
} = {}) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => document.documentElement.classList.contains('is-enhanced'), null, { timeout: 5000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await waitTick(page, 20);
  const deviceFacts = await page.evaluate((end) => {
    const visible = (node) => Boolean(node && !node.closest('[hidden],[inert]') && node.getClientRects().length > 0);
    const devices = [...document.querySelectorAll('[data-device]')];
    const active = devices.find((node) => node.dataset.device === end && visible(node));
    return { active: Boolean(active), visible: devices.filter(visible).map((node) => node.dataset.device) };
  }, end);
  if (!deviceFacts.active || deviceFacts.visible.length !== 1) {
    throw new Error('G1 当前视口设备状态错误：' + JSON.stringify({ end, deviceFacts }));
  }
  await page.evaluate(() => {
    window.__g1Opened = [];
    window.open = (...args) => { window.__g1Opened.push(String(args[0] ?? '')); return null; };
  });
  const config = await page.evaluate(() => ({
    actions: window.OnePageConfig?.actions ?? {},
    languageUrls: window.OnePageConfig?.languageUrls ?? {},
    links: window.OnePageConfig?.links ?? {},
    social: window.OnePageConfig?.social ?? {},
  }));
  const geometry = await collectGeometry(page, end, width, height);
  const locale = await collectLocaleVisibility(page, { language, tag });
  const geometryVerdict = judgeG1Geometry({ end, width, height, geometry }, { end, width, height });
  if (!geometryVerdict.ok) throw new Error('G1 视口与几何证据失败：' + geometryVerdict.failures.join('；'));
  if (!locale.ok) throw new Error('G1 语言可见变体契约失败：' + JSON.stringify(locale));
  const interactions = [];
  await visitScreensAndAudit(page, end, config, interactions);
  await auditSecondaryOverlay(page, end, config, interactions, requireOverlayStackMarkers);
  await auditScreenNavOverlay(page, end, config, interactions);
  await closeAllOverlays(page, end);
  const surface = { rule: WAVE1_G_RULE, language, tag, end, width, height, geometry, locale, interactions };
  const interactionVerdict = judgeG1Interactions(surface, { requiredInteractions, requiredMenuKinds, requireOverlayStackMarkers });
  if (!interactionVerdict.ok) throw new Error('G1 动态交互证据失败：' + interactionVerdict.failures.join('；'));
  return surface;
}
