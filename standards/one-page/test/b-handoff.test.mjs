import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { symlinkProbe } from './helpers/symlink.mjs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { pillowPython } from './helpers/python.mjs';
import { runBHandoff } from '../src/b-handoff.mjs';
import { runCAssets } from '../src/c-assets.mjs';
import { fingerprintOf } from '../src/questions.mjs';
import { runAScope } from '../src/a-scope.mjs';
import { runBExtract } from '../src/b-extract.mjs';
import { runBSupplement as runBSupplementRaw } from '../src/b-supplement.mjs';
import { runBAnswer as runBAnswerRaw } from '../src/b-answer.mjs';
import { projectConfigPath, writeProjectConfigAtomic } from '../src/project-config.mjs';
import { byteDigest, checkHandoff, endFile, HANDOFF_CONSUMER, PACK_FILES, STAGE_FILE } from '../src/handoff-check.mjs';
import { checkEntry, buildStageRecord } from '../src/stage-record.mjs';
import { sha256Hex } from '../src/canonical.mjs';
import { indexVisualFingerprints } from '../src/visual-fingerprint.mjs';
import { validateOnePageData } from '../../figma-naming/tool/src/onepage/compile.mjs';

const ISOLATED_FONT_DISCOVERY = Object.freeze({ directories: [] });
const runBSupplement = (options = {}) => runBSupplementRaw({ fontDiscovery: ISOLATED_FONT_DISCOVERY, ...options });
const runBAnswer = (options = {}) => runBAnswerRaw({ fontDiscovery: ISOLATED_FONT_DISCOVERY, ...options });

const fileKey = 'TESTFILEKEY';
const tokenValue = 'b3-fixture-token';
const nodeId = '1:2';
const ttfFont = { family: 'Noto Sans SC', format: 'ttf', characters: '首页', license: 'SIL OFL 1.1',
  url: new URL('../../../skills/torchlight-web/fonts/NotoSansSC-VF.ttf', import.meta.url) };
const staticOtf = { family: 'One Page Fixture', format: 'otf', characters: '首页金币A', license: 'Public domain geometric fixtures for testing.',
  url: new URL('./fixtures/fonts/one-page-static.otf', import.meta.url) };
const json = (path) => JSON.parse(readFileSync(path));
const write = (path, value) => writeFileSync(path, JSON.stringify(value) + '\n');
const bin = (name) => fileURLToPath(new URL('../bin/' + name + '.mjs', import.meta.url));
const cli = (name, args) => JSON.parse(execFileSync(process.execPath, [bin(name), ...args], { encoding: 'utf8', env: { ...process.env, ONEPAGE_FONT_DIRS: '' } }));

function frame(id, name, children = [], props = {}) {
  return { id, name, type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 800, height: 600 }, children, ...props };
}

function design(end, index, dynamic, localized, { family, characters }) {
  const list = frame(index + ':8', 'list/奖励列表@data=list:rewards', [frame(index + ':9', 'item/条目@template', [
    frame(index + ':10', '标题@field=title.cn', [], { type: 'TEXT', characters: '金币', style: { fontFamily: 'Noto Sans SC', fontWeight: 400 } }),
  ])], { layoutMode: 'VERTICAL' });
  return frame(index + ':1', 'cn_' + end, [frame(index + ':2', 'sec/1-首页', [
    frame(index + ':3', 'img/背景', [], { fills: [{ type: 'IMAGE', imageRef: 'golden-image' }] }),
    frame(index + ':4', '文案', [], { type: 'TEXT', characters, style: { fontFamily: family, fontWeight: 400 } }),
    frame(index + ':5', 'btn/活动@link=event'),
    ...(localized ? [frame(index + ':6', '英文栏目', [], { type: 'TEXT', characters: 'NEWS', style: { fontFamily: 'Bebas Neue', fontWeight: 400 } })] : []),
    ...(dynamic ? [frame(index + ':7', 'switch/轮播', [list, frame(index + ':12', 'grp/暂无内容@part=empty')]), frame(index + ':11', 'grp/状态@show=enabled', [], { visible: false })] : []),
  ])]);
}

