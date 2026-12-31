export function runtime() {
  'use strict';
  const root = document.documentElement;
  const config = window.OnePageConfig;
  const query = (selector, node = document) => [...node.querySelectorAll(selector)];
  const get = (id) => document.getElementById(id);
  const devices = query('[data-device]');
  const breakpoint = matchMedia('(max-width: 1024px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const edit = 'input,textarea,select,[contenteditable]:not([contenteditable="false"])';
  const ignore = edit + ',[data-scrollable],[data-onepage-ignore]';
  const chooseDevice = () => devices.find((node) => node.dataset.device === (breakpoint.matches ? 'mobile' : 'pc')) ?? devices[0];
  const tabs = new Map();
  const carouselState = new Map();
  const tracks = new Map();
  const entrances = new Set();
  let intro;
  let introPlayed = false;
  const listRows = new Map();
  const localized = { 'zh-CN': ['待公布','已复制'], 'zh-TW': ['待公佈','已複製'], en: ['To be announced','Copied'], ja: ['公開予定','コピーしました'], ko: ['공개 예정','복사됨'] };
  const messages = localized[config.language] ?? localized.en;
  let device = chooseDevice();
  let current;
  let overlay;
  let trigger;
  let overlayOutside = [];
  // 嵌套菜单（弹层内的 dropmenu）开起时宿主弹层保持可见，overlay 指向菜单；
  // 宿主身份与宿主外 inert 链暂存这里，菜单关闭后恢复宿主为当前弹层（issue #231）。
  let menuHost = null;
  let menuHostOutside = [];
  let widthPanelState = null;
  // 父弹窗里打开的子弹窗叠在父层之上，关闭子弹窗回到父层，而不是把父层一起清掉。
  let overlayStack = [];
  let transition = 0;
  let transitionTimer;
  let statusTimer;
  let wheelTime = -Infinity;
  let wheelSum = 0;
  let wheelUsed = false;
  let start;
  let gestureEpoch = 0;
  let suppressClick = 0;
  let footerOpen = false;
  let footerUntil = 0;
  let footerMade;
  let heroTicket;
  let playing;
  const heroPlayers = new WeakMap();
  const tabGeometry = new WeakMap();
  const menuMotion = new Map();
  const footer = get('page-footer');
  const visible = (node) => node && !node.closest('[hidden],[inert]');
  const hide = (node, value) => { if (node) { node.hidden = value; node.inert = value; } };
  function collapseOwned(host, selector) {
    return [...(host?.querySelectorAll?.(selector) ?? [])].filter((node) => node.closest('[data-collapse]') === host);
  }
  function collapsePanelsOf(host) {
    const declared = collapseOwned(host, '[data-collapse-panel],[data-collapse-content],[data-collapse-body]');
    if (declared.length) return declared;
    return collapseOwned(host, '[data-variant-value="on"]');
  }
  function collapseTriggerOwned(node, host, selector) {
    const trigger = node?.closest?.(selector);
    return trigger && trigger.closest('[data-collapse]') === host ? trigger : null;
  }
  function setCollapse(host, open) {
    if (!host) return;
    const panels = collapsePanelsOf(host);
    host.dataset.state = open ? 'on' : 'off';
    host.setAttribute('aria-expanded', String(open));
    for (const panel of panels) hide(panel, !open);
    if (open) for (const panel of panels) if (visible(panel)) images(panel);
    for (const trigger of collapseOwned(host, '[data-collapse-toggle],[data-collapse-close],[data-collapse-trigger]')) {
      trigger.setAttribute('aria-expanded', String(open));
    }
  }
  const screens = () => query('[data-screen]', device).filter((node) => !node.hidden);
  const cssDuration = (property) => {
    const duration = getComputedStyle(root).getPropertyValue(property).trim();
    return (Number.parseFloat(duration) || 0) * (duration.endsWith('ms') ? 1 : 1000);
  };
  const own = (object, key) => object != null && Object.hasOwn(object, key) ? object[key] : undefined;
  function http(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const url = new URL(value);
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
    } catch { return null; }
  }
  function announce(message) {
    const status = get('site-status');
    status.textContent = message;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status.textContent = ''; }, 2500);
  }
  function images(within) {
    for (const image of query('img[data-src]', within)) {
      if (!visible(image)) continue;
      const eager = image.hasAttribute('data-hero-background') || Boolean(image.closest('[data-carousel-segment]'));
      image.loading = eager ? 'eager' : 'lazy';
      if (image.hasAttribute('data-hero-background')) image.fetchPriority = 'high';
      const fallback = image.dataset.src;
      const dynamic = http(image.dataset.remoteSrc);
      if (dynamic) image.addEventListener('error', () => {
        if (image.src === dynamic.href) {
          if (fallback) image.src = fallback;
          else image.removeAttribute('src');
        }
      }, { once: true });
      if (!dynamic && !fallback) continue;
      image.src = dynamic?.href ?? fallback;
      image.removeAttribute('data-src');
      image.removeAttribute('data-remote-src');
    }
  }
  function cancelEntrances() {
    for (const animation of entrances) animation.cancel();
    entrances.clear();
  }
  function animateEntry(node, id, keyframes, duration, delay = 0, easing = 'ease') {
    if (!node || !visible(node) || reduced.matches || !node.animate || !duration) return;
    const animation = node.animate(keyframes, { duration, delay, easing, fill:'backwards' });
    animation.id = id;
    entrances.add(animation);
    animation.onfinish = () => { entrances.delete(animation); animation.cancel(); };
    return animation;
  }
  function finishMenuMotion() {
    for (const [node, motion] of menuMotion) {
      motion.cancel();
      if (node !== overlay) hide(node,true);
    }
    menuMotion.clear();
  }
  function beginIntro(screen) {
    const first = !introPlayed;
    const selectedDevice = device;
    const state = { screen, finished:null };
    intro = state;
    if (reduced.matches) {
      state.finished = Promise.resolve(true);
      return;
    }
    state.finished = Promise.allSettled(query('[data-hero-background][src],[data-slogan] img[src]', screen).map((image) => image.decode()))
      .then(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      .then(() => {
        if (intro !== state || current !== screen || device !== selectedDevice || reduced.matches) return false;
        introPlayed = true;
        const shift = getComputedStyle(root).getPropertyValue('--intro-shift').trim();
        const time = cssDuration;
        const move = (from) => [{ opacity:0, translate:from },{ opacity:1, translate:'none' }];
        const animations = [];
        const stage = (elements, name, frames, duration, delay = 0) => {
          for (const element of elements) {
            const animation = animateEntry(element,'c2-intro-' + name,frames,time(duration),delay);
            if (animation) animations.push(animation.finished);
          }
        };
        stage(query('[data-hero-background]',screen),'background',[{opacity:0},{opacity:1}],'--intro-duration');
        if (first) {
          stage(query('[data-intro-nav]',device),'navigation',move('0 calc(-1 * ' + shift + ')'),'--intro-chrome-duration',time('--intro-nav-delay'));
          for (const crystal of [...query('[data-foreground-group]', device)].flatMap((group) => resolveNodeElements(device, group.id)).concat(query('[data-intro-nav] [data-foreground]', device).filter((node) => !node.closest('[data-foreground-group]')))) {
            const from = own(directions,crystal.dataset.motionDirection);
            if (from) stage([crystal],'crystal',[{opacity:0,transform:from},{opacity:1,transform:'none'}],'--intro-crystal-duration',time('--intro-crystal-delay'));
          }
          const social = query('[data-action]', device).filter((node)=>{
            const action = own(config.actions,node.id);
            return action?.type==='open-link' && own(config.social,action.key) && http(actionAddress(action.key));
          });
          stage(social,'social',move(shift + ' 0'),'--intro-chrome-duration',time('--intro-social-delay'));
        }
        stage(query('[data-slogan]',screen),'slogan',move('calc(-1 * ' + shift + ') 0'),'--intro-slogan-duration',time(first?'--intro-slogan-delay':'--return-slogan-delay'));
        const floor = Number(getComputedStyle(root).getPropertyValue('--intro-flash-floor'));
        stage(query('[data-slogan-ink]',screen),'flash',[{opacity:1},{opacity:floor,offset:.5},{opacity:1}],'--intro-flash-duration',time(first?'--intro-flash-delay':'--return-flash-delay'));
        const earliest = performance.now() + (first ? time('--hero-duration') : 0);
        return Promise.allSettled(animations).then(() => intro === state && current === screen && !reduced.matches
          ? new Promise((resolve) => setTimeout(() => resolve(intro === state && current === screen && !reduced.matches), Math.max(0,earliest-performance.now()))) : false);
      });
  }
  const directions = { left:'translateX(.18rem)',right:'translateX(-.18rem)',up:'translateY(.18rem)',down:'translateY(-.18rem)' };
  function enter(within, triggerName) {
    if (!within || reduced.matches) return;
    for (const node of [within, ...query('[data-motion]', within)]) {
      if (!visible(node) || node.dataset.motionTrigger !== triggerName || !node.animate) continue;
      const rule = node.dataset.motion;
      const unit = node.dataset.motionUnit;
      const children = [...node.children];
      const batches = unit === 'batches' ? JSON.parse(node.dataset.motionBatches).map((batch)=>batch
        .map((id)=>children.find((child)=>child.id===id || child.dataset.motionRef===id)).filter(visible)).filter((batch)=>batch.length)
        : unit === 'items' ? [...node.children].filter(visible).map((item)=>[item]) : [[node]];
      const frames = {
        'tab-panel': ['translateY(.12rem)','--panel-duration','ease-out'],
        'section-title': ['translateY(-.24rem)','--title-duration','cubic-bezier(.16,1,.3,1)'],
        'content-left': ['translateX(-.18rem)','--content-duration','cubic-bezier(.22,.61,.36,1)'],
        'first-screen': ['none','--intro-duration','ease'],
        'cards-center': ['none','--cards-duration','cubic-bezier(.16,1,.3,1)'],
      };
      const direction = own(directions,node.dataset.motionDirection);
      if (rule === 'foreground-crystal' && within === current && current === screens()[0] && node.closest('[data-intro-nav]')) continue;
      if (direction) frames['foreground-crystal'] = [direction,'--foreground-duration','ease'];
      if (!own(frames, rule)) continue;
      const [base, timeVariable, easing] = frames[rule];
      const duration = cssDuration(timeVariable);
      const positions = device.dataset.device === 'mobile' ? [[0],[.14,-.14],[.14,-.14,0],[.14,-.14,.14,-.14]] : [[0],[.35,-.35],[.6,0,-.6],[.75,.25,-.25,-.75]];
      const distances = positions[batches.length - 1];
      batches.forEach((batch, index) => batch.forEach((item) => {
        const delay = rule === 'cards-center' ? 0 : index * cssDuration(rule==='foreground-crystal' ? '--foreground-stagger' : '--stagger');
        const transform = rule === 'cards-center' && distances ? 'translateX(' + distances[index] + 'rem)' : base;
        if (rule === 'content-left') {
          animateEntry(item,'c2-content-travel',[{transform},{transform:'none'}],duration,delay,easing);
          animateEntry(item,'c2-content-opacity',[{opacity:0},{opacity:1}],duration,delay,'ease-in-out');
        } else animateEntry(item,'c2-' + rule,[{transform,opacity:0},{transform:'none',opacity:1}],duration,delay,easing);
      }));
    }
  }
  function stopVideo() {
    heroTicket = undefined;
    if (!playing) return;
    const previous = playing;
    playing = null;
    previous.controller?.pause?.();
    hide(previous.mount, true);
    query('[data-slogan]', previous.screen).forEach((node) => hide(node, false));
  }
  function prepareVideo() {
    if (!current || current !== screens()[0] || device.dataset.device !== 'pc' || breakpoint.matches || reduced.matches || footerOpen) return;
    const screen = current;
    const mount = screen.querySelector('[data-hero-video]');
    const src = http(config.components?.backgroundVideo?.src);
    if (!mount || !src || typeof window.createBackgroundVideo !== 'function' || heroPlayers.get(mount)?.failed || playing?.mount === mount) return;
    const ticket = Symbol();
    heroTicket = ticket;
    const startPlayback = () => {
      if (heroTicket !== ticket) return;
      if (current !== screen || reduced.matches || breakpoint.matches || footerOpen) return;
      let player = heroPlayers.get(mount);
      if (!player) {
        player = { mount, screen, failed:false };
        heroPlayers.set(mount, player);
        mount.dataset.src = src.href;
        mount.addEventListener('playing', () => {
          if (playing !== player || current !== screen || reduced.matches || breakpoint.matches || player.failed) return;
          hide(mount, false);
          query('[data-slogan]', screen).forEach((node) => hide(node, true));
        }, { capture: true });
        mount.addEventListener('error', () => {
          player.failed = true;
          if (playing === player) stopVideo();
        }, { capture: true });
      }
      const attempt = Symbol();
      player.attempt = attempt;
      playing = player;
      const failed = () => {
        if (player.attempt !== attempt) return;
        player.failed = true;
        if (playing === player) stopVideo();
      };
      try {
        if (!player.created) {
          player.controller = window.createBackgroundVideo(mount, { ...config.components.backgroundVideo.options, src: src.href });
          player.created = true;
        }
        const video = mount.querySelector('video');
        Promise.resolve(player.controller?.play ? player.controller.play() : video?.play()).catch(failed);
      } catch { failed(); }
    };
    intro?.finished.then((ready) => { if (ready && heroTicket === ticket) startPlayback(); });
  }
  function menuHosts(menu) {
    const hosts = [];
    for (let node = menu?.parentElement; node && !node.matches('[data-screen], [data-device]'); node = node.parentElement) {
      if (node.matches('[data-viewport-rail], [data-viewport-side], [data-fixed], .module')) hosts.push(node);
    }
    return hosts;
  }
  function markMenuHost(menu, open) {
    for (const host of menuHosts(menu)) host.classList.toggle('has-open-menu', open);
  }
  function markMenuOpen(menu) {
    const host = menu?.parentElement;
    if (host) host.setAttribute('data-menu-open', 'true');
  }
  function removeMenuOpen(menu) {
    const host = menu?.parentElement;
    if (host) host.removeAttribute('data-menu-open');
  }
  function clearModalStackAttrs(node) {
    if (!node) return;
    node.removeAttribute('data-modal-stack-depth');
    node.removeAttribute('data-modal-parent');
    node.removeAttribute('data-modal-stack-state');
    node.style.zIndex = '';
  }
  function syncModalStackAttrs() {
    for (let idx = 0; idx < overlayStack.length; idx += 1) {
      const frame = overlayStack[idx];
      const layer = frame?.overlay;
      if (!layer) continue;
      layer.dataset.modalStackDepth = String(idx);
      layer.dataset.modalStackState = 'background';
    }
    if (overlay && !overlay.hasAttribute('data-menu')) {
      overlay.dataset.modalStackDepth = String(overlayStack.length);
      overlay.dataset.modalStackState = 'active';
      if (overlayStack.length > 0) {
        const parent = overlayStack[overlayStack.length - 1].overlay;
        if (parent?.id) overlay.dataset.modalParent = parent.id;
        else overlay.removeAttribute('data-modal-parent');
      } else {
        overlay.removeAttribute('data-modal-parent');
      }
    }
  }
  function isPreviewValidationBypassed() {
    if (config?.previewMode === true && config?.previewBypassInputValidation === true) return true;
    if (config?.preview?.mode === true && config?.preview?.bypassInputValidation === true) return true;
    if (root.getAttribute('data-preview-mode') === 'true'
      && root.getAttribute('data-preview-bypass-validation') === 'true') return true;
    return false;
  }
  function closeOverlay(restore = true) {
    if (!overlay) return;
    const previous = overlay;
    if (widthPanelState?.node === previous) {
      widthPanelState.content.removeEventListener('scroll', widthPanelState.onScroll);
      widthPanelState = null;
    }
    markMenuHost(previous, false);
    if (previous.hasAttribute('data-menu')) {
      removeMenuOpen(previous);
      trigger?.setAttribute('aria-expanded', 'false');
      previous.inert = true;
      const opacity = getComputedStyle(previous).opacity;
      menuMotion.get(previous)?.cancel();
      menuMotion.delete(previous);
      if (!reduced.matches && previous.animate && restore) {
        const motion = previous.animate([{ opacity }, { opacity: 0 }], { duration: cssDuration('--panel-duration'), fill:'both' });
        menuMotion.set(previous, motion);
        motion.onfinish = () => { if (overlay !== previous) hide(previous, true); menuMotion.delete(previous); motion.cancel(); };
      } else hide(previous, true);
    } else {
      if (previous.matches(':popover-open')) previous.hidePopover();
      previous.removeAttribute('popover');
      hide(previous, true);
    }
    clearModalStackAttrs(previous);
    for (const node of overlayOutside) node.inert = false;
    overlayOutside = [];
    overlay = null;
    const childTrigger = trigger;
    if (menuHost) {
      // 嵌套菜单关闭：回到宿主弹层，恢复宿主的 inert 链（宿主菜单链可同时并存多级时按最近一级恢复）。
      overlay = menuHost;
      overlayOutside = menuHostOutside;
      menuHost = null;
      menuHostOutside = [];
    } else if (overlayStack.length) {
      const frame = overlayStack.pop();
      overlay = frame.overlay;
      overlayOutside = frame.outside;
      trigger = frame.trigger;
      if (overlay) {
        overlay.inert = false;
        hide(overlay, false);
        if (overlay.showPopover && !overlay.matches(':popover-open')) {
          try {
            overlay.setAttribute('popover', 'manual');
            overlay.showPopover();
          } catch { /* 非 top-layer 环境兼容 */ }
        }
      }
      for (const node of overlayOutside) node.inert = true;
    } else trigger = null;
    syncModalStackAttrs();
    if (overlay && previous?.hasAttribute('data-menu')) trigger = null;
    if (!overlay) root.classList.remove('is-locked');
    if (overlay?.hasAttribute('data-width-panel')) syncWidthPanel(overlay, false);
    if (restore && visible(childTrigger)) childTrigger.focus({ preventScroll: true });
    if (!overlay) trigger = null;
  }
  function fitMenu(menu, opener) {
    if (!menu || !opener) return;
    const triggerBox = opener.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + Math.min(innerHeight, viewport?.height ?? innerHeight);
    const containingTop = menu.offsetParent?.getBoundingClientRect().top ?? triggerBox.top;
    const current = getComputedStyle(menu);
    const resolveCssLength = (raw, prop) => {
      const value = String(raw ?? '').trim();
      if (!value) return NaN;
      if (value.endsWith('rem')) return parseFloat(value) * parseFloat(getComputedStyle(root).fontSize);
      if (value.endsWith('px')) return parseFloat(value);
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;' + prop + ':' + value;
      menu.appendChild(probe);
      const parsed = parseFloat(getComputedStyle(probe)[prop]);
      probe.remove();
      return parsed;
    };
    const design = resolveCssLength(current.getPropertyValue('--menu-height'), 'height');
    const topShiftRaw = current.getPropertyValue('--menu-top-shift').trim();
    const parsedShift = topShiftRaw ? resolveCssLength(topShiftRaw, 'top') : 0;
    const topShift = Number.isFinite(parsedShift) ? parsedShift : 0;
    const formContainer = opener.closest('[data-overlay],form,[data-form]');
    const containerInputs = formContainer ? [...formContainer.querySelectorAll('input:not([type="hidden"]),textarea,select')] : [];
    const siblingInputs = [...(opener.parentElement?.children ?? [])]
      .filter((child) => child !== opener)
      .flatMap((child) => child.matches?.('input,textarea,select') ? [child] : [...(child.querySelectorAll?.('input:not([type="hidden"]),textarea,select') ?? [])]);
    const nearbyInput = siblingInputs.some((input) => {
      const box = input.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.top >= triggerBox.top - 1;
    });
    const avoidOverlap = !topShiftRaw && !menu.hasAttribute('data-menu-overlap')
      && (containerInputs.length > 0 || nearbyInput);
    const natural = Number.isFinite(design) && design > 0 ? design : menu.scrollHeight;
    let upward;
    let space;
    let start;
    if (avoidOverlap) {
      const menuRect = menu.getBoundingClientRect();
      const menuLeft = menuRect.width > 0 ? menuRect.left : (menu.offsetParent?.getBoundingClientRect().left ?? triggerBox.left);
      const menuWidth = resolveCssLength(current.getPropertyValue('--menu-width'), 'width');
      const menuRight = menuLeft + (Number.isFinite(menuWidth) && menuWidth > 0 ? menuWidth : (menuRect.width || triggerBox.width));
      const inputCandidates = [...new Set([
        ...(formContainer ? [...formContainer.querySelectorAll('input,textarea,select')] : []),
        ...siblingInputs,
      ])].filter((input) => input !== menu && input !== opener && !menu.contains(input));
      const visibleInputBoxes = inputCandidates.map((input) => {
        if (input.closest('[hidden],[inert]')) return null;
        const style = getComputedStyle(input);
        if (style.display === 'none' || style.visibility === 'hidden') return null;
        const box = input.getBoundingClientRect();
        if (!(box.width > 0 && box.height > 0)) return null;
        if (box.right <= menuLeft || box.left >= menuRight) return null;
        return box;
      }).filter(Boolean);
      const belowBoxes = visibleInputBoxes.filter((box) => box.top >= triggerBox.bottom - 0.5);
      const aboveBoxes = visibleInputBoxes.filter((box) => box.bottom <= triggerBox.top + 0.5);
      const belowLimit = belowBoxes.length ? Math.min(bottom, ...belowBoxes.map((box) => box.top)) : bottom;
      const aboveLimit = aboveBoxes.length ? Math.max(top, ...aboveBoxes.map((box) => box.bottom)) : top;
      const belowClear = Math.max(0, belowLimit - triggerBox.bottom);
      const aboveClear = Math.max(0, triggerBox.top - aboveLimit);
      if (belowClear >= natural) upward = false;
      else if (aboveClear >= natural) upward = true;
      else upward = aboveClear > belowClear;
      space = Math.max(0, upward ? aboveClear : belowClear);
      start = upward ? triggerBox.top - Math.min(natural, space) : triggerBox.bottom;
    } else {
      const downStart = Math.max(top, triggerBox.top + topShift);
      const below = Math.max(0, bottom - downStart);
      const above = Math.max(0, triggerBox.bottom - top);
      upward = natural > below && above > below;
      space = upward ? above : below;
      start = upward ? triggerBox.bottom - Math.min(natural, space) : downStart;
    }
    menu.style.setProperty('--menu-space', space + 'px');
    menu.style.setProperty('--menu-offset', start - containingTop + 'px');
    const sideHost = opener.closest('[data-viewport-side]');
    const safeWidth = Math.min(innerWidth, viewport?.width ?? innerWidth);
    const safeLeft = viewport?.offsetLeft ?? 0;
    if (sideHost && safeWidth > 0 && innerWidth / Math.max(1, bottom - top) >= 8 / 3) {
      const inward = sideHost.dataset.viewportSide === 'right';
      menu.dataset.sidePopover = inward ? 'right' : 'left';
      menu.style.left = inward ? 'auto' : '100%';
      menu.style.right = inward ? '100%' : 'auto';
      const placed = menu.getBoundingClientRect();
      if (placed.left < safeLeft) menu.style.left = (safeLeft - (menu.offsetParent?.getBoundingClientRect().left ?? 0)) + 'px';
      if (placed.right > safeLeft + safeWidth) menu.style.right = '0px';
      if (placed.height > bottom - top) {
        menu.style.maxHeight = Math.max(0, bottom - top) + 'px';
        menu.style.overflowY = 'auto';
      }
    }
  }
  function resolveNodeElements(root, domId) {
    const owner = root?.querySelector?.('#' + CSS.escape(domId));
    if (!owner) return [];
    if (owner.hasAttribute('data-foreground-group')) return [...owner.querySelectorAll('[data-foreground-owner="' + domId + '"]')];
    return [owner];
  }
  function positionWidthPanelClose(node) {
    const close = node.querySelector(':scope > [data-dialog-close]') ?? node.querySelector('[data-dialog-close]');
    const layout = node.querySelector('.overlay-layout');
    if (!close || !layout) return;
    const frameWidth = Number(node.dataset.widthPanelFrameWidth);
    const parts = (node.dataset.widthPanelCloseBox || '').split(',').map(Number);
    if (!(frameWidth > 0) || parts.length !== 4 || !parts.every(Number.isFinite)) return;
    const layoutRect = layout.getBoundingClientRect();
    if (!(layoutRect.width > 0)) return;
    const ratio = layoutRect.width / frameWidth;
    const closeRect = close.getBoundingClientRect();
    const closeWidth = closeRect.width || 0;
    const closeHeight = closeRect.height || 0;
    const hostRect = node.getBoundingClientRect();
    const viewport = window.visualViewport;
    const visibleTop = Math.max(hostRect.top, viewport?.offsetTop ?? 0);
    const visibleBottom = Math.min(hostRect.bottom, (viewport?.offsetTop ?? 0) + Math.min(innerHeight, viewport?.height ?? innerHeight));
    const visibleLeft = Math.max(hostRect.left, viewport?.offsetLeft ?? 0);
    const visibleRight = Math.min(hostRect.right, (viewport?.offsetLeft ?? 0) + Math.min(innerWidth, viewport?.width ?? innerWidth));
    const desiredX = layoutRect.left + (parts[0] + parts[2] / 2) * ratio - closeWidth / 2;
    const desiredY = layoutRect.top + (parts[1] + parts[3] / 2) * ratio - closeHeight / 2;
    const left = Math.min(Math.max(desiredX, visibleLeft), Math.max(visibleLeft, visibleRight - closeWidth));
    const top = Math.min(Math.max(desiredY, visibleTop), Math.max(visibleTop, visibleBottom - closeHeight));
    close.style.left = (left - hostRect.left) + 'px';
    close.style.top = (top - hostRect.top) + 'px';
    close.style.right = 'auto';
    close.style.margin = '0';
    close.style.transform = 'none';
    close.style.zoom = '1';
  }
  function syncWidthPanel(node, resetScroll = false) {
    if (!node || !node.hasAttribute('data-width-panel')) return;
    const content = node.querySelector(':scope > .overlay-content') ?? node.querySelector('.overlay-content');
    const layout = node.querySelector('.overlay-layout');
    if (!content || !layout) return;
    const frameWidth = Number(node.dataset.widthPanelFrameWidth);
    const rootFont = Number.parseFloat(getComputedStyle(root).fontSize) || 16;
    const designWidth = frameWidth / 200 * rootFont;
    if (!(designWidth > 0) || !(content.clientWidth > 0)) return;
    const zoom = content.clientWidth / designWidth;
    if (Number.isFinite(zoom) && zoom > 0) layout.style.zoom = String(Math.round(zoom * 1000000) / 1000000);
    if (resetScroll) content.scrollTop = 0;
    if (!widthPanelState || widthPanelState.node !== node) {
      if (widthPanelState) widthPanelState.content.removeEventListener('scroll', widthPanelState.onScroll);
      const onScroll = () => positionWidthPanelClose(node);
      content.addEventListener('scroll', onScroll, { passive: true });
      widthPanelState = { node, content, onScroll };
    }
    positionWidthPanelClose(node);
  }
  function openOverlay(node, opener, opts = null) {
    if (!node || !node.closest('[data-device]') || node.closest('[data-device]') !== device) return;
    if (overlay === node) return;
    // 菜单嵌在已开弹层内（预约弹窗里的区号菜单）：宿主弹层保持打开，菜单叠加在其上。
    // 单弹层语义只对「弹层→另一个独立弹层」成立——后者不在当前弹层内才先关宿主（issue #231）。
    const nestedMenu = node.hasAttribute('data-menu') && overlay && overlay.contains(node);
    const isModalToModal = Boolean(overlay && !node.hasAttribute('data-menu') && !overlay.hasAttribute('data-menu'));
    const triggeredFromCurrent = Boolean(opener && overlay && overlay.contains(opener));
    const nestedModal = isModalToModal && !opts?.replaceOverlay && (overlay.contains(node) || triggeredFromCurrent);
    gestureEpoch += 1;
    if (nestedMenu) {
      // 记住宿主，但不关宿主、不解其 inert 链；菜单关闭时在 closeOverlay 恢复。
      if (!menuHost) { menuHost = overlay; menuHostOutside = overlayOutside; overlayOutside = []; }
    } else if (nestedModal) {
      const domNested = overlay.contains(node);
      overlayStack.push({ overlay, outside: overlayOutside, trigger, domNested });
      // 仅兄弟 DOM 嵌套时将父层置 inert 防穿透；DOM 嵌套子弹窗在父层子树内，父层置 inert 会导致子弹窗自身不可交互。
      if (!domNested) overlay.inert = true;
      overlayOutside = [];
      node.style.zIndex = String(60 + overlayStack.length);
    } else {
      while (overlayStack.length) {
        const frame = overlayStack.pop();
        for (const outsideNode of frame?.outside ?? []) outsideNode.inert = false;
        if (frame?.overlay) {
          clearModalStackAttrs(frame.overlay);
          hide(frame.overlay, true);
        }
      }
      menuHost = null;
      menuHostOutside = [];
      closeOverlay(false);
    }
    overlay = node;
    trigger = opener;
    const menu = overlay.hasAttribute('data-menu');
    const opacity = overlay.hidden ? '0' : getComputedStyle(overlay).opacity;
    menuMotion.get(overlay)?.cancel();
    menuMotion.delete(overlay);
    hide(overlay, false);
    if (!menu && overlay.showPopover) {
      overlay.setAttribute('popover','manual');
      overlay.showPopover();
    }
    if (menu) {
      markMenuHost(overlay, true);
      markMenuOpen(overlay);
      fitMenu(overlay,trigger);
      trigger.setAttribute('aria-expanded', 'true');
      if (!reduced.matches && overlay.animate) {
        const target = overlay;
        const motion = target.animate([{ opacity }, { opacity:1 }], { duration:cssDuration('--panel-duration') });
        menuMotion.set(target,motion);
        motion.onfinish = () => menuMotion.delete(target);
      }
    }
    for (let branch = overlay; !menu && branch && branch !== device; branch = branch.parentElement) {
      for (const node of branch.parentElement.children) {
        if (node !== branch && !node.inert) { node.inert = true; overlayOutside.push(node); }
      }
    }
    root.classList.add('is-locked');
    syncModalStackAttrs();
    images(overlay);
    (query('button,input,a[href],[tabindex="0"]', overlay).find(visible) ?? overlay).focus({ preventScroll: true });
    if (overlay?.hasAttribute('data-width-panel')) syncWidthPanel(overlay, true);
  }
  function moveFooter(open) {
    if (!footer) return false;
    if (open && !footerMade) return false;
    footerOpen = open;
    footerUntil = performance.now() + (reduced.matches ? 0 : cssDuration('--footer-duration'));
    hide(footer, !open);
    footer.setAttribute('aria-hidden', String(!open));
    root.classList.toggle('is-footer-open', open);
    if (open) { cancelEntrances(); stopVideo(); footer.focus({ preventScroll: true }); }
    else current?.focus({ preventScroll: true });
    return true;
  }
  function present(screen, animate = false, fromSwipe = false) {
    if (screen !== current) {
      gestureEpoch += 1;
      if (!fromSwipe) suppressClick = 0;
      intro = undefined;
      finishTracks();
      cancelEntrances();
      stopVideo();
    }
    if (footerOpen) moveFooter(false);
    const previous = current;
    current = screen;
    for (const section of query('[data-screen]')) {
      const active = section === current;
      section.classList.toggle('is-current', active);
      section.inert = !active;
      section.setAttribute('aria-hidden', String(!active));
    }
    for (const fixed of query('[data-fixed-from]',device)) hide(fixed, !current || Number(current.dataset.screen) < Number(fixed.dataset.fixedFrom));
    for (const button of query('[data-action]')) {
      const action = own(config.actions, button.id);
      if (action?.type !== 'go-section') continue;
      const target = get(action.targets[0]);
      if (!target) continue;
      hide(button, target.hidden);
      button.classList.toggle('is-selected', target === current);
      if (target === current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    clearTimeout(transitionTimer);
    transition = animate && previous && previous !== current ? performance.now() + cssDuration('--screen-duration') : 0;
    if (transition) transitionTimer = setTimeout(() => { transition = 0; }, cssDuration('--screen-duration'));
    if (current) {
      images(current);
      images(device);
      if (animate) enter(current, 'section-enter');
      if (current === screens()[0] && !intro) beginIntro(current);
      if (footer && current === screens().at(-1)) {
        current.append(footer);
        current.classList.add('has-site-footer');
        if (!footerMade && typeof window.createSiteFooter === 'function') {
          try { window.createSiteFooter(footer, { ...config.components?.footer, language: config.language }); footerMade = true; }
          catch { footerMade = false; }
        }
      }
    }
    prepareVideo();
  }
  function step(delta, arrow = false, absolute, fromSwipe = false) {
    if (overlay || Math.max(transition, footerUntil) > performance.now()) return;
    if (footerOpen) { if (delta < 0 || absolute != null) moveFooter(false); return; }
    const active = screens();
    const index = active.indexOf(current);
    if (absolute == null && delta > 0 && !arrow && index === active.length - 1 && moveFooter(true)) return;
    const next = absolute ?? (arrow && index === active.length - 1 ? 0 : index + delta);
    if (active[next] && active[next] !== current) present(active[next], true, fromSwipe);
  }
  function renderTabs(animate = false) {
    const groups = new Map();
    for (const button of query('[data-tab-group]', device)) {
      const key = button.dataset.tabGroup;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(button);
    }
    for (const [key, buttons] of groups) {
      const inHiddenPanel = (node) => {
        const panel = node.closest('[role="tabpanel"]');
        return Boolean(panel && (panel.hidden || panel.inert));
      };
      const panelGroups = Map.groupBy(buttons,(button) => button.closest('[role=tabpanel]') ?? button.closest('[data-screen]'));
      for (const grouped of panelGroups.values()) {
        let common = grouped[0].parentElement;
        while (common && !grouped.every((button) => common.contains(button))) common = common.parentElement;
        if (common && !common.matches('[role=tabpanel],[data-screen]')) {
          common.setAttribute('role','tablist');
          if (!common.hasAttribute('aria-label')) common.setAttribute('aria-label', config.language === 'zh-CN' ? '内容分类' : 'Content tabs');
        }
      }
      const live = buttons.filter((button) => !inHiddenPanel(button));
      const pool = live.length ? live : buttons;
      const initialKey = pool.find((button) => {
        const target = get(button.dataset.tabTarget);
        return target && !target.hidden;
      })?.dataset.contentKey;
      const wantedKey = tabs.get(key) ?? initialKey;
      const currentTab = pool.find((button) => button.dataset.contentKey === wantedKey)
        ?? buttons.find((button) => button.dataset.contentKey === wantedKey)
        ?? pool[0];
      if (!currentTab) continue;
      const previous = buttons.find((button) => button.getAttribute('aria-selected') === 'true');
      const activeKey = currentTab.dataset.contentKey;
      const activeVariant = currentTab.dataset.tabVariant;
      tabs.set(key, activeKey);
      const targets = new Set();
      for (const button of buttons) if (button.dataset.tabTarget) targets.add(button.dataset.tabTarget);
      for (const targetId of targets) hide(get(targetId), targetId !== currentTab.dataset.tabTarget);
      for (const button of buttons) {
        const active = button.dataset.contentKey === activeKey && !inHiddenPanel(button);
        button.classList.toggle('is-selected', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        if (button.dataset.state !== undefined && activeVariant) setVariant(button, activeVariant);
      }
      const shown = get(currentTab.dataset.tabTarget);
      if (shown && visible(shown)) images(shown);
      const selectedArt = currentTab.querySelector('[data-selected-art]');
      if (animate && previous && previous !== currentTab && selectedArt && !reduced.matches
        && buttons.every((button) => button.dataset.selectedImage && button.dataset.selectedImage === currentTab.dataset.selectedImage)) {
        const previousArt = previous.querySelector('[data-selected-art]');
        const old = tabGeometry.get(previousArt) ?? previousArt.getBoundingClientRect();
        const next = selectedArt.getBoundingClientRect();
        const dx = old.x - next.x;
        const dy = old.y - next.y;
        selectedArt.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' },
          { transform: 'translate(' + Math.sign(-dx) * 0.12 + 'rem,' + Math.sign(-dy) * 0.12 + 'rem)', offset: 0.78 },
          { transform: 'none' }], { duration: cssDuration('--slide-duration'), easing: 'ease-out' });
      }
      if (selectedArt) tabGeometry.set(selectedArt, selectedArt.getBoundingClientRect());
      if (animate && previous !== currentTab) {
        const panel = get(currentTab.dataset.tabTarget);
        if (panel?.dataset.motionTrigger !== 'tab-change' && !reduced.matches) {
          animateEntry(panel,'tab-change-'+panel.id,[{opacity:0.55,transform:'translateY(.12rem)'},{opacity:1,transform:'none'}],
            cssDuration('--panel-duration'),0,'ease-out');
        }
        enter(panel,'tab-change');
      }
    }
    if (current) images(current);
  }
  function findFor(kind, owner) {
    return query('[data-' + kind + '-for]', device).filter((node) => node.getAttribute('data-' + kind + '-for') === owner);
  }
  function finishTracks() {
    for (const finish of tracks.values()) finish();
  }
  function collectEmbeddedIndicatorHosts(panels, ownerId) {
    const matchesOwner = (node) => node.dataset.indFor === ownerId || node.dataset.carouselTarget === ownerId;
    const hosts = [];
    for (const panel of panels) {
      const nodes = query('button[data-carousel-segment]:not([data-carousel-segment-static])', panel)
        .filter(matchesOwner);
      for (const node of nodes) {
        const parent = node.parentElement;
        const children = parent ? [...parent.children] : [];
        const list = parent && parent !== panel && panel.contains(parent) && children.length > 0
          && children.every((child) => child.matches('[data-carousel-segment]') && matchesOwner(child));
        const host = list ? parent : node;
        if (!hosts.includes(host)) hosts.push(host);
      }
    }
    return hosts;
  }
  function animateTrack(container, host, outgoing, incoming, direction) {
    const duration = cssDuration('--track-duration');
    if (!duration || reduced.matches || !visible(container) || !host?.animate || !outgoing.length || !incoming.length) return;
    const box = host.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const layout = getComputedStyle(host);
    const layer = document.createElement('div');
    layer.className = 'carousel-viewport';
    layer.dataset.movingViewport = '';
    const track = document.createElement('div');
    track.className = 'carousel-track';
    track.dataset.movingTrack = String(direction);
    layer.append(track);
    const slots = [];
    const pinnedIndicators = [];
    const hiddenOutgoing = [];
    const incomingHosts = collectEmbeddedIndicatorHosts(incoming, container.id);
    const pinnedSpecs = incomingHosts.map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const outgoingHosts = pinnedSpecs.length ? collectEmbeddedIndicatorHosts(outgoing, container.id) : [];
    function frame(items, inactive) {
      const panel = document.createElement('div');
      panel.className = 'carousel-page';
      panel.inert = inactive;
      if (inactive) panel.setAttribute('aria-hidden', 'true');
      for (const property of ['display','grid-template-columns','grid-template-rows','grid-auto-flow','flex-wrap','flex-direction','gap','align-items','align-content','padding']) {
        panel.style.setProperty(property, layout.getPropertyValue(property));
      }
      for (const item of items) {
        const slot = document.createComment('carousel-item');
        item.before(slot);
        slots.push({ item, slot, inactive });
        item.hidden = false;
        item.inert = inactive;
        panel.append(item);
      }
      return panel;
    }
    const previous = frame(outgoing, true);
    const next = frame(incoming, false);
    track.append(...(direction > 0 ? [previous, next] : [next, previous]));
    host.append(layer);
    if (pinnedSpecs.length) {
      const pin = document.createElement('div');
      pin.dataset.movingIndicators = '';
      pin.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:1';
      layer.append(pin);
      const layerRect = layer.getBoundingClientRect();
      const layerStyle = getComputedStyle(layer);
      const layoutW = Number.parseFloat(layerStyle.width);
      const layoutH = Number.parseFloat(layerStyle.height);
      const sx = Number.isFinite(layoutW) && layoutW > 0 ? layerRect.width / layoutW
        : (layer.offsetWidth > 0 ? layerRect.width / layer.offsetWidth : 1);
      const sy = Number.isFinite(layoutH) && layoutH > 0 ? layerRect.height / layoutH
        : (layer.offsetHeight > 0 ? layerRect.height / layer.offsetHeight : 1);
      for (const el of outgoingHosts) {
        hiddenOutgoing.push({
          el,
          hadStyle: el.hasAttribute('style'),
          value: el.style.getPropertyValue('visibility'),
          priority: el.style.getPropertyPriority('visibility'),
        });
        el.style.setProperty('visibility', 'hidden', 'important');
      }
      const styledProperties = ['position','left','top','right','bottom','width','height','margin-top','margin-right','margin-bottom','margin-left','box-sizing'];
      for (const { el, rect } of pinnedSpecs) {
        const focused = el.contains(document.activeElement) ? document.activeElement : null;
        const elStyle = getComputedStyle(el);
        let slot;
        if (elStyle.position !== 'absolute' && elStyle.position !== 'fixed') {
          slot = document.createElement('div');
          slot.setAttribute('aria-hidden', 'true');
          slot.dataset.carouselIndicatorPlaceholder = '';
          slot.style.setProperty('visibility', 'hidden');
          slot.style.setProperty('pointer-events', 'none');
          slot.style.setProperty('box-sizing', 'border-box');
          slot.style.setProperty('width', (rect.width / sx) + 'px');
          slot.style.setProperty('height', (rect.height / sy) + 'px');
          for (const [prop, value] of [
            ['margin-top', elStyle.marginTop], ['margin-right', elStyle.marginRight],
            ['margin-bottom', elStyle.marginBottom], ['margin-left', elStyle.marginLeft],
            ['flex', elStyle.flex], ['order', elStyle.order], ['grid-area', elStyle.gridArea],
            ['align-self', elStyle.alignSelf], ['justify-self', elStyle.justifySelf],
          ]) slot.style.setProperty(prop, value);
        } else {
          slot = document.createComment('carousel-indicator');
        }
        el.before(slot);
        const original = styledProperties.map((prop) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
        pinnedIndicators.push({ el, slot, hadStyle: el.hasAttribute('style'), original });
        el.style.setProperty('position', 'absolute', 'important');
        el.style.setProperty('left', ((rect.left - layerRect.left) / sx) + 'px', 'important');
        el.style.setProperty('top', ((rect.top - layerRect.top) / sy) + 'px', 'important');
        el.style.setProperty('right', 'auto', 'important');
        el.style.setProperty('bottom', 'auto', 'important');
        el.style.setProperty('width', (rect.width / sx) + 'px', 'important');
        el.style.setProperty('height', (rect.height / sy) + 'px', 'important');
        el.style.setProperty('margin-top', '0', 'important');
        el.style.setProperty('margin-right', '0', 'important');
        el.style.setProperty('margin-bottom', '0', 'important');
        el.style.setProperty('margin-left', '0', 'important');
        el.style.setProperty('box-sizing', 'border-box', 'important');
        pin.append(el);
        if (focused && visible(focused)) focused.focus({ preventScroll: true });
      }
    }
    const motion = track.animate(direction > 0
      ? [{ transform:'translateX(0)' }, { transform:'translateX(-100%)' }]
      : [{ transform:'translateX(-100%)' }, { transform:'translateX(0)' }], { duration, easing:'ease', fill:'both' });
    function finish() {
      if (tracks.get(container) !== finish) return;
      tracks.delete(container);
      const focused = layer.contains(document.activeElement) ? document.activeElement : null;
      motion.cancel();
      for (const { el, slot, hadStyle, original } of pinnedIndicators) {
        for (const [prop, value, priority] of original) {
          if (value === '') el.style.removeProperty(prop);
          else el.style.setProperty(prop, value, priority);
        }
        if (!hadStyle && !el.style.cssText) el.removeAttribute('style');
        slot.replaceWith(el);
      }
      for (const { el, hadStyle, value, priority } of hiddenOutgoing) {
        if (value === '') el.style.removeProperty('visibility');
        else el.style.setProperty('visibility', value, priority);
        if (!hadStyle && !el.style.cssText) el.removeAttribute('style');
      }
      for (const { item, slot, inactive } of slots) {
        hide(item, inactive);
        slot.replaceWith(item);
        if (!inactive && visible(item)) images(item);
      }
      layer.remove();
      if (focused && visible(focused)) focused.focus({ preventScroll: true });
    }
    tracks.set(container, finish);
    motion.onfinish = finish;
  }
  function carousel(container, move = 0, page) {
    if (!container) return;
    tracks.get(container)?.();
    const paging = own(config.bindings, container.id)?.pagination;
    if (!paging) return;
    const list = paging.list && get(paging.list);
    if (list) list.dataset.carouselItems = '';
    const panels = list ? [...list.children].filter((node) => node.tagName !== 'TEMPLATE' && node.hasAttribute('data-carousel-item'))
      : (paging.panels ?? []).map(get).filter(Boolean);
    const key = container.dataset.carousel;
    const size = list ? paging.perPage : 1;
    if (!(size >= 1)) return;
    const count = Math.ceil(panels.length / size);
    const state = carouselState.get(key);
    const itemKey = (node) => node.dataset.itemKey ?? node.id;
    const anchor = state ? panels.findIndex((node) => itemKey(node) === state.anchor) : -1;
    const old = anchor < 0 ? 0 : Math.floor(anchor / size);
    const index = count ? ((page ?? old + move) % count + count) % count : 0;
    const first = panels[index * size];
    if (first && (!state || move || page != null || anchor < 0)) carouselState.set(key, { anchor: itemKey(first) });
    panels.forEach((panel, position) => hide(panel, Math.floor(position / size) !== index));
    // 空态只呈现设计稿画的：稿上没画（合同 empty:'none'）时 0 条什么都不显示，
    // 不凭空生成「暂无内容」兜底节点（标准 9.4d：0 条只显示设计稿画的空状态）。
    const empty = findFor('empty',list?.id ?? container.id).concat(list ? findFor('empty',container.id) : []);
    for (const notice of empty) {
      hide(notice, count !== 0 || list && !listRows.has(list.id));
      if (list && count === 0 && !notice.hidden) {
        for (const image of notice.querySelectorAll('img[data-src]')) {
          if (!image.dataset.src) continue;
          image.src = image.dataset.src;
          image.removeAttribute('data-src');
        }
        images(notice);
      }
    }
    if (list && listRows.has(list.id)) {
      for (const node of query('[data-nonempty-for="' + list.id + '"]')) hide(node, count === 0);
    }
    for (const pager of findFor('pager', container.id)) {
      hide(pager, !count);
      const currentPage = String(index + 1).padStart(2, '0');
      const totalPages = String(count).padStart(2, '0');
      const values = query('[data-page-value]', pager);
      if (values.length) values.forEach((node) => { node.textContent = node.dataset.pageValue === 'page-current' ? currentPage : totalPages; });
      else pager.textContent = currentPage + '/' + totalPages;
    }
    for (const indicator of findFor('ind', container.id)) {
      if (indicator.hasAttribute('data-carousel-segment')) {
        if (indicator.hasAttribute('data-carousel-segment-static')) {
          hide(indicator,count!==1 || !indicator.hasAttribute('data-carousel-segment-selected'));
        } else {
          hide(indicator,count<=1 || Number(indicator.dataset.carouselPage)>=count);
          indicator.setAttribute('aria-pressed',String(Number(indicator.dataset.carouselPage) === index));
        }
        continue;
      }
      const design = [...indicator.children].find((child) => child.hasAttribute('data-carousel-design'));
      const art = [...indicator.children].find(child => child.matches('template[data-ind-art]'));
      const single = count === 1 && art;
      const showDesign = !art && Boolean(design && list && !listRows.has(list.id) && count === 1);
      indicator.toggleAttribute('data-ind-single',Boolean(single));
      hide(indicator, count <= 1 && !showDesign && !single);
      if (design) hide(design, !showDesign);
      for (const child of [...indicator.children]) if (child !== design && child !== art) child.remove();
      if (single) indicator.append(art.content.cloneNode(true));
      if (count <= 1) continue;
      const pieces = design ? [...design.children] : [];
      const selectedArt = pieces.find((node) => node.hasAttribute('data-ind-selected')) || pieces[0];
      const idleArt = pieces.find((node) => node !== selectedArt) || selectedArt;
      for (let target = 0; target < count; target++) {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.dataset.carouselPage = String(target);
        dot.dataset.carouselTarget = container.id;
        dot.setAttribute('aria-label', String(target + 1) + '/' + count);
        dot.setAttribute('aria-pressed', String(target === index));
        const source = target === index ? selectedArt : idleArt;
        if (source) {
          const art = source.cloneNode(true);
          for (const node of [art, ...art.querySelectorAll('[id]')]) node.removeAttribute('id');
          dot.dataset.indArtwork = source === selectedArt ? 'selected' : 'idle';
          dot.append(art);
        }
        indicator.append(dot);
      }
    }
    for (const control of query('[data-action]', device)) {
      const action = own(config.actions, control.id);
      if (['next-page','previous-page'].includes(action?.type) && action.targets.includes(container.id)) {
        hide(control, count === 0);
        control.disabled = count <= 1;
        if (count === 1) control.setAttribute('aria-disabled','true');
        else control.removeAttribute('aria-disabled');
      }
    }
    if (visible(container)) {
      for (const panel of panels.slice(index * size, (index + 1) * size)) if (visible(panel)) images(panel);
      images(container);
    }
    if (index !== old && (move || page != null)) {
      cancelEntrances();
      const host = list ?? (panels.every((panel) => panel.parentElement === first.parentElement) ? first.parentElement : container);
      animateTrack(container, host, panels.slice(old * size, (old + 1) * size), panels.slice(index * size, (index + 1) * size), Math.sign(move || index - old));
      for (const item of panels.slice(index * size, (index + 1) * size)) enter(item, 'page-change');
    }
  }
  function setVariant(node, value, loadImages = true) {
    const faces = [...node.children].filter((child) => child.hasAttribute('data-variant-value'));
    if (!faces.some((child) => child.dataset.variantValue === value)) return;
    node.dataset.state = value;
    if (/^disabl(?:e|ed)$/i.test(String(value ?? ''))) node.setAttribute('aria-disabled', 'true');
    else node.removeAttribute('aria-disabled');
    for (const child of faces) hide(child, child.dataset.variantValue !== value);
    if (loadImages && visible(node)) images(node);
  }
  const allCarousels = () => query('[data-carousel]', device).forEach((node) => {
    if (!query('[data-tab-group]', device).some((tab) => tab.dataset.tabGroup === node.dataset.carousel)) carousel(node);
  });
  function align(resize = false) {
    finishTracks();
    if (resize && current) cancelEntrances();
    const next = chooseDevice();
    const screenKey = current?.dataset.screen;
    const changed = device !== next;
    if (changed) gestureEpoch += 1;
    const recoverFocus = changed && device.contains(document.activeElement);
    const focusedTab = recoverFocus && document.activeElement.closest('[data-tab-group]');
    const preservePair = changed && overlay && !overlay.hasAttribute('data-menu') ? (overlay.dataset.modalPair || '') : '';
    if (changed) {
      while (overlayStack.length) {
        const frame = overlayStack.pop();
        for (const outsideNode of frame?.outside ?? []) outsideNode.inert = false;
        if (frame?.overlay) {
          clearModalStackAttrs(frame.overlay);
          hide(frame.overlay, true);
        }
      }
      menuHost = null;
      menuHostOutside = [];
      closeOverlay(false);
      finishMenuMotion();
      if (footerOpen) moveFooter(false);
      footerUntil = 0;
    }
    device = next;
    for (const panel of devices) hide(panel, panel !== device);
    root.classList.add('is-aligning');
    const live = screens();
    const exact = live.find((node) => node.dataset.screen === screenKey);
    const nearest = exact ?? (screenKey == null ? live[0] : live.reduce((best, node) => !best
      || Math.abs(Number(node.dataset.screen) - Number(screenKey)) < Math.abs(Number(best.dataset.screen) - Number(screenKey)) ? node : best, null));
    const displaced = current?.hidden;
    const returnFocus = displaced && (overlay || current?.contains(document.activeElement));
    if (displaced && overlay) closeOverlay(false);
    if (changed || displaced || !overlay && !footerOpen) present(nearest);
    if (returnFocus) current?.focus({preventScroll:true});
    renderTabs();
    allCarousels();
    if (recoverFocus) {
      const peer = current && focusedTab && query('[data-tab-group]',current).find((button) => visible(button)
        && button.dataset.tabGroup === focusedTab.dataset.tabGroup && button.dataset.contentKey === focusedTab.dataset.contentKey);
      (peer || current)?.focus({preventScroll:true});
    }
    images(device);
    root.getBoundingClientRect();
    root.classList.remove('is-aligning');
    root.style.setProperty('--viewport-height', Math.min(innerHeight, window.visualViewport?.height ?? innerHeight) + 'px');
    if (preservePair) {
      const nextModal = [...device.querySelectorAll('[data-overlay][data-modal-pair]')].find((node) => node.dataset.modalPair === preservePair);
      if (nextModal) openOverlay(nextModal, null);
    }
    if (overlay?.hasAttribute('data-menu')) fitMenu(overlay,trigger);
    root.style.setProperty('--vh', (innerHeight / 100) + 'px');
    if (overlay?.hasAttribute('data-width-panel')) syncWidthPanel(overlay, false);
  }
  function actionAddress(key) {
    const language = own(config.languageUrls, key);
    const social = own(config.social, key);
    if (language !== undefined) return language;
    if (social && typeof social === 'object') {
      if (social.platform === 'wechat' || social.regions?.length && !social.regions.includes(config.language)) return null;
      return social.url;
    }
    return own(config.links, key);
  }
  function openLink(url, tell) {
    const target = http(url);
    if (target) window.open(target.href, '_blank', 'noopener,noreferrer');
    else if (typeof url === 'string' && /^(?:\.\/)?[A-Za-z0-9_-]+\.html(?:[?#][^\\]*)?$/.test(url.trim())) window.open(url.trim(), '_self');
    else if (tell) announce(typeof tell === 'string' ? tell : messages[0]);
  }
  function hitsOverlayContent(host, point) {
    const layout = host.querySelector('.overlay-layout');
    if (!layout) return false;
    const hostBox = host.getBoundingClientRect();
    const layoutBox = layout.getBoundingClientRect();
    const fullscreen = host.classList.contains('overlay-fullscreen');
    const canvasAttr = host.getAttribute('data-overlay-canvas');
    const fullCanvasModal = canvasAttr !== null
      ? canvasAttr === '1'
      : (hostBox.width > 0 && hostBox.height > 0
        && layoutBox.width >= hostBox.width * 0.95 && layoutBox.height >= hostBox.height * 0.95);
    const isFullCanvasPassive = (el, box) => !fullscreen && fullCanvasModal
      && getComputedStyle(el).pointerEvents === 'none'
      && layoutBox.width > 0 && layoutBox.height > 0
      && box.width >= layoutBox.width * 0.95 && box.height >= layoutBox.height * 0.95;
    const clipsOverflow = (el) => {
      const style = getComputedStyle(el);
      return (style.overflowX === 'hidden' || style.overflowX === 'clip')
        && (style.overflowY === 'hidden' || style.overflowY === 'clip');
    };
    const hits = (parent) => [...parent.querySelectorAll(':scope > .module:not(.overlay-backdrop):not([data-dialog-close]):not(.overlay):not([data-overlay])')].some((child) => {
      if (child.hidden || getComputedStyle(child).visibility === 'hidden') return false;
      const box = child.getBoundingClientRect();
      if (!(box.width > 0 && box.height > 0)) return false;
      if (isFullCanvasPassive(child, box)) return hits(child);
      if (point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom) return true;
      return !clipsOverflow(child) && hits(child);
    });
    return hits(layout);
  }
  document.addEventListener('click', (event) => {
    if (performance.now() < suppressClick && event.detail !== 0) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    const node = event.target;
    const blankOverlay = overlay?.hasAttribute('data-dismiss-backdrop') && (node === overlay || overlay.classList.contains('overlay-fullscreen') && (
      node.classList?.contains('overlay-mask') || node.classList?.contains('overlay-backdrop')
      || node.classList?.contains('overlay-content') && node.parentElement === overlay
      || node.classList?.contains('overlay-layout') && node.parentElement?.parentElement === overlay));
    if (blankOverlay && !hitsOverlayContent(overlay, { x: event.clientX, y: event.clientY })) { closeOverlay(); return; }
    // 折叠面板：顶部触发区开合、底部收起区与容器外点击均收起。
    const collapseHosts = query('[data-collapse]', device);
    let collapseHandled = false;
    for (const host of collapseHosts) {
      const panels = collapsePanelsOf(host);
      if (!host.contains(node)) {
        if (host.getAttribute('data-state') === 'on' || panels.some((panel) => !panel.hidden)) setCollapse(host, false);
        continue;
      }
      if (collapseTriggerOwned(node, host, '[data-collapse-toggle],[data-collapse-trigger="top"]')) {
        const open = host.getAttribute('data-state') !== 'on' || panels.every((panel) => panel.hidden);
        setCollapse(host, open);
        collapseHandled = true;
        continue;
      }
      if (collapseTriggerOwned(node, host, '[data-collapse-close],[data-collapse-trigger="bottom"]')) {
        setCollapse(host, false);
        collapseHandled = true;
      }
    }
    if (collapseHandled) return;
    // 展开的菜单面板：点击 [data-menu-collapse] 或非交互的顶部/底部空白区收起菜单。
    if (overlay?.hasAttribute('data-menu') && overlay.contains(node)) {
      const collapse = node.closest('[data-menu-collapse]');
      const interactive = node.closest('[data-action],[data-tab-group],[data-carousel-page],[data-dynamic-link],a[href],input,textarea,select,button,[role="button"],label');
      if (collapse || !interactive) { closeOverlay(); return; }
    }
    if (overlay?.hasAttribute('data-dismiss-outside') && !overlay.contains(node) && !trigger?.contains(node)) {
      closeOverlay();
    }
    // 菜单关闭统一口径：任何落在 [data-menu] 菜单里的选项（普通值 menu-select、
    // 语言行 open-link）按下后都收起菜单，不管外链地址是否已配置；点菜单外也走
    // 上面的 data-dismiss-outside 关闭。不能出现「点了菜单还挂着」的分叉。
    const button = node.closest('[data-action],[data-tab-group],[data-carousel-page],[data-dynamic-link]');
    if (!visible(button) || overlay && !overlay.contains(button) && button !== trigger) return;
    if (button.getAttribute('aria-disabled') === 'true' || button.closest('[aria-disabled="true"]') || /^disabl(?:e|ed)$/i.test(button.dataset.state ?? '')) return;
    if (button.hasAttribute('data-tab-group')) {
      let contentKey = button.dataset.contentKey;
      if (button.dataset.tabRegions) {
        try {
          const regions = JSON.parse(button.dataset.tabRegions);
          const box = button.getBoundingClientRect();
          const x = (event.clientX - box.left) / Math.max(1, box.width);
          const y = (event.clientY - box.top) / Math.max(1, box.height);
          const hit = regions.find((region) => {
            const designW = Number(button.dataset.designW) || box.width;
            const designH = Number(button.dataset.designH) || box.height;
            const dx = x * designW;
            const dy = y * designH;
            return dx >= region.x && dx <= region.x + region.w && dy >= region.y && dy <= region.y + region.h;
          });
          if (hit?.key) contentKey = hit.key;
        } catch {}
      }
      if (tabs.get(button.dataset.tabGroup) !== contentKey) { cancelEntrances(); tabs.set(button.dataset.tabGroup, contentKey); renderTabs(true); }
      return;
    }
    if (button.hasAttribute('data-carousel-page')) {
      const target = get(button.dataset.carouselTarget);
      carousel(target, 0, Number(button.dataset.carouselPage));
      findFor('ind', target.id).flatMap((node) => node.hasAttribute('data-carousel-segment') ? [node] : query('[data-carousel-page]', node))
        .find((node) => visible(node) && node.dataset.carouselPage === button.dataset.carouselPage)?.focus();
      return;
    }
    if (button.hasAttribute('data-dynamic-link')) { openLink(button.dataset.dynamicLink, button.dataset.missingLink || true); return; }
    const action = own(config.actions, button.dataset.originalAction ?? button.id);
    if (!action) return;
    const rowRoot = button.closest('[data-carousel-item]');
    const targets = (action.targets ?? (action.target ? [action.target] : []))
      .map((id) => rowRoot?.querySelector('[data-motion-ref="' + id + '"]') ?? get(id)).filter(Boolean);
    switch (action.type) {
      case 'go-section': {
        const index = screens().indexOf(targets[0]);
        if (index >= 0) {
          const fromOverlay = Boolean(overlay);
          if (fromOverlay) closeOverlay(false);
          step(0, false, index);
          if (fromOverlay) current?.focus({ preventScroll:true });
        }
        break;
      }
      case 'next-section': step(1, true); break;
      case 'next-page': case 'previous-page': targets.forEach((target) => carousel(target, action.type === 'next-page' ? 1 : -1)); break;
      case 'open-modal': case 'open-menu': {
        // 语言分流弹层：langTargets 命中当前页面语言才开对应弹层；
        // 未命中（用户决定该语言无此动作）即无操作，不开 targets[0]（issue #231）。
        // config.language 是 BCP-47（zh-TW/ko/en），langTargets 键是五码（tw/kr/en）——
        // 归一后命中（2026-12-17 Lead 裁定实证的 tw/kr 预约弹窗点不开病灶）。
        const fiveCode = { 'zh-tw': 'tw', ko: 'kr', 'zh-cn': 'cn', ja: 'jp', en: 'en' }[String(config.language ?? '').toLowerCase()]
          ?? String(config.language ?? '').toLowerCase().slice(0, 2);
        const langTarget = action.langTargets ? (get(own(action.langTargets, config.language)) ?? get(own(action.langTargets, fiveCode))) : null;
        const destination = action.langTargets ? langTarget : targets[0];
        // 输入模拟提交门控（issue #231 决办 B）：从含模拟输入的弹层里点 open-modal
        // 视为提交动作，先校验该弹层内全部模拟输入（phone 为 5-15 位数字，
        // email 含 @ 与域内点），校验失败标红并阻止提交；输入过程自动清除标红。
        if (destination && overlay && action.validateInputs) {
          const inputs = [...overlay.querySelectorAll('input[data-input-kind]')];
          if (isPreviewValidationBypassed()) {
            for (const input of inputs) input.classList.remove('input-invalid');
            destination.dataset.validationBypassed = 'true';
          } else if (inputs.length) {
            let valid = true;
            for (const input of inputs) {
              const value = input.value.trim();
              const ok = input.dataset.inputKind === 'email'
                ? /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
                : /^[0-9+][0-9]{4,14}$/.test(value);
              input.classList.toggle('input-invalid', !ok);
              if (!ok) valid = false;
            }
            if (!valid) break;
          }
        }
        openOverlay(destination, button, { replaceOverlay: Boolean(action.validateInputs || action.replaceOverlay) });
        break;
      }
      case 'back-modal': {
        const destination = targets[0] ?? null;
        if (destination && overlayStack.some((frame) => frame.overlay === destination)) {
          while (overlay && overlay !== destination && overlayStack.length) closeOverlay();
          if (overlay !== destination) openOverlay(destination, button, { replaceOverlay: true });
        } else if (overlayStack.length) {
          closeOverlay();
          if (destination && overlay !== destination) openOverlay(destination, button, { replaceOverlay: true });
        } else if (destination) {
          openOverlay(destination, button, { replaceOverlay: true });
        }
        break;
      }
      case 'close-modal': case 'close-menu': if (targets.includes(overlay) || (!targets.length && overlay)) closeOverlay(); break;
      case 'toggle-menu': if (targets.includes(overlay)) closeOverlay(); else openOverlay(targets[0], button); break;
      case 'menu-select': {
        // 普通值选项：同一 dropmenu 内 dyn/ 的可见文案换成卡片确认的显示值，
        // 同步选项选中态，然后收起菜单（没有 dyn/ 时 value 为 null、targets 为空，只收起菜单）。
        const display = typeof action.value === 'string' ? action.value : null;
        if (display != null) for (const target of targets) {
          const leaf = target.matches?.('.copy') ? target : (target.querySelector?.('.copy') ?? target);
          if (leaf) leaf.textContent = display;
        }
        const menuRoot = button.closest('[data-menu]');
        if (menuRoot) {
          for (const item of menuRoot.querySelectorAll('[data-action]')) {
            const selected = item === button;
            item.setAttribute('aria-selected', selected ? 'true' : 'false');
            item.classList.toggle('is-selected', selected);
          }
          if (menuRoot.parentElement) menuRoot.parentElement.dataset.selectedValue = display ?? '';
        }
        if (overlay?.hasAttribute('data-menu')) closeOverlay();
        break;
      }
      case 'open-link':
        if (overlay?.hasAttribute('data-menu')) closeOverlay();
        openLink(actionAddress(action.key), true);
        break;
      case 'copy-text': navigator.clipboard?.writeText(action.value).then(() => announce(messages[1]), () => {}); break;
      case 'play-video': {
        // issue #236 决办：视频热区在弹窗内原位播放，地址走集中配置 config.videos；
        // 缺值（null/未配）即占位提示，不跳外链、不静默无反应。
        const entry = own(config.videos, action.key);
        const url = entry && typeof entry.url === 'string' ? http(entry.url) : null;
        const existing = button.querySelector(':scope > [data-video-inline]');
        if (existing) {
          const media = existing.querySelector('video');
          // 点在 video 本体或原生控件（event target 为 media / composedPath 包含 media）时
          // 交给浏览器原生播放/暂停行为，不再叠一次运行时切换，避免 pause→play 双切。
          if (media && (node === media || event.composedPath?.().includes(media))) break;
          if (media?.paused) media.play().catch(() => {}); else media?.pause();
          break;
        }
        if (!url) { announce(button.dataset.missingVideo || messages[0]); break; }
        const wrap = document.createElement('span');
        wrap.setAttribute('data-video-inline', '');
        const media = document.createElement('video');
        media.controls = true;
        media.playsInline = true;
        media.preload = 'metadata';
        media.src = url.href;
        wrap.appendChild(media);
        button.appendChild(wrap);
        media.play().catch(() => {});
        break;
      }
      case 'show-target': case 'hide-target': targets.forEach((target) => hide(target, action.type === 'hide-target')); images(device); break;
      case 'set-state': targets.forEach((target) => setVariant(target, action.value)); break;
      case 'toggle-state': targets.forEach((target) => {
        // issue #236 决办：勾选框的来回切换是显式的 toggle-state——点一次进下一态，再点回上一态。
        // 循环顺序取宿主上画出的变体面顺序（design 变体轴的声明顺序经
        // variantPlan 映射，同一轴上的两态/多态都按此循环）。与 set-state 严格区分：
        // set-state 只负责把状态设为配置 value（State=win 这类固定目标），不轮转。
        const faces = [...target.children].filter((child) => child.hasAttribute('data-variant-value'));
        if (!faces.length) return;
        const index = faces.findIndex((child) => child.dataset.variantValue === target.dataset.state);
        setVariant(target, faces[(index + 1) % faces.length].dataset.variantValue);
      }); break;
    }
  }, true);
  document.addEventListener('input', (event) => {
    if (event.target?.matches?.('input[data-input-kind].input-invalid')) event.target.classList.remove('input-invalid');
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { if (overlay) closeOverlay(); else if (footerOpen) moveFooter(false); return; }
    if (overlay) {
      if (event.key === 'Tab') {
        const controls = query('button,a[href],input,textarea,select,[tabindex="0"]', overlay).filter(visible);
        const edge = event.shiftKey ? controls[0] : controls.at(-1);
        if (!edge || !controls.includes(document.activeElement) || document.activeElement === edge) {
          event.preventDefault();
          ((event.shiftKey ? controls.at(-1) : controls[0]) ?? overlay).focus();
        }
      }
      return;
    }
    const tab = event.target.closest('[data-tab-group]');
    if (tab && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)) {
      const group = query('[data-tab-group]', device).filter((button) => button.dataset.tabGroup === tab.dataset.tabGroup && visible(button))
        .map((button) => ({button,box:button.getBoundingClientRect()}))
        .sort((a,b) => a.box.left-b.box.left || a.box.top-b.box.top).map(({button}) => button);
      const index = group.indexOf(tab);
      const diff = ['ArrowLeft','ArrowUp'].includes(event.key) ? -1 : 1;
      const next = event.key === 'Home' ? group[0] : event.key === 'End' ? group.at(-1) : group[(index + diff + group.length) % group.length];
      if (!next) return;
      event.preventDefault();
      const targetKey = next.dataset.contentKey;
      next.click();
      const activeButton = query('[data-tab-group]', device).find((button) => button.dataset.tabGroup === tab.dataset.tabGroup
        && button.dataset.contentKey === targetKey && visible(button)) ?? next;
      activeButton.focus();
      return;
    }
    if (event.repeat || event.target.closest(ignore) || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const focused = document.activeElement instanceof Element ? document.activeElement : null;
      const origin = focused && focused !== document.body ? focused : event.target;
      let targetCarousel = origin?.closest?.('[data-carousel]') ?? event.target.closest?.('[data-carousel]');
      if (!targetCarousel) {
        const control = origin?.closest?.('[data-carousel-page],[data-page-arrow]') ?? event.target.closest?.('[data-carousel-page],[data-page-arrow]');
        if (control) {
          const action = control.hasAttribute('data-action') ? own(config.actions, control.dataset.originalAction ?? control.id) : null;
          const targetId = control.dataset.carouselTarget || control.dataset.indFor || action?.targets?.[0] || action?.target;
          if (targetId) targetCarousel = get(targetId);
        }
      }
      if (!targetCarousel && current) {
        const candidates = query('[data-carousel]', current).filter((node) => {
          if (!visualNode(node) || !multiPageCarousel(node)) return false;
          const box = node.getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        });
        if (candidates.length === 1) targetCarousel = candidates[0];
      }
      if (targetCarousel) {
        event.preventDefault();
        carousel(targetCarousel, event.key === 'ArrowRight' ? 1 : -1);
        return;
      }
    }
    if (['ArrowDown','ArrowUp','PageDown','PageUp','Home','End'].includes(event.key)) {
      event.preventDefault();
      if (event.key === 'Home' || event.key === 'End') step(0, false, event.key === 'Home' ? 0 : screens().length - 1);
      else step(['ArrowDown','PageDown'].includes(event.key) ? 1 : -1);
    }
  });
  document.addEventListener('wheel', (event) => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || event.target.closest(ignore) || overlay) return;
    if (footerOpen && footer?.contains(event.target) && (event.deltaY > 0 || footer.scrollTop > 0)) return;
    event.preventDefault();
    const now = performance.now();
    if (now - wheelTime >= 220) { wheelUsed = false; wheelSum = 0; }
    wheelTime = now;
    wheelSum += event.deltaY * ([1, 16, innerHeight][event.deltaMode] ?? 1);
    if (!wheelUsed && Math.abs(wheelSum) >= 28) { wheelUsed = true; step(Math.sign(wheelSum)); }
  }, { passive: false });
  const fallbackCarouselBlocked = ignore + ',a,button,[role="button"],[role="tab"],[data-action],[data-tab-group],[data-carousel-page],'
    + '[data-dynamic-link],input,textarea,select,form,[contenteditable]:not([contenteditable="false"]),[data-input-kind],'
    + '[data-overlay],[data-menu],[data-scrollable],[data-onepage-ignore],[data-copy],.copy,.copy-text,[data-text-slot],'
    + '[data-field-key],p,h1,h2,h3,h4,h5,h6,svg,video,audio,canvas,[role]';
  function coversScreen(node, screen) {
    if (!node || !screen) return false;
    const rect = node.getBoundingClientRect(), host = screen.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && rect.left <= host.left + 2 && rect.top <= host.top + 2
      && rect.right >= host.right - 2 && rect.bottom >= host.bottom - 2;
  }
  function screenBackgroundTarget(target, screen) {
    if (!(target instanceof Element) || !screen || !(screen === target || screen.contains(target))) return false;
    if (target.closest(fallbackCarouselBlocked)) return false;
    if (target === screen || target.matches('.screen-content')) return true;
    const marked = target.closest('[data-screen-bg],[data-hero-background]');
    if (marked && screen.contains(marked) && coversScreen(marked, screen)) return true;
    if (!target.matches('img.raster-art')) return false;
    const span = target.parentElement, content = span?.parentElement;
    return Boolean(span && span.matches('span.module[aria-hidden="true"]')
      && content && content.matches('.screen-content') && screen.contains(content)
      && coversScreen(target, screen));
  }
  function passiveCarouselAtPoint(x, y, screen) {
    if (!screen || !visible(screen) || !screen.checkVisibility?.({ visibilityProperty: true })) return null;
    const hits = query('[data-carousel]', screen).filter((node) => {
      if (!visible(node) || !node.checkVisibility?.({ visibilityProperty: true })) return false;
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0
        && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    });
    if (hits.length !== 1) return null;
    const node = hits[0];
    if (getComputedStyle(node).pointerEvents !== 'none') return null;
    const paging = own(config.bindings, node.id)?.pagination;
    if (!paging) return null;
    const list = paging.list && get(paging.list);
    const panels = list ? [...list.children].filter((child) => child.tagName !== 'TEMPLATE' && child.hasAttribute('data-carousel-item'))
      : (paging.panels ?? []).map(get).filter(Boolean);
    const size = list ? paging.perPage : 1;
    if (!(size >= 1) || !(Math.ceil(panels.length / size) > 1)) return null;
    const hasSegment = query('[data-carousel-segment]:not([data-carousel-segment-static])', screen).some((segment) => {
      if (segment.dataset.carouselTarget !== node.id && segment.dataset.indFor !== node.id) return false;
      if (!visible(segment) || !segment.checkVisibility?.({ visibilityProperty: true })) return false;
      const rect = segment.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    return hasSegment ? node : null;
  }
  const visualNode = (node) => Boolean(node && visible(node) && (!node.checkVisibility || node.checkVisibility({ visibilityProperty: true }))
    && getComputedStyle(node).display !== 'none' && getComputedStyle(node).visibility !== 'hidden');
  function carouselPanels(node) {
    const paging = own(config.bindings, node?.id)?.pagination;
    if (!paging) return { paging: null, panels: [], size: 1 };
    const list = paging.list && get(paging.list);
    const panels = list ? [...list.children].filter((child) => child.tagName !== 'TEMPLATE' && child.hasAttribute('data-carousel-item'))
      : (paging.panels ?? []).map(get).filter(Boolean);
    return { paging, panels, size: list ? paging.perPage : 1 };
  }
  function multiPageCarousel(node) {
    const { paging, panels, size } = carouselPanels(node);
    if (!paging || !(size >= 1)) return false;
    return Math.ceil(panels.length / size) > 1;
  }
  function backgroundUnder(bg, owner) {
    const zOf = (node) => {
      for (let cur = node; cur && cur !== document.documentElement; cur = cur.parentElement) {
        const style = getComputedStyle(cur);
        if (style.position !== 'static' && style.zIndex !== 'auto') return Number(style.zIndex) || 0;
      }
      return 0;
    };
    const bgZ = zOf(bg), ownerZ = zOf(owner);
    if (bgZ !== ownerZ) return ownerZ > bgZ;
    return !(owner.compareDocumentPosition(bg) & Node.DOCUMENT_POSITION_FOLLOWING);
  }
  function fallbackCarouselAt(event) {
    const target = event.target;
    if (!screenBackgroundTarget(target, current)) return null;
    const x = event.clientX, y = event.clientY;
    const node = passiveCarouselAtPoint(x, y, current);
    if (!node) return null;
    const blank = target === current || target.matches('.screen-content');
    const bg = target.closest('[data-screen-bg],[data-hero-background]') ?? target;
    if (!blank && !backgroundUnder(bg, node)) return null;
    return node;
  }
  function clearStart() {
    if (start?.guardObserver) start.guardObserver.disconnect();
    start = undefined;
  }
  document.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest(ignore) || overlay) return;
    if (start?.guardObserver) start.guardObserver.disconnect();
    const directCarousel = event.target.closest('[data-carousel]');
    const fallback = directCarousel ? null : fallbackCarouselAt(event);
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch',
      carousel: directCarousel, fallbackCarousel: fallback, cancelled: false,
      screen: current, device, epoch: gestureEpoch,
      interactive: event.target.closest('a,button,[role="button"]') };
    if (fallback) {
      const origin = start;
      const screen = current;
      const structuralAttrs = ['hidden', 'inert', 'data-carousel', 'data-carousel-segment',
        'data-carousel-segment-static', 'data-ind-for', 'data-carousel-target', 'data-carousel-page', 'data-item-key'];
      const touchesScreen = (node) => Boolean(node && (node === screen || screen.contains(node) || node.contains?.(screen)));
      const relevantMutation = (record) => {
        if (!screen) return true;
        if (record.type === 'childList') {
          if (touchesScreen(record.target)) return true;
          return [...record.addedNodes, ...record.removedNodes].some((node) => node.nodeType === 1
            && (touchesScreen(node) || node === fallback || node.contains(fallback) || fallback.contains(node)));
        }
        if (record.type === 'attributes') {
          const target = record.target;
          if (!(target instanceof Element)) return false;
          if (structuralAttrs.includes(record.attributeName)) return touchesScreen(target);
          if (record.attributeName !== 'class' && record.attributeName !== 'style') return false;
          if (target === screen || target === fallback || fallback.contains(target)) return true;
          if (target.contains(fallback) && target !== document.documentElement && target !== document.body) return true;
          return Boolean(target.matches('[data-carousel],[data-carousel-segment]') && screen.contains(target));
        }
        return false;
      };
      const observer = new MutationObserver((records) => {
        if (!records.some(relevantMutation)) return;
        origin.cancelled = true;
        observer.disconnect();
        if (origin.guardObserver === observer) origin.guardObserver = null;
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['hidden', 'inert', 'style', 'class', 'data-carousel', 'data-carousel-segment',
          'data-carousel-segment-static', 'data-ind-for', 'data-carousel-target', 'data-carousel-page', 'data-item-key'] });
      start.guardObserver = observer;
    }
  });
  document.addEventListener('pointercancel', () => { clearStart(); });
  document.addEventListener('pointerup', (event) => {
    if (!start || start.id !== event.pointerId) return;
    const origin = start;
    origin.guardObserver?.disconnect();
    start = undefined;
    const dx = event.clientX - origin.x;
    const dy = event.clientY - origin.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 12) return;
    suppressClick = performance.now() + 350;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > 1.25 * Math.abs(dy)) {
      if (origin.carousel) carousel(origin.carousel, -Math.sign(dx));
      else if (origin.fallbackCarousel) {
        const owner = origin.fallbackCarousel;
        const valid = !origin.cancelled && event.isPrimary && origin.epoch === gestureEpoch
          && current === origin.screen && device === origin.device
          && owner.isConnected && current?.contains(owner) && visible(owner)
          && owner.checkVisibility?.({ visibilityProperty: true })
          && passiveCarouselAtPoint(origin.x, origin.y, current) === owner;
        if (valid) {
          const landed = document.elementFromPoint(event.clientX, event.clientY);
          if (landed && owner.contains(landed)) carousel(owner, -Math.sign(dx));
        }
      }
    }
    else if (Math.abs(dy) >= (footerOpen && origin.touch ? 30 : 64) && Math.abs(dy) > 1.25 * Math.abs(dx) && (origin.touch || !origin.interactive)) step(-Math.sign(dy), false, undefined, true);
  });
  for (const type of ['contextmenu','copy','cut','selectstart','dragstart']) document.addEventListener(type, (event) => {
    if (!event.target.closest?.(edit + ',[data-copy]')) event.preventDefault();
  });
  function dataValue(rootValue, path, row, listKey) {
    return (path ?? []).reduce((value, token) => {
      if (typeof token !== 'object') return own(value,token);
      if (listKey && (token.itemOf === listKey || token.slotOf === listKey)) return row;
      if (!token.slotOf || !Array.isArray(value)) return undefined;
      return token.key == null ? value[token.index] : value.find((item) => dataValue(item,token.field) === token.key);
    }, rootValue);
  }
  function locale(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const key = ({ 'zh-CN':'zh_CN', 'zh-TW':'zh_TW', en:'en_US', ja:'ja_JP', ko:'ko_KR' }[config.language] ?? config.language);
      return own(value, key);
    }
    return value;
  }
  function fill(node, bindings, data, row, listKey) {
    if (bindings?.state) {
      const state = bindings.state;
      const value = own(state.mapping?.values, dataValue(data, state.path, row, listKey));
      if (value != null) setVariant(node, String(value), false);
    }
    const field = bindings?.field;
    if (field) {
      const raw = dataValue(data, field.path, row, listKey);
      const value = locale(raw);
      if (field.target === 'component-input') {
        if (raw !== undefined) node.textContent = String(raw);
      } else if (field.target === 'text') {
        if (typeof value === 'string' || typeof value === 'number') {
          node.textContent = String(value);
          if (node.hasAttribute('data-text-slot')) node.setAttribute('data-bound-text','');
        }
        else if (value == null && raw != null) hide(node, true);
      } else if (field.target === 'link') node.dataset.dynamicLink = http(value)?.href ?? '';
      else if (field.target === 'image') {
        const image = node.querySelector('img');
        const url = http(value);
        if (!image) return;
        if (value == null) { delete image.dataset.remoteSrc; return; }
        if (url) {
          const fallback = image.dataset.src || image.getAttribute('src');
          image.dataset.src = fallback || '';
          image.dataset.remoteSrc = url.href;
        }
      }
    }
    if (bindings?.show) {
      const show = dataValue(data, bindings.show.path, row, listKey);
      if (typeof show === 'boolean') node.hidden = !show;
    }

  }
  function validateInputs(data) {
    for (const binding of Object.values(config.bindings)) {
      const field = binding.fields?.field;
      if (field?.target !== 'component-input') continue;
      if (field.receiver !== 'text-content' || field.valueShape !== 'scalar') throw new Error('component-input receiver');
      function visit(value, position) {
        if (value === undefined) return;
        if (position === field.path.length) {
          if (!field.valueTypes.includes(typeof value) || typeof value === 'number' && !Number.isFinite(value)) throw new Error('component-input value');
          return;
        }
        const token = field.path[position];
        if (typeof token !== 'object') return visit(own(value, token), position + 1);
        if (!Array.isArray(value)) throw new Error('component-input collection');
        if (token.itemOf) value.forEach((item) => visit(item, position + 1));
        else if (token.slotOf) visit(token.key != null ? value.find((item) => dataValue(item, token.field) === token.key) : value[token.index], position + 1);
      }
      visit(data, 0);
    }
  }
  function populate(data) {
    for (const [id, binding] of Object.entries(config.bindings)) {
      const node = get(id);
      if (!node) continue;
      fill(node, binding.fields, data);
      if (!['list','slots'].includes(binding.data?.kind)) continue;
      const rows = dataValue(data, binding.data.path);
      if (!Array.isArray(rows)) continue;
      const template = [...node.children].find((child) => child.hasAttribute('data-item-template'));
      const items = () => node.querySelectorAll(':scope > [data-carousel-item]:not(template)');
      if (binding.data.kind === 'slots') {
        const slots = binding.data.slots
          ? binding.data.slots.map(get).filter((child) => child && node.contains(child))
          : items();
        slots.forEach((slot, index) => {
          const fields = [slot, ...query('[id]', slot)];
          const token = fields.map((item) => own(config.bindings, item.id)?.fields?.field?.path.find((part) => part?.slotOf === node.dataset.nodeKey)).find(Boolean);
          const row = token?.key != null ? rows.find((value) => dataValue(value, token.field) === token.key) : rows[token?.index ?? index];
          fields.forEach((item) => {
            const declaration = own(config.bindings, item.id)?.fields;
            if (row == null && binding.data.missing === 'pending' && declaration?.field?.target === 'text') item.textContent = messages[0];
            else if (row != null) fill(item, declaration, data, row, node.dataset.nodeKey);
          });
        });
      } else if (template) {
        listRows.set(id, rows);
        items().forEach((item) => item.remove());
        const keys = rows.map((row) => ['id','key','uid','slug'].flatMap((field) => {
          const value = own(row,field);
          return typeof value === 'string' && value.trim() || typeof value === 'number' && Number.isFinite(value) ? [String(value)] : [];
        }));
        const frequencies = new Map();
        for (const candidates of keys) for (const key of new Set(candidates)) frequencies.set(key,(frequencies.get(key) ?? 0)+1);
        rows.forEach((row, index) => {
          const fragment = template.content.cloneNode(true);
          const item = fragment.firstElementChild;
          const key = keys[index].find((candidate) => frequencies.get(candidate) === 1);
          item.dataset.rowIndex = String(index);
          if (key !== undefined) item.dataset.rowKey = key;
          item.dataset.itemKey = key === undefined ? 'index:' + index : 'key:' + key;
          const locals = [item, ...query('[id]', item)];
          const ids = new Map();
          for (const element of locals) if (element.id) ids.set(element.id, element.id + '-' + index);
          for (const element of locals) {
            const original = element.id;
            if (!original) continue;
            if (element.hasAttribute('data-action')) element.dataset.originalAction = original;
            element.dataset.motionRef = original;
            fill(element, own(config.bindings, original)?.fields, data, row, node.dataset.nodeKey);
            element.id = ids.get(original);
          }
          for (const element of [item, ...item.querySelectorAll('*')]) {
            for (const name of ['aria-controls', 'aria-labelledby', 'aria-describedby']) {
              const value = element.getAttribute(name);
              if (!value) continue;
              element.setAttribute(name, value.split(/\s+/).map((token) => ids.get(token) ?? token).join(' '));
            }
          }
          node.append(fragment);
          if (visible(item)) images(item);
        });
      }
    }
    align();
  }
  async function readData() {
    const address = http(config.dataUrl);
    root.dataset.dataState = address ? 'loading' : 'unpublished';
    if (!address) return;
    address.searchParams.set('_t', String(Date.now()));
    try {
      const response = await fetch(address, { credentials: 'omit', cache: 'no-cache' });
      if (response.status === 404) { root.dataset.dataState = 'unpublished'; return; }
      if (!response.ok) throw new Error('HTTP');
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('JSON');
      validateInputs(data);
      populate(data);
      images(device);
      root.dataset.dataState = 'ready';
    } catch { root.dataset.dataState = 'unavailable'; }
  }
  function predecodePersistentImages() {
    if (root.dataset.persistentPredecoded === 'true') return;
    const idle = window.requestIdleCallback ?? ((work) => setTimeout(() => work({ timeRemaining: () => 16, didTimeout: true }), 80));
    const selector = '[data-fixed] img, [data-viewport-rail] img, [data-viewport-side] img, [data-intro-nav] img, [data-nav-control] img';
    const queue = [...new Set(query(selector, device))].filter((image) => !image.hasAttribute('data-remote-src') && !image.dataset.remoteSrc);
    if (!queue.length) { root.dataset.persistentPredecoded = 'true'; return; }
    const pending = [];
    const runBatch = (deadline) => {
      while (queue.length && (deadline.timeRemaining() > 4 || deadline.didTimeout)) {
        const image = queue.shift();
        if (image.dataset.src && !image.getAttribute('src')) {
          image.decoding = 'async';
          image.loading = 'eager';
          image.src = image.dataset.src;
          image.removeAttribute('data-src');
        }
        const decoded = typeof image.decode === 'function' ? image.decode().catch(() => {}) : Promise.resolve();
        pending.push(Promise.resolve(decoded).then(() => { image.dataset.predecoded = 'true'; }));
      }
      if (queue.length) idle(runBatch);
      else Promise.allSettled(pending).then(() => { root.dataset.persistentPredecoded = 'true'; });
    };
    idle(runBatch);
  }
  if (document.readyState === 'complete') predecodePersistentImages();
  else window.addEventListener('load', () => predecodePersistentImages(), { once: true });
  // 空闲预取弹窗资源（xdsite-first-load）：隐藏弹层里的 img 只在开层瞬间才赋值 src，
  // 首访点击大弹窗会空洞数秒。首屏图片加载完成后，用 requestIdleCallback 分批把
  // 弹层静态图提前拉进缓存；开层时 images() 走同一路径，已缓存则瞬时呈现。
  // 只处理 data-src（静态路径），不碰 data-remote-src（外链动态图，失败回调依赖首载时机）。
  // 不动 src 属性直接预取：用 fetch 低优先级拉取，避免提前触发 decoding/layout。
  function prefetchOverlayImages() {
    const idle = window.requestIdleCallback ?? ((work) => setTimeout(() => work({ timeRemaining: () => 0, didTimeout: true }), 200));
    const queue = [];
    for (const host of query('[data-overlay]')) {
      for (const image of host.querySelectorAll('img[data-src]')) {
        const src = image.dataset.src;
        if (src && !image.src) queue.push(src);
      }
    }
    const unique = [...new Set(queue)];
    const step = (deadline) => {
      while (unique.length && (deadline.timeRemaining() > 4 || deadline.didTimeout)) {
        const src = unique.shift();
        const preloader = new Image();
        preloader.decoding = 'async';
        preloader.src = src;
      }
      if (unique.length) idle(step);
    };
    if (unique.length) idle(step);
  }
  if (document.readyState === 'complete') prefetchOverlayImages();
  else window.addEventListener('load', () => prefetchOverlayImages(), { once: true });
  root.classList.remove('no-js');
  root.classList.add('is-enhanced');
  for (const stateNode of query('[data-state]', device)) {
    if (/^disabl(?:e|ed)$/i.test(String(stateNode.dataset.state ?? ''))) stateNode.setAttribute('aria-disabled', 'true');
    else stateNode.removeAttribute('aria-disabled');
  }
  align();
  // QA / 审计入口闸门（复审收口）：以下事件全部是 QA 壳与 C3 审计的驱动口，
  // 不属于产品交互。正式产品页（顶层打开、URL 不带 qa 参数）加载后 dispatch
  // 它们必须是无操作——审计事件能强制开弹层/切变体，无条件注册等于把页面
  // 状态机对任意脚本敞开。判定：QA 壳 iframe 嵌入（self !== top），或 C3 审
  // 计导航带 ?qa=1。这些入口历史上无条件注册（onepage-show-screen/tab/
  // load-images 同源问题），本批一并收紧。
  const qaDrive = (() => {
    try { if (window.self !== window.top) return true; } catch { return true; }
    return new URLSearchParams(window.location.search).has('qa');
  })();
  window.addEventListener('onepage-audit-set-language', (event) => {
    const next = typeof event.detail === 'string' ? event.detail : '';
    if (!next || !overlay || overlay.hasAttribute('data-menu')) return;
    config.language = next;
    const action = trigger ? own(config.actions, trigger.dataset.originalAction ?? trigger.id) : null;
    if (action?.type !== 'open-modal' || !action.langTargets) return;
    const fiveCode = { 'zh-tw': 'tw', ko: 'kr', 'zh-cn': 'cn', ja: 'jp', en: 'en' }[String(next).toLowerCase()]
      ?? String(next).toLowerCase().slice(0, 2);
    const dest = get(own(action.langTargets, next)) ?? get(own(action.langTargets, fiveCode));
    if (dest && dest !== overlay) openOverlay(dest, trigger);
  });
  window.addEventListener('resize', () => align(true));
  if (qaDrive) window.addEventListener('onepage-show-screen', (event) => {
    const screen = typeof event.detail === 'string' ? document.getElementById(event.detail) : null;
    if (screen) present(screen);
  });
  if (qaDrive) window.addEventListener('onepage-load-images', () => images(device));
  // 审计专用入口：语言分流弹层等分流目标无法通过点击 opener 逐个实测
  // （一个点击只开一个语言命中层），审查脚本经此事件按运行时完整路径开层
  // （popover/inert/焦点/关闭链全部真实），与产品语义无涉（issue #231 决办覆盖）。
  if (qaDrive) window.addEventListener('onepage-audit-open-overlay', (event) => {
    // detail 兼收字符串与对象：菜单面板的运行时开层需要真实 opener（定位/标态），
    // 纯字符串调用不传 opener 仅在非菜单弹层上合法。
    const detail = typeof event.detail === 'object' && event.detail ? event.detail : { overlayId: event.detail };
    // 嵌套弹层链（最外→最内）：审计目标在原点的闭合宿主里时，需要先开宿主再开目标——
    // 运行时单弹层模型下嵌套宿主保持打开，跳过外层直接开内层只会落在 inert 树里。
    if (Array.isArray(detail.chain)) {
      for (const id of detail.chain) {
        const hostNode = typeof id === 'string' ? get(id) : null;
        if (hostNode && !hostNode.hasAttribute('data-menu')) openOverlay(hostNode, null);
      }
    }
    const node = typeof detail.overlayId === 'string' ? get(detail.overlayId) : null;
    const opener = typeof detail.openerId === 'string' ? document.getElementById(detail.openerId) : null;
    if (node && (!node.hasAttribute('data-menu') || opener)) openOverlay(node, opener);
  });
  // 审计专用入口（issue #245 真实稿修复）：形状原语的变体面覆盖核验需要驱动宿主进
  // 非初始态量可见性。经同一 setVariant 运行时路径切态（面的 hidden/inert 全部真实），
  // 与产品语义无涉——宿主按钮不一定声明 toggle-state 动作（装饰态/数据态宿主不可点）。
  if (qaDrive) window.addEventListener('onepage-audit-set-variant', (event) => {
    const { hostId, value } = typeof event.detail === 'object' && event.detail ? event.detail : {};
    const node = typeof hostId === 'string' ? document.getElementById(hostId) : null;
    if (node && typeof value === 'string') setVariant(node, value);
  });
  window.addEventListener('onepage-show-carousel', (event) => {
    const owner = document.getElementById(event.detail?.owner ?? '');
    const page = event.detail?.page;
    if (owner && Number.isInteger(page)) carousel(owner, 0, page);
  });
  if (qaDrive) window.addEventListener('onepage-show-tab', (event) => {
    const panel = typeof event.detail === 'string' ? document.getElementById(event.detail) : null;
    if (!panel) return;
    const buttons = [...device.querySelectorAll('[data-tab-target="' + panel.id + '"]')];
    const button = buttons.find((item) => visible(item)) || buttons[0];
    if (!button) return;
    tabs.set(button.dataset.tabGroup, button.dataset.contentKey);
    renderTabs(false);
  });
  window.addEventListener('orientationchange', () => align(true));
  window.visualViewport?.addEventListener('resize', () => align(true));
  reduced.addEventListener('change', () => {
    if (reduced.matches) { finishTracks(); finishMenuMotion(); cancelEntrances(); stopVideo(); }
  });
  readData();
}
