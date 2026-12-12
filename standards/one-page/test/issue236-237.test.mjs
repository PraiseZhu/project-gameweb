import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileOnePage } from '../../figma-naming/tool/src/onepage/compile.mjs';
import { applyAnswers } from '../src/apply-answers.mjs';
import { buildButtonQuestions, numberCards } from '../src/questions.mjs';
import { judgeFullscreenDialogs } from '../src/c-check/browser-audit.mjs';

const box = { x: 0, y: 0, width: 80, height: 20 };
function frame(id, name, children = []) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1920, height: 1080 }, children };
}
function btn(id, name) {
  return { id, name, type: 'INSTANCE', absoluteBoundingBox: box, children: [] };
}
function compileDoc(children, config = {}, modalChildren = []) {
  return compileOnePage({
    id: '1:2',
    name: '规范页',
    type: 'CANVAS',
    children: [
      frame('10:1', 'cn_pc', [
        frame('10:2', 'sec/1-首页', children),
        frame('10:5', 'modal/预约弹窗', [
          { id: 'm1bg', name: 'img/底板', type: 'RECTANGLE', absoluteBoundingBox: box },
          ...modalChildren,
        ]),
      ]),
    ],
  }, { config });
}

test('compile 接受 play-video 动作与合法 videos 配置', () => {
  const inv = compileDoc([btn('b1', 'hot/视频播放区域')], {
    bindings: { 'node:b1': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: 'https://cdn.xindong.com/pv.mp4' } },
  });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues?.slice(0, 3)));
  const node = inv.nodes.find((n) => n.id === 'b1');
  assert.equal(node.action.type, 'play-video');
  assert.equal(node.action.key, 'pv');
});