async function golden(root, { platform = 'pc', languages = 'cn', dynamic = false, translations = null, discoveryFont = null, confirmation = {} } = {}) {
  const localized = languages !== 'cn';
  const fontFixture = discoveryFont || ttfFont;
  const document = { id: nodeId, name: '规范页', type: 'CANVAS', children: [design('pc', 10, dynamic, localized, fontFixture), ...(platform === 'pc+mobile' ? [design('mobile', 20, dynamic, localized, fontFixture)] : [])] };
  const body = { version: '1234', nodes: { [nodeId]: { document } } };
  const fetchImpl = async () => ({ ok: true, json: async () => body });
  const options = { url: 'https://www.figma.com/design/TESTFILEKEY/name?node-id=1-2', languages, baseLanguage: 'cn', platform, runRoot: root, tokenValue, fetchImpl };
  const draft = await runAScope(options);
  assert.equal(draft.ok, true, draft.message);
  const { runDir } = draft;
  const scope = await runAScope({ ...options, runDir, shownFp: draft.fingerprintPrefix, confirmQuote: '确认，按这个范围做', confirmSource: 'cindy-card' });
  assert.equal(scope.ok, true, scope.message);
  const b1 = await runBExtract({ runRoot: root, runDir, tokenValue, fetchImpl });
  assert.equal(b1.ok, true, JSON.stringify(b1.problems));
  const font = readFileSync(fontFixture.url);
  const configPath = projectConfigPath(root, fileKey, nodeId);
  const fontPath = join(configPath, '..', 'gold.ttf');
  const digest = byteDigest(font);
  if (discoveryFont) {
    const { family, format, license, characters } = discoveryFont;
    const evidence = '测试确认原件可商用并可随网页再分发';
    const library = join(root, 'fonts-library');
    const directory = join(root, 'scan', 'EagleApp');
    mkdirSync(directory, { recursive: true });
    const origin = join(directory, 'not-the-family-name.' + format);
    writeFileSync(origin, font);
    const previous = process.env.ONEPAGE_FONT_DIRS;
    process.env.ONEPAGE_FONT_DIRS = join(root, 'scan');
    try {
      const before = await runBSupplement({ runRoot: root, runDir, tokenValue, fontDiscovery: { directories: [join(root, 'scan')] } });
      assert.equal(before.result, 'needs-input');
      const [card] = json(before.questionsPath).filter((item) => item.type === 'font-candidates');
      assert.ok(card);
      assert.deepEqual(card.options.map(({ id }) => id), [digest]);
      const { identity } = card.options[0];
      assert.equal(identity.family, family);
      assert.equal(identity.container, format);
      if (format === 'otf') {
        assert.equal(identity.variable, false);
        assert.equal(identity.weight, 400);
      }
      for (const name of ['registry.json', 'files', 'licenses']) assert.equal(existsSync(join(library, name)), false);
      const answersValue = [{ id: card.id, fingerprint: card.fingerprint, value: {
        confirmed: [{ id: digest, license, evidence }],
      } }];
      const answered = await runBAnswer({ runRoot: root, runDir, tokenValue, answersValue,
        ...confirmation, fontDiscovery: { directories: [join(root, 'scan')] } });
      assert.equal(answered.ok, true, JSON.stringify(answered));
      const { version, entries } = json(join(library, 'registry.json'));
      assert.equal(version, 1);
      assert.equal(entries.length, 1);
      const [entry] = entries;
      assert.equal(entry.sha256, digest);
      assert.deepEqual(entry.identity, identity);
      assert.equal(entry.licenseStatus, 'commercial-confirmed');
      assert.equal(entry.license, license);
      assert.equal(entry.evidence, evidence);
      const original = join(library, entry.file);
      const permission = join(library, entry.licenseFile);
      assert.deepEqual(readdirSync(join(library, 'files')).map((name) => 'files/' + name), [entry.file]);
      assert.deepEqual(readdirSync(join(library, 'licenses')).map((name) => 'licenses/' + name), [entry.licenseFile]);
      assert.equal(existsSync(join(library, '.registry-lock')), false);
      assert.ok(lstatSync(original).isFile());
      assert.notEqual(lstatSync(original).ino, lstatSync(origin).ino);
      assert.deepEqual(readFileSync(original), font);
      assert.equal(readFileSync(permission, 'utf8'), license);
      renameSync(join(root, 'scan'), join(root, 'disconnected-scan'));
      assert.equal(existsSync(origin), false);
      process.env.ONEPAGE_FONT_DIRS = '';
      const localCopies = join(configPath, '..', '.font-library');
      renameSync(localCopies, join(root, 'disconnected-project-fonts'));
      writeProjectConfigAtomic(configPath, {});
      if (format === 'otf') {
        for (const [path, originalBytes, changedBytes] of [
          [original, font, Buffer.concat([font, Buffer.from([0])])],
          [permission, Buffer.from(license), Buffer.from('仅限内部使用')],
        ]) {
          writeFileSync(path, changedBytes);
          try {
            const refused = await runBSupplement({ runRoot: root, runDir, tokenValue, fontDiscovery: { directories: [] } });
            assert.equal(refused.result, 'needs-input');
            assert.ok(json(refused.problemsPath).some(({ code }) => code === 'FONT_UNSET'));
            assert.ok(json(refused.questionsPath).every(({ type }) => type !== 'font-candidates'));
            assert.equal(existsSync(localCopies), false);
          } finally {
            writeFileSync(path, originalBytes);
          }
        }
      }
      const b2 = await runBSupplement({ runRoot: root, runDir, tokenValue, fontDiscovery: { directories: [] } });
      assert.equal(b2.ok, true, JSON.stringify(b2));
      assert.equal(b2.result, 'pass');
      assert.deepEqual(json(b2.questionsPath), []);
      const supplement = json(b2.supplementPath);
      const { faces, problems } = json(supplement.artifacts.fontAudit.path);
      assert.deepEqual(problems, []);
      assert.equal(faces.length, 1);
      assert.equal(faces[0].key, family + '/400');
      assert.ok(faces[0].locations.some((location) => location.characters === characters));
      assert.deepEqual(faces[0].langs.cn, { family, weight: identity.weight, axes: identity.axes, digest,
        resource: 'library-' + digest, licenseReview: { status: 'confirmed', hasEvidence: true } });
      const [fontInput] = json(b2.stagePath).inputs.filter(({ kind }) => kind === 'font-file');
      assert.equal(fontInput.digest, digest);
      assert.deepEqual(readFileSync(fontInput.path), font);
      assert.equal(lstatSync(fontInput.path).isFile(), true);
      return { runDir, configPath, font, digest, evidence, b2, body, before, answered, answersValue, b2Version: supplement.version };
    } finally {
      if (previous === undefined) delete process.env.ONEPAGE_FONT_DIRS;
      else process.env.ONEPAGE_FONT_DIRS = previous;
    }
  }
  const foreign = readFileSync(new URL('../../../skills/yise-web-ui/fonts/BebasNeue-Regular.woff2', import.meta.url));
  const foreignDigest = byteDigest(foreign);
  const faceMap = (resource) => Object.fromEntries(languages.split(',').map((lang) => [lang, resource]));
  writeProjectConfigAtomic(configPath, {
    ...(dynamic ? { bindings: { 'sec/1::switch/轮播': { pagination: { kind: 'cards', list: 'list/奖励列表', perPage: 2 } } } } : {}),
    fonts: {
      faces: { 'Noto Sans SC/400': faceMap('gold'), ...(localized ? { 'Bebas Neue/400': faceMap('foreign') } : {}) },
      resources: {
        gold: { file: 'gold.ttf', format: 'ttf', weights: [400], source: 'Noto Sans SC', license: 'SIL OFL 1.1', digest: 'sha256:' + digest },
        ...(localized ? { foreign: { file: 'foreign.woff2', format: 'woff2', weights: [400], source: 'Bebas Neue', license: 'SIL OFL 1.1', digest: 'sha256:' + foreignDigest } } : {}),
      },
    },
  });
  writeFileSync(fontPath, font);
  if (localized) writeFileSync(join(fontPath, '..', 'foreign.woff2'), foreign);
  const l10nSnapshot = translations ? join(root, 'sheet.json') : undefined;
  if (l10nSnapshot) write(l10nSnapshot, { values: translations, source: { spreadsheetToken: 'golden-sheet', range: 'golden!A1:C2' } });
  let b2 = await runBSupplement({ runRoot: root, runDir, tokenValue, l10nSnapshot });
  // 无表受控确认（issue #270）：translations 为 null 且范围含外语时，B2 出
  // l10n-no-table 卡——测试按合同走显式确认通道（not-claimed），不静默跳过。
  const noTableCard = (b2.questions || []).find((row) => row.type === 'l10n-no-table');
  if (noTableCard) {
    const answered = await runBAnswer({ runRoot: root, runDir, tokenValue,
      answersValue: [{ id: noTableCard.id, fingerprint: noTableCard.fingerprint, value: { choice: 'not-claimed' } }] });
    assert.equal(answered.ok, true, JSON.stringify(answered));
    b2 = await runBSupplement({ runRoot: root, runDir, tokenValue, l10nSnapshot });
  }
  assert.equal(b2.ok, true, JSON.stringify({ message: b2.message, questions: b2.questions, problems: b2.problems }));
  return { runDir, configPath, fontPath, digest, foreignDigest, b2Version: json(b2.supplementPath).version, scope, b1, b2 };
}

