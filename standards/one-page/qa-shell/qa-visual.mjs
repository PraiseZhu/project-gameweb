export function fitExportSize(ratio) {
  const aspect = Number(ratio) > 0 ? Number(ratio) : 1;
  let width = 1600;
  let height = Math.max(1, Math.round(width / aspect));
  if (height > 1600) {
    height = 1600;
    width = Math.max(1, Math.round(height * aspect));
  }
  if (width > 1600) width = 1600;
  while (width * height > 2_560_000 && (width > 1 || height > 1)) {
    const scale = Math.sqrt(2_560_000 / (width * height));
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.round(width / aspect));
    if (height > 1600) {
      height = 1600;
      width = Math.max(1, Math.floor(height * aspect));
    }
  }
  return { width, height };
}

export function attachImageEditor(control, { upload = true, ratio = 1, label = '图片', place = null } = {}) {
  const card = document.createElement('div');
  card.className = 'image-card';
  card.dataset.ratio = String(ratio);
  const thumb = document.createElement('img');
  thumb.alt = '';
  thumb.hidden = true;
  const meta = document.createElement('p');
  meta.textContent = label + ' · 建议比例 ' + ratio.toFixed(2);
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  file.hidden = !upload;
  const drop = document.createElement('button');
  drop.type = 'button';
  drop.textContent = upload ? '选择或拖入图片' : '当前环境不能上传图片';
  drop.disabled = !upload;
  const url = document.createElement('input');
  url.type = 'url';
  url.placeholder = 'https:// 图片地址';
  url.hidden = upload;
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.textContent = '恢复设计原图';
  const crop = document.createElement('div');
  crop.className = 'crop-panel';
  crop.hidden = true;
  const canvas = document.createElement('canvas');
  const scale = document.createElement('input');
  scale.type = 'range';
  scale.min = '100';
  scale.max = '300';
  scale.value = '100';
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = '复位';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.textContent = '确认裁切';
  crop.append(canvas, scale, reset, ok);
  card.append(thumb, meta, drop, file, url, restore, crop);
  let bitmap = null;
  let pan = { x: 0, y: 0 };
  const paint = () => {
    if (!bitmap) return;
    const width = 240;
    const height = Math.max(40, Math.round(width / ratio));
    canvas.width = width;
    canvas.height = height;
    const zoom = Number(scale.value) / 100;
    const base = Math.max(width / bitmap.width, height / bitmap.height);
    const drawW = bitmap.width * base * zoom;
    const drawH = bitmap.height * base * zoom;
    const limitX = Math.max(0, (drawW - width) / 2);
    const limitY = Math.max(0, (drawH - height) / 2);
    pan = { x: Math.max(-limitX, Math.min(limitX, pan.x)), y: Math.max(-limitY, Math.min(limitY, pan.y)) };
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bitmap, (width - drawW) / 2 + pan.x, (height - drawH) / 2 + pan.y, drawW, drawH);
  };
  const open = async (blob) => {
    window.__qaCropOpenings = (window.__qaCropOpenings || 0) + 1;
    try {
      if (await place?.(blob)) return;
      bitmap = await createImageBitmap(blob);
      pan = { x: 0, y: 0 };
      scale.value = '100';
      crop.hidden = false;
      paint();
    } finally { window.__qaCropOpenings = Math.max(0, (window.__qaCropOpenings || 0) - 1); }
  };
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('dragover', (event) => event.preventDefault());
  drop.addEventListener('drop', (event) => { event.preventDefault(); if (event.dataTransfer.files[0]) open(event.dataTransfer.files[0]); });
  file.addEventListener('change', () => { if (file.files[0]) open(file.files[0]); });
  scale.addEventListener('input', paint);
  reset.addEventListener('click', () => { pan = { x: 0, y: 0 }; scale.value = '100'; paint(); });
  canvas.addEventListener('pointerdown', (event) => {
    const start = { x: event.clientX, y: event.clientY, pan: { ...pan } };
    const move = (next) => {
      const rect = canvas.getBoundingClientRect();
      const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
      const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
      pan = { x: start.pan.x + (next.clientX - start.x) * scaleX, y: start.pan.y + (next.clientY - start.y) * scaleY };
      paint();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      canvas.removeEventListener('pointerup', stop);
      canvas.removeEventListener('pointercancel', stop);
      canvas.removeEventListener('lostpointercapture', stop);
      try { if (canvas.hasPointerCapture?.(event.pointerId)) canvas.releasePointerCapture(event.pointerId); } catch {}
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('lostpointercapture', stop);
    try { canvas.setPointerCapture?.(event.pointerId); } catch {}
  });
  ok.addEventListener('click', async () => {
    const blob = await new Promise((resolve) => canvas.toBlob((value) => resolve(value && value.type === 'image/webp' ? value : null), 'image/webp', 0.92))
      || await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
      || await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const response = await fetch('/qa-preview/debug-image', { method: 'POST', body: blob, headers: { origin: location.origin } });
    if (!response.ok) { control.dispatchEvent(new CustomEvent('image-error', { detail: response.status })); return; }
    const saved = await response.json();
    control.value = saved.url;
    control.dataset.cleared = '';
    thumb.src = saved.url;
    thumb.hidden = false;
    crop.hidden = true;
    file.value = '';
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
  url.addEventListener('change', () => {
    control.value = url.value.trim();
    if (control.value) delete control.dataset.cleared;
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
  restore.addEventListener('click', () => { control.value = ''; control.dataset.cleared = '1'; thumb.hidden = true; control.dispatchEvent(new Event('input', { bubbles: true })); });
  control.hidden = true;
  if (control.value && control.dataset.cleared !== '1') { thumb.src = control.value; thumb.hidden = false; }
  control.insertAdjacentElement('afterend', card);
  return card;
}

import { visualAddress } from './qa-debug.mjs';

const fadeMs = (style) => {
  const list = (value) => String(value || '0s').split(',').map((part) => {
    const amount = parseFloat(part);
    if (!Number.isFinite(amount)) return 0;
    return part.includes('ms') ? amount : amount * 1000;
  });
  return Math.max(0, ...list(style.transitionDuration)) + Math.max(0, ...list(style.transitionDelay));
};

export function armScreenPaint(entry, screen, paint) {
  const list = (value) => String(value || '0s').split(',').map((part) => {
    const amount = parseFloat(part);
    if (!Number.isFinite(amount)) return 0;
    return part.includes('ms') ? amount : amount * 1000;
  });
  const win = screen.ownerDocument.defaultView;
  entry.paintCancel?.();
  const style = win.getComputedStyle(screen);
  const wait = Math.max(0, ...list(style.transitionDuration)) + Math.max(0, ...list(style.transitionDelay)) + 80;
  let timer = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    screen.removeEventListener('transitionend', onEnd);
    win.clearTimeout(timer);
    if (entry.paintCancel === cancel) entry.paintCancel = null;
    paint();
  };
  const onEnd = (event) => {
    if (event.target !== screen || event.propertyName !== 'opacity') return;
    finish();
  };
  const cancel = () => {
    done = true;
    screen.removeEventListener('transitionend', onEnd);
    win.clearTimeout(timer);
    if (entry.paintCancel === cancel) entry.paintCancel = null;
  };
  screen.addEventListener('transitionend', onEnd);
  timer = win.setTimeout(finish, wait);
  entry.paintCancel = cancel;
}

export function armRunningPaint(entry, nodes, paint) {
  const unique = [...new Set(nodes)];
  const win = unique[0]?.ownerDocument?.defaultView;
  if (!win) return;
  entry.paintCancel?.();
  const animations = unique.flatMap((node) => node.getAnimations?.().filter((item) => item.playState === 'running') ?? []);
  const remain = (animation) => {
    const timing = animation.effect?.getComputedTiming?.() ?? {};
    const duration = typeof timing.duration === 'number' ? timing.duration : 200;
    const current = typeof timing.currentTime === 'number' ? timing.currentTime : 0;
    return Math.max(0, duration - current);
  };
  const wait = Math.max(80, ...animations.map((item) => remain(item) + 80), ...unique.map((node) => fadeMs(win.getComputedStyle(node)) + 80));
  let timer = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    win.clearTimeout(timer);
    if (entry.paintCancel === cancel) entry.paintCancel = null;
    paint();
  };
  const cancel = () => {
    done = true;
    win.clearTimeout(timer);
    if (entry.paintCancel === cancel) entry.paintCancel = null;
  };
  entry.paintCancel = cancel;
  timer = win.setTimeout(finish, wait);
  if (animations.length) Promise.all(animations.map((item) => item.finished.catch(() => {}))).then(finish);
}

export function mountCanvasEdit({ button, frames, status, onText, onEmpty, onArm = null, upload = true }) {
  let armed = false;
  const layers = new Map();
  const bar = document.createElement('form');
  bar.className = 'visual-toolbar visual-editor';
  bar.hidden = true;
  const name = document.createElement('span');
  const input = document.createElement('input');
  input.type = 'text';
  input.hidden = true;
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = '✓ 确认';
  const add = document.createElement('button');
  add.type = 'button';
  add.textContent = '新增第 1 条并编辑';
  add.hidden = true;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = '✕ 取消';
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/png,image/jpeg,image/webp';
  file.hidden = true;
  const replace = document.createElement('button');
  replace.type = 'button';
  replace.textContent = '换图';
  replace.hidden = true;
  const restore = document.createElement('button');
  restore.type = 'button';
  restore.textContent = '恢复原图';
  restore.hidden = true;
  const url = document.createElement('input');
  url.type = 'url';
  url.placeholder = 'https:// 图片地址';
  url.hidden = true;
  const urlApply = document.createElement('button');
  urlApply.type = 'button';
  urlApply.textContent = '应用';
  urlApply.hidden = true;
  const range = document.createElement('input');
  range.type = 'range';
  range.min = '100';
  range.max = '300';
  range.value = '100';
  range.hidden = true;
  const percent = document.createElement('output');
  percent.hidden = true;
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.textContent = '复位';
  reset.hidden = true;
  const cropOk = document.createElement('button');
  cropOk.type = 'button';
  cropOk.textContent = '✓ 确认裁切';
  cropOk.hidden = true;
  const note = document.createElement('span');
  note.className = 'crop-error';
  note.hidden = true;
  bar.append(name, input, add, save, replace, restore, url, urlApply, range, percent, reset, cropOk, file, cancel, note);
  const stage = document.createElement('div');
  stage.className = 'visual-crop-stage';
  stage.hidden = true;
  const frameBox = document.createElement('div');
  frameBox.className = 'visual-crop-frame';
  const canvas = document.createElement('canvas');
  frameBox.append(canvas);
  stage.append(frameBox);
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'crop-handle';
    handle.dataset.corner = corner;
    handle.tabIndex = -1;
    stage.append(handle);
  }
  const locator = document.createElement('div');
  locator.className = 'visual-locator';
  locator.hidden = true;
  const locatorLabel = document.createElement('span');
  locator.append(locatorLabel);
  document.body.append(bar, stage, locator);
  const screenBoxFor = (frame, node) => {
    const outer = frame.getBoundingClientRect();
    const inner = node.getBoundingClientRect();
    const factor = outer.width / Math.max(1, frame.clientWidth);
    return { left: outer.left + inner.left * factor, top: outer.top + inner.top * factor, width: inner.width * factor, height: inner.height * factor, factor };
  };
  const showLocator = (frame, node, label) => {
    const box = screenBoxFor(frame, node);
    if (box.width < 1 || box.height < 1) { locator.hidden = true; return false; }
    locator.style.left = box.left + 'px';
    locator.style.top = box.top + 'px';
    locator.style.width = box.width + 'px';
    locator.style.height = box.height + 'px';
    locatorLabel.textContent = label || '';
    locator.dataset.nodeId = node.id || '';
    locator.hidden = false;
    return true;
  };
  const controlOf = (target) => target.closest?.('[data-path]') || target.closest?.('.image-card')?.previousElementSibling;
  const sameField = (address, control) => {
    if (control.dataset.listPath) {
      if (address.listPath !== control.dataset.listPath || address.leaf !== control.dataset.leaf) return false;
      if (control.dataset.row == null || control.dataset.row === '') return address.rowIndex == null;
      return String(address.rowIndex ?? '') === control.dataset.row;
    }
    return address.path === control.dataset.path && address.kind !== 'list';
  };
  const findNode = (frame, control) => {
    const doc = frame?.contentDocument;
    const device = doc?.querySelector('[data-device]:not([hidden])') ?? doc;
    const screen = device?.querySelector?.('[data-screen].is-current') ?? device;
    if (!screen || !control) return null;
    const win = frame.contentWindow;
    const nodes = new Set(screen.querySelectorAll('[data-bound-text], [data-field-key], [data-motion-ref]'));
    for (const [id, binding] of Object.entries(win?.OnePageConfig?.bindings ?? {})) {
      if (!binding?.fields?.field?.path && !binding?.data?.path) continue;
      const direct = doc.getElementById(id);
      if (direct && screen.contains(direct)) nodes.add(direct);
      if (!binding?.fields?.field?.path) continue;
      for (const clone of screen.querySelectorAll('[data-motion-ref="' + CSS.escape(id) + '"]')) nodes.add(clone);
    }
    const found = [];
    for (const node of nodes) {
      const address = visualAddress(win, node);
      if (!address || !sameField(address, control)) continue;
      found.push(node);
    }
    const visible = found.filter((node) => node.getBoundingClientRect().width > 1 && !node.closest('[hidden]'));
    if (visible.length) found.splice(0, found.length, ...visible);
    else if (found[0]) {
      let cursor = found[0];
      const opened = new Set();
      while (cursor && cursor !== screen) {
        const panel = cursor.closest('[role="tabpanel"][hidden], [data-panel][hidden]');
        if (!panel || !screen.contains(panel) || opened.has(panel)) break;
        opened.add(panel);
        win.dispatchEvent(new win.CustomEvent('onepage-show-tab', { detail: panel.id }));
        cursor = panel.parentElement;
      }
    }
    found.splice(0, found.length, ...found.filter((node) => node.getBoundingClientRect().width > 1));
    return found.sort((left, right) => {
      const a = left.getBoundingClientRect();
      const b = right.getBoundingClientRect();
      return b.width * b.height - a.width * a.height;
    })[0] ?? null;
  };
  const livePreviews = new Map();
  const controlSnaps = new Map();
  const noteControl = (control) => {
    if (control && !controlSnaps.has(control)) controlSnaps.set(control, { value: control.value, cleared: control.dataset.cleared || '' });
  };
  const rememberPreview = (node, control) => {
    if (!node || livePreviews.has(node)) return;
    const snap = control ? controlSnaps.get(control) : null;
    livePreviews.set(node, { text: node.textContent, control, value: snap?.value ?? '', cleared: snap?.cleared || '' });
  };
  const revertPreviews = () => {
    for (const [node, snap] of livePreviews) {
      if (node.isConnected) node.textContent = snap.text;
      if (snap.control?.isConnected) {
        snap.control.value = snap.value;
        if (snap.cleared) snap.control.dataset.cleared = snap.cleared;
        else delete snap.control.dataset.cleared;
      }
    }
    livePreviews.clear();
    controlSnaps.clear();
    locator.hidden = true;
  };
  const commitPreviews = () => {
    livePreviews.clear();
    controlSnaps.clear();
  };
  const linkedControl = (address) => {
    const panel = document.getElementById('debug-panel');
    if (!panel || panel.hidden || !address) return null;
    return [...panel.querySelectorAll('[data-path]')].find((item) => address.kind === 'list'
      ? item.dataset.listPath === address.listPath && item.dataset.leaf === address.leaf && item.dataset.row === String(address.rowIndex ?? '')
      : item.dataset.path === address.path && !item.dataset.listPath) ?? null;
  };
  const snapshotDrawer = (address) => {
    const control = linkedControl(address);
    if (!control) return null;
    const dirty = document.querySelector('.debug-dirty');
    return { control, value: control.value, cleared: control.dataset.cleared || '', dirty: dirty ? dirty.hidden : true };
  };
  const restoreDrawer = (snap) => {
    if (!snap?.control?.isConnected) return;
    snap.control.value = snap.value;
    if (snap.cleared) snap.control.dataset.cleared = snap.cleared;
    else delete snap.control.dataset.cleared;
    const dirty = document.querySelector('.debug-dirty');
    if (dirty) dirty.hidden = snap.dirty;
  };
  const syncDrawer = (address, value) => {
    const panel = document.getElementById('debug-panel');
    if (!panel || panel.hidden || !address) return;
    const control = [...panel.querySelectorAll('[data-path]')].find((item) => address.kind === 'list'
      ? item.dataset.listPath === address.listPath && item.dataset.leaf === address.leaf && item.dataset.row === String(address.rowIndex ?? '')
      : item.dataset.path === address.path && !item.dataset.listPath);
    panel.querySelectorAll('.is-linked').forEach((node) => node.classList.remove('is-linked'));
    const host = control?.closest('.image-card, label, .debug-card') || control?.parentElement;
    host?.classList.add('is-linked');
    host?.scrollIntoView?.({ block: 'nearest' });
    if (control && value != null && control.type !== 'file') control.value = value;
  };
  let current = null;
  let bitmap = null;
  let zoom = 100;
  let pan = { x: 0, y: 0 };
  let inFlightCrop = null;
  let applyingUpload = false;
  let cropChain = Promise.resolve();
  const afterCrop = (task) => {
    const run = cropChain.then(task, task);
    cropChain = run.then(() => {}, () => {});
    return run;
  };
  const hideCropTools = () => { for (const node of [range, percent, reset, cropOk]) node.hidden = true; stage.hidden = true; bitmap = null; };
  const releaseNode = (node) => {
    if (!node?.removeAttribute) return;
    if (node.__visualKey) node.removeEventListener('keydown', node.__visualKey);
    node.__visualKey = null;
    node.removeAttribute('contenteditable');
    node.style.outline = '';
    node.style.caretColor = '';
  };
  const close = (revert) => {
    if (revert && current?.mode === 'text' && current.node) current.node.textContent = current.original;
    if (revert) restoreDrawer(current?.drawer);
    if (revert) revertPreviews();
    locator.hidden = true;
    releaseNode(current?.node);
    bar.hidden = true;
    hideCropTools();
    input.hidden = true;
    add.hidden = true;
    save.hidden = true;
    replace.hidden = true;
    restore.hidden = true;
    url.hidden = true;
    urlApply.hidden = true;
    current = null;
  };
  const placeBar = (frame, box, scale) => {
    const outer = frame.getBoundingClientRect();
    const left = outer.left + box.left * scale;
    const top = outer.top + box.top * scale;
    const width = box.width * scale;
    const height = box.height * scale;
    bar.hidden = false;
    const barHeight = bar.offsetHeight || 32;
    const above = top > barHeight + 8;
    bar.style.left = Math.max(8, Math.min(left, window.innerWidth - bar.offsetWidth - 8)) + 'px';
    bar.style.top = (above ? top - barHeight - 4 : top + height + 4) + 'px';
    return { left, top, width, height };
  };
  const commitText = async () => {
    if (!current || current.mode === 'image') return;
    const address = current.address;
    const value = current.mode === 'fresh' ? input.value : current.node.textContent;
    if (current.node) current.original = value;
    close(false);
    await onText(address, value);
  };
  const bindKeys = (node) => {
    if (node.__visualKey) node.removeEventListener('keydown', node.__visualKey);
    node.__visualKey = (event) => {
      if (current?.node !== node) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
      const style = node.ownerDocument.defaultView.getComputedStyle(node);
      const multiline = style.whiteSpace.startsWith('pre') || String(current.original).includes('\n');
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey || !multiline)) { event.preventDefault(); commitText(); }
    };
    node.addEventListener('keydown', node.__visualKey);
  };
  const paintCrop = () => {
    if (!bitmap || stage.hidden) return;
    const width = Math.max(1, stage.clientWidth);
    const height = Math.max(1, stage.clientHeight);
    canvas.width = width;
    canvas.height = height;
    const factor = zoom / 100;
    const base = Math.max(width / bitmap.width, height / bitmap.height);
    const drawW = bitmap.width * base * factor;
    const drawH = bitmap.height * base * factor;
    const limitX = Math.max(0, (drawW - width) / 2);
    const limitY = Math.max(0, (drawH - height) / 2);
    pan = { x: Math.max(-limitX, Math.min(limitX, pan.x)), y: Math.max(-limitY, Math.min(limitY, pan.y)) };
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bitmap, (width - drawW) / 2 + pan.x, (height - drawH) / 2 + pan.y, drawW, drawH);
    percent.textContent = Math.round(zoom) + '%';
    range.value = String(Math.round(zoom));
  };
  const capturePointer = (target, event, move) => {
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
      target.removeEventListener('lostpointercapture', stop);
      try { if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId); } catch {}
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
    target.addEventListener('lostpointercapture', stop);
    try { target.setPointerCapture?.(event.pointerId); } catch {}
  };
  const openCrop = async (blob, screenBox) => {
    const owner = current;
    const bmp = await createImageBitmap(blob);
    if (!owner || current !== owner) return false;
    bitmap = bmp;
    zoom = 100;
    pan = { x: 0, y: 0 };
    stage.hidden = false;
    stage.style.left = screenBox.left + 'px';
    stage.style.top = screenBox.top + 'px';
    stage.style.width = screenBox.width + 'px';
    stage.style.height = screenBox.height + 'px';
    for (const node of [range, percent, reset, cropOk]) node.hidden = false;
    save.hidden = true;
    owner.screenBox = screenBox;
    paintCrop();
    return true;
  };
  add.addEventListener('click', () => {
    const created = onEmpty(current?.address);
    if (!created) return;
    current = { ...current, address: created, mode: 'fresh', original: '' };
    add.hidden = true;
    input.hidden = false;
    save.hidden = false;
    input.value = '';
    input.focus();
  });
  cancel.addEventListener('click', () => close(true));
  bar.addEventListener('submit', (event) => { event.preventDefault(); commitText(); });
  replace.addEventListener('click', () => file.click());
  restore.addEventListener('click', async () => {
    const address = current?.address;
    close(false);
    if (address) await onText(address, null);
  });
  urlApply.addEventListener('click', async () => {
    const address = current?.address;
    const value = url.value.trim();
    close(false);
    if (address && value) await onText(address, value);
  });
  file.addEventListener('change', () => { if (file.files?.[0] && current?.screenBox) openCrop(file.files[0], current.screenBox); });
  range.addEventListener('input', () => { zoom = Number(range.value); paintCrop(); });
  reset.addEventListener('click', () => { zoom = 100; pan = { x: 0, y: 0 }; paintCrop(); });
  stage.addEventListener('pointerdown', (event) => {
    if (event.target !== canvas && event.target !== stage) return;
    const start = { x: event.clientX, y: event.clientY, pan: { ...pan } };
    capturePointer(stage, event, (next) => { pan = { x: start.pan.x + next.clientX - start.x, y: start.pan.y + next.clientY - start.y }; paintCrop(); });
  });
  stage.addEventListener('wheel', (event) => {
    if (stage.hidden) return;
    event.preventDefault();
    zoom = Math.max(100, Math.min(300, zoom + (event.deltaY < 0 ? 8 : -8)));
    paintCrop();
  }, { passive: false });
  for (const handle of stage.querySelectorAll('.crop-handle')) {
    handle.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      const start = { x: event.clientX, y: event.clientY, zoom };
      capturePointer(handle, event, (next) => {
        const sx = handle.dataset.corner.includes('e') ? 1 : -1;
        const sy = handle.dataset.corner.includes('s') ? 1 : -1;
        zoom = Math.max(100, Math.min(300, start.zoom + (next.clientX - start.x) * sx + (next.clientY - start.y) * sy));
        paintCrop();
      });
    });
  }
  const finishCrop = ({ apply = true } = {}) => {
    if (inFlightCrop) return inFlightCrop;
    if (!bitmap || !current?.address) return Promise.resolve();
    const snap = current;
    const bmp = bitmap;
    const z = zoom;
    const p = { ...pan };
    const sw = Math.max(1, stage.clientWidth);
    const job = afterCrop(async () => {
      try {
        const box = snap.screenBox;
        const ratio = Math.max(0.01, box.width / Math.max(1, box.height));
        let size = fitExportSize(ratio);
        const paintExport = async (width, height) => {
          const out = document.createElement('canvas');
          out.width = width;
          out.height = height;
          const factor = z / 100;
          const base = Math.max(width / bmp.width, height / bmp.height);
          const drawW = bmp.width * base * factor;
          const drawH = bmp.height * base * factor;
          const scale = width / sw;
          out.getContext('2d').drawImage(bmp, (width - drawW) / 2 + p.x * scale, (height - drawH) / 2 + p.y * scale, drawW, drawH);
          return await new Promise((resolve) => out.toBlob((value) => resolve(value && value.type === 'image/webp' ? value : null), 'image/webp', 0.92))
            || await new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.9))
            || await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
        };
        const fail = (message) => {
          if (status) status.textContent = message;
          note.hidden = false;
          note.textContent = message;
        };
        let blob = await paintExport(size.width, size.height);
        for (let round = 0; blob && blob.size > 3_800_000 && round < 4; round += 1) {
          size = { width: Math.max(1, Math.floor(size.width * 0.75)), height: Math.max(1, Math.round(size.width * 0.75 / ratio)) };
          blob = await paintExport(size.width, size.height);
        }
        if (!blob || blob.size > 3_800_000) { fail('裁切图太大，没有上传'); return; }
        let response;
        try {
          response = await fetch('/qa-preview/debug-image', { method: 'POST', body: blob, headers: { origin: location.origin } });
        } catch {
          fail('图片上传失败，请重试');
          return;
        }
        if (!response.ok) {
          fail(response.status === 413 ? '图片超过大小限制，没有上传' : '图片上传失败（' + response.status + '）');
          return;
        }
        const saved = await response.json();
        note.hidden = true;
        file.value = '';
        if (current === snap) close(false);
        applyingUpload = true;
        try { await onText(snap.address, saved.url, { apply }); }
        finally { applyingUpload = false; }
      } finally {
        if (inFlightCrop === job) inFlightCrop = null;
      }
    });
    inFlightCrop = job;
    return job;
  };
  cropOk.addEventListener('click', finishCrop);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !bar.hidden) { event.preventDefault(); close(true); } });
  const draw = () => {
    if (!armed) return;
    for (const [frame, entry] of layers) {
      const layer = entry.layer;
      const scale = frame.getBoundingClientRect().width / Math.max(1, frame.clientWidth);
      const doc = frame.contentDocument;
      const device = [...(doc?.querySelectorAll('[data-device]') ?? [])].find((node) => !node.hidden);
      const screen = device?.querySelector('[data-screen].is-current');
      if (!screen) continue;
      const opacity = Number(frame.contentWindow.getComputedStyle(screen).opacity);
      if (opacity < 0.95) {
        layer.replaceChildren();
        const style = frame.contentWindow.getComputedStyle(screen);
        if (fadeMs(style) > 0) armScreenPaint(entry, screen, draw);
        else armRunningPaint(entry, [screen], draw);
        continue;
      }
      entry.paintCancel?.();
      for (const image of screen.querySelectorAll('img')) {
        if (!image.complete) image.addEventListener('load', draw, { once: true });
      }
      layer.replaceChildren();
      const seen = new Set();
      const fading = [];
      const active = (node) => {
        if (!screen.contains(node) || node.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
        for (let cursor = node; cursor && cursor !== screen.parentElement; cursor = cursor.parentElement) {
          const style = frame.contentWindow.getComputedStyle(cursor);
          if (style.display === 'none' || style.visibility === 'hidden') return false;
          const running = cursor.getAnimations?.().filter((item) => item.playState === 'running') ?? [];
          if (Number(style.opacity) < 0.95 && !cursor.closest('[hidden], [inert], [aria-hidden="true"]') && (running.length || fadeMs(style) > 0)) {
            fading.push(cursor);
            return false;
          }
          if (Number(style.opacity) === 0) return false;
        }
        return node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false;
      };
      const win = frame.contentWindow;
      const bindings = win?.OnePageConfig?.bindings ?? {};
      const nodes = new Set(screen.querySelectorAll('[data-bound-text], [data-field-key], [data-field-key] img'));
      for (const [id, binding] of Object.entries(bindings)) {
        if (!binding?.fields?.field?.path && !binding?.data?.path) continue;
        const direct = doc.getElementById(id);
        if (direct && screen.contains(direct)) nodes.add(direct);
        if (!binding?.fields?.field?.path) continue;
        for (const clone of screen.querySelectorAll('[data-motion-ref="' + CSS.escape(id) + '"]')) nodes.add(clone);
      }
      for (const host of screen.querySelectorAll('[data-carousel], [data-list]')) {
        const items = [...host.querySelectorAll(':scope > [data-carousel-item], :scope > [data-list-item]')];
        if (!items.some((item) => active(item))) nodes.add(host);
      }
      const placeEmptyPill = (mark, anchor) => {
        const maxLeft = Math.max(8, frame.clientWidth * scale - 148);
        const maxTop = Math.max(8, frame.clientHeight * scale - 40);
        mark.style.left = Math.max(8, Math.min((anchor.left + anchor.width / 2) * scale - 70, maxLeft)) + 'px';
        mark.style.top = Math.max(8, Math.min((anchor.top + anchor.height) * scale + 8, maxTop)) + 'px';
        mark.style.width = '140px';
        mark.style.height = '32px';
      };
      for (const node of nodes) {
        if (!active(node)) continue;
        const address = visualAddress(frame.contentWindow, node);
        if (!address) continue;
        const key = address.empty
          ? [address.pane, address.listPath || address.path, 'empty'].join('|')
          : [address.pane, address.path, address.rowIndex, address.target].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const raw = node.getBoundingClientRect();
        const box = { left: raw.left, top: raw.top, bottom: raw.bottom, width: raw.width, height: address.empty ? Math.max(raw.height, 32) : raw.height };
        if (box.width < 1 || box.height < 1) continue;
        const mark = document.createElement('button');
        mark.type = 'button';
        mark.className = 'visual-hit';
        mark.dataset.path = address.empty ? (address.listPath || address.path) : address.path;
        mark.dataset.kind = address.empty ? 'list' : (address.target || address.kind);
        const label = document.createElement('span');
        label.className = 'visual-hit-label';
        label.textContent = address.empty ? '空列表 · 点击新增第 1 条' : ((address.target === 'image' ? '图片' : '文字') + (address.leaf ? ' · ' + address.leaf : ''));
        mark.append(label);
        if (address.empty) {
          const hint = node.querySelector('[data-empty-for], .list-empty-fallback, .carousel-empty');
          const anchor = hint && hint.getBoundingClientRect().height > 1 ? hint.getBoundingClientRect() : { left: box.left, top: box.top, width: box.width, height: box.height };
          mark.classList.add('visual-add');
          mark.append(' + 新增第 1 条');
          placeEmptyPill(mark, anchor);
        } else {
          mark.style.left = box.left * scale + 'px';
          mark.style.top = box.top * scale + 'px';
          mark.style.width = box.width * scale + 'px';
          mark.style.height = box.height * scale + 'px';
        }
        const screenBoxOf = (target) => {
          const outer = frame.getBoundingClientRect();
          const inner = target.getBoundingClientRect();
          const factor = outer.width / Math.max(1, frame.clientWidth);
          return { left: outer.left + inner.left * factor, top: outer.top + inner.top * factor, width: Math.max(1, inner.width * factor), height: Math.max(1, inner.height * factor) };
        };
        mark.addEventListener('dragover', (event) => { if (current?.address === address) event.preventDefault(); });
        mark.addEventListener('drop', (event) => {
          if (current?.address !== address || !event.dataTransfer?.files?.[0]) return;
          event.preventDefault();
          openCrop(event.dataTransfer.files[0], current.screenBox);
        });
        mark.addEventListener('click', (event) => {
          event.stopPropagation();
          close(true);
          const screenBox = screenBoxOf(address.target === 'image' ? (node.querySelector('img') || node) : node);
          name.textContent = address.leaf || (address.target === 'image' ? '图片' : '文字');
          current = { node, address, mode: address.empty ? 'empty' : address.target === 'image' ? 'image' : 'text', original: address.target === 'image' || address.empty ? '' : node.textContent, screenBox, frame };
          placeBar(frame, box, scale);
          if (address.empty) { add.hidden = false; save.hidden = true; return; }
          if (address.target === 'image') {
            replace.hidden = !upload;
            restore.hidden = false;
            url.hidden = upload;
            urlApply.hidden = upload;
            file.value = '';
            return;
          }
          save.hidden = false;
          current.drawer = snapshotDrawer(address);
          node.setAttribute('contenteditable', 'plaintext-only');
          if (node.getAttribute('contenteditable') !== 'plaintext-only') node.setAttribute('contenteditable', 'true');
          node.style.outline = '1px solid #93c5fd';
          bindKeys(node);
          if (!node.__visualInput) {
            node.__visualInput = () => syncDrawer(current?.address, node.textContent);
            node.addEventListener('input', node.__visualInput);
          }
          syncDrawer(address, node.textContent);
          node.focus();
        });
        layer.append(mark);
      }
      for (const hint of screen.querySelectorAll('[data-empty-for], .list-empty-fallback')) {
        if (hint.closest('[hidden]')) continue;
        const list = doc.getElementById(hint.getAttribute('data-empty-for') || hint.dataset.emptyFor || '');
        const owner = win.OnePageConfig?.bindings?.[list?.id];
        const listPath = (owner?.data?.path ?? []).filter((part) => typeof part === 'string').join('.');
        if (!listPath) continue;
        const address = { pane: frame.name === 'peer' ? 'peer' : 'main', kind: 'list', empty: true, listPath, path: listPath, leaf: null, rowIndex: null };
        const key = [address.pane, address.listPath, 'empty'].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        const anchor = hint.getBoundingClientRect();
        const mark = document.createElement('button');
        mark.type = 'button';
        mark.className = 'visual-hit visual-add';
        mark.dataset.path = address.listPath;
        mark.dataset.kind = 'list';
        mark.textContent = '+ 新增第 1 条';
        const label = document.createElement('span');
        label.className = 'visual-hit-label';
        label.textContent = '空列表 · 点击新增第 1 条';
        mark.append(label);
        placeEmptyPill(mark, anchor);
        mark.addEventListener('click', (event) => {
          event.stopPropagation();
          close(true);
          name.textContent = address.listPath;
          current = { node: list, address, mode: 'empty', original: '', frame };
          placeBar(frame, { left: anchor.left, top: anchor.top, width: anchor.width, height: anchor.height }, scale);
          add.hidden = false;
          save.hidden = true;
        });
        layer.append(mark);
      }
      if (fading.length) armRunningPaint(entry, fading, draw);
    }
  };
  const setArmed = (next, { quiet = false } = {}) => {
    const value = Boolean(next);
    if (armed === value) return;
    armed = value;
    button.setAttribute('aria-pressed', String(armed));
    for (const entry of layers.values()) entry.layer.hidden = !armed;
    if (!armed) close(true);
    else {
      onArm?.();
      draw();
    }
    if (!quiet) status.textContent = armed ? '画布直编已开启' : '';
  };
  button.addEventListener('click', () => setArmed(!armed));
  return {
    isArmed: () => armed,
    disarm() { setArmed(false, { quiet: true }); },
    watch(frame) {
      if (layers.has(frame)) return;
      const layer = document.createElement('div');
      layer.className = 'visual-layer';
      layer.dataset.pane = frame.name === 'peer' ? 'peer' : 'main';
      layer.hidden = !armed;
      frame.parentElement.append(layer);
      const entry = { layer, onload: null, stateObserver: null };
      const observeState = () => {
        entry.stateObserver?.disconnect();
        const root = frame.contentDocument?.documentElement;
        if (!root) return;
        entry.stateObserver = new MutationObserver(() => {
          if (root.dataset.dataState !== 'loading') draw();
        });
        entry.stateObserver.observe(root, { attributes: true, attributeFilter: ['data-data-state'] });
      };
      entry.onload = () => { observeState(); draw(); };
      frame.addEventListener('load', entry.onload);
      layers.set(frame, entry);
      if (frame.contentDocument) { observeState(); draw(); }
    },
    unwatch(frame) {
      const entry = layers.get(frame);
      if (!entry) return;
      frame.removeEventListener('load', entry.onload);
      entry.stateObserver?.disconnect();
      entry.paintCancel?.();
      entry.layer.remove();
      layers.delete(frame);
    },
    refresh(options = {}) {
      if (options.close && !(window.__qaCropOpenings > 0)) close(true);
      draw();
    },
    draw,
    hideLocator() { if (stage.hidden) locator.hidden = true; },
    revertPreviews,
    commitPreviews,
    locateControl(target) {
      const frame = document.getElementById('product');
      const control = controlOf(target);
      const node = findNode(frame, control);
      noteControl(control);
      if (!node) { locator.hidden = true; return false; }
      const label = control.dataset.leaf || control.dataset.path || '';
      const located = node.querySelector('img') || node;
      const shown = showLocator(frame, located, label);
      if (shown) requestAnimationFrame(() => {
        if (control.isConnected && (document.activeElement === control || control.contains(document.activeElement))) showLocator(frame, located, label);
      });
      return shown;
    },
    previewControl(target) {
      const control = controlOf(target);
      if (!control || control.type === 'file' || control.type === 'url') return;
      const frame = document.getElementById('product');
      const node = findNode(frame, control);
      if (!node || node.querySelector('img')) return;
      noteControl(control);
      rememberPreview(node, control);
      node.textContent = control.value;
      showLocator(frame, node, control.dataset.leaf || control.dataset.path || '');
    },
    async confirmCrop() {
      if (applyingUpload) return note.hidden;
      await cropChain;
      const deadline = performance.now() + 8000;
      while (performance.now() < deadline && (window.__qaCropOpenings || 0) > 0 && stage.hidden) await new Promise((resolve) => setTimeout(resolve, 40));
      if (!stage.hidden && bitmap && current?.address) {
        await finishCrop({ apply: false });
        return note.hidden;
      }
      const button = [...document.querySelectorAll('.crop-panel:not([hidden]) button')].find((node) => node.textContent.includes('确认裁切'));
      if (!button) return true;
      const control = button.closest('.image-card')?.previousElementSibling;
      button.click();
      const until = performance.now() + 12000;
      while (performance.now() < until && !String(control?.value || '').includes('/qa-preview/debug-image/') && !String(status?.textContent || '').includes('失败')) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      return String(control?.value || '').includes('/qa-preview/debug-image/');
    },
    async cropFromControl(blob, control) {
      return afterCrop(async () => {
      const frame = document.getElementById('product');
      const deadline = performance.now() + 4000;
      while (frame.dataset.localeState === 'loading' && performance.now() < deadline) await new Promise((resolve) => requestAnimationFrame(resolve));
      const node = findNode(frame, control);
      const image = node?.querySelector?.('img');
      const visible = image && image.getBoundingClientRect().width > 1 ? image : node && node.getBoundingClientRect().width > 1 ? node : null;
      if (!visible) return false;
      const address = visualAddress(frame.contentWindow, node);
      if (!address) return false;
      const screenBox = screenBoxFor(frame, visible);
      current = { node, address, mode: 'image', screenBox, frame };
      name.textContent = control.dataset.leaf || '图片';
      bar.hidden = false;
      replace.hidden = !upload;
      restore.hidden = false;
      save.hidden = true;
      placeBar(frame, visible.getBoundingClientRect(), screenBox.factor);
      return await openCrop(blob, screenBox);
      });
    },
  };
}