test('compile 拒绝缺 videos 配置或非法视频地址', () => {
  const missing = compileDoc([btn('b1', 'hot/视频播放区域')], {
    bindings: { 'node:b1': { action: { type: 'play-video', key: 'pv' } } },
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.issues.some((row) => row.code === 'VIDEO_CONFIG'));
  const bad = compileDoc([btn('b1', 'hot/视频播放区域')], {
    bindings: { 'node:b1': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: 'javascript:alert(1)' } },
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((row) => row.code === 'VIDEO_URL'));
});

test('compile 允许 videos 显式 null 占位（待公布）', () => {
  const inv = compileDoc([btn('b1', 'hot/视频播放区域')], {
    bindings: { 'node:b1': { action: { type: 'play-video', key: 'pv' } } },
    videos: { pv: { url: null } },
  });
  assert.equal(inv.ok, true, JSON.stringify(inv.issues?.slice(0, 3)));
});

test('compile 拒绝未知配置键 videos 之外的混入', () => {
  const inv = compileDoc([btn('b1', 'hot/视频播放区域')], { vidoes: {} });
  assert.equal(inv.ok, false);
  assert.ok(inv.issues.some((row) => row.code === 'CONFIG_KEY'));
});

test('B2 按钮卡提供关闭弹窗、切换选中、弹窗内播放视频选项', () => {
  const inventory = compileDoc([btn('b1', 'btn/关闭'), btn('b2', 'btn/勾选')]);
  const { questions } = { questions: numberCards(buildButtonQuestions({ pc: inventory }).questions) };
  const card = questions.find((item) => item.type === 'button-action');
  assert.ok(card, '需要按钮卡');
  const ids = card.options.map((opt) => opt.id);
  for (const wanted of ['close-modal', 'set-state', 'toggle-state', 'play-video']) {
    assert.ok(ids.includes(wanted), `缺选项 ${wanted}`);
  }
});

test('applyAnswers 把关闭弹窗/勾选/视频答案写进绑定与集中配置', () => {
  // #228 决办：弹窗内叫「关闭」的按钮由 compile 自动推断 close-modal，不出卡；
  // 非标名按钮（如 btn/返回）仍走答卡，目标按实例所在弹窗推导，不再吃答案里的 modal 参数。
  const inventory = compileDoc([btn('b2', 'btn/勾选框'), btn('b3', 'hot/视频播放区域')], {}, [btn('b1', 'btn/返回')]);
  const { questions } = { questions: numberCards(buildButtonQuestions({ pc: inventory }).questions) };
  const closeCard = questions.find((item) => item.object === 'btn/返回');
  const checkCard = questions.find((item) => item.object === 'btn/勾选框');
  const videoCard = questions.find((item) => item.object === 'hot/视频播放区域');
  const next = applyAnswers({
    config: {},
    questions,
    inventories: { pc: inventory },
    answers: [
      { id: closeCard.id, fingerprint: closeCard.fingerprint, value: { choice: 'close-modal', modal: 'modal/预约弹窗' } },
      { id: checkCard.id, fingerprint: checkCard.fingerprint, value: { choice: 'toggle-state', target: 'btn/勾选框', property: 'selected' } },
      { id: videoCard.id, fingerprint: videoCard.fingerprint, value: { choice: 'play-video', videoKey: 'pv', url: 'https://cdn.xindong.com/pv.mp4' } },
    ],
  });
  const closeKey = 'node:' + closeCard.locations[0].nodeId;
  assert.equal(next.bindings[closeKey].action.type, 'close-modal');
  assert.equal(next.bindings[closeKey].action.target, 'modal/预约弹窗');
  const checkKey = 'node:' + checkCard.locations[0].nodeId;
  assert.equal(next.bindings[checkKey].action.type, 'toggle-state');
  assert.equal(next.bindings[checkKey].action.property, 'selected');
  assert.equal(next.bindings[checkKey].action.value, undefined);
  const videoKey = 'node:' + videoCard.locations[0].nodeId;
  assert.equal(next.bindings[videoKey].action.type, 'play-video');
  assert.deepEqual(next.videos, { pv: { url: 'https://cdn.xindong.com/pv.mp4' } });
});

test('applyAnswers 拒绝 toggle-state 携带任何形式的 value（含 null/空串/数字）', () => {
  const inventory = compileDoc([btn('b2', 'btn/勾选框')]);
  const questions = numberCards(buildButtonQuestions({ pc: inventory }).questions);
  const checkCard = questions.find((item) => item.object === 'btn/勾选框');
  for (const bad of [null, '', 0, 'normal']) {
    assert.throws(() => applyAnswers({
      config: {}, questions, inventories: { pc: inventory },
      answers: [{ id: checkCard.id, fingerprint: checkCard.fingerprint,
        value: { choice: 'toggle-state', target: 'btn/勾选框', property: 'selected', value: bad } }],
    }), /toggle-state 不带 value/, `value=${JSON.stringify(bad)} 必须拒`);
  }
});

test('端到端：applyAnswers 生成的 toggle-state 绑定直接喂给 compile 能通过', () => {
  // 回归：compile 的 actionKeys/目标解析曾经不认识 toggle-state，
  // 答案生成的绑定在真稿 B2 重编译时被 ACTION_PARAMETER 批量阻断。
  // 这一例把 apply-answers 的输出原样喂回 compile，不再绕过编译层。
  const variantOn = { id: 'v-on', name: 'selected=highlight', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const variantOff = { id: 'v-off', name: 'selected=normal', type: 'COMPONENT', absoluteBoundingBox: box, children: [] };
  const componentSet = {
    id: 'set1', name: 'btn/勾选按钮', type: 'COMPONENT_SET', absoluteBoundingBox: box,
    children: [variantOn, variantOff],
    componentPropertyDefinitions: { selected: { type: 'VARIANT', variantOptions: ['highlight', 'normal'] } },
  };
  const checkBtn = { id: 'chk1', name: 'btn/勾选框', type: 'INSTANCE', absoluteBoundingBox: box, children: [], componentId: 'v-on' };
  const mkDoc = () => ({
    id: '1:2', name: '规范页', type: 'CANVAS',
    children: [
      frame('10:1', 'cn_pc', [frame('10:2', 'sec/1-首页', [checkBtn])]),
      componentSet,
    ],
  });
  // 未回答前的中间态：按钮还没绑动作，compile 报 ACTION_MISSING 是预期，
  // 不影响提问卡生成（答案落地后重编必须转绿，见下方断言）。
  const inventory = compileOnePage(mkDoc(), { config: {} });
  assert.ok(inventory.issues.every((row) => row.code === 'ACTION_MISSING'), JSON.stringify(inventory.issues));
  const questions = numberCards(buildButtonQuestions({ pc: inventory }).questions);
  const checkCard = questions.find((item) => item.object === 'btn/勾选框');
  assert.ok(checkCard, '需要按钮卡');
  const answered = applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: checkCard.id, fingerprint: checkCard.fingerprint,
      value: { choice: 'toggle-state', target: 'btn/勾选框', property: 'selected' } }],
  });
  // 关键：答案生成的 bindings 原样回炉 compile，必须编译通过且动作归一化
  const recompiled = compileOnePage(mkDoc(), { config: answered });
  assert.equal(recompiled.ok, true, JSON.stringify(recompiled.issues?.slice(0, 5)));
  const node = recompiled.nodes.find((n) => n.id === 'chk1');
  assert.equal(node.action.type, 'toggle-state');
  assert.equal(node.action.targets.length, 1);
  assert.equal(node.action.value, undefined);
});