function temp(context) {
  // freezeEvidence / plainPath 防符号链接校验要求真实路径一致：macOS 上 /tmp 是软链
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'onepage-b3-')));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const buildArgs = ({ runDir, b2Version }) => ['--run-dir', runDir, '--b2-version', b2Version];
const verify = (result, overrides) => checkHandoff({ pack: result.pack, expectVersion: result.version, scopeVersion: result.scopeVersion, consumerContract: HANDOFF_CONSUMER, ...overrides });

test('真实 A/B1/B2 产物经 B3 CLI 出包，断开源目录和字体后经独立 CLI 验包', async (context) => {
  const root = temp(context);
  const producer = join(root, 'producer');
  const { runDir, b2Version, digest } = await golden(producer);
  const result = cli('b-handoff', ['--run-dir', runDir, '--b2-version', b2Version]);
  const isolated = join(root, 'isolated');
  cpSync(result.pack, isolated, { recursive: true });
  renameSync(producer, join(root, 'disconnected'));
  const contract = join(root, 'consumer.json');
  writeFileSync(contract, JSON.stringify(HANDOFF_CONSUMER));
  const checked = cli('handoff-check', ['--pack', isolated, '--expect-version', result.version, '--scope-version', result.scopeVersion, '--consumer-contract', contract]);
  assert.equal(checked.ok, true);
  assert.equal(checked.manifestSha256, result.manifestSha256);
  assert.equal(byteDigest(readFileSync(join(isolated, 'resources/fonts', digest + '.ttf'))), digest);
  assert.ok(json(join(isolated, PACK_FILES.todos)).some((todo) => todo.kind === 'link-url-pending' && todo.locations[0].nodeId === '10:5'));
  assert.equal(json(join(isolated, PACK_FILES.dataCheck)).status, 'n_a');
  assert.equal(checkEntry(join(isolated, STAGE_FILE), { expectedStage: 'B', expectedOutputKind: 'b-handoff',
    expectedOutputVersion: result.version, scopeVersion: result.scopeVersion, consumerContract: contract }).ok, true);
});

// ── PR-2 语言行链路（#221 验收 (a)：B3 包 todos.json + stage-record devTodo） ──
// dropmenu 组件集（off/on 两变体，on 面板 list 内五行语言行）实例进 sec。
function languageDesign(end, index) {
  const box = { x: 0, y: 0, width: 210, height: 80 };
  const texts = ['简体中文', '繁體中文', 'English', '日本語', '한국인'];
  // 行叶子与行内文字是两层：行本体是组件实例（母版 btn/切换语言），
  // 展平叶子 id = I<行>;<母版叶子>，与真稿结构一致。
  const mkRow = (id, characters, leafId, family) => ({
    id, name: 'btn/切换语言', type: 'INSTANCE', componentId: index + ':97', absoluteBoundingBox: box,
    children: [{ id: leafId, name: '文字', type: 'TEXT', characters,
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 }, style: { fontFamily: family, fontWeight: 400 } }],
  });
  const rowLeaf = (rowId) => 'I' + rowId + ';' + index + ':98';
  const fontOf = (text) => /[가-힯]/.test(text) ? 'Noto Sans KR' : 'Noto Sans SC';
  const rowComp = {
    id: index + ':97', name: 'btn/切换语言', type: 'COMPONENT', absoluteBoundingBox: box,
    children: [{ id: index + ':98', name: '文字', type: 'TEXT', characters: '简体中文',
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 }, style: { fontFamily: 'Noto Sans SC', fontWeight: 400 } }],
  };
  // 第二张 sec 让 cn_pc 构成工作区页（工作区页直挂 COMPONENT_SET 视为货架定义，不进页面子层）
  const secondSec = frame(index + ':4', 'sec/2-末屏', [
    frame(index + ':5', 'img/背景', [], { fills: [{ type: 'IMAGE', imageRef: 'golden-image' }] }),
  ], { absoluteBoundingBox: { x: 0, y: 200, width: 1440, height: 120 } });
  const setNode = {
    id: index + ':90', name: 'dropmenu/多语言', type: 'COMPONENT_SET', absoluteBoundingBox: { x: 0, y: 0, width: 210, height: 520 },
    componentPropertyDefinitions: { 'Property 1': { type: 'VARIANT', defaultValue: 'off', variantOptions: ['off', 'on'] } },
    children: [
      { id: index + ':91', name: 'Property 1=off', type: 'COMPONENT', absoluteBoundingBox: box, children: [] },
      { id: index + ':92', name: 'Property 1=on', type: 'COMPONENT', absoluteBoundingBox: box, children: [
        frame(index + ':93', 'list/多语言按钮', texts.map((text, i) => mkRow(index + ':' + (100 + i), text, rowLeaf(index + ':' + (100 + i)), fontOf(text)))),
      ] },
    ],
  };
  const inst = {
    id: index + ':80', name: 'dropmenu/多语言', type: 'INSTANCE', componentId: index + ':92',
    componentProperties: { 'Property 1': { value: 'on', type: 'VARIANT' } },
    absoluteBoundingBox: box,
    children: [frame('I' + index + ':80;' + index + ':93', 'list/多语言按钮',
      texts.map((text, i) => mkRow('I' + index + ':80;' + index + ':' + (100 + i), text, rowLeaf('I' + index + ':80;' + index + ':' + (100 + i)), fontOf(text))))],
  };
  return frame(index + ':1', 'cn_' + end, [
    frame(index + ':2', 'sec/1-首页', [
      frame(index + ':3', 'img/背景', [], { fills: [{ type: 'IMAGE', imageRef: 'golden-image' }] }),
      inst,
    ]),
    secondSec,
    setNode,
    rowComp,
  ]);
}

