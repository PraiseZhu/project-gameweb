import { auditExpectedIndicators, buildIndicatorExpectation } from './indicator-audit.mjs';
import { inspectIndicatorState } from './indicator-audit.mjs';

export function dataValue(value, path, rowIndex, owner) {
  if (!Array.isArray(path)) return undefined;
  return path.reduce((item, token) => {
    if (typeof token !== 'object' || token === null) return item != null && Object.hasOwn(item,token) ? item[token] : undefined;
    if (!Array.isArray(item)) return undefined;
    if (token.slotOf) return token.key == null ? item[token.index] : item.find((row) => dataValue(row,token.field) === token.key);
    return token.itemOf === owner && Number.isSafeInteger(rowIndex) && rowIndex >= 0 ? item[rowIndex] : undefined;
  }, value);
}

export async function auditDataPresentation({ page, context, end, config, sample, meta, add, enter, emptyNone }) {
  const expected = Object.entries(config.bindings).flatMap(([id, row]) => {
    if (!row.data || !['slots', 'list'].includes(row.data.kind)) return [];
    const rows = dataValue(sample.data, row.data.path);
    if (!Array.isArray(rows)) return [];
    const pager = Object.entries(config.bindings).find(([, item]) => item.pagination?.list === id);
    const language = ({'zh-CN':'zh_CN','zh-TW':'zh_TW',en:'en_US',ja:'ja_JP',ko:'ko_KR'})[config.language];
    const textReceivers = Object.entries(config.bindings).flatMap(([nodeId, binding]) => {
      const field = binding.fields?.field;
      const position = field?.path?.findIndex((token) => token?.itemOf) ?? -1;
      const owner = position >= 0 ? field.path[position].itemOf : null;
      if (field?.target !== 'text' || !owner || JSON.stringify(field.path.slice(0,position)) !== JSON.stringify(row.data.path)) return [];
      return [{id:nodeId, values:Object.fromEntries(rows.flatMap((_,index) => {
        const raw = dataValue(sample.data,field.path,index,owner);
        const value = raw && typeof raw === 'object' ? raw[language] : raw;
        return ['string','number'].includes(typeof value) ? [[index,String(value)]] : [];
      }))}];
    });
    return [{ id, kind: row.data.kind, slots: row.data.slots ?? [], count: rows.length,textReceivers, emptyNone: Boolean(emptyNone?.[id]),
      owner: pager?.[0], perPage: pager?.[1].pagination.perPage,
      indicators:(meta?.nodes??[]).filter(node=>node.end===end && node.singleIndicator && node.indicator?.owner===pager?.[0])
        .map(node=>node.domId) }];
  });
  const facts = await page.evaluate(({ expected, end, actions }) => expected.flatMap((expect) => {
    const list = document.getElementById(expect.id);
    if (list?.closest('[data-device]')?.dataset.device !== end) return [];
    const items = [...list.children].filter((item) => item.hasAttribute('data-carousel-item'));
    const visibleItems = items.filter((item) => !item.hidden && !item.inert);
    const owner = document.getElementById(expect.owner);
    const device = list.closest('[data-device]');
    const linked = (attr, ref) => [...device.querySelectorAll('[' + attr + ']')].filter((node) => node.getAttribute(attr) === ref);
    const empty = linked('data-empty-for', list.id).concat(owner ? linked('data-empty-for', owner.id) : []);
    const indicators = owner ? linked('data-ind-for', owner.id) : [];
    const pageCount = owner ? Math.ceil(expect.count / expect.perPage) : 0;
    const controls = Object.entries(actions).filter(([, action]) => ['next-page','previous-page'].includes(action.type) && action.targets.includes(expect.owner));
    const hiddenControls = controls.map(([id]) => {
      const button = document.getElementById(id);
      const style = button && getComputedStyle(button);
      return { id, hidden: Boolean(button?.hidden && button.inert && !button.checkVisibility()),
        disabled: Boolean(button?.disabled && button.getAttribute('aria-disabled') === 'true' && !button.hidden
          && (style?.filter === 'grayscale(1) brightness(0.7)' && Number(style.opacity) === .55 || (button.hasAttribute('data-authored-disabled')
            && button.querySelector('.disabled-arrow-art')?.checkVisibility({visibilityProperty:true}))) && style.cursor === 'not-allowed') };
    });
    const source = expected.find((row) => row.id === list.id)?.textReceivers ?? [];
    const text = visibleItems.flatMap((item) => source.flatMap(({id, values}) => {
      const index = Number(item.dataset.rowIndex ?? item.dataset.itemKey);
      if (!Number.isSafeInteger(index) || !Object.hasOwn(values,index)) return [];
      const matches = [item,...item.querySelectorAll('[id]')].filter((node) => {
        const hidden = node.closest('[hidden],[inert]');
        return node.id === id + '-' + index && (!hidden || !item.contains(hidden));
      });
      return matches.map((node) => ({id:node.id, expected:values[index], actual:node.textContent}));
    }));
    const ids = items.map(({ id }) => id);
    const structure = expect.kind === 'slots' ? JSON.stringify(ids) === JSON.stringify(expect.slots)
      : items.length === expect.count && new Set(ids).size === ids.length && ids.every(Boolean);
    const pagination = !owner || (visibleItems.length === Math.min(expect.count, expect.perPage)
      && (expect.count > 0
        ? empty.every((node) => node.hidden)
        : expect.emptyNone || empty.some((node) => !node.hidden && !node.inert && node.textContent.trim()
          && node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0))
      && expect.indicators.every(id=>indicators.filter(node=>node.id===id).length===1)
      && indicators.every((node) => {
        const children = [...node.children];
        const artwork = children.filter((child) => child.hasAttribute('data-carousel-design'));
        const proof=children.find(child=>child.matches('template[data-ind-art]'));
        const singles=children.filter(child=>child.hasAttribute('data-ind-active'));
        const controls = children.filter(child => !child.matches('[data-carousel-design],[data-ind-active],template'));
        const single = (expect.indicators.includes(node.id) || Boolean(proof)) && pageCount===1;
        return (!expect.indicators.includes(node.id) || Boolean(proof)) && node.hidden === (pageCount <= 1 && !single)
          && singles.length === (single ? 1 : 0)
          && singles.every(child=>{
            const rail=node.getBoundingClientRect(), box=child.getBoundingClientRect();
            return child.checkVisibility() && box.width>0 && box.height>0 && child.getAttribute('aria-hidden')==='true'
              && !child.matches('button,a,[tabindex]') && !child.querySelector('button,a,[tabindex]')
              && Math.abs(rail.left+rail.width/2-box.left-box.width/2)<1;
          })
          && artwork.length <= 1 && artwork.every((child) => child.hidden && child.inert && child.getAttribute('aria-hidden') === 'true')
          && controls.length === (pageCount > 1 ? pageCount : 0)
          && controls.every((child, index) => child.tagName === 'BUTTON' && !child.hidden && !child.inert
            && child.getBoundingClientRect().width > 0 && child.getBoundingClientRect().height > 0
            && child.dataset.carouselPage === String(index) && child.dataset.carouselTarget === owner.id);
      })
      && (pageCount === 0 ? hiddenControls.every(({ hidden }) => hidden)
        : pageCount === 1 ? hiddenControls.every(({ disabled }) => disabled)
        : controls.every(([id]) => {
          const button = document.getElementById(id);
          return button?.hidden === false && button.disabled === false && button.getAttribute('aria-disabled') !== 'true';
        })));
    return [{ id: expect.id, count: expect.count, actual: ids.length, active: visibleItems.length, pageCount,
      perPage: expect.perPage, owner: expect.owner, ids, hiddenControls, text, ok: structure && pagination && text.every((row) => row.expected === row.actual) }];
  }), { expected, end, actions: config.actions });
  for (const row of facts) {
    add('D09', row.id + ':presentation:' + sample.id, row.ok, row);
    if (row.pageCount > 1 && row.ok) {
      if (enter) await enter(row.owner);
      const paging = config?.bindings?.[row.owner]?.pagination;
      const expected = paging?.kind === 'panels' && Array.isArray(paging.panels) && paging.panels.length > 1
        ? buildIndicatorExpectation({ meta, config, end, owner: row.owner }) : null;
      for (const fact of await auditIndicators(page,row.owner,expected)) add('D08',fact.id+':indicator:'+sample.id,fact.ok,fact);
      const swipe = await auditTouchPages(page, context, row, expected);
      add('D08', row.owner + ':touch:' + sample.id, swipe.ok, swipe);
      if (swipe.clicks.length) add('D08', row.owner + ':drag-click:' + sample.id, swipe.clicks.every(Boolean), { prevented: swipe.clicks });
      if (swipe.roundtrip) add('D07', row.owner + ':state-roundtrip:' + sample.id, swipe.roundtrip.ok, swipe.roundtrip);
    }
  }
}

