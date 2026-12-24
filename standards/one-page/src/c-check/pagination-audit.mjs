import { pixelScope } from './pixel-scope.mjs';
import { dataValue } from './data-presentation.mjs';

export function requiredTouchPaging(meta, config, samples) {
  return Object.entries(config?.bindings ?? {}).flatMap(([owner, binding]) => {
    const paging = binding.pagination;
    const trace = meta.nodes.find((row) => row.domId === owner);
    if (!paging || !trace || meta.tabBindings.some((row) => row.end === trace.end && row.switch.id === trace.nodeId)) return [];
    const list = config.bindings[paging.list]?.data;
    if (paging.panels?.length > 1) {
      const variant = pixelScope(meta).find((row) => row.activator?.kind === 'pagination' && row.activator.owner === owner);
      return [{ owner, sampleId:variant ? 'variant:' + variant.caseId : '@initial' }];
    }
    if (!list?.path || !Number.isSafeInteger(paging.perPage)) return [];
    return (samples ?? []).filter((sample) => sample.testData === true && sample.state === 'success' && sample.expected !== 'reject'
      && (!sample.coverage?.ends || Object.hasOwn(sample.coverage.ends, trace.end))
      && dataValue(sample.data,list.path)?.length > paging.perPage).map((sample) => ({ owner,sampleId:sample.id }));
  });
}

export function pagingCases(meta, config, end) {
  const result = [];
  const nodes = new Map(meta.nodes.map((node) => [node.domId, node]));
  for (const state of pixelScope(meta).filter((item) => item.screen.end === end)) {
    const present = (node) => node && node.end === end && (!node.module || node.module === state.screen.nodeId)
      && !state.hiddenPanels.some((panel) => node.ancestors?.includes(panel));
    for (const [owner, row] of Object.entries(config?.bindings ?? {})) {
      if (!row.pagination || !present(nodes.get(owner))) continue;
      const controls = Object.entries(config?.actions ?? {}).filter(([id, action]) => present(nodes.get(id))
        && ['next-page','previous-page'].includes(action.type) && action.targets.includes(owner));
      if (controls.length) result.push({ state, owner, paging: row.pagination, controls });
    }
  }
  return result;
}

export const pagingKey = ({ end, screen, caseId, sampleId, owner, actionId }) => [end, screen, caseId, sampleId, owner, actionId].join(':');

export function requiredPaging(meta, config, samples) {
  return meta.ends.flatMap((end) => pagingCases(meta, config, end).flatMap(({ state, owner, controls }) =>
    ['@initial', ...samples.filter((sample) => !sample.ends || sample.ends.includes(end)).map((sample) => sample.id)].flatMap((sampleId) =>
      controls.map(([actionId]) => ({ end, screen:state.screen.domId, caseId:state.caseId, sampleId, owner, actionId })))));
}

export function hasPagingResult(rows, scope) {
  return rows.some((row) => {
    if (row.check !== 'D08' || row.status !== 'pass' || !row.detail || pagingKey(row.detail) !== pagingKey(scope)) return false;
    const { pages, hidden, disabled, unchanged, steps } = row.detail;
    return Number.isSafeInteger(pages) && pages >= 0 && (pages === 0
      ? row.target === pagingKey(scope) + ':pagination-hidden' && hidden === true
      : pages === 1 ? row.target === pagingKey(scope) + ':pagination-disabled' && disabled === true && unchanged === true
      : row.target === pagingKey(scope) + ':pagination-action' && Array.isArray(steps) && steps.length === pages
        && steps.every((step) => step.ok && step.hit?.ok && JSON.stringify(step.expected) === JSON.stringify(step.actual)));
  });
}