test('B3 语言待填链路：determined 语言义务进 evidence/todos.json 与 stage-record devTodo，人答 locale 后同样进包', async (context) => {
  const root = temp(context);
  const producer = join(root, 'producer');
  mkdirSync(producer, { recursive: true });
  const document = { id: nodeId, name: '规范页', type: 'CANVAS', children: [languageDesign('pc', 10)] };
  const body = { version: '1234', nodes: { [nodeId]: { document } } };
  const fetchImpl = async () => ({ ok: true, json: async () => body });
  const options = { url: 'https://www.figma.com/design/TESTFILEKEY/name?node-id=1-2', languages: 'cn', baseLanguage: 'cn', platform: 'pc', runRoot: producer, tokenValue, fetchImpl };
  const draft = await runAScope(options);
  assert.equal(draft.ok, true, draft.message);
  const { runDir } = draft;
  const scoped = await runAScope({ ...options, runDir, shownFp: draft.fingerprintPrefix, confirmQuote: '确认，按这个范围做', confirmSource: 'cindy-card' });
  assert.equal(scoped.ok, true, scoped.message);
  const b1 = await runBExtract({ runRoot: producer, runDir, tokenValue, fetchImpl });
  assert.equal(b1.ok, true, JSON.stringify(b1.problems));
  // 字体最小配置：简中用 SC、韩文行用 KR（仓内没有单字体同时覆盖 简/한）
  const scFont = readFileSync(new URL('../../../skills/torchlight-web/fonts/NotoSansSC-VF.ttf', import.meta.url));
  const krFont = readFileSync(new URL('../../../skills/torchlight-web/fonts/NotoSansKR-VF.ttf', import.meta.url));
  const configPath = projectConfigPath(producer, fileKey, nodeId);
  const fontPath = join(configPath, '..', 'gold.ttf');
  const krPath = join(configPath, '..', 'kr.ttf');
  writeProjectConfigAtomic(configPath, {
    fonts: {
      faces: { 'Noto Sans SC/400': { cn: 'gold' }, 'Noto Sans KR/400': { cn: 'kr' } },
      resources: {
        gold: { file: 'gold.ttf', format: 'ttf', weights: [400], source: 'Noto Sans SC', license: 'SIL OFL 1.1', digest: 'sha256:' + byteDigest(scFont) },
        kr: { file: 'kr.ttf', format: 'ttf', weights: [400], source: 'Noto Sans KR', license: 'SIL OFL 1.1', digest: 'sha256:' + byteDigest(krFont) },
      },
    },
  });
  writeFileSync(fontPath, scFont);
  writeFileSync(krPath, krFont);
  const b2 = await runBSupplement({ runRoot: producer, runDir, tokenValue });
  assert.equal(b2.result, 'needs-input', '答卡前韩文行与按钮卡未完成 → B2 必须 needs-input');
  const questions = json(b2.questionsPath);
  const vaCards = questions.filter((card) => card.type === 'obligation' && card.object === 'variant-action');
  assert.equal(vaCards.length, 1, '答卡前只有「한국인」行出卡');
  assert.ok(vaCards[0].options.some((option) => option.id === 'switch-language'), '卡面带切语言答法');
  // 答卡前 B2 todos：自称表认出的四行已进 link-url-pending
  const beforeTodos = json(b2.todosPath).filter((todo) => todo.kind === 'link-url-pending' && todo.language);
  assert.deepEqual(beforeTodos.map((todo) => todo.language).sort(), ['cn', 'en', 'jp', 'tw'].sort(), '答卡前四条自称表行进待办');
  // 人答 locale=ko（五码 kr）→ 重答一轮 → 该行转 determined
  const option = vaCards[0].options.find((item) => item.id === 'switch-language');
  // 用非法 locale 作答必须被拒绝（answer-invalid），且不得写入配置
  // 用非法 locale 作答必须被拒绝（answer-invalid），且不得写入配置
  const bad = await runBAnswer({ runRoot: producer, runDir, tokenValue,
    answersValue: [{ id: vaCards[0].id, fingerprint: vaCards[0].fingerprint, value: { ...option.value, locale: 'xx' } }] });
  assert.equal(bad.ok, false, '非法 locale 不得写入');
  assert.match(String(bad.message ?? bad.code ?? ''), /invalid|合法/);
  assert.equal(json(projectConfigPath(producer, fileKey, nodeId)).dataContract?.obligations?.[vaCards[0].obligationId], undefined, '被拒的答案不得落盘');
  // 语言行组件家族不出 button-action 卡（issue #221 已确认取舍：只在 variant-action 卡上加切语言答法、不动 button-action），
  // 所以韩文行一张义务卡答完就该收齐，不必再替同组件绑定任何动作。
  const answersValue = [{ id: vaCards[0].id, fingerprint: vaCards[0].fingerprint, value: { ...option.value, locale: 'ko' } }];
  const answered = await runBAnswer({ runRoot: producer, runDir, tokenValue, answersValue });
  assert.equal(answered.ok, true, '韩文行答完 locale 后 B2 必须 pass：' + JSON.stringify(answered).slice(0, 400)
    + '||questions:' + json(answered.questionsPath).map((c) => c.type + ':' + c.object + '@' + (c.locations?.[0]?.nodeId ?? '?')).join('|')
    + '||problems:' + JSON.stringify(json(answered.problemsPath)).slice(0, 300));
  assert.deepEqual(json(answered.questionsPath), [], '全答完后不再剩任何卡');
  // 复查一轮 collect：variant-action 归零、language-action 五行（含 kr）
  const after = answered;
  const afterQuestions = json(after.questionsPath).filter((card) => card.type === 'obligation' && card.object === 'variant-action');
  assert.equal(afterQuestions.length, 0, '人答完后 variant-action 归零');
  const b2Version = json(after.supplementPath).version;
  // B3 出包 + 验包：todos.json 含五行语言待办（kind 复用 link-url-pending），stage-record devTodo 不被过滤
  let result;
  try {
    result = cli('b-handoff', ['--run-dir', runDir, '--b2-version', b2Version]);
  } catch (err) {
    const stdout = err.stdout ? String(err.stdout).slice(0, 1500) : '';
    throw new Error('b-handoff CLI failed: ' + String(err.stderr || '').slice(0, 800) + '||stdout:' + stdout);
  }
  const todos = json(join(result.pack, PACK_FILES.todos));
  const langTodos = todos.filter((todo) => todo.kind === 'link-url-pending' && todo.language);
  assert.deepEqual(langTodos.map((todo) => todo.language).sort(), ['cn', 'en', 'jp', 'kr', 'tw'].sort(), '五行（含人工 kr）全部进包');
  for (const todo of langTodos) {
    assert.match(todo.key, /^language-[a-f0-9]{16}$/);
    assert.ok(todo.locations.some((loc) => loc.end === 'pc'));
    assert.equal(todo.blocking, false);
  }
  const stage = json(join(result.pack, STAGE_FILE));
  assert.deepEqual(stage.devTodo.filter((todo) => todo.kind === 'link-url-pending' && todo.language).map((todo) => todo.language).sort(),
    ['cn', 'en', 'jp', 'kr', 'tw'].sort(), 'stage-record devTodo 含语言待办（不被 kind 过滤丢弃）');
  assert.equal(verify(result).ok, true, 'handoff-check 独立验包必须通过（todos 重算口径一致）');

  // H 链路验收 (a)：freezeEvidence 产出的 dev-todos.md 含语言键（todos 段 + links 段双路径）。
  // freezeEvidence 是纯函数：B3 包用本测试刚出的真实包，其余环节用最小 stage-record 占位（只被原样转抄）。
  const { freezeEvidence } = await import('../src/h-freeze/evidence-bundle.mjs');
  const holder = join(root, 'h-input');
  mkdirSync(holder, { recursive: true });
  const distDir = join(holder, 'dist');
  mkdirSync(join(distDir, 'js'), { recursive: true });
  const langKeys = Object.fromEntries(langTodos.map((todo) => [todo.key, null]));
  const configPayload = JSON.stringify({ links: langKeys, languageUrls: {}, social: {}, dataUrl: null, components: {} });
  writeFileSync(join(distDir, 'js', 'config.js'), 'window.OnePageConfig = JSON.parse(' + JSON.stringify(configPayload) + ');\n');
  const stageRecordStub = (dir) => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'stage-record.json'), JSON.stringify({ schema: 'stub', version: 'x'.repeat(64) }));
    return dir;
  };
  const packCopy = join(holder, 'handoff-pack');
  cpSync(result.pack, packCopy, { recursive: true });
  const files = freezeEvidence({
    handoffPack: packCopy, handoffVersion: result.version, scopeVersion: result.scopeVersion,
    consumerContract: HANDOFF_CONSUMER,
    approval: join(stageRecordStub(join(holder, 'approval')), 'stage-record.json'),
    assetsPack: stageRecordStub(join(holder, 'assets')),
    pagePack: stageRecordStub(join(holder, 'page')),
    check: join(stageRecordStub(join(holder, 'check')), 'stage-record.json'),
    skipXdsite: true, slug: 'demo', version: 'v1', round: 1,
  }, {
    manifest: { source: { project: 'demo', languages: ['cn'] }, missing: [], files: {}, gate: 'off' },
    record: { output: { kind: 'g-package', version: 'x'.repeat(64) } },
    dist: distDir,
  }, 1, undefined, 'z'.repeat(64));
  const todosMd = files.get('dev-todos.md').toString('utf8');
  for (const key of Object.keys(langKeys)) {
    assert.ok(todosMd.includes(key), 'dev-todos.md 含语言键 ' + key);
  }
  assert.ok(todosMd.includes('"link-url-pending"'), 'dev-todos.md todos 段出现 link-url-pending');
  assert.ok(todosMd.includes('"links"'), 'dev-todos.md links 段可见');
});

