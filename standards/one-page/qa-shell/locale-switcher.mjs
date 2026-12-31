export function openOverlaysIn(doc, device = null) {
  const root = device ?? doc;
  if (!doc || !root) return [];
  const found = root.querySelectorAll ? [...root.querySelectorAll('[data-overlay]:not([hidden]):not([inert])')] : [];
  return found.filter((el) => !el.closest('[hidden],[inert]') && el.getClientRects().length > 0);
}

export function activeOverlayIn(doc, device = null) {
  const opened = openOverlaysIn(doc, device);
  const leaves = opened.filter((el) => !opened.some((other) => other !== el && el.contains(other)));
  return leaves.at(-1) ?? null;
}

export function currentScreen(frame) {
  return [...(frame.contentDocument?.querySelectorAll('[data-screen].is-current') ?? [])].find(isScreenActive)?.id;
}

const restoreTokens = new WeakMap();

export async function restoreScreen(frame, target, sendKey) {
  const token = (restoreTokens.get(frame) ?? 0) + 1;
  restoreTokens.set(frame, token);
  const doc = frame.contentDocument;
  const wanted = doc.getElementById(target);
  if (!wanted?.matches('[data-screen]')) throw new Error('当前语言没有对应屏');
  const order = [...wanted.closest('[data-device]').querySelectorAll('[data-screen]')].filter((node) => !node.hidden).map((node) => node.id);
  const index = order.indexOf(target);
  const deadline = performance.now() + 5000;
  while (frame.contentDocument === doc && performance.now() < deadline) {
    if (restoreTokens.get(frame) !== token) return;
    const current = order.indexOf(currentScreen(frame));
    if (current === index) return;
    if (current !== -1) sendKey(index > current ? 'PageDown' : 'PageUp');
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
  if (restoreTokens.get(frame) !== token) return;
  throw new Error('未能恢复目标屏');
}

const live = (node) => node && !node.closest('[hidden],[inert]') && node.getClientRects().length;

function isScreenActive(node) {
  if (!node) return false;
  if (live(node)) return true;
  if (node.closest('[hidden]') || !node.getClientRects().length) return false;
  const device = node.closest('[data-device]');
  if (device && device.closest('[hidden],[inert]')) return false;
  return openOverlaysIn(node.ownerDocument, device).length > 0;
}

function visibleInsideScreen(node, screen) {
  if (!node || !node.getClientRects().length) return false;
  if (screen.closest('[hidden]')) return false;
  for (let cursor = node; cursor && cursor !== screen; cursor = cursor.parentElement) {
    if (cursor.matches?.('[hidden],[inert]')) return false;
  }
  return true;
}

export function frameState(frame) {
  const doc = frame.contentDocument;
  const screen = doc?.getElementById(currentScreen(frame));
  if (!screen) return null;
  const visible = live(screen) ? live : (node) => visibleInsideScreen(node, screen);
  const tabs = [...screen.querySelectorAll('[data-tab-group][aria-selected=true]')].filter(visible);
  const panels = [...screen.querySelectorAll('[role=tabpanel],[data-carousel-item]')].filter(visible);
  const pages = [...screen.querySelectorAll('[data-carousel]')].flatMap((owner) => {
    if (!visible(owner)) return [];
    const paging = frame.contentWindow?.OnePageConfig?.bindings?.[owner.id]?.pagination;
    const host = doc.getElementById(paging?.list);
    const items = host ? [...host.querySelectorAll('[data-carousel-item]')]
      : (paging?.panels?.length ? paging.panels.map((id) => doc.getElementById(id)).filter(Boolean)
        : [...owner.querySelectorAll('[data-carousel-item]')]);
    const currentIdx = items.findIndex((item) => visible(item) && (item.classList?.contains('is-current') || item.getAttribute?.('aria-current') === 'true'));
    const activePageBtn = owner.id ? [...screen.querySelectorAll('[data-carousel-page][aria-pressed="true"]')].find((btn) => btn.dataset.carouselTarget === owner.id) : null;
    const btnPage = activePageBtn ? Number(activePageBtn.dataset.carouselPage) : NaN;
    const perPage = host && paging?.perPage ? paging.perPage : 1;
    let index = currentIdx >= 0 ? currentIdx : items.findIndex(visible);
    if (currentIdx < 0 && Number.isInteger(btnPage) && btnPage >= 0) {
      const mapped = btnPage * perPage;
      if (mapped < items.length) index = mapped;
      else return [{ group: owner.dataset.carousel || owner.id, index: btnPage, anchor: undefined }];
    }
    if (index < 0) return [];
    return [{ group: owner.dataset.carousel || owner.id, index: Math.floor(index / perPage), anchor: items[index]?.dataset?.itemKey }];
  });
  return {
    screen:screen.id, number:screen.dataset.screen, end:screen.closest('[data-device]')?.dataset.device,
    tabs:tabs.map((node)=>({group:node.dataset.tabGroup,key:node.dataset.contentKey,id:node.id})),
    panels:panels.map((node) => node.id),pages,
  };
}

export async function restoreFrame(frame, snapshot, sendKey) {
  if (!snapshot) return null;
  const doc = frame.contentDocument;
  const current = doc.getElementById(currentScreen(frame));
  const byId = doc.getElementById(snapshot.screen);
  const desired = byId?.closest('[data-device]');
  const device = current?.closest('[data-device]');
  const source = desired?.getClientRects().length ? desired : device;
  const screens = [...(source?.querySelectorAll('[data-screen]') ?? [])].filter((node) => !node.hidden);
  const number = snapshot.number ?? doc.getElementById(snapshot.screen)?.dataset.screen;
  const wanted = screens.find((node) => node.id === snapshot.screen || node.dataset.screen === number);
  const target = wanted ?? screens.reduce((best,node) => !best || Math.abs(Number(node.dataset.screen)-Number(number))
    < Math.abs(Number(best.dataset.screen)-Number(number)) ? node : best,null);
  if (target) await restoreScreen(frame,target.id,sendKey);
  if (!wanted) return target?.dataset.screen ?? null;
  for (const tab of snapshot.tabs ?? []) {
    const control = [...target.querySelectorAll('[data-tab-group]')].find((node) => live(node)
      && (node.id === tab.id || node.dataset.tabGroup === tab.group && node.dataset.contentKey === tab.key));
    if (control?.getAttribute('aria-selected') !== 'true') control?.click();
  }
  for (const {group,index,anchor,owner:ownerId} of snapshot.pages ?? []) {
    const owner = [...target.querySelectorAll('[data-carousel]')].find((node) => live(node) && (node.id === ownerId || node.dataset.carousel === group));
    if (!owner) continue;
    const current = frameState(frame)?.pages.find((page) => page.group === owner.dataset.carousel);
    if (current?.index === index) continue;
    const config = frame.contentWindow.OnePageConfig;
    const binding = config.bindings[owner.id]?.pagination;
    const list = doc.getElementById(binding?.list);
    const entries = list ? [...list.querySelectorAll('[data-carousel-item]')] : (binding?.panels ?? []).map((id) => doc.getElementById(id));
    const mapped = anchor ? entries.findIndex((node)=>node?.dataset.itemKey === anchor) : -1;
    const pageSize = list ? binding.perPage : 1;
    const targetIndex = mapped >= 0 ? Math.floor(mapped/pageSize) : Math.min(index,Math.ceil(entries.length/pageSize)-1);
    if (targetIndex < 0 || targetIndex === current?.index) continue;
    const pageButton = [...target.querySelectorAll('[data-carousel-page]')].find((node) => live(node)
      && node.dataset.carouselTarget === owner.id && Number(node.dataset.carouselPage) === targetIndex);
    if (pageButton) pageButton.click();
    else {
      const control = [...target.querySelectorAll('[data-action]')].find((node) => live(node) && !node.disabled
        && config.actions[node.id]?.type === 'next-page' && config.actions[node.id].targets.includes(owner.id));
      const start = current?.index ?? 0;
      const count = Math.ceil(entries.length/pageSize);
      for (let i=0;control && i<(targetIndex-start+count)%count;i++) control.click();
    }
  }
  return null;
}