export async function auditIndicators(page, owner, expected = null) {
  if (expected) return await auditExpectedIndicators(page, owner, expected);
  const live = page.locator('.is-current [data-carousel-page][data-carousel-target="' + owner
    + '"]:visible:not([inert] *)');
  const snapshot = () => live.evaluateAll(nodes => nodes.map(node => ({
    id:node.closest('[data-ind-for]')?.id, index:Number(node.dataset.carouselPage),
    selected:node.getAttribute('aria-pressed') === 'true',
  })));
  const initial = await snapshot();
  if (!initial.length) return [];
  const active = initial.filter(row => row.selected);
  const results = [];
  async function click(index) {
    const button = live.and(page.locator('[data-carousel-page="' + index + '"]'));
    if (await button.count() !== 1) return null;
    const hit = await button.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return {x,y,ok:rect.width > 0 && rect.height > 0 && node.contains(document.elementFromPoint(x,y))};
    });
    if (hit.ok) await page.mouse.click(hit.x,hit.y);
    await page.locator('#' + owner + ' [data-moving-track]').first().waitFor({state:'detached'});
    return hit;
  }
  for (const target of initial) {
    const hit = await click(target.index);
    const selected = (await snapshot()).filter(row => row.selected).map(row => row.index);
    results.push({id:target.id,hit,selected,target:target.index,
      ok:active.length === 1 && Boolean(hit?.ok) && selected.length === 1 && selected[0] === target.index});
    if (active.length === 1 && selected[0] !== active[0].index) await click(active[0].index);
  }
  return [...Map.groupBy(results,row => row.id)].map(([id,steps]) => ({id,steps,ok:steps.every(step => step.ok)}));
}