test('双端黄金：完整/部分/全缺译、字体、成对外链、分页和实际适用 QA 载荷', async (context) => {
  const root = temp(context);
  for (const scenario of [
    { languages: 'cn,en', translations: [['简中', '英语'], ['首页', 'HOME'], ['NEWS', 'NEWS'], ['金币', 'COINS']], missing: [] },
    { languages: 'cn,en,jp', translations: [['简中', '英语', '日语'], ['首页', 'HOME', ''], ['NEWS', 'NEWS', ''], ['金币', 'COINS', '']], missing: ['jp'] },
    { languages: 'cn,en', translations: null, missing: ['en'] },
  ]) {
    const input = await golden(join(root, 'scenario-' + scenario.missing.length + '-' + scenario.languages.length), { platform: 'pc+mobile', dynamic: true, ...scenario });
    const result = cli('b-handoff', buildArgs(input));
    assert.equal(verify(result).ok, true);
    const inventory = (end) => json(join(result.pack, endFile(end))).inventory;
    const todos = json(join(result.pack, PACK_FILES.todos));
    const translates = json(join(result.pack, PACK_FILES.translations));
    assert.equal(translates.matched.filter((row) => row.byLang.en === 'HOME').length, scenario.translations ? 2 : 0);
    if (!scenario.missing.length) assert.deepEqual(translates.pending, []);
    assert.deepEqual(todos.filter((row) => row.kind === 'pending-translation' && ['10:4', '20:4'].includes(row.nodeId)).map((row) => row.missingLanguages),
      scenario.missing.length ? [scenario.missing, scenario.missing] : []);
    assert.equal(todos.find((row) => row.kind === 'link-url-pending').locations.length, 2);
    assert.ok(json(join(result.pack, PACK_FILES.pairing)).paired.some((row) => row.pcId === '10:2' && row.mobileId === '20:2'));
    assert.equal(byteDigest(readFileSync(join(result.pack, 'resources/fonts', input.foreignDigest + '.woff2'))), input.foreignDigest);
    assert.equal(json(join(result.pack, PACK_FILES.fonts)).resources.foreign.license, 'SIL OFL 1.1');
    assert.equal(inventory('pc').nodes.find((node) => node.id === '10:11').status, 'skipped');
    const sampleIndex = json(join(result.pack, PACK_FILES.samples));
    const samples = Object.fromEntries(sampleIndex.samples.map((sample) => [sample.id, sample]));
    assert.ok(samples['success-full'].data.rewards[0].title.cn);
    assert.deepEqual(samples['empty-list'].data.rewards, []);
    assert.equal(samples['list-one'].data.rewards.length, 1);
    assert.ok(samples['list-many'].data.rewards.length > 2);
    assert.equal(samples['last-page-short'].data.rewards.length % 2, 1);
    assert.equal(samples['missing-current-language'].data.rewards[0]?.title?.cn, undefined);
    assert.deepEqual(samples['request-missing'].data, {});
    assert.equal(samples['partial-missing'].data.rewards[0]?.title?.cn, undefined);
    for (const sample of Object.values(samples)) {
      assert.equal(sample.testData, true);
      for (const end of ['pc', 'mobile']) assert.equal(validateOnePageData(inventory(end), sample.data, { state: sample.state }).ok, sample.expected !== 'reject');
    }
  }
});

