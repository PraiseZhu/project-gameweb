import { createQaComments, framePoint, isAnchorVisibleAt, locateComment, locateElement, matchesLocationState, regionAt, regionBounds } from './qa-comments.mjs';
import { createQaDebug, visualAddress } from './qa-debug.mjs';
import { attachImageEditor, mountCanvasEdit } from './qa-visual.mjs';
import { activeOverlayIn, currentScreen, frameState, openOverlaysIn, restoreFrame, restoreScreen } from './locale-switcher.mjs';
import { showGuide } from './multilang-guide.mjs';

const PENDING_REVIEW_STYLE_ID = 'qa-pending-review-highlight';
const PENDING_REVIEW_CSS = '[data-copy-review="pending"]{outline:3px dashed #f5a524 !important;outline-offset:3px !important;box-shadow:0 0 0 3px rgba(245,165,36,.25) !important;}';

/** gw #11：仅向 QA 预览 iframe 注入/移除待审译文橙色虚线高亮，不改冻结产物 HTML/CSS。 */
export function clearPendingReviewHighlight(doc) {
  if (!doc) return false;
  const style = typeof doc.getElementById === 'function' ? doc.getElementById(PENDING_REVIEW_STYLE_ID) : null;
  if (!style) return false;
  if (typeof style.remove === 'function') style.remove();
  else style.parentNode?.removeChild?.(style);
  return true;
}

export function syncPendingReviewHighlight(doc) {
  if (!doc) return false;
  const pending = typeof doc.querySelector === 'function' ? doc.querySelector('[data-copy-review="pending"]') : null;
  if (!pending) {
    clearPendingReviewHighlight(doc);
    return false;
  }
  if (typeof doc.getElementById !== 'function' || doc.getElementById(PENDING_REVIEW_STYLE_ID)) return true;
  const style = doc.createElement('style');
  style.id = PENDING_REVIEW_STYLE_ID;
  style.textContent = PENDING_REVIEW_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
  return true;
}

export function qaFitScale(availW, availH, viewW, viewH, fit = true) {
  if (!fit) return 1;
  if (!(availW > 1) || !(availH > 1) || !(viewW > 0) || !(viewH > 0)) return null;
  const scale = Math.min(1, availW / viewW, availH / viewH);
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}

export function viewportWidthLimits(ends) {
  const hasPc = ends?.has?.('pc') || ends?.includes?.('pc');
  const hasMobile = ends?.has?.('mobile') || ends?.includes?.('mobile');
  if (hasPc && hasMobile) return [320, 4096];
  if (hasPc) return [1025, 4096];
  return [320, 1024];
}

