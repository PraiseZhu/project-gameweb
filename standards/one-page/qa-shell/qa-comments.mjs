import { frameState } from './locale-switcher.mjs';

function resolveNodeElements(root, domId) {
  const owner = root?.querySelector?.('#' + CSS.escape(domId));
  if (!owner) return [];
  if (owner.hasAttribute('data-foreground-group')) return [...owner.querySelectorAll('[data-foreground-owner="' + domId + '"]')];
  return [owner];
}

export function framePoint(frame, clientX, clientY) {
  const { left, top, width, height } = frame.getBoundingClientRect();
  const view = frame.contentWindow;
  if (!width || !height || !view?.innerWidth || !view.innerHeight || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
  const fitScale = width / view.innerWidth;
  const point = { x:(clientX - left) / fitScale, y:(clientY - top) / (height / view.innerHeight) };
  return point.x >= 0 && point.y >= 0 && point.x < view.innerWidth && point.y < view.innerHeight ? point : null;
}

export function locateComment(frame, point, config) {
  if (!point) return null;
  const document = frame.contentDocument;
  const state = frameState(frame);
  if (!state) return null;
  let element = document.elementFromPoint(point.x,point.y);
  const passive = [...(element?.querySelectorAll('[id]') ?? [])].filter((node) => {
    if (!config.nodes.has(node.id) || node.closest('[hidden],[inert]')) return false;
    if (frame.contentWindow.getComputedStyle(node).pointerEvents !== 'none') return false;
    const box = node.getBoundingClientRect();
    return point.x >= box.left && point.x < box.right && point.y >= box.top && point.y < box.bottom;
  });
  if (passive.length) {
    const styles = passive.map((node) => [node.style.getPropertyValue('pointer-events'),node.style.getPropertyPriority('pointer-events')]);
    try {
      for (const node of passive) node.style.setProperty('pointer-events','auto','important');
      const hit = document.elementFromPoint(point.x,point.y);
      if (element.contains(hit)) element = hit;
    } finally {
      passive.forEach((node,index) => node.style.setProperty('pointer-events',...styles[index]));
    }
  }
  const item = element?.closest('[data-carousel-item]');
  const stableRow = item?.dataset.rowKey ?? null;
  const pieceOwner = element?.closest?.('[data-foreground-group]');
  if (pieceOwner && resolveNodeElements(document, pieceOwner.id).includes(element)) element = pieceOwner;
  while (element && !config.nodes.has(element.id) && !config.nodes.has(element.dataset.motionRef)) element = element.parentElement;
  const node = config.nodes.get(element?.id) ?? config.nodes.get(element?.dataset.motionRef);
  if (!node || element.closest('[hidden],[inert]')) return null;
  const screen = config.nodes.get(state.screen);
  if (!screen || node.end !== screen.end || (node.module !== screen.nodeId && node.domId !== state.screen)) return null;
  const { end,module,nodeId,domId,role } = node;
  const candidates = config.cases.filter((row) => row.screen === state.screen);
  const panels = candidates.filter((row) => row.evidenceType === 'variant-panel' && state.panels.includes(row.panelDomId));
  const selected = state.tabs.map((tab) => tab.id).sort().join(' ');
  const tabMatches = candidates.filter((row) => row.evidenceType !== 'variant-panel'
    && [...row.selectedTabs].sort().join(' ') === selected);
  const containing = panels.filter((row) => document.getElementById(row.panelDomId)?.contains(element));
  const exact = containing.length === 1 ? containing[0] : panels.length === 1 ? panels[0]
    : panels.length === 0 && tabMatches.length === 1 ? tabMatches[0] : null;
  if (!exact) return null;
  const sampleId = new URL(frame.src).pathname.split('/')[2];
  return {target:{end,module,nodeId,domId},role,screen:state.screen,caseId:exact.caseId,
    point,viewport:{width:frame.contentWindow.innerWidth,height:frame.contentWindow.innerHeight},
    sampleId, ...(stableRow !== null ? {rowKey:stableRow} : item?.dataset.rowIndex !== undefined ? {rowIndex:Number(item.dataset.rowIndex)} : {})};
}

export function createQaComments({ fields, config, focus, getFrame = () => fields.product }) {
  let location = null;
  const key = 'onepage-qa-draft:' + config.fingerprint;
  let rows = [];
  try {
    const draft = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(draft?.rows)) rows = draft.rows.filter((row) => typeof row?.text === 'string');
    if (typeof draft?.text === 'string') fields.comment.value = draft.text;
  } catch {}
  const panel = fields['comment-panel'];
  const toggle = fields['toggle-comments'];
  const closeButton = fields['close-comments'];
  const savedTabOrder = new Map();
  let dirty = Boolean(rows.length || fields.comment.value.trim());
  const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
  function refresh() {
    fields['comment-count'].textContent = rows.length;
    for (const control of panel.querySelectorAll('button,textarea,select,input,summary,a[href]')) {
      if (!isOpen()) {
        if (!savedTabOrder.has(control)) savedTabOrder.set(control,control.getAttribute('tabindex'));
        control.tabIndex = -1;
      } else if (savedTabOrder.has(control)) {
        const original = savedTabOrder.get(control);
        if (original === null) control.removeAttribute('tabindex');
        else control.setAttribute('tabindex',original);
        savedTabOrder.delete(control);
      }
    }
  }
  function setOpen(open) {
    toggle.setAttribute('aria-expanded',String(open));
    panel.setAttribute('aria-hidden',String(!open));
    refresh();
  }
  const open = () => setOpen(true);
  const close = () => setOpen(false);
  function dismiss() {
    toggle.focus();
    close();
  }
  toggle.addEventListener('click',()=>isOpen() ? dismiss() : (open(),closeButton.focus()));
  closeButton.addEventListener('click',dismiss);
  // Direct focus on the existing editor also reveals the drawer, including after a reload.
  panel.addEventListener('focusin',open);
  setOpen(dirty);
  function store() {
    dirty = Boolean(rows.length || fields.comment.value.trim());
    try {
      if (dirty) localStorage.setItem(key,JSON.stringify({rows,text:fields.comment.value}));
      else localStorage.removeItem(key);
    } catch {}
  }
  function listItem(row) {
    const li = document.createElement('li');
    li.textContent = (row.location?.target.domId ?? '未定位') + '：' + row.text;
    fields.notes.append(li);
  }
  rows.forEach(listItem);
  fields.comment.addEventListener('input',store);
  window.addEventListener('beforeunload',(event) => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });
  function setLocation(next) {
    location = next;
    fields.location.textContent = next ? next.target.domId + ' · ' + next.point.x.toFixed(1) + ', ' + next.point.y.toFixed(1) : '未定位';
  }
  fields.clear.addEventListener('click', () => setLocation(null));
  fields.comments.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = fields.comment.value.trim();
    if (!text) return;
    const frame = getFrame();
    const lang = config.languages ? frame.src.split('/').at(-1).split('.')[0] : undefined;
    if (config.siteRound) {
      const screen = frameState(frame)?.screen ?? null;
      const end = frameState(frame)?.end ?? null;
      const anchor = location?.screen === screen && location.target.end === end ? location : null;
      rows.push({ commentId:crypto.randomUUID(),version:config.siteRound,lang:lang ?? config.language,end,screen,location:anchor,text });
    } else rows.push(lang ? { text, location, lang } : { text, location });
    const language = lang ?? config.language;
    const active = sessionStorage.getItem('onepage-debug-active:' + config.fingerprint + ':' + language + ':main');
    const raw = document.getElementById('simulation')?.textContent.startsWith('自定义调试数据')
      ? sessionStorage.getItem('onepage-debug:' + config.fingerprint + ':' + language + ':' + active + ':main') : null;
    if (raw) {
      const text = JSON.stringify(JSON.parse(raw));
      let hash = 0x811c9dc5;
      for (let index = 0; index < text.length; index += 1) { hash ^= text.charCodeAt(index); hash = Math.imul(hash, 0x01000193); }
      rows.at(-1).debugDraftDigest = (hash >>> 0).toString(16).padStart(8,'0');
    }
    listItem(rows.at(-1));
    refresh();
    fields.comment.value = '';
    store();
    setLocation(null);
    focus();
  });
  fields.export.addEventListener('click', () => {
    const bundle = config.siteRound ? { schema:'onepage-xdsite-comments/v1',version:config.siteRound,fingerprint:config.fingerprint,comments:rows }
      : { schema:'onepage-d-comments/v1', base:config.base, fingerprint:config.fingerprint,
        located:rows.filter((row) => row.location && !row.debugDraftDigest), unlocated:rows.filter((row) => !row.location && !row.debugDraftDigest),
        debug:rows.filter((row) => row.debugDraftDigest) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type:'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = config.siteRound ? 'onepage-xdsite-comments.json' : 'onepage-d-comments.json';
    link.click();
    try { localStorage.removeItem(key); } catch {}
    dirty = false;
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return { setLocation,open,close,isOpen,refresh };
}