test('TTF 与真实静态 CFF OTF 从扫描确认到 Level 1/B2，并断开生产端独立验 B3', async (context) => {
  const root = temp(context);
  const contract = join(root, 'consumer.json');
  write(contract, HANDOFF_CONSUMER);
  for (const discoveryFont of [ttfFont, staticOtf]) {
    const { format, license } = discoveryFont;
    const producer = join(root, 'producer-' + format);
    const input = await golden(producer, { discoveryFont });
    const result = cli('b-handoff', buildArgs(input));
    const isolated = join(root, 'isolated-' + format);
    cpSync(result.pack, isolated, { recursive: true });
    renameSync(producer, join(root, 'disconnected-producer-and-library-' + format));
    assert.equal(existsSync(producer), false);
    const checked = cli('handoff-check', ['--pack', isolated, '--expect-version', result.version, '--scope-version', result.scopeVersion, '--consumer-contract', contract]);
    assert.equal(checked.ok, true);
    assert.equal(checked.manifestSha256, result.manifestSha256);
    assert.equal(verify(result, { pack: isolated }).ok, true);
    const [resource] = Object.values(json(join(isolated, PACK_FILES.fonts)).resources);
    assert.equal(resource.license, license);
    assert.deepEqual(resource.licenseReview, { status: 'confirmed', evidence: input.evidence });
    assert.equal(resource.sha256, input.digest);
    assert.equal(resource.path, 'resources/fonts/' + input.digest + '.' + format);
    assert.deepEqual(readFileSync(join(isolated, resource.path)), input.font);
    context.diagnostic(format + ': L2 确认及登记、断开扫描源和旧项目副本、L1 原件复用及 B2 pass、迁移后 B3 独立验包；sha256=' + input.digest);
  }
});