export async function observeIndicatorCount(page,owner,expected,pages) {
  return page.evaluate(({owner,expected,pages})=>{
    const visible=node=>node.checkVisibility() && !node.closest('[hidden],[inert]');
    const box=node=>node.getBoundingClientRect();
    const tracks=expected.map(({domId,ind})=>{
      const track=document.getElementById(domId);
      if (!track || track.getAttribute('data-ind-for')!==owner) return {domId,ok:false};
      if (ind==='segment') {
        if (track.hidden || track.closest('[hidden],[inert]')) return {domId,hidden:true,ok:true};
        const segment=track;
        if (pages===1) return {domId,segment:true,active:segment.hasAttribute('data-carousel-segment-selected'),
          ok:visible(segment) && box(segment).width>0 && box(segment).height>0 && !segment.matches('button,a,[tabindex]')};
        return {domId,segment:true,active:segment.getAttribute('aria-pressed')==='true',
          ok:pages>1 && segment.matches('button[data-carousel-page]') && visible(segment) && box(segment).width>0 && box(segment).height>0};
      }
      const singles=[...track.querySelectorAll(':scope > [data-ind-active]')];
      const controls=[...track.querySelectorAll(':scope > button[data-carousel-page]')];
      const armed=controls.filter(node=>node.getAttribute('aria-pressed')==='true');
      const artwork=track.querySelector(':scope > [data-carousel-design]:not([hidden])');
      if (pages===0) return {domId,ok:track.hidden && track.inert && !visible(track) && !artwork && !singles.length && !controls.length};
      if (pages===1) {
        const single=singles[0], a=box(track), b=single && box(single);
        return {domId,ok:visible(track) && singles.length===1 && Boolean(b && visible(single)
          && b.width>0 && Math.abs(b.height-a.height)<1 && Math.abs(a.x+a.width/2-b.x-b.width/2)<1
          && !single.matches('button,a,[tabindex]') && !single.querySelector('button,a,[tabindex]'))
          && !artwork && !controls.length};
      }
      return {domId,ok:visible(track) && !singles.length && !artwork && controls.length===pages && armed.length===1
        && controls.every((node,index)=>visible(node) && node.dataset.carouselPage===String(index)
          && node.dataset.carouselTarget===owner && box(node).width>0 && box(node).height>0)};
    });
    const segments=tracks.filter(row=>row.segment);
    return {pages,tracks,ok:tracks.length>0 && tracks.every(row=>row.ok) && (!segments.length
      || segments.length===pages && segments.filter(row=>row.active).length===1)};
  },{owner,expected,pages});
}