export function shareState(fragment, limits) {
  const parsed = new URLSearchParams(fragment.replace(/^#/, ''));
  const result = {};
  for (const [key,value] of parsed) {
    if (!Object.hasOwn(limits,key) || Object.hasOwn(result,key) || !limits[key](value)) return null;
    result[key] = value;
  }
  return result;
}

function scenario(id, caption) {
  if (typeof caption === 'string' && caption.trim()) return caption;
  const captions = {'real':'真实设计态','success-full':'满数据（全量字段与多页列表）',
    'request-failure':'接口异常','request-missing':'接口未配置','request-404':'接口未发布',
    'partial-missing':'部分字段缺失','partial-empty':'部分字段为空','missing-current-language':'缺当前语言数据',
    'valid-zero':'合法零值','empty-list':'空列表','list-one':'单页列表','bad-state':'异常状态值','bad-type':'异常字段类型'};
  const prefixes = {'list-many':'多页列表','last-page-short':'末页不足一页','empty-list':'空列表','list-one':'单页列表'};
  const [kind,subject] = id.split('@');
  return captions[id] ?? (subject && prefixes[kind] ? prefixes[kind]+' · '+subject : id);
}

function escapeProduct(frame, key) {
  const body = frame.contentDocument?.body;
  if (body) body.dispatchEvent(new frame.contentWindow.KeyboardEvent('keydown', { key, bubbles:true, cancelable:true }));
}

export async function waitForFrameCondition({
  probe,
  timeoutMs = 6000,
  cancelled = () => false,
  now = () => performance.now(),
  frameDelay = () => new Promise((resolve) => requestAnimationFrame(resolve)),
}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    if (cancelled()) return 'cancelled';
    const state = probe();
    if (state === 'error' || state === 'ready') return state;
    if (now() >= deadline) return 'timeout';
    await frameDelay();
  }
}

export function bootQaChrome(config, presets) {
  const ids = ['data-menu','viewport-tune','more-menu','more-active-dot','dimensions','share','tile','devices','states','previous','next','return','simulation','status','review','stage','canvas','product','picker',
    'comment','comments','location','locate','clear','notes','export','comment-panel','close-comments','toggle-comments','comment-count',
    'locale-guide-button','device-groups','viewport-width','viewport-height','viewport-range','portrait','landscape','fit','scale-readout','screens',
    'screen-trigger','screen-readout','screen-announcer','picking-banner','exit-picking','share-fallback','share-fallback-input','share-fallback-close',
    'debug-data','debug-panel','debug-body','close-debug','reset-debug','apply-debug','retry-language'];
  const fields = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
  const { stage, canvas, product:frame, picker } = fields;
  const mainCard = canvas.closest('.card');
  const widthInput = fields['viewport-width'], heightInput = fields['viewport-height'], range = fields['viewport-range'];
  const allowedEnds = new Set(config.nodes.filter((node) => node.role === 'sec').map((node) => node.end));
  const devices = presets.deviceGroups.flatMap(({key,devices}) => devices.filter(({width}) => allowedEnds.has(width > 1024 ? 'pc' : 'mobile'))
    .map((device) => ({...device,group:key})));
  if (!devices.length) throw new Error('当前产品缺可用视口');
  config.nodes = new Map(config.nodes.map((node) => [node.domId, node]));
  function option(select, value, text) { select.add(new Option(text, value)); }
  const groupButtons = new Map();
  for (const group of new Set(devices.map((device) => device.group))) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = group;
    button.dataset.deviceGroup = group;
    button.addEventListener('click', () => {
      if (group === selectedDevice().group) return;
      const previous = lastDeviceByGroup.get(group);
      fields.devices.value = String(previous ?? devices.findIndex((device) => device.group === group));
      changeDevice();
    });
    fields['device-groups'].append(button);
    groupButtons.set(group,button);
    const options = document.createElement('optgroup');
    options.label = group;
    devices.forEach(({ name, width, height, group:kind }, index) => {
      if (kind === group) options.append(new Option(name+' · '+width+'×'+height,String(index)));
    });
    fields.devices.append(options);
  }
  config.states.forEach(({ id, label, caption }) => {
    option(fields.states,id,scenario(id === 'real' ? id : label,caption));
    fields.states.options[fields.states.options.length-1].dataset.scenario = label;
  });
  fields['data-menu'].hidden = config.states.length < 2;
  const names = new Set(config.cases.map((row) => row.caseId));
  const validId = (value) => /^[\w-]{1,85}$/.test(value);
  const widthLimits = viewportWidthLimits(allowedEnds);
  for (const input of [widthInput, range]) { input.min = widthLimits[0]; input.max = widthLimits[1]; }
  const dimension = (minimum,maximum) => (value) => /^[1-9][0-9]{2,3}$/.test(value) && Number(value) >= minimum && Number(value) <= maximum;
  const validators = {
    device:(value)=>/^(0|[1-9][0-9]*)$/.test(value) && Number(value) < devices.length,
    state:(value)=>config.states.some((row)=>row.id===value),
    screen:(value)=>config.nodes.get(value)?.role === 'sec',
    w:dimension(...widthLimits),h:dimension(320,2400),tile:(value)=>/^[01]$/.test(value),
    fit:(value)=>/^[01]$/.test(value),orientation:(value)=>['portrait','landscape'].includes(value),
    tab:(value)=>validId(value) && config.nodes.has(value),
    tabs:(value)=>value.length<=512 && value.split(',').every((entry)=>/^[\w-]{1,85}:[\w-]{1,85}$/.test(entry)),
    case:(value)=>validId(value) && names.has(value),
    lang:(value)=>(config.languages ?? [config.language]).includes(value),
    pages:(value)=>value.length < 400 && value.split(',').every((entry)=>/^[\w-]{1,85}:[0-9]{1,3}$/.test(entry)),
  };
  for (const name of ['device','screen','tab','tabs','pages','case']) validators['peer'+name[0].toUpperCase()+name.slice(1)] = validators[name];
  const hasRawShareHash = location.hash.length > 1;
  const parsedSeed = shareState(location.hash,validators);
  const invalidShareHash = hasRawShareHash && parsedSeed === null;
  const seed = parsedSeed ?? {};
  fields.devices.value = seed.device ?? '0';
  fields.states.value = seed.state ?? 'real';
  let custom = seed.w && seed.h ? {width:Number(seed.w),height:Number(seed.h)} : null;
  let orientation = seed.orientation ?? 'portrait';
  fields.fit.checked = seed.fit !== '0';
  let comparison;
  let activeFrame = frame;
  const selectedDevice = () => devices[Number(fields.devices.value)];
  const lastDeviceByGroup = new Map([[selectedDevice().group,Number(fields.devices.value)]]);
  function deviceSize(device) {
    return device.group !== 'PC' && orientation === 'landscape'
      ? {width:device.height,height:device.width} : device;
  }
  const sizeOf = () => custom ?? deviceSize(selectedDevice());
  const observers = new WeakMap();
  let screenFrame, screenKeys;
  function watchScreens(view) {
    observers.get(view)?.disconnect();
    const doc = view.contentDocument;
    if (!doc?.body) return;
    let shown = '';
    const observer = new MutationObserver(records => {
      if (activeFrame === view && records.some(({target}) => target.hasAttribute('data-screen'))) {
        syncScreens();
        syncPeerScreen(view);
      }
      const doc = view.contentDocument;
      const device = doc?.querySelector('[data-device]:not([hidden])') ?? doc?.body;
      const part = (selector) => [...(device?.querySelectorAll(selector) ?? [])].filter((node) => !node.closest('[hidden]')).map((node) => node.id || node.getAttribute('aria-labelledby') || node.dataset.panel || node.dataset.carouselPage || '').join(',');
      const next = [
        device?.querySelector('[data-screen].is-current')?.id || '',
        part('[aria-selected="true"]'),
        part('[role="tabpanel"]:not([hidden]), [data-panel]:not([hidden])'),
        part('[data-carousel-page][aria-pressed="true"]'),
      ].join('|');
      if (next !== shown) {
        shown = next;
        visual?.refresh?.({ close: true });
      }
    });
    observer.observe(doc.body,{attributes:true,subtree:true,attributeFilter:['class','hidden','inert','aria-selected','aria-hidden','aria-pressed']});
    observers.set(view,observer);
    if (activeFrame === view) syncScreens();
  }
  function activate(view) {
    activeFrame = view;
    syncScreens();
  }
  function announceScreen(text) {
    const live = fields['screen-announcer'];
    if (!live) return;
    live.textContent = '';
    requestAnimationFrame(() => { live.textContent = text; });
  }
  function closeToolPopovers(except = null) {
    for (const menu of [fields['viewport-tune'], fields['data-menu'], fields['more-menu']].filter(Boolean)) {
      if (menu !== except) menu.open = false;
    }
  }
  function syncMoreDot() {
    const dot = fields['more-active-dot'];
    if (!dot) return;
    const debugOpen = fields['debug-panel']?.getAttribute('aria-hidden') === 'false';
    const visualOn = Boolean(visual?.isArmed?.());
    dot.hidden = !(debugOpen || visualOn);
  }
  function setScreenMenuOpen(open) {
    const trigger = fields['screen-trigger'];
    if (!trigger) return;
    const allow = Boolean(open) && !trigger.disabled && fields.screens.children.length > 1;
    trigger.setAttribute('aria-expanded', String(allow));
    fields.screens.hidden = !allow;
    if (allow) {
      closeToolPopovers();
      const active = fields.screens.querySelector('button[aria-pressed="true"]') ?? fields.screens.firstElementChild;
      active?.scrollIntoView?.({ block: 'nearest' });
    }
  }
  function syncScreens() {
    const doc = activeFrame.contentDocument;
    const current = currentScreen(activeFrame);
    const section = current ? doc.getElementById(current) : null;
    const host = section?.closest('[data-device]') ?? doc;
    const screens = [...(host?.querySelectorAll('[data-screen]') ?? [])].filter(node=>!node.hidden && config.nodes.has(node.id));
    const keys = JSON.stringify(screens.map(node => [node.id, node.dataset.screen]));
    if (screenFrame !== activeFrame || screenKeys !== keys) {
      const source = activeFrame;
      fields.screens.replaceChildren(...screens.map((node,index)=>{
        const button = document.createElement('button');
        const num = String(node.dataset.screen || index + 1);
        button.type = 'button';
        button.setAttribute('role', 'option');
        button.dataset.screenTarget = node.id;
        button.dataset.screenNum = num;
        button.textContent = '第 ' + num + ' 屏';
        button.addEventListener('click',async()=>{
          const stepper = fields.screens.closest('.screen-stepper');
          const hadFocus = Boolean(stepper?.contains(document.activeElement));
          setScreenMenuOpen(false);
          const before = currentScreen(source);
          if (before === node.id || fields.screens.hasAttribute('aria-busy')) {
            if (hadFocus && fields['screen-trigger'] && !fields['screen-trigger'].disabled) {
              fields['screen-trigger'].focus({ preventScroll: true });
            }
            return;
          }
          const doc = source.contentDocument;
          if (doc?.querySelector('[data-overlay]:not([hidden]):not([inert]),html.is-footer-open')) escapeProduct(source,'Escape');
          fields.screens.setAttribute('aria-busy','true');
          syncScreens();
          try {
            await restoreScreen(source,node.id,key=>escapeProduct(source,key));
            if (source === activeFrame) syncPeerScreen(source);
            announceScreen('已切换至第 ' + num + ' 屏，共 ' + screens.length + ' 屏');
          }
          catch (error) { fields.status.textContent = error.message; }
          finally {
            fields.screens.removeAttribute('aria-busy');
            syncScreens();
            if (hadFocus && activeFrame === source && fields['screen-trigger'] && !fields['screen-trigger'].disabled
              && (document.activeElement === document.body || document.activeElement === null || stepper?.contains(document.activeElement))) {
              fields['screen-trigger'].focus({ preventScroll: true });
            }
          }
        });
        return button;
      }));
      screenFrame = source;
      screenKeys = keys;
    }
    const busy = fields.screens.hasAttribute('aria-busy');
    const ready = frame.dataset.localeState === 'ready' && Boolean(current);
    const total = screens.length;
    const currentIndex = screens.findIndex((node) => node.id === current);
    const currentNum = currentIndex >= 0 ? (screens[currentIndex].dataset.screen || currentIndex + 1) : 1;
    if (fields['screen-readout']) {
      fields['screen-readout'].textContent = total > 1
        ? ('第 ' + currentNum + ' 屏 / 共 ' + total + ' 屏')
        : (total === 1 ? ('第 ' + currentNum + ' 屏') : '读取中…');
    }
    const canSwitch = ready && !busy && total > 1 && currentIndex >= 0;
    if (fields['screen-trigger']) {
      fields['screen-trigger'].disabled = !canSwitch;
      if (!canSwitch) setScreenMenuOpen(false);
    }
    fields.previous.disabled = !canSwitch || currentIndex <= 0;
    fields.next.disabled = !canSwitch || currentIndex >= total - 1;
    for (const button of fields.screens.children) {
      const active = button.dataset.screenTarget === current;
      button.setAttribute('aria-pressed', String(active));
      button.setAttribute('aria-selected', String(active));
      button.disabled = !ready || busy;
    }
    debug.followScreen?.(current);
  }
  let peerSyncToken = 0;
  let peerSyncBusy = false;
  let peerSyncNext = null;
  function syncPeerScreen(source) {
    if (!comparison || comparison.pending || comparison.restoring) return;
    if (peerSyncBusy) { peerSyncNext = source; return; }
    const other = source === frame ? comparison.peer : frame;
    const srcDoc = source.contentDocument;
    const dstDoc = other?.contentDocument;
    const srcCur = currentScreen(source);
    if (!srcDoc || !dstDoc || !srcCur || dstDoc.documentElement?.dataset?.dataState === 'loading') return;
    const srcNode = srcDoc.getElementById(srcCur);
    if (!srcNode) return;
    const srcHost = srcNode.closest('[data-device]') ?? srcDoc;
    const srcScreens = [...srcHost.querySelectorAll('[data-screen]')].filter((item) => !item.hidden);
    const screenNumber = srcNode.dataset.screen;
    const srcIndex = srcScreens.indexOf(srcNode);
    const dstHost = dstDoc.querySelector('[data-device]:not([hidden])') ?? dstDoc;
    const dstScreens = [...dstHost.querySelectorAll('[data-screen]')].filter((item) => !item.hidden);
    const dstCur = dstHost.querySelector('[data-screen].is-current');
    const dstTarget = (screenNumber ? dstScreens.find((item) => item.dataset.screen === screenNumber) : null)
      ?? dstScreens.find((item) => item.id === srcCur)
      ?? (srcIndex >= 0 ? dstScreens[srcIndex] : null);
    if (!dstTarget || dstCur?.id === dstTarget.id) return;
    const token = ++peerSyncToken;
    peerSyncBusy = true;
    if (dstDoc.querySelector('[data-overlay]:not([hidden]):not([inert]),html.is-footer-open')) escapeProduct(other, 'Escape');
    restoreScreen(other, dstTarget.id, (key) => escapeProduct(other, key))
      .catch(() => { if (token === peerSyncToken) fields.status.textContent += ' · 对比画布切屏同步失败'; })
      .finally(() => {
        peerSyncBusy = false;
        const next = peerSyncNext;
        peerSyncNext = null;
        if (next) syncPeerScreen(next);
      });
  }
  let debugRoute = false;
  function productUrl() {
    const entry = config.languages ? languages.value + '.html' : config.entry;
    const state = debugRoute || fields.states.value === 'debug' ? 'debug' : fields.states.value;
    return '/product/' + state + '/' + entry;
  }
  // 首访性能（xdsite-first-load）：壳 HTML 已写入与初始 load() 相同的 iframe src，
  // 产品在 config.json/设备列表下载期间就已开始加载。此处重新赋值同 URL 会触发整页重载，
  // 把并行化收益清零——仅在地址真的变化时才写 src。
  function navigate(target, url, { force = false } = {}) {
    if (!force) try {
      if (new URL(url, location.href).href === new URL(target.src || 'about:blank', location.href).href) return false;
    } catch { /* 地址解析失败按变化处理 */ }
    target.src = url;
    return true;
  }
  function useDebugRoute(active) { debugRoute = active; }
  // 首访性能（xdsite-first-load）：壳 HTML 预写产品 iframe src 后，iframe 可能先于壳脚本
  // 完成加载——load 事件已错过。已完成的 iframe 直接同步补触发，否则壳永远停在 hidden。
  function onViewLoad(view, handler) {
    view.addEventListener('load', handler);
    const doc = view.contentDocument;
    if (view.src && doc && doc.readyState === 'complete') queueMicrotask(handler);
  }
  let hoverState = null;
  const pinObservers = new Map();
  let highlightTimer = null;
  let jumpToken = 0;

  function ensureCanvasLayer(container, className) {
    let layer = container.querySelector('.' + className);
    if (!layer) {
      layer = document.createElement('div');
      layer.className = className;
      container.append(layer);
    }
    return layer;
  }

  function frameScale(view) {
    const rect = view.getBoundingClientRect();
    const win = view.contentDocument?.defaultView;
    if (!rect.width || !rect.height || !win?.innerWidth || !win.innerHeight) return null;
    return { sx: rect.width / win.innerWidth, sy: rect.height / win.innerHeight };
  }

  function canvasForView(view) {
    if (view === frame) return canvas;
    if (comparison?.peer === view) return comparison.canvas;
    return null;
  }

  function hideHoverBox() {
    hoverState = null;
    for (const container of [canvas, comparison?.canvas].filter(Boolean)) {
      container.querySelector('.qa-hover-box')?.remove();
      container.querySelector('.qa-picker-bar')?.remove();
    }
  }

  function renderHoverBox(view, point, parentSteps = 0) {
    const container = canvasForView(view);
    if (!container) return null;
    const hit = locateElement(view, point, config, { parentSteps });
    hideHoverBox();
    if (!hit) return null;
    const scale = frameScale(view);
    if (!scale) return null;
    const rect = hit.element.getBoundingClientRect();
    const box = document.createElement('div');
    box.className = 'qa-hover-box' + (hit.overlayId ? ' is-modal-box' : '');
    Object.assign(box.style, {
      left: (rect.left * scale.sx) + 'px',
      top: (rect.top * scale.sy) + 'px',
      width: Math.max(2, rect.width * scale.sx) + 'px',
      height: Math.max(2, rect.height * scale.sy) + 'px',
    });
    const tag = document.createElement('span');
    tag.className = 'qa-hover-tag';
    tag.textContent = hit.node.domId + (hit.overlayId ? ' · 弹窗' : '');
    box.append(tag);
    container.append(box);

    const bar = document.createElement('div');
    bar.className = 'qa-picker-bar';
    const info = document.createElement('span');
    info.textContent = hit.node.domId;
    bar.append(info);
    if (hit.canExpand) {
      const expand = document.createElement('button');
      expand.type = 'button';
      expand.className = 'qa-expand-parent';
      expand.textContent = '扩大到父级';
      expand.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        renderHoverBox(view, point, hit.depth + 1);
      });
      bar.append(expand);
    }
    if (hit.depth > 0) {
      const shrink = document.createElement('button');
      shrink.type = 'button';
      shrink.className = 'qa-shrink-child';
      shrink.textContent = '缩小';
      shrink.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        renderHoverBox(view, point, hit.depth - 1);
      });
      bar.append(shrink);
    }
    container.append(bar);
    hoverState = {
      view,
      point,
      parentSteps: hit.depth,
      element: hit.element,
      canExpand: hit.canExpand,
      expanded: hit.depth > 0,
    };
    return hit;
  }

  function flashElementHighlight(view, element, loc) {
    const container = canvasForView(view);
    const scale = frameScale(view);
    if (!container || !scale || !element) return;
    container.querySelector('.qc-jump-highlight')?.remove();
    const owner = loc?.overlayId ? view.contentDocument.getElementById(loc.overlayId) : null;
    const rect = regionBounds(element, loc, owner);
    if (!rect || (!rect.width && !rect.height)) return;
    const box = document.createElement('div');
    box.className = 'qc-jump-highlight';
    Object.assign(box.style, {
      left: (rect.left * scale.sx) + 'px',
      top: (rect.top * scale.sy) + 'px',
      width: Math.max(4, rect.width * scale.sx) + 'px',
      height: Math.max(4, rect.height * scale.sy) + 'px',
    });
    container.append(box);
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      box.remove();
      highlightTimer = null;
    }, 1800);
  }

  function currentFrameLang(view) {
    if (!config.languages) return config.language;
    try { return new URL(view.src).pathname.split('/').at(-1).split('.')[0]; } catch { return config.language; }
  }

  function renderPinsForView(view) {
    const container = canvasForView(view);
    const doc = view?.contentDocument;
    const scale = frameScale(view);
    const state = frameState(view);
    if (!container) return;
    if (!doc || !scale || !state) {
      container.querySelector('.qc-pin-layer')?.replaceChildren();
      return;
    }
    const layer = ensureCanvasLayer(container, 'qc-pin-layer');
    layer.replaceChildren();
    const rows = comments.getRows?.() ?? [];
    const numbers = comments.getPinNumbers?.() ?? new Map();
    const viewLang = currentFrameLang(view);
    const winW = view.contentWindow?.innerWidth || 0;
    const winH = view.contentWindow?.innerHeight || 0;
    const screenEl = doc.getElementById(state.screen);
    const deviceEl = screenEl?.closest('[data-device]') ?? null;
    const activeOverlay = activeOverlayIn(doc, deviceEl);
    for (const row of rows) {
      if (row.resolved) continue;
      const num = numbers.get(row.commentId);
      if (!num) continue;
      const loc = row.location;
      const domId = loc?.target?.domId;
      if (!domId) continue;
      const rowEnd = row.end ?? loc.target.end;
      if (rowEnd && state.end && rowEnd !== state.end) continue;
      if (config.languages && row.lang && viewLang && row.lang !== viewLang) continue;
      const overlayId = row.overlayId ?? loc.overlayId ?? null;
      if (activeOverlay) {
        if (overlayId !== activeOverlay.id) continue;
      } else {
        if (overlayId) continue;
        if (row.screen && state.screen && row.screen !== state.screen) continue;
      }
      const target = doc.getElementById(domId);
      if (!target || target.closest('[hidden],[inert]') || !target.getClientRects().length) continue;
      if (activeOverlay && !loc.rect && !activeOverlay.contains(target)) continue;
      if (loc.rect && loc.screen !== state.screen) continue;
      if (!matchesLocationState(loc, state)) continue;
      const anchorEl = loc.anchorEl?.domId ? doc.getElementById(loc.anchorEl.domId) : null;
      if (loc.anchorEl?.domId && !anchorEl) continue;
      const visualTarget = anchorEl || target;
      const rect = regionBounds(target, loc, activeOverlay);
      if (!rect) continue;
      let x = rect.left + rect.width * 0.5;
      let y = rect.top + Math.min(20, rect.height * 0.5);
      if (loc.rect) {
        y = rect.top + rect.height / 2;
      } else if (Number.isFinite(loc.rel?.x) && Number.isFinite(loc.rel?.y) && rect.width > 0 && rect.height > 0) {
        x = rect.left + rect.width * Math.max(0, Math.min(1, loc.rel.x));
        y = rect.top + rect.height * Math.max(0, Math.min(1, loc.rel.y));
      } else if (Number.isFinite(loc.point?.x) && Number.isFinite(loc.point?.y) && !overlayId) {
        const inside = loc.point.x >= rect.left - 8 && loc.point.x <= rect.right + 8
          && loc.point.y >= rect.top - 8 && loc.point.y <= rect.bottom + 8;
        if (inside) { x = loc.point.x; y = loc.point.y; }
      }
      if (!isAnchorVisibleAt(visualTarget, x, y, doc, view.contentWindow, config)) continue;
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'qc-pin' + (overlayId ? ' is-modal-pin' : '');
      pin.dataset.commentId = row.commentId;
      pin.textContent = String(num);
      pin.title = domId + '：' + row.text;
      pin.setAttribute('aria-label', '查看评论 ' + num + '：' + row.text.slice(0, 30));
      pin.style.left = Math.max(10, Math.min(winW * scale.sx - 10, x * scale.sx)) + 'px';
      pin.style.top = Math.max(10, Math.min(winH * scale.sy - 10, y * scale.sy)) + 'px';
      pin.addEventListener('click', (event) => {
        event.stopPropagation();
        comments.selectComment?.(row.commentId);
        flashElementHighlight(view, target, loc);
      });
      layer.append(pin);
    }
  }

  function refreshAllPins() {
    renderPinsForView(frame);
    if (comparison?.peer) renderPinsForView(comparison.peer);
  }

  function watchPins(view) {
    pinObservers.get(view)?.disconnect();
    const doc = view.contentDocument;
    if (!doc?.body) return;
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        renderPinsForView(view);
      });
    };
    const observer = new MutationObserver(schedule);
    observer.observe(doc.body, { subtree: true, attributes: true, attributeFilter: ['hidden', 'inert', 'class', 'style', 'aria-selected', 'aria-current', 'aria-pressed'] });
    pinObservers.set(view, observer);
    let animDeadline = 0;
    let animRaf = 0;
    const stepAnim = () => {
      animRaf = 0;
      renderPinsForView(view);
      if (performance.now() < animDeadline) animRaf = requestAnimationFrame(stepAnim);
    };
    const trackTransition = () => {
      animDeadline = performance.now() + 900;
      if (!animRaf) animRaf = requestAnimationFrame(stepAnim);
    };
    view.contentWindow?.addEventListener('scroll', schedule, { passive: true });
    doc.addEventListener('scroll', schedule, { passive: true, capture: true });
    doc.addEventListener('transitionrun', trackTransition, true);
    doc.addEventListener('transitionend', schedule, true);
    doc.addEventListener('animationend', schedule, true);
    schedule();
  }

  async function waitForFrameReady(view, { timeoutMs = 6000, cancelled = () => false } = {}) {
    return waitForFrameCondition({
      timeoutMs,
      cancelled,
      probe: () => {
        if (view === frame) {
          if (frame.dataset.localeState === 'error') return 'error';
          if (frame.dataset.localeState === 'ready' && currentScreen(view)) return 'ready';
          return 'waiting';
        }
        if (currentScreen(view) && view.contentDocument?.documentElement?.dataset?.dataState !== 'loading') return 'ready';
        return 'waiting';
      },
    });
  }

  async function dismissOverlays(view, { stopAt = null } = {}) {
    const doc = view?.contentDocument;
    if (!doc) return;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const screenEl = doc.getElementById(currentScreen(view));
      const deviceEl = screenEl?.closest('[data-device]') ?? null;
      const active = activeOverlayIn(doc, deviceEl);
      const keeps = (overlay) => Boolean(stopAt && (overlay === stopAt || overlay.contains(stopAt)));
      const footerOpen = doc.documentElement?.classList?.contains?.('is-footer-open');
      if (active ? keeps(active) : (!footerOpen || stopAt)) return;
      escapeProduct(view, 'Escape');
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  }

  async function openOwnerOverlay(view, overlay) {
    const doc = view.contentDocument;
    if (!overlay || (!overlay.hidden && !overlay.inert)) return true;
    const outer = overlay.parentElement?.closest?.('[data-overlay]') ?? null;
    if (outer && outer !== overlay && (outer.hidden || outer.inert)) {
      if (!(await openOwnerOverlay(view, outer))) return false;
    }
    const actions = view.contentWindow?.OnePageConfig?.actions ?? {};
    const opener = [...doc.querySelectorAll('[data-action]')].find((button) =>
      !button.closest('[hidden],[inert]') && actions[button.id]?.targets?.includes(overlay.id));
    opener?.click();
    const deadline = performance.now() + 1500;
    while ((overlay.hidden || overlay.inert || overlay.getClientRects().length === 0) && performance.now() < deadline) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return !overlay.hidden && !overlay.inert && overlay.getClientRects().length > 0;
  }

  async function jumpToComment(row) {
    const token = ++jumpToken;
    const loc = row.location;
    const targetEnd = row.end ?? loc?.target?.end ?? null;
    const targetLang = row.lang ?? config.language;
    const targetScreen = row.screen ?? loc?.screen ?? null;
    const overlayId = row.overlayId ?? loc?.overlayId ?? null;
    const domId = loc?.target?.domId ?? null;

    let needReload = false;
    if (targetEnd && (sizeOf().width > 1024 ? 'pc' : 'mobile') !== targetEnd) {
      const idx = devices.findIndex(({ width }) => (width > 1024) === (targetEnd === 'pc'));
      if (idx >= 0) {
        fields.devices.value = String(idx);
        changeDevice();
      }
    }
    const wasLoading = frame.dataset.localeState === 'loading';
    const wasError = frame.dataset.localeState === 'error';
    if (config.languages && targetLang && config.languages.includes(targetLang) && languages.value !== targetLang) {
      languages.value = targetLang;
      needReload = true;
    }
    if (wasError) needReload = true;
    const loadingSameLanguage = wasLoading && !needReload;
    if (needReload) {
      escapeProduct(frame, 'Escape');
      load({ screen: targetScreen ?? undefined, forceReload: wasError });
    }
    const waitStatus = await waitForFrameReady(frame, {
      timeoutMs: needReload || loadingSameLanguage ? 25000 : 6000,
      cancelled: () => token !== jumpToken,
    });
    if (waitStatus === 'cancelled') return;
    if (waitStatus === 'error') return;
    if (waitStatus !== 'ready') {
      if (token === jumpToken) fields.status.textContent = '目标视图尚未就绪，请稍后重试定位';
      return;
    }
    if (token !== jumpToken) return;
    const doc = frame.contentDocument;
    if (targetScreen && currentScreen(frame) !== targetScreen) {
      try {
        await dismissOverlays(frame);
        await restoreScreen(frame, targetScreen, (key) => escapeProduct(frame, key));
      } catch {}
    }
    if (token !== jumpToken) return;

    const target = domId ? doc?.getElementById(domId) : null;
    if (target) {
      const ownerOverlay = overlayId ? doc.getElementById(overlayId) : target.closest('[data-overlay]');
      if (!ownerOverlay) {
        await dismissOverlays(frame);
      } else {
        const screenEl = doc.getElementById(currentScreen(frame));
        const deviceEl = screenEl?.closest('[data-device]') ?? null;
        const active = activeOverlayIn(doc, deviceEl);
        if (active && active !== ownerOverlay && !active.contains(ownerOverlay)) {
          await dismissOverlays(frame, { stopAt: ownerOverlay });
        }
        if (token !== jumpToken) return;
        if (ownerOverlay.hidden || ownerOverlay.inert) {
          const opened = await openOwnerOverlay(frame, ownerOverlay);
          if (!opened) {
            refreshAllPins();
            return;
          }
        }
      }
      if (token !== jumpToken) return;
      for (const saved of loc?.tabs ?? []) {
        const tab = doc.getElementById(saved.id) ?? [...doc.querySelectorAll('[data-tab-group]')].find((el) => el.dataset.tabGroup === saved.group && el.dataset.contentKey === saved.key);
        if (tab && !tab.closest('[hidden],[inert]') && tab.getAttribute('aria-selected') !== 'true') {
          tab.click();
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      for (const saved of loc?.pages ?? []) {
        const owner = [...doc.querySelectorAll('[data-carousel]')].find((el) => (el.dataset.carousel || el.id) === saved.group);
        if (!owner) continue;
        const pageBtn = [...doc.querySelectorAll('[data-carousel-page]')].find((btn) =>
          btn.dataset.carouselTarget === owner.id && Number(btn.dataset.carouselPage) === saved.index);
        if (pageBtn && pageBtn.getAttribute('aria-pressed') !== 'true') {
          pageBtn.click();
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      for (const tab of doc.querySelectorAll('[data-tab-group][data-tab-target]')) {
        const panel = doc.getElementById(tab.dataset.tabTarget);
        if (panel?.contains(target) && !tab.closest('[hidden],[inert]') && tab.getAttribute('aria-selected') !== 'true') {
          tab.click();
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
      }
      const anchorNode = loc?.anchorEl?.domId ? doc.getElementById(loc.anchorEl.domId) : null;
      const carouselItem = (anchorNode || target).closest('[data-carousel-item]');
      const carouselOwner = carouselItem?.closest('[data-carousel]');
      if (carouselOwner) {
        const targetIndex = Number.isInteger(loc?.rowIndex) ? loc.rowIndex
          : (carouselItem.dataset.rowIndex !== undefined ? Number(carouselItem.dataset.rowIndex) : NaN);
        const needSwitch = carouselItem.hidden || !carouselItem.getClientRects().length
          || (() => {
            const cr = carouselItem.getBoundingClientRect();
            return !isAnchorVisibleAt(carouselItem, cr.left + cr.width / 2, cr.top + cr.height / 2, doc, frame.contentWindow, config);
          })();
        if (needSwitch && Number.isInteger(targetIndex)) {
          const pageBtn = [...doc.querySelectorAll('[data-carousel-page]')].find((btn) =>
            btn.dataset.carouselTarget === carouselOwner.id && Number(btn.dataset.carouselPage) === targetIndex);
          if (pageBtn) {
            pageBtn.click();
            await new Promise((resolve) => requestAnimationFrame(resolve));
          }
        }
      }
      if (token !== jumpToken) return;
      if (anchorNode) {
        anchorNode.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      if (loc?.rect) {
        const box = regionBounds(target, loc, ownerOverlay);
        if (!box) return;
        const win = frame.contentWindow;
        const cy = box.top + box.height / 2;
        if (cy < 0 || cy >= win.innerHeight) win.scrollBy({ top: cy - win.innerHeight / 2, behavior: 'instant' });
      } else target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (token !== jumpToken) return;
      flashElementHighlight(frame, target, loc);
    }
    syncScreens();
    refreshAllPins();
  }

  let drag = null;
  function cancelDrag() {
    if (!drag) return;
    const { overlay, id, box } = drag;
    drag = null;
    box?.remove();
    if (overlay.hasPointerCapture(id)) overlay.releasePointerCapture(id);
  }
  function composeAt(location) {
    comments.setLocation(location);
    setPicking(false);
    comments.open();
    fields.comment.focus();
  }

  function installView(view, overlay) {
    onViewLoad(view, () => {
      const doc = view.contentDocument;
      if (!doc) return;
      doc.addEventListener('pointerdown',() => activate(view));
      doc?.addEventListener('error', (event) => {
        if (event.target?.dataset?.imageFailed === '1') fields.status.textContent = '上传图片已失效';
      }, true);
      view.contentWindow?.addEventListener('resize', () => { syncDeviceControls(); renderPinsForView(view); });
      watchScreens(view);
      watchPins(view);
      syncDeviceControls();
    });
    let suppressClick = false;
    function track(event) {
      if (drag?.overlay !== overlay || drag.id !== event.pointerId) return false;
      const end = { x: event.clientX, y: event.clientY };
      if (!drag.box && Math.hypot(end.x - drag.start.x, end.y - drag.start.y) < 5) return false;
      if (!drag.box) {
        hideHoverBox();
        drag.box = ensureCanvasLayer(canvasForView(view), 'qa-region');
        drag.box.classList.add('qa-hover-box');
      }
      const area = regionAt(view, config, drag.start, end);
      drag.box.hidden = !area;
      if (area) Object.assign(drag.box.style, {
        left: area.left + 'px', top: area.top + 'px', width: area.width + 'px', height: area.height + 'px',
      });
      return area;
    }
    overlay.addEventListener('pointerdown', event => {
      if (overlay.hidden || !event.isPrimary || event.button !== 0 || drag) return;
      suppressClick = false;
      drag = { overlay, id: event.pointerId, start: { x: event.clientX, y: event.clientY } };
      overlay.setPointerCapture(event.pointerId);
    });
    overlay.addEventListener('pointerup', event => {
      if (drag?.overlay !== overlay || drag.id !== event.pointerId) return;
      const area = track(event);
      const moved = Boolean(drag.box);
      cancelDrag();
      if (!moved) return;
      suppressClick = true;
      if (area?.location) {
        activate(view);
        composeAt(area.location);
      } else fields.status.textContent = '请在当前画面内框选有效区域';
    });
    for (const type of ['lostpointercapture', 'pointercancel']) {
      overlay.addEventListener(type, event => {
        if (drag?.overlay === overlay && drag.id === event.pointerId) {
          suppressClick = true;
          cancelDrag();
        }
      });
    }
    overlay.addEventListener('pointermove', (event) => {
      if (overlay.hidden) return;
      track(event);
      if (drag?.box) return;
      const point = framePoint(view, event.clientX, event.clientY);
      if (!point) { hideHoverBox(); return; }
      // Preserve an explicitly expanded parent selection while the pointer remains inside it.
      if (hoverState?.expanded && hoverState.view === view && hoverState.element?.isConnected) {
        const rect = hoverState.element.getBoundingClientRect();
        if (point.x >= rect.left && point.x <= rect.right && point.y >= rect.top && point.y <= rect.bottom) {
          hoverState.point = point;
          return;
        }
      }
      renderHoverBox(view, point, 0);
    });
    overlay.addEventListener('pointerleave', () => {
      if (!hoverState?.canExpand) hideHoverBox();
    });
    overlay.addEventListener('keydown', (event) => {
      if (overlay.hidden || !hoverState || hoverState.view !== view) return;
      if (event.key === 'ArrowUp' || event.key === '[') {
        event.preventDefault();
        renderHoverBox(view, hoverState.point, hoverState.parentSteps + 1);
      } else if (event.key === 'ArrowDown' || event.key === ']') {
        event.preventDefault();
        renderHoverBox(view, hoverState.point, Math.max(0, hoverState.parentSteps - 1));
      }
    });
    overlay.addEventListener('click',(event) => {
      if (overlay.hidden || (event.detail && suppressClick)) return;
      activate(view);
      const useHover = hoverState?.view === view ? hoverState : null;
      const point = event.detail ? framePoint(view,event.clientX,event.clientY) : null;
      // useHover.element is already resolved at hoverState.parentSteps; pass parentSteps: 0 so we do not walk up twice.
      const located = useHover
        ? locateComment(view, useHover.point, config, { parentSteps: 0, targetElement: useHover.element })
        : locateComment(view, point, config);
      composeAt(located);
    });
  }
  let visual = null;
  function makeComparison(active,snapshot = authoritativeSnapshot(),preferred) {
    cancelDrag();
    fields.tile.setAttribute('aria-pressed',String(active));
    stage.classList.toggle('is-tiled',active);
    if (!active) {
      if (comparison) {
        visual?.unwatch(comparison.peer);
        observers.get(comparison.peer)?.disconnect();
        pinObservers.get(comparison.peer)?.disconnect();
        pinObservers.delete(comparison.peer);
        comparison.element.remove();
        comparison = undefined;
      }
      activate(frame);
    } else if (!comparison) {
      const element = document.getElementById('compare-template').content.firstElementChild.cloneNode(true);
      const peer = element.querySelector('iframe');
      const overlay = element.querySelector('button');
      const mainWidth = sizeOf().width;
      const main = devices[Number(fields.devices.value)];
      const opposite = (row) => Boolean(row) && (row.width > 1024) !== (mainWidth > 1024);
      const device = (opposite(preferred) ? preferred : devices.find(opposite)) ?? devices.find((row)=>row!==main) ?? main;
      element.querySelector('h2').textContent = device.name;
      comparison = {element,peer,overlay,device,canvas:element.querySelector('.qa-canvas'),pending:snapshot};
      stage.append(element);
      installView(peer,overlay);
      peer.addEventListener('load',async () => {
        const deadline = performance.now()+5000;
        while ((!currentScreen(peer) || peer.contentDocument?.documentElement.dataset.dataState === 'loading') && performance.now()<deadline) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        if (comparison?.peer !== peer) return;
        const snapshot = comparison.pending;
        if (!snapshot) return;
        comparison.pending = null;
        comparison.restoring = true;
        try {
          const fallback = await restoreFrame(peer,snapshot,(key) => escapeProduct(peer,key));
          syncDeviceControls();
          if (fallback) fields.status.textContent += ' · 对比画布回落至第 '+fallback+' 屏';
          if (activeFrame === peer) syncScreens();
        } catch { fields.status.textContent += ' · 对比画布无法恢复目标状态'; }
        finally { if (comparison?.peer === peer) comparison.restoring = false; }
      });
      size();
      peer.name = 'peer';
      visual?.watch(peer, 'peer');
      debug.syncCommitted?.();
      navigate(peer, productUrl());
    }
    size();
  }
  let productFocus;
  function focusProduct() {
    activeFrame.contentWindow?.focus();
    if (activeFrame !== frame) activeFrame.contentDocument?.querySelector('.is-current')?.focus({preventScroll:true});
    else if (productFocus?.isConnected && !productFocus.closest('[hidden],[inert]')) productFocus.focus({ preventScroll:true });
    else if (frame.contentDocument?.body) {
      frame.contentDocument.body.tabIndex = -1;
      frame.contentDocument.body.focus({ preventScroll:true });
    }
  }
  const comments = createQaComments({
    fields,
    config,
    focus: focusProduct,
    getFrame: () => activeFrame,
    onJump: jumpToComment,
    onRowsChange: () => refreshAllPins(),
  });
  const debug = createQaDebug({ fields, config, comments, reload:() => load({ forceReload: true }), useDebugRoute, attachImageEditor, onOpen:() => { setPicking(false); syncMoreDot(); } });
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || event.data?.type !== 'onepage-debug-image' || event.data.ok !== false) return;
    fields.status.textContent = event.data.reason || '上传图片已失效';
  });
  const visualButton = document.getElementById('visual-edit');
  if (visualButton) {
    visual = mountCanvasEdit({
      button: visualButton,
      status: fields.status,
      upload: config.capabilities?.imageUpload !== false,
      onArm: () => { setPicking(false); comments.close(); syncMoreDot(); },
      onText: async (address, value, opts = {}) => { if (await debug.setLeaf?.(address, value) && opts.apply !== false) await debug.applyDraft?.(); },
      onEmpty: (address) => debug.addRow?.(address) ?? null,
    });
    visualButton.addEventListener('click', () => {
      if (fields['more-menu']) fields['more-menu'].open = false;
      syncMoreDot();
    });
    visual.watch(frame, 'main');
    debug.setPlaceImage?.(async (blob, control) => Boolean(await visual.cropFromControl?.(blob, control)));
    debug.setRevertLive?.(() => visual.revertPreviews?.());
    debug.setOnCommit?.(() => visual.commitPreviews?.());
    debug.setConfirmCrop?.(() => visual.confirmCrop?.());
    const debugPanel = fields['debug-panel'];
    debugPanel?.addEventListener('focusin', (event) => visual.locateControl?.(event.target));
    debugPanel?.addEventListener('input', (event) => visual.previewControl?.(event.target));
    debugPanel?.addEventListener('focusout', () => {
      setTimeout(() => { if (!debugPanel.contains(document.activeElement)) visual.hideLocator?.(); }, 0);
    });
  }
  const languages = document.getElementById('languages');
  const guide = document.getElementById('locale-guide');
  // 原生 select 重选当前项不会触发 change。失败时保留语言值，让原选项可再次选中。
  let failureOption = null;
  let pending;
  let lastSnapshot;
  let loadGeneration = 0;
  function clearFailureOption() {
    if (!failureOption) return;
    if (failureOption.selected) languages.value = failureOption.value;
    failureOption.remove();
    failureOption = null;
  }
  function installFailureOption() {
    if (failureOption || !config.languages) return;
    const lang = languages.value;
    const original = languages.selectedOptions[0];
    if (!original) return;
    const temporary = new Option(lang + ' · 加载失败', lang);
    temporary.disabled = true;
    temporary.hidden = true;
    temporary.dataset.localeFailure = '1';
    original.after(temporary);
    failureOption = temporary;
    temporary.selected = true;
  }
  function viewDocumentMatchesUrl(view, url) {
    try {
      const want = new URL(url, location.href);
      const got = new URL(view.contentDocument?.URL ?? '');
      return got.origin === want.origin && got.pathname === want.pathname && got.search === want.search;
    } catch { return false; }
  }
  function setLocaleState(state) {
    if (state === 'error') installFailureOption();
    else clearFailureOption();
    frame.dataset.localeState = state;
    fields.states.disabled = languages.disabled = state === 'loading';
    fields['retry-language'].hidden = state !== 'error';
    fields['retry-language'].disabled = state !== 'error';
    for (const control of [fields.devices,fields.return,fields.locate,fields.tile,fields.share,fields.fit,visualButton].filter(Boolean)) {
      control.disabled = state !== 'ready';
    }
    if (fields['debug-data'] && !fields['debug-data'].hidden) fields['debug-data'].disabled = state !== 'ready';
    if (state !== 'ready') {
      setPicking(false);
      visual?.disarm?.();
      closeToolPopovers();
      syncMoreDot();
    }
    guide.inert = state !== 'ready';
    fields['locale-guide-button'].disabled = state !== 'ready';
    syncScreens();
    size();
  }
  function setPicking(active) {
    if (active) {
      if (fields['debug-panel']?.getAttribute('aria-hidden') === 'false') debug.close?.();
      visual?.disarm?.();
      comments.close();
      setScreenMenuOpen(false);
      closeToolPopovers();
      syncMoreDot();
    }
    if (!active) { cancelDrag(); hideHoverBox(); }
    picker.hidden = !active;
    if (comparison) comparison.overlay.hidden = !active;
    if (fields['picking-banner']) fields['picking-banner'].hidden = !active;
    stage.classList.toggle('qa-picking', active);
    fields.locate.setAttribute('aria-pressed',String(active));
  }
  function syncDeviceControls() {
    const device = selectedDevice();
    const ready = frame.dataset.localeState === 'ready';
    for (const [group,button] of groupButtons) {
      button.setAttribute('aria-pressed',String(group === device.group));
      button.disabled = !ready;
    }
    for (const input of [widthInput,heightInput,range]) input.disabled = !ready;
    const frameEnd = (view) => {
      const width = view?.contentDocument?.defaultView?.innerWidth;
      if (!width) return null;
      return view.contentWindow.matchMedia('(max-width: 1024px)').matches ? 'mobile' : 'pc';
    };
    const liveEnd = frameEnd(frame) || (sizeOf().width <= 1024 ? 'mobile' : 'pc');
    fields.dimensions.dataset.end = liveEnd;
    const paintEnd = (card, view) => {
      const badge = card?.querySelector('.end-badge');
      const end = frameEnd(view);
      if (badge) badge.textContent = end === 'mobile' ? 'Mobile' : end === 'pc' ? 'PC' : '';
    };
    paintEnd(mainCard, frame);
    if (comparison) paintEnd(comparison.element, comparison.peer);
    for (const name of ['portrait','landscape']) {
      fields[name].setAttribute('aria-pressed',String(liveEnd === 'mobile' && orientation === name));
      fields[name].disabled = liveEnd !== 'mobile' || !ready;
    }
    canvas.classList.toggle('is-resizable', ready);
    const mark = document.getElementById('range-mark');
    if (mark) {
      const showMark = widthLimits[0] <= 1024 && widthLimits[1] > 1024;
      mark.hidden = !showMark;
      if (showMark) mark.style.left = ((1024 - widthLimits[0]) / Math.max(1, widthLimits[1] - widthLimits[0]) * 100) + '%';
    }
    const {width,height} = sizeOf();
    if (document.activeElement !== widthInput || Number(widthInput.value) === width) widthInput.value = width;
    if (document.activeElement !== heightInput || Number(heightInput.value) === height) heightInput.value = height;
    range.value = width;
    fields.dimensions.value = (custom ? '自定义 · ' : '') + width + '×' + height;
  }
  function size() {
    const fit = (card,canvas,view,{width,height},name) => {
      Object.assign(view.style,{width:width+'px',height:height+'px'});
      const body = card.querySelector('.card-body');
      const padding = getComputedStyle(body);
      const framePadding = parseFloat(getComputedStyle(canvas.parentElement).paddingLeft) * 2 + 2;
      const scale = qaFitScale(
        body.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight) - framePadding,
        body.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom) - framePadding,
        width,height,fields.fit.checked,
      );
      if (!scale) return null;
      Object.assign(canvas.style,{width:width*scale+'px',height:height*scale+'px'});
      view.style.transform = 'scale('+scale+')';
      const label = name+' · '+width+'×'+height+' · '+Math.round(scale*100)+'%';
      card.querySelector('.chip').textContent = label;
      card.querySelector('.card-h').textContent = name;
      return scale;
    };
    const scale = fit(mainCard,canvas,frame,sizeOf(),custom ? '自定义' : selectedDevice().name);
    fields['scale-readout'].textContent = scale ? '· '+Math.round(scale*100)+'%' : '';
    if (comparison) fit(comparison.element,comparison.canvas,comparison.peer,deviceSize(comparison.device),comparison.device.name);
    syncDeviceControls();
    visual?.refresh?.();
    syncScreens();
    refreshAllPins();
  }
  function authoritativeSnapshot(preferred) {
    if (preferred) return preferred;
    if (frame.dataset.localeState === 'ready') return frameState(frame) ?? pending?.snapshot ?? lastSnapshot;
    return pending?.snapshot ?? lastSnapshot;
  }
  function load(destination = {}) {
    cancelDrag();
    const generation = ++loadGeneration;
    // 失败页仍保留目标 src，重试时必须重新赋值。
    const forceReload = destination.forceReload || frame.dataset.localeState === 'error';
    debug.replayLanguage?.(config.languages ? languages.value : config.language);
    if (debug.active()) fields.states.value = 'debug';
    const state = fields.states.value;
    const mocked = state !== 'real';
    fields.simulation.hidden = !mocked && !debug.active();
    fields.simulation.textContent = debug.applied?.() ? '自定义调试数据（已应用，非正式数据）'
      : mocked ? '模拟数据 · ' + fields.states.selectedOptions[0].textContent + '（不是正式数据）' : '';
    comments.setLocation(null);
    setPicking(false);
    const snapshot = authoritativeSnapshot(destination.snapshot);
    const targetUrl = productUrl();
    clearPendingReviewHighlight(frame.contentDocument);
    if (comparison) clearPendingReviewHighlight(comparison.peer.contentDocument);
    const previousDocument = frame.contentDocument;
    pending = { ...destination, snapshot, language:config.languages ? languages.value : config.language,
      generation, url:targetUrl, previousDocument, navigating:false };
    setLocaleState('loading');
    frame.style.visibility = 'hidden';
    size();
    activate(frame);
    // forceReload（xdsite-first-load）：debug 应用/回滚/重置靠同 URL 重载让产品重新
    // 协商数据——这是语义性重载，不属于壳启动期的重复导航，必须强制执行。
    pending.navigating = navigate(frame, targetUrl, { force: forceReload });
    if (comparison) {
      comparison.pending = snapshot;
      navigate(comparison.peer, targetUrl, { force: forceReload });
    }
  }
  function changeScreen(key, { preserveFocus = false } = {}) {
    if (fields.screens.hasAttribute('aria-busy')) return;
    const doc = activeFrame.contentDocument;
    if (doc?.querySelector('[data-overlay]:not([hidden]):not([inert]),html.is-footer-open')) escapeProduct(activeFrame, 'Escape');
    escapeProduct(activeFrame, key);
    if (preserveFocus) {
      setScreenMenuOpen(false);
      syncScreens();
      if (document.activeElement?.disabled && fields['screen-trigger'] && !fields['screen-trigger'].disabled) {
        fields['screen-trigger'].focus({ preventScroll: true });
      }
      return;
    }
    focusProduct();
  }
  function handleEscape(event, fromProduct) {
    if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
    if (fields['screen-trigger']?.getAttribute('aria-expanded') === 'true') {
      setScreenMenuOpen(false);
      fields['screen-trigger'].focus();
      return;
    }
    if (fields['viewport-tune']?.open) {
      fields['viewport-tune'].open = false;
      fields['viewport-tune'].querySelector('summary')?.focus();
      return;
    }
    if (fields['data-menu'].open) {
      fields['data-menu'].open = false;
      fields['data-menu'].querySelector('summary')?.focus();
      return;
    }
    if (fields['more-menu']?.open) {
      fields['more-menu'].open = false;
      fields['more-menu'].querySelector('summary')?.focus();
      return;
    }
    if (!picker.hidden) { setPicking(false); focusProduct(); return; }
    if (visual?.isArmed?.()) {
      visual.disarm();
      syncMoreDot();
      fields.status.textContent = '';
      (fields['more-menu']?.open ? visualButton : fields['more-menu']?.querySelector('summary') ?? visualButton)?.focus();
      return;
    }
    if (comments.isOpen()) { comments.close(); fields['toggle-comments'].focus(); return; }
    if (fields['debug-panel']?.getAttribute('aria-hidden') === 'false') {
      debug.close?.();
      syncMoreDot();
      (fields['more-menu']?.open ? fields['debug-data'] : fields['more-menu']?.querySelector('summary') ?? fields['debug-data'])?.focus();
      return;
    }
    if (fields['share-fallback'] && !fields['share-fallback'].hidden) { fields['share-fallback'].hidden = true; return; }
    if (!fromProduct) escapeProduct(activeFrame, 'Escape');
    focusProduct();
  }
  onViewLoad(frame, async () => {
    productFocus = undefined;
    frame.contentDocument?.addEventListener('focusin', (event) => { productFocus = event.target; });
    frame.contentDocument?.addEventListener('keydown', (event) => {
      if (event.isTrusted) handleEscape(event, true);
    });
    if (!pending) return;
    const run = pending;
    if (run.navigating) {
      const currentDocument = frame.contentDocument;
      if (!currentDocument) {
        pending = undefined;
        fields.status.textContent = '无法加载语言页：' + run.language;
        setLocaleState('error');
        return;
      }
      if (currentDocument === run.previousDocument) return;
      if (!viewDocumentMatchesUrl(frame, run.url)) return;
    }
    pending = undefined;
    const { screen, snapshot, id, restoreFocus, language, generation } = run;
    if (snapshot) lastSnapshot = snapshot;
    const stale = () => generation !== loadGeneration;
    try {
      const deadline = performance.now()+5000;
      while ((!currentScreen(frame) || frame.contentDocument.documentElement.dataset.dataState === 'loading') && performance.now()<deadline) {
        if (stale()) return;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      if (stale()) return;
      if (!currentScreen(frame)) throw new Error('无法加载语言页：' + language);
      const fallback = screen ? await restoreScreen(frame,screen,(key) => escapeProduct(frame,key))
        : await restoreFrame(frame,snapshot,(key) => escapeProduct(frame,key));
      if (stale()) return;
      let item;
      if (id) {
        const doc = frame.contentDocument;
        item = doc.getElementById(id);
        if (!item) throw new Error('导览对象不在当前语言');
        for (const panel of [...doc.querySelectorAll('[data-tab-group][data-tab-target]')].filter((tab) => doc.getElementById(tab.dataset.tabTarget)?.contains(item))) {
          if (!panel.closest('[hidden],[inert]') && panel.getAttribute('aria-selected') !== 'true') panel.click();
        }
        const overlay = item.closest('[data-overlay]');
        if (overlay?.hidden) {
          const actions = frame.contentWindow.OnePageConfig.actions;
          const action = [...doc.querySelectorAll('[data-action]')].find((button) => !button.closest('[hidden],[inert]') && actions[button.id]?.targets?.includes(overlay.id));
          action?.click();
        }
        if (item.closest('[hidden],[inert]') || !item.getClientRects().length) throw new Error('无法进入导览对象所在状态');
      }
      if (stale()) return;
      frame.style.visibility = '';
      if (item) {
        item.tabIndex = -1;
        item.focus({ preventScroll:true });
      } else if (restoreFocus) focusProduct();
      fields.status.textContent = '语言 ' + language + ' · 验收指纹 ' + config.fingerprint;
      if (fallback) fields.status.textContent += ' · 目标屏不可见，已回落至第 ' + fallback + ' 屏';
      if (invalidShareHash && generation === 1) fields.status.textContent += ' · 分享参数无效，已使用默认视图';
      lastSnapshot = frameState(frame) ?? lastSnapshot;
      syncPendingReviewHighlight(frame.contentDocument);
      if (comparison) syncPendingReviewHighlight(comparison.peer.contentDocument);
      setLocaleState('ready');
    } catch (error) {
      if (stale()) return;
      clearPendingReviewHighlight(frame.contentDocument);
      frame.style.visibility = 'hidden';
      fields.status.textContent = error.message;
      setLocaleState('error');
    }
  });
  fields['retry-language'].addEventListener('click', () => {
    if (frame.dataset.localeState !== 'error') return;
    escapeProduct(frame,'Escape');
    load({ restoreFocus:true, forceReload:true });
  });
  document.addEventListener('keydown', (event) => handleEscape(event, false));
  const screenStepper = fields.screens.closest('.screen-stepper');
  screenStepper?.addEventListener('keydown', (event) => {
    if (event.isComposing || !event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target?.closest?.('input,textarea,select,[contenteditable="true"],#comment-panel,#debug-panel')) return;
    if (event.key === 'ArrowLeft' && !fields.previous.disabled) { event.preventDefault(); changeScreen('PageUp', { preserveFocus: true }); }
    else if (event.key === 'ArrowRight' && !fields.next.disabled) { event.preventDefault(); changeScreen('PageDown', { preserveFocus: true }); }
  });
  fields['exit-picking']?.addEventListener('click', () => { setPicking(false); focusProduct(); });
  fields['share-fallback-close']?.addEventListener('click', () => { if (fields['share-fallback']) fields['share-fallback'].hidden = true; });
  fields['screen-trigger']?.addEventListener('click', () => {
    const open = fields['screen-trigger'].getAttribute('aria-expanded') !== 'true';
    setScreenMenuOpen(open);
    if (open) (fields.screens.querySelector('button[aria-pressed="true"]') ?? fields.screens.firstElementChild)?.focus();
  });
  fields['screen-trigger']?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setScreenMenuOpen(true);
      const target = fields.screens.querySelector('button[aria-pressed="true"]') ?? fields.screens.firstElementChild;
      target?.focus();
    }
  });
  fields.screens.addEventListener('keydown', (event) => {
    const buttons = [...fields.screens.querySelectorAll('button:not(:disabled)')];
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); buttons[(index + 1) % buttons.length]?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); buttons[(index - 1 + buttons.length) % buttons.length]?.focus(); }
    else if (event.key === 'Home') { event.preventDefault(); buttons[0]?.focus(); }
    else if (event.key === 'End') { event.preventDefault(); buttons[buttons.length - 1]?.focus(); }
  });
  fields.locate.title = '点击选择元素，拖动框选区域，Esc 取消';
  fields.locate.addEventListener('click', () => {
    const entering = picker.hidden;
    if (entering) comments.close();
    setPicking(entering);
    if (entering) (activeFrame === comparison?.peer ? comparison.overlay : picker).focus();
  });
  installView(frame,picker);
  function changeDevice() {
    const snapshot = frameState(frame);
    custom = null;
    lastDeviceByGroup.set(selectedDevice().group,Number(fields.devices.value));
    comments.setLocation(null);
    setPicking(false);
    size();
    if (comparison) { makeComparison(false); makeComparison(true,snapshot); }
    syncScreens();
  }
  fields.devices.addEventListener('change',changeDevice);
  const constrain = (value,min,max)=>Math.max(min,Math.min(max,Math.round(value)));
  function alignPeer() {
    if (!comparison) return;
    const mainWidth = frame.contentDocument?.defaultView?.innerWidth || sizeOf().width;
    const wantMobile = mainWidth > 1024;
    const next = devices.find((device) => (device.width <= 1024) === wantMobile);
    if (!next || comparison.device === next) return;
    comparison.device = next;
    size();
  }
  function resize(width,height) {
    custom = {width:constrain(width,...widthLimits),height:constrain(height,320,2400)};
    size();
    alignPeer();
  }
  for (const [input,key] of [[widthInput,'width'],[heightInput,'height']]) {
    const apply = finalize=>{
      const limits = [Number(input.min),Number(input.max)];
      const value = input.valueAsNumber;
      if (!Number.isFinite(value) || !finalize && (value < limits[0] || value > limits[1])) {
        if (finalize) input.value = sizeOf()[key];
        return;
      }
      const dimensions = {...sizeOf(),[key]:constrain(value,...limits)};
      if (finalize) input.value = dimensions[key];
      resize(dimensions.width,dimensions.height);
    };
    input.addEventListener('input',()=>apply(false));
    input.addEventListener('change',()=>apply(true));
  }
  range.addEventListener('input',()=>resize(range.valueAsNumber,sizeOf().height));
  for (const name of ['portrait','landscape']) fields[name].addEventListener('click',()=>{
    if (orientation === name) return;
    orientation = name;
    if (custom && custom.width !== custom.height) {
      custom = {
        width: constrain(custom.height, ...widthLimits),
        height: constrain(custom.width, 320, 2400),
      };
    }
    comments.setLocation(null);
    size();
  });
  fields.fit.addEventListener('change',size);
  fields.tile.addEventListener('click',() => makeComparison(!comparison));
  fields.share.addEventListener('click',async () => {
    const url = new URL(location.href);
    if (!config.siteRound) url.search = '';
    else {
      const v = url.searchParams.get('v');
      url.search = '';
      if (/^[a-f0-9]{12}$/.test(v ?? '')) url.searchParams.set('v',v);
    }
    const sharedState = fields.states.value === 'debug' ? (debug.base?.() || 'real') : fields.states.value;
    const params = new URLSearchParams({device:fields.devices.value,state:sharedState,tile:Number(Boolean(comparison))});
    if (custom) { params.set('w',custom.width); params.set('h',custom.height); }
    if (!fields.fit.checked) params.set('fit','0');
    if (orientation !== 'portrait') params.set('orientation',orientation);
    if (config.languages) params.set('lang',languages.value);
    function encode(view,prefix='') {
      const state = frameState(view);
      if (!state) return;
      const key = (name) => prefix ? prefix+name[0].toUpperCase()+name.slice(1) : name;
      params.set(key('screen'),state.screen);
      if (state.tabs.length) {
        params.set(key('tabs'),state.tabs.map(({group,key}) => group+':'+key).join(','));
        if (config.nodes.has(state.tabs[0].id)) params.set(key('tab'),state.tabs[0].id);
      }
      const active = config.cases.filter((entry)=>entry.screen===state.screen
        && entry.evidenceType==='variant-panel' && state.panels.includes(entry.panelDomId));
      if (active.length===1) params.set(key('case'),active[0].caseId);
      if (state.pages.length) params.set(key('pages'),state.pages.map(({group,index}) => group+':'+index).join(','));
    }
    encode(frame);
    if (comparison) {
      params.set('peerDevice',String(devices.indexOf(comparison.device)));
      encode(comparison.peer,'peer');
    }
    url.hash = params.toString();
    history.replaceState(null,'',url);
    const debugNote = fields.states.value === 'debug' ? '（不含本地调试草稿）' : '';
    try {
      await navigator.clipboard.writeText(url.href);
      if (fields['share-fallback']) fields['share-fallback'].hidden = true;
      fields.status.textContent = '已复制当前预览链接' + debugNote;
    } catch {
      fields.status.textContent = url.href;
      if (fields['share-fallback'] && fields['share-fallback-input']) {
        fields['share-fallback-input'].value = url.href;
        fields['share-fallback'].hidden = false;
        fields['share-fallback-input'].focus();
        fields['share-fallback-input'].select();
      }
    }
  });
  for (const edge of ['e','s','se']) {
    const handle = document.createElement('div');
    handle.className = 'qa-resize qa-resize-'+edge;
    canvas.append(handle);
    handle.addEventListener('pointerdown',(event) => {
      if (!canvas.classList.contains('is-resizable')) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      handle.classList.add('dragging');
      const start = sizeOf();
      const scale = canvas.getBoundingClientRect().width/start.width;
      const move = (next) => {
        const width = Math.round(start.width+(edge.includes('e') ? (next.clientX-event.clientX)/scale : 0));
        const height = Math.round(start.height+(edge.includes('s') ? (next.clientY-event.clientY)/scale : 0));
        resize(width,height);
      };
      handle.addEventListener('pointermove',move);
      handle.addEventListener('lostpointercapture',() => {
        handle.removeEventListener('pointermove',move);
        handle.classList.remove('dragging');
      },{once:true});
    });
  }
  fields.states.addEventListener('change',() => { fields['data-menu'].open = false; load(); });
  function placePopover(menu) {
    if (!menu?.open) return;
    const pop = menu.querySelector('.pop-body');
    if (!pop) return;
    menu.style.setProperty('--pop-offset', '0px');
    const rect = menu.getBoundingClientRect();
    const width = pop.offsetWidth;
    const rightOverflow = innerWidth - rect.left - width - 10;
    const minOffset = 10 - rect.left;
    menu.style.setProperty('--pop-offset', Math.max(minOffset, Math.min(0, rightOverflow)) + 'px');
  }
  function placePopovers() {
    for (const menu of [fields['viewport-tune'], fields['data-menu'], fields['more-menu']].filter(Boolean)) {
      if (menu.open) placePopover(menu);
    }
  }
  for (const menu of [fields['viewport-tune'], fields['data-menu'], fields['more-menu']].filter(Boolean)) {
    menu.addEventListener('toggle', () => {
      if (!menu.open) return;
      setScreenMenuOpen(false);
      closeToolPopovers(menu);
      if (menu === fields['viewport-tune']) syncDeviceControls();
      placePopover(menu);
    });
  }
  fields['debug-data']?.addEventListener('click', () => {
    if (fields['more-menu']) fields['more-menu'].open = false;
    setTimeout(syncMoreDot, 0);
  });
  fields['close-debug']?.addEventListener('click', () => {
    syncMoreDot();
    if (fields['more-menu'] && !fields['more-menu'].open) fields['more-menu'].querySelector('summary')?.focus();
  });
  window.addEventListener('resize', placePopovers);
  document.addEventListener('pointerdown',(event) => {
    for (const menu of [fields['viewport-tune'], fields['data-menu'], fields['more-menu']].filter(Boolean)) {
      if (!menu.contains(event.target)) menu.open = false;
    }
    if (fields['screen-trigger'] && !fields.screens.closest('.screen-stepper')?.contains(event.target)) setScreenMenuOpen(false);
  });
  fields.previous.addEventListener('click', () => changeScreen('PageUp'));
  fields.next.addEventListener('click', () => changeScreen('PageDown'));
  fields.return.addEventListener('click', () => { if (fields['more-menu']) fields['more-menu'].open = false; focusProduct(); });
  document.querySelector('.bar')?.removeAttribute('inert');
  fields.review.hidden = fields.status.hidden = false;
  fields.status.textContent = '基础语言 ' + config.language + ' · 验收指纹 ' + config.fingerprint;
  if (config.languages) {
    for (const lang of config.languages) option(languages,lang,lang);
    languages.value = seed.lang ?? config.language;
    document.getElementById('language-field').hidden = guide.hidden = fields['locale-guide-button'].hidden = false;
    fields['locale-guide-button'].addEventListener('click',() => {
      if (fields['more-menu']) fields['more-menu'].open = false;
      comments.open();
      guide.querySelector('summary')?.focus();
    });
    languages.addEventListener('change', () => {
      debug.replayLanguage?.(languages.value);
      escapeProduct(frame,'Escape');
      load({ restoreFocus:true });
    });
    showGuide(guide,config.guide,(lang,id) => {
      if (frame.dataset.localeState !== 'ready') return;
      const node = config.nodes.get(id);
      if (!node) { fields.status.textContent = '导览对象不存在：' + id; return; }
      const screen = [...config.nodes.values()].find((row) => row.end === node.end && row.role === 'sec' && row.nodeId === node.module);
      if ((devices[Number(fields.devices.value)].width > 1024) !== (node.end === 'pc')) {
        fields.devices.value = String(devices.findIndex(({ width }) => (width > 1024) === (node.end === 'pc')));
        changeDevice();
      }
      escapeProduct(frame,'Escape');
      languages.value = lang;
      comments.close();
      load({ id,screen:screen?.domId });
    });
    comments.refresh();
  }
  new ResizeObserver(size).observe(stage);
  requestAnimationFrame(size);
  function decode(prefix='') {
    const read = (name) => seed[prefix ? prefix+name[0].toUpperCase()+name.slice(1) : name];
    const screen = read('screen');
    if (!screen) return null;
    const stateCase = config.cases.find((row)=>row.caseId===read('case') && row.screen===screen);
    const tabs = (read('tabs') ?? '').split(',').filter(Boolean).map((entry)=>{
      const [group,key] = entry.split(':');
      return {group,key};
    });
    const opener = stateCase?.activator?.kind==='tab' ? stateCase.activator.opener : read('tab');
    if (opener) tabs.push({id:opener});
    const pages = (read('pages') ?? '').split(',').filter(Boolean).map((row)=>{
      const [group,index] = row.split(':');
      return {group,index:Number(index)};
    });
    if (stateCase?.activator?.kind==='pagination' && !pages.some((row)=>row.group===stateCase.activator.group)) {
      pages.push({owner:stateCase.activator.owner,index:stateCase.activator.index,anchor:stateCase.pageKey});
    }
    return {screen,tabs,pages};
  }
  const start = decode();
  load({snapshot:start});
  if (seed.tile === '1') makeComparison(true,decode('peer') ?? start,devices[Number(seed.peerDevice)]);

}