test('旧 v1 登记复查已通过的 B2，原版 B3 和 C1 保留字体与许可原件', async (context) => {
  const root = temp(context);
  const { runDir, configPath, font, digest, b2Version, b2, body, before, answered, answersValue } =
    await golden(root, { discoveryFont: staticOtf, confirmation: {
      confirmSource: 'cindy-card', confirmQuote: '确认合成字体许可', confirmedAt: new Date().toISOString(),
    } });
  const questions = json(before.questionsPath);
  const card = questions.find(item => item.type === 'font-candidates');
  assert.equal(card.fingerprint, fingerprintOf(card));
  const receipt = json(answered.confirmationPath);
  assert.equal(receipt.confirmSource, 'cindy-card');
  assert.equal(receipt.questionsDigest, sha256Hex(questions));
  assert.equal(receipt.answersDigest, sha256Hex(answersValue));
  const frozen = [before.questionsPath, answered.confirmationPath, b2.questionsPath, b2.supplementPath,
    b2.stagePath, json(b2.supplementPath).artifacts.fontAudit.path, configPath].map(path => [path, readFileSync(path)]);
  const library = join(root, 'fonts-library');
  const path = join(library, 'registry.json');
  const registry = json(path);
  const [entry] = registry.entries;
  const license = readFileSync(join(library, entry.licenseFile));
  assert.deepEqual(entry.identity.namedInstances, []);
  delete entry.identity.namedInstances;
  write(path, registry);
  const legacy = readFileSync(path);
  const options = { runDir, b2Version, fontDiscovery: ISOLATED_FONT_DISCOVERY };
  assert.equal(runBHandoff({ ...options, b2Version: '0'.repeat(64) }).ok, false);
  const corrupt = structuredClone(registry);
  corrupt.entries[0].identity.weight++;
  write(path, corrupt);
  const refused = runBHandoff(options);
  assert.equal(refused.ok, false);
  assert.equal(refused.responsibility, 'B2');
  writeFileSync(path, legacy);
  const b3 = runBHandoff(options);
  assert.equal(b3.ok, true, b3.message);
  assert.equal(verify(b3).ok, true);
  const [resource] = Object.values(json(join(b3.pack, PACK_FILES.fonts)).resources);
  assert.equal(resource.sha256, digest);
  assert.deepEqual(readFileSync(join(b3.pack, resource.path)), font);
  assert.deepEqual(Buffer.from(resource.license), license);

  const python = pillowPython();
  const png = execFileSync(python, ['-B', '-c', 'from PIL import Image; import sys; Image.new("RGB",(800,600)).save(sys.stdout.buffer,"PNG")']);
  const fetchImpl = async (address) => {
    const url = new URL(address);
    if (url.href === 'https://cdn.fixture.test/background.png') return new Response(png);
    assert.equal(url.searchParams.get('version'), body.version);
    if (url.pathname.endsWith('/nodes')) return Response.json(body);
    assert.equal(url.pathname, '/v1/images/' + fileKey);
    assert.equal(url.searchParams.get('ids'), '10:3');
    return Response.json({ images: { '10:3': 'https://cdn.fixture.test/background.png' } });
  };
  const c1 = await runCAssets({ runDir, pack: b3.pack, expectVersion: b3.version, scopeVersion: b3.scopeVersion,
    consumerContract: HANDOFF_CONSUMER, fetchImpl, tokenValue, python });
  assert.equal(c1.ok, true, c1.message);
  const checked = checkEntry(c1.stagePath, { expectedStage: 'C', expectedOutputKind: 'c-assets',
    expectedOutputVersion: c1.version, scopeVersion: b3.scopeVersion });
  assert.equal(checked.ok, true, checked.reason);
  assert.deepEqual(checked.manifest.assets.map(asset => asset.nodeId), ['10:3']);
  assert.equal(checked.manifest.fonts.length, 1);
  const [copied] = checked.manifest.fonts;
  assert.equal(copied.sha256, digest);
  assert.deepEqual(readFileSync(join(c1.pack, copied.path)), font);
  assert.deepEqual(readFileSync(join(c1.pack, copied.license.path)), license);
  assert.deepEqual(readFileSync(path), legacy);
  for (const [file, bytes] of frozen) assert.deepEqual(readFileSync(file), bytes);
});

test('接收侧拒绝缺文件、改字节、坏引用、路径逃逸、错版错范围及未知消费者', async (context) => {
  const root = temp(context);
  const result = cli('b-handoff', buildArgs(await golden(join(root, 'source'))));
  assert.equal(verify(result, { expectVersion: '1'.repeat(64) }).ok, false);
  assert.equal(verify(result, { scopeVersion: '1'.repeat(64) }).ok, false);
  assert.equal(verify(result, { consumerContract: undefined }).ok, false);
  assert.equal(verify(result, { consumerContract: { ...HANDOFF_CONSUMER, schema: 'future' } }).ok, false);
  assert.equal(verify(result, { consumerContract: { ...HANDOFF_CONSUMER, capabilities: [] } }).ok, false);
  const variants = [
    ['missing', (pack) => rmSync(join(pack, PACK_FILES.fonts)), /缺文件/],
    ['changed', (pack) => write(join(pack, PACK_FILES.dataContract), {}), /SHA-256/],
    ['changed-obligations', (pack) => write(join(pack, PACK_FILES.obligations), {}), /SHA-256/],
    ['notPublished', (pack) => rmSync(join(pack, STAGE_FILE)), /缺文件/],
  ];
  for (const [name, alter, reason] of variants) {
    const pack = join(root, name);
    cpSync(result.pack, pack, { recursive: true });
    alter(pack);
    const checked = verify(result, { pack });
    assert.equal(checked.ok, false);
    assert.match(checked.message, reason);
  }
  const linkedPack = join(root, 'boundary');
  cpSync(result.pack, linkedPack, { recursive: true });
  rmSync(join(linkedPack, PACK_FILES.assets));
  await symlinkProbe(context, '接收侧拒绝包内符号链接', join(result.pack, PACK_FILES.assets), join(linkedPack, PACK_FILES.assets), () => {
    const checked = verify(result, { pack: linkedPack });
    assert.equal(checked.ok, false);
    assert.match(checked.message, /符号链接/);
  });
  for (const [name, change, reason] of [
    ['broken-guide', (body, pack) => {
      const path = PACK_FILES.guide;
      const guide = json(join(pack, path));
      guide.inventories[0] = '../elsewhere.json';
      write(join(pack, path), guide);
      const bytes = readFileSync(join(pack, path));
      body.files[path] = { size: bytes.length, sha256: byteDigest(bytes) };
    }, /黑盒指引/],
    ['resealed-obligations', (body, pack) => {
      const path = PACK_FILES.obligations;
      const obligations = json(join(pack,path));
      obligations.obligations.pop();
      write(join(pack,path),obligations);
      const bytes = readFileSync(join(pack,path));
      body.files[path] = { size:bytes.length, sha256:byteDigest(bytes) };
    }, /义务条目/],
    ['escaped-manifest', (body) => { body.files['../README.md'] = body.files['README.md']; }, /非法包内路径/],
  ]) {
    const pack = join(root, name);
    cpSync(result.pack, pack, { recursive: true });
    const { version: oldVersion, ...body } = json(join(pack, 'manifest.json'));
    change(body, pack);
    const version = sha256Hex(body);
    write(join(pack, 'manifest.json'), { ...body, version });
    const checked = verify(result, { pack, expectVersion: version });
    assert.equal(checked.ok, false);
    assert.match(checked.message, reason);
  }
});