export async function activateCarouselPanel(page, ownerId, targetPanelId, config, hitTarget) {
  if (!ownerId || !targetPanelId) return false;
  const visiblePanel = (id) => page.evaluate((panelId) => {
    const node = document.getElementById(panelId);
    return Boolean(node && node.checkVisibility() && !node.closest('[hidden],[inert]'));
  }, id);
  if (await visiblePanel(targetPanelId)) return true;
  const paging = config?.bindings?.[ownerId]?.pagination;
  const panels = await page.evaluate(({ ownerId, listId, declared }) => {
    const list = listId ? document.getElementById(listId) : null;
    const items = list
      ? [...list.children].filter((node) => node.tagName !== 'TEMPLATE' && node.hasAttribute('data-carousel-item'))
      : [...(document.getElementById(ownerId)?.querySelectorAll('[data-carousel-item]') ?? [])];
    const ids = items.map((node) => node.id).filter(Boolean);
    return ids.length ? ids : (Array.isArray(declared) ? declared : []);
  }, { ownerId, listId: paging?.list ?? null, declared: paging?.panels ?? null });
  const targetIndex = panels.indexOf(targetPanelId);
  if (targetIndex < 0) return false;
  const size = paging?.list && Number.isSafeInteger(paging.perPage) && paging.perPage >= 1 ? paging.perPage : 1;
  const targetPage = Math.floor(targetIndex / size);
  const waitTrack = () => page.waitForFunction(() => !document.querySelector('[data-moving-track]'), undefined, { timeout: 3000 }).catch(() => {});
  const indicator = await page.evaluate(({ ownerId, targetPage }) => {
    const nodes = [...document.querySelectorAll('button[data-carousel-target="' + CSS.escape(ownerId)
      + '"][data-carousel-page="' + targetPage + '"]')]
      .filter((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'));
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) continue;
      const x = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
      const y = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
      const hit = document.elementFromPoint(x, y);
      if (node.contains(hit)) return { ok: true, x, y };
      // 指示条节点被样式标为 pointer-events:none 时，真实指针落在其宿主上；
      // 仅当无弹层遮挡且命中点仍在该 owner 轮播/指示器容器内（非无关覆盖物）时，
      // 才经节点自身派发 click 走运行时同一点击入口。
      const carousel = document.getElementById(ownerId);
      const indicatorHost = node.closest('[data-ind-for]');
      const related = (element) => Boolean(element && (
        (carousel && (carousel === element || carousel.contains(element) || element.contains(carousel)))
        || (indicatorHost && (indicatorHost === element || indicatorHost.contains(element)))
      ));
      if (getComputedStyle(node).pointerEvents === 'none'
        && !document.querySelector('[data-overlay]:not([hidden])') && related(hit)) {
        node.click();
        return { ok: true, dispatched: true };
      }
    }
    return { ok: false };
  }, { ownerId, targetPage });
  if (indicator.ok) {
    if (!indicator.dispatched) await page.mouse.click(indicator.x, indicator.y);
    await waitTrack();
    if (await visiblePanel(targetPanelId)) return true;
  }
  const actions = Object.entries(config?.actions ?? {});
  const visibleControl = async (id) => {
    const locator = page.locator('#' + id);
    return await locator.count() === 1 && await locator.evaluate((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'));
  };
  for (let step = 0; step < panels.length; step++) {
    if (await visiblePanel(targetPanelId)) return true;
    let controlId = null;
    for (const type of ['next-page', 'previous-page']) {
      for (const [id, action] of actions) {
        if (action?.type !== type || !(action.targets ?? []).includes(ownerId)) continue;
        if (await visibleControl(id)) { controlId = id; break; }
      }
      if (controlId) break;
    }
    if (!controlId) break;
    const hit = await hitTarget(page, '#' + controlId);
    if (!hit?.ok) break;
    await page.mouse.click(hit.x, hit.y);
    await waitTrack();
  }
  return visiblePanel(targetPanelId);
}

export async function auditPaging(page, { meta, config, end, sampleId = '@initial', enter, hitTarget, add }) {
  for (const { state, owner, paging, controls } of pagingCases(meta, config, end)) {
    const scope = { end, screen: state.screen.domId, caseId: state.caseId, sampleId, owner };
    try {
      await enter(state);
      const target = page.locator('#' + owner);
      if (!await target.count() || !await target.evaluate((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'))) throw Error('分页容器在该状态不可用');
      const list = paging.list && page.locator('#' + paging.list);
      if (list && await list.count() !== 1) throw Error('分页列表未绑定实际对象');
      const ids = list ? await list.locator(':scope > [data-carousel-item]').evaluateAll((nodes) => nodes.map((node) => node.id)) : paging.panels ?? [];
      const size = list ? paging.perPage : 1;
      if (!Number.isSafeInteger(size) || size < 1 || ids.some((id) => !id) || new Set(ids).size !== ids.length) throw Error('实际分页项目无唯一标识');
      const pages = Math.ceil(ids.length / size);
      const expected=meta.nodes.filter(row=>row.end===end && row.module===state.screen.nodeId && row.indicator?.owner===owner
        && row.indicator.mode==='interactive' && !state.hiddenPanels.some(panel=>row.ancestors?.includes(panel)));
      const known=expected.filter(row=>row.singleIndicator || row.indicator.segment)
        .map(row=>({domId:row.domId,ind:row.indicator.segment?'segment':'track'}));
      if (known.length) {
        const indicators=await observeIndicatorCount(page,owner,known,pages);
        add('D08',[end,state.screen.domId,state.caseId,sampleId,owner,'indicator-count'].join(':'),indicators.ok,indicators);
      }
      const visible = () => page.evaluate((ids) => ids.filter((id) => {
        const node = document.getElementById(id);
        return node?.checkVisibility() && !node.closest('[hidden],[inert]');
      }), ids);
      for (const [actionId, action] of controls) {
        const detail = { ...scope, actionId, pages };
        const control = page.locator('#' + actionId);
        if (pages === 0) {
          const hidden = await control.count() === 1 && await control.evaluate((node) => node.hidden && node.inert && !node.checkVisibility());
          add('D08', pagingKey(detail) + ':pagination-hidden', hidden, { ...detail, hidden });
          continue;
        }
        if (pages === 1) {
          const disabled = await control.count() === 1 && await control.evaluate((node) => {
            const style = getComputedStyle(node);
            return node instanceof HTMLButtonElement && node.disabled && node.getAttribute('aria-disabled') === 'true'
              && node.checkVisibility() && !node.closest('[hidden],[inert]') && (style.filter === 'grayscale(1) brightness(0.7)' && Number(style.opacity) === .55 || (node.hasAttribute('data-authored-disabled')
                && node.querySelector('.disabled-arrow-art')?.checkVisibility({visibilityProperty:true})))
              && style.cursor === 'not-allowed';
          });
          const hit = disabled && await hitTarget(page,'#' + actionId);
          const before = await visible();
          if (hit?.ok) {
            await page.mouse.click(hit.x,hit.y);
            await control.evaluate((node) => node.focus());
            await page.keyboard.press('Enter');
            await page.keyboard.press('Space');
          }
          const unchanged = JSON.stringify(before) === JSON.stringify(await visible());
          add('D08', pagingKey(detail) + ':pagination-disabled', disabled && hit?.ok && unchanged,
            { ...detail, disabled, unchanged, hit });
          continue;
        }
        const steps = [];
        const hostPanelId = await page.locator('#' + actionId).evaluate((node) => node.closest('[data-carousel-item]')?.id ?? null)
          .then((id) => id && ids.includes(id) ? id : (state.panel?.domId && ids.includes(state.panel.domId) ? state.panel.domId : ids[0]))
          .catch(() => state.panel?.domId && ids.includes(state.panel.domId) ? state.panel.domId : ids[0]);
        const hostShown = await page.evaluate((panelId) => {
          const node = document.getElementById(panelId);
          return Boolean(node && node.checkVisibility() && !node.closest('[hidden],[inert]'));
        }, hostPanelId);
        if (!hostShown) await activateCarouselPanel(page, owner, hostPanelId, config, hitTarget);
        const visibleAction = async (id) => {
          const locator = page.locator('#' + id);
          return await locator.count() === 1 && await locator.evaluate((node) => node.checkVisibility() && !node.closest('[hidden],[inert]'));
        };
        for (let step = 0; step < pages; step++) {
          const before = await visible();
          const index = Math.floor(ids.indexOf(before[0]) / size);
          const next = (index + pages + (action.type === 'next-page' ? 1 : -1)) % pages;
          const expected = ids.slice(next * size, (next + 1) * size);
          let stepControlId = actionId;
          if (step > 0 && !await visibleAction(actionId)) {
            stepControlId = null;
            for (const [candidate, candidateAction] of Object.entries(config?.actions ?? {})) {
              if (candidateAction.type !== action.type || !(candidateAction.targets ?? []).includes(owner)) continue;
              if (await visibleAction(candidate)) { stepControlId = candidate; break; }
            }
          }
          const hit = stepControlId && await page.locator('#' + stepControlId).count() === 1
            ? await hitTarget(page, '#' + stepControlId) : { ok: false };
          if (hit.ok) await page.mouse.click(hit.x, hit.y);
          await page.waitForFunction(() => !document.querySelector('[data-moving-track]'), undefined, { timeout: 3000 });
          const actual = await visible();
          const ok = index >= 0 && JSON.stringify(before) === JSON.stringify(ids.slice(index * size, (index + 1) * size))
            && hit.ok && JSON.stringify(actual) === JSON.stringify(expected);
          steps.push({ index, next, expected, actual, hit, ok, controlId: stepControlId });
          if (!ok) break;
        }
        add('D08', pagingKey(detail) + ':pagination-action', steps.length === pages && steps.every((step) => step.ok), { ...detail, steps });
      }
    } catch (error) {
      for (const [actionId] of controls) {
        const detail = { ...scope, actionId };
        add('D08', pagingKey(detail) + ':pagination-unavailable', false, { ...detail, reason: error.message });
      }
    }
  }
}