test('applyAnswers 拒绝缺参的关闭弹窗/勾选/视频答案', () => {
  const inventory = compileDoc([btn('b3', 'hot/视频播放区域')], {}, [btn('b1', 'btn/返回')]);
  const { questions } = { questions: numberCards(buildButtonQuestions({ pc: inventory }).questions) };
  const closeCard = questions.find((item) => item.object === 'btn/返回');
  const videoCard = questions.find((item) => item.object === 'hot/视频播放区域');
  // 按钮不在任何弹窗里却答 close-modal：推导不出目标弹窗，必须拒绝
  const orphanInv = compileDoc([btn('b9', 'btn/返回')]);
  const orphanQ = numberCards(buildButtonQuestions({ pc: orphanInv }).questions);
  const orphanCard = orphanQ.find((item) => item.object === 'btn/返回');
  assert.throws(() => applyAnswers({
    config: {}, questions: orphanQ, inventories: { pc: orphanInv },
    answers: [{ id: orphanCard.id, fingerprint: orphanCard.fingerprint, value: { choice: 'close-modal' } }],
  }), /需要所在弹窗/);
  assert.throws(() => applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: videoCard.id, fingerprint: videoCard.fingerprint, value: { choice: 'play-video', videoKey: '  ' } }],
  }), /videoKey/);
  assert.throws(() => applyAnswers({
    config: {}, questions, inventories: { pc: inventory },
    answers: [{ id: videoCard.id, fingerprint: videoCard.fingerprint, value: { choice: 'play-video', videoKey: 'pv', url: 'http://localhost:8080/x.mp4' } }],
  }), /测试地址/);
});

test('C3 门禁拒绝遮罩颜色不对或未覆盖视口的弹窗', () => {
  const groups = [{ end: 'pc', screenId: 's1', variant: '', targets: [
    { scope: 'modal:a', targetNodeId: 'a', needsClose: false, needsScrim: true, openers: ['open-a'] },
  ] }];
  const sound = { domFullscreen: true, metaFullscreen: true, scrim: true, alpha: 0.6, scrimCovers: true, close: false, anchored: true, contentStayed: true, contentPosition: { ok: true }, openerFocus: { 'open-a': true } };
  assert.equal(judgeFullscreenDialogs(groups, [{ end: 'pc', scope: 'modal:a', targetNodeId: 'a', ...sound }]).ok, true);
  const wrongColor = judgeFullscreenDialogs(groups, [{ end: 'pc', scope: 'modal:a', targetNodeId: 'a', ...sound, alpha: 0.7 }]);
  assert.equal(wrongColor.ok, false);
  assert.ok(wrongColor.failures.includes('a:scrim'));
  const noCover = judgeFullscreenDialogs(groups, [{ end: 'pc', scope: 'modal:a', targetNodeId: 'a', ...sound, scrimCovers: false }]);
  assert.equal(noCover.ok, false);
  assert.ok(noCover.failures.includes('a:scrim-cover'));
});

test('C3 门禁拒绝弹窗内容中心偏移（issue #236）', () => {
  const groups = [{ end: 'pc', screenId: 's1', variant: '', targets: [
    { scope: 'modal:a', targetNodeId: 'a', needsClose: false, needsScrim: true, openers: ['open-a'] },
  ] }];
  const sound = { domFullscreen: true, metaFullscreen: true, scrim: true, alpha: 0.6, scrimCovers: true, close: false, anchored: true, contentStayed: true, contentPosition: { ok: true }, openerFocus: { 'open-a': true } };
  const drifted = judgeFullscreenDialogs(groups, [{ end: 'pc', scope: 'modal:a', targetNodeId: 'a', ...sound, contentPosition: { ok: false, centerDrift: 212.5 } }]);
  assert.equal(drifted.ok, false);
  assert.ok(drifted.failures.includes('a:position'));
});

test('渲染层契约：非全屏弹窗有 overlay-layout 尺寸容器、统一 60% 遮罩、sr-only 类', () => {
  const source = readFileSync(new URL('../src/c-page-render.mjs', import.meta.url), 'utf8');
  assert.match(source, /\.overlay\{[^}]*background:rgba\(0,0,0,\.6\)/);
  assert.match(source, /--overlay-width/);
  assert.match(source, /\.sr-only\{/);
  assert.doesNotMatch(source, /data-overlay-scrim/);
  assert.match(source, /<div class="overlay-content" data-overlay-content><div class="overlay-layout">/);
});

test('运行时契约：play-video 弹窗内播放、缺值占位提示、不跳外链', () => {
  const source = readFileSync(new URL('../src/c-page-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /case 'play-video'/);
  assert.match(source, /data-video-inline/);
  assert.match(source, /config\.videos/);
  // 播放失败或缺值时走占位提示，不允许 window.open
  const videoCase = source.slice(source.indexOf("case 'play-video'"), source.indexOf("case 'show-target'"));
  assert.doesNotMatch(videoCase, /window\.open/);
});