test('发布端拒绝错 B2、损坏 A/B1/B2、更新 B2 失败和孤儿轮，保留原包', async (context) => {
  const input = await golden(join(temp(context), 'source'));
  const { runDir, b2Version, b1, b2, configPath, fontPath } = input;
  const result = cli('b-handoff', buildArgs(input));
  const again = cli('b-handoff', buildArgs(input));
  assert.notEqual(result.pack, again.pack);
  assert.equal(again.version, result.version);
  assert.equal(again.manifestSha256, result.manifestSha256);
  const reject = (version, pattern) => {
    const checked = spawnSync(process.execPath, [bin('b-handoff'), ...buildArgs({ runDir, b2Version: version })], { encoding: 'utf8', env: { ...process.env, ONEPAGE_FONT_DIRS: '' } });
    assert.equal(checked.status, 1, checked.stdout + checked.stderr);
    assert.match(JSON.parse(checked.stdout).message, pattern);
    assert.equal(readdirSync(runDir).filter((name) => /^b3\.r/.test(name)).length, 2);
  };
  reject('1'.repeat(64), /给定的 B2 版本/);
  for (const path of [readdirSync(runDir).find((name) => /^scope\.v/.test(name)), b1.snapshotPath, b2.translationsPath, fontPath, configPath]) {
    const full = isAbsolute(path) ? path : join(runDir, path);
    const stored = readFileSync(full);
    write(full, {});
    reject(b2Version, /范围|摘要|字体|配置/);
    writeFileSync(full, stored);
  }
  const newer = join(runDir, 'b2.r2');
  mkdirSync(newer);
  reject(b2Version, /没有唯一环节记录/);
  const failed = buildStageRecord({ ...json(b2.stagePath), round: 3, output: { ...json(b2.stagePath).output, path: join(newer, 'b-supplement.json') }, result: 'needs-input' });
  write(join(runDir, 'stage-B-' + failed.version + '.json'), failed);
  reject(b2Version, /不是唯一最新 pass/);
  assert.equal(verify(result).ok, true);
});

test('构建并发不串包，已有锁或半写目录不冒充发布', async (context) => {
  const input = await golden(join(temp(context), 'source'));
  const instances = Array.from({ length: 4 }, () => new Promise((done, reject) => {
    const child = spawn(process.execPath, [bin('b-handoff'), ...buildArgs(input)], { env: { ...process.env, ONEPAGE_FONT_DIRS: '' } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => done({ code, result: JSON.parse(output) }));
  }));
  const runs = await Promise.all(instances);
  const good = runs.filter((row) => row.code === 0).map((row) => row.result);
  assert.ok(good.length);
  assert.equal(new Set(good.map((row) => row.pack)).size, good.length);
  assert.equal(new Set(good.map((row) => row.version)).size, 1);
  for (const result of good) assert.equal(verify(result).ok, true);
  mkdirSync(join(input.runDir, '.b3.lock'));
  const scratch = join(input.runDir, '.b3-writing-interrupted');
  mkdirSync(scratch);
  assert.equal(verify(good[0], { pack: scratch }).ok, false);
  assert.equal(spawnSync(process.execPath, [bin('b-handoff'), ...buildArgs(input)], { env: { ...process.env, ONEPAGE_FONT_DIRS: '' } }).status, 1);
  assert.equal(readdirSync(input.runDir).filter((name) => /^b3\.r/.test(name)).length, good.length);
});

test('中途改动合法 JSON 的字节仍算漂移，不发布且不覆盖', async (context) => {
  const input = await golden(join(temp(context), 'source'));
  const old = cli('b-handoff', buildArgs(input));
  const before = readFileSync(input.configPath);
  const preload = "import fs from 'node:fs'; import { basename } from 'node:path'; import { syncBuiltinESMExports } from 'node:module';\n"
    + "const write = fs.writeFileSync; fs.writeFileSync = (path, ...args) => {\n"
    + '  const result = write(path, ...args);\n'
    + "  if (basename(path) === 'manifest.json') fs.appendFileSync(" + JSON.stringify(input.configPath) + ", '\\n');\n"
    + '  return result;\n}; syncBuiltinESMExports();';
  const child = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), bin('b-handoff'), ...buildArgs(input)], { encoding: 'utf8', env: { ...process.env, ONEPAGE_FONT_DIRS: '' } });
  assert.deepEqual(readFileSync(input.configPath), Buffer.concat([before, Buffer.from('\n')]));
  assert.equal(child.status, 1, child.stdout + child.stderr);
  const rejected = JSON.parse(child.stdout);
  assert.match(rejected.message, /发生漂移/);
  assert.equal(verify(old, { pack: rejected.scratch }).ok, false);
  assert.deepEqual(readdirSync(input.runDir).filter((name) => /^b3\.r/.test(name)), ['b3.r1']);
  assert.equal(verify(old).ok, true);
});

test('视觉指纹跟踪填充图、描边、效果、向量、子节点与顺序，不依赖对象键顺序', () => {
  const root = frame('parent', 'img/图', [frame('leaf', '子层'), frame('other', '另一个')]);
  const original = indexVisualFingerprints(root);
  for (const field of ['imageRef', 'fills', 'strokes', 'effects', 'vectorPaths', 'fillGeometry']) {
    const modified = structuredClone(root);
    modified.children[0][field] = ['changed'];
    const next = indexVisualFingerprints(modified);
    assert.notEqual(next.get('leaf'), original.get('leaf'), field);
    assert.notEqual(next.get('parent'), original.get('parent'), field);
  }
  const reversed = { ...root, children: [...root.children].reverse() };
  assert.notEqual(indexVisualFingerprints(reversed).get('parent'), original.get('parent'));
  assert.equal(indexVisualFingerprints(Object.fromEntries(Object.entries(root).reverse())).get('parent'), original.get('parent'));
});