export async function auditTouchPages(page, context, row, indicatorExpected = null) {
  const owner = page.locator('#' + row.owner);
  const box = await owner.boundingBox();
  if (!box || box.width < 64) return { ok: false, reason: '轮播无可滑动区域', clicks: [] };
  const {width,height} = page.viewportSize();
  const points = await owner.evaluate((node,{width,height}) => {
    const box = node.getBoundingClientRect();
    const x0=Math.max(0,box.left), x1=Math.min(width,box.right), y0=Math.max(0,box.top), y1=Math.min(height,box.bottom);
    for (const a of [.5,.3,.7]) for (const b of [.75,.65,.85]) {
      const y=y0+(y1-y0)*a, right=x0+(x1-x0)*b, left=x0+(x1-x0)*.2;
      const point=document.elementFromPoint(right,y);
      if (right-left>=45 && node.contains(point) && !point.closest('[data-scrollable],[data-onepage-ignore]')) return {left,right,y};
    }
    return null;
  },{width,height});
  if (!points) return { ok:false,reason:'触摸命中不足或被遮挡',clicks:[] };
  const {left,right,y}=points;
  const active = () => page.evaluate((ids) => ids.filter((id) => {
    const node = document.getElementById(id);
    return node && !node.closest('[inert],[hidden]');
  }), row.ids);
  const screen = await owner.evaluate((node) => node.closest('[data-screen]')?.id);
  const hit = await owner.evaluate((node, point) => node.contains(document.elementFromPoint(point.x, point.y)), { x: right, y });
  if (!hit || right - left < 45) return { ok: false, reason: '触摸命中不足或被遮挡', clicks: [] };
  const control = await page.locator('#' + screen).evaluate((node) => [...node.querySelectorAll('[data-action]')].flatMap((button) => {
    const box = button.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    return button.contains(document.elementFromPoint(x, y)) ? [{ id: button.id, x, y }] : [];
  })[0] ?? null);
  if (control) await page.evaluate((id) => {
    window.c3DragClicks = [];
    window.addEventListener('click', (event) => {
      if (event.detail > 0 && document.getElementById(id)?.contains(event.target)) {
        setTimeout(() => window.c3DragClicks.push(event.defaultPrevented), 0);
      }
    }, { capture: true });
  }, control.id);
  const session = await context.newCDPSession(page);
  const gesture = (type, x, atY = y) => session.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y:atY }] });
  const steps = [];
  let roundtrip;
  let vertical;
  try {
    await session.send('Emulation.setTouchEmulationEnabled',{enabled:true});
    const beforeVertical = await active();
    await gesture('touchStart',right);
    await gesture('touchMove',right - 8,y + 26);
    await gesture('touchEnd');
    const afterVertical = await active();
    vertical = { before:beforeVertical,after:afterVertical,ok:JSON.stringify(beforeVertical) === JSON.stringify(afterVertical) };
    for (let index = 1; index <= row.pageCount; index++) {
      await gesture('touchStart', right);
      await gesture('touchMove', (left + right) / 2);
      await gesture('touchMove', left);
      const early = await owner.locator('[data-moving-track]').count();
      await gesture('touchEnd');
      if (control) await page.mouse.click(control.x, control.y);
      const expectedPage = index % row.pageCount;
      const expected = row.ids.slice(expectedPage * row.perPage, (expectedPage + 1) * row.perPage);
      const track = await page.locator('#' + row.id + ' [data-moving-track]').count();
      const travel = track === 1 ? await page.locator('#' + row.id + ' [data-moving-track]').first().evaluate((node) => {
        const movement = node.getAnimations().find((animation) => animation.effect?.target === node);
        if (!movement) return null;
        movement.pause();
        const duration = movement.effect.getTiming().duration;
        const samples = [0,duration/2,duration-1].map((time) => {
          movement.currentTime = time;
          const track = node.getBoundingClientRect();
          const card = node.querySelector('[data-carousel-item]')?.getBoundingClientRect();
          return { x:track.x, offset:card ? card.x-track.x : null };
        });
        movement.finish();
        return {duration,samples,ok:duration === 420 && samples[0].x !== samples[1].x && samples[1].x !== samples[2].x
          && samples.every((row) => row.offset !== null && Math.abs(row.offset-samples[0].offset) < 1)};
      }) : null;
      await page.locator('#' + row.id + ' [data-moving-track]').first().waitFor({ state: 'detached' });
      const actual = await active();
      const stayed = await page.locator('#' + screen).evaluate((node) => node.classList.contains('is-current'));
      const indicator = indicatorExpected ? await inspectIndicatorState(page, row.owner, indicatorExpected, { panelIndex: expectedPage }) : null;
      steps.push({ expected, actual, early, track, travel, stayed, indicator,
        ok: stayed && early === 0 && track === 1 && travel?.ok && JSON.stringify(actual) === JSON.stringify(expected)
          && (!indicator || indicator.ok) });
      if (index === row.pageCount - 1 && expected.length && JSON.stringify(actual) === JSON.stringify(expected)) {
        const paired = await owner.evaluate((node) => [...document.querySelectorAll('[data-carousel]')].find((other) => other !== node
          && other.closest('[data-device]') !== node.closest('[data-device]') && other.dataset.carousel === node.dataset.carousel)?.id);
        if (paired) {
          const anchor = await page.locator('#' + expected[0]).getAttribute('data-item-key');
          const viewport = page.viewportSize();
          const currentEnd = await owner.evaluate((node) => node.closest('[data-device]').dataset.device);
          await page.setViewportSize({ width: currentEnd === 'mobile' ? 1025 : 1024, height: viewport.height });
          const peer = page.locator('#' + paired);
          await peer.waitFor({ state: 'visible' });
          const peerHasAnchor = await peer.evaluate((node, key) => [...node.querySelectorAll('[data-item-key]')].some((item) =>
            item.dataset.itemKey === key && !item.closest('[hidden],[inert]')), anchor);
          await page.setViewportSize(viewport);
          await owner.waitFor({ state: 'visible' });
          const restored = await active();
          const indicator = indicatorExpected ? await inspectIndicatorState(page, row.owner, indicatorExpected, { panelIndex: expectedPage }) : null;
          roundtrip = { anchor, peerHasAnchor, restored, expected, indicator,
            ok: Boolean(anchor) && peerHasAnchor && JSON.stringify(restored) === JSON.stringify(expected)
              && (!indicator || indicator.ok) };
        }
      }
    }
  } finally { await session.detach(); }
  const clicks = control ? await page.evaluate(() => window.c3DragClicks) : [];
  if (control && clicks.length !== steps.length) clicks.push(false);
  return { ok: vertical.ok && steps.every((step) => step.ok) && (!roundtrip || roundtrip.ok), steps, clicks, roundtrip, vertical };
}
