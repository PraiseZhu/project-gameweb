import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVE_PREFIXES, CONTRACT_VERSION, DATA_KINDS, LANG_CODES, LEGACY_ONLY,
  NEW_PARAMS, PARAM_NAMES, PARTS, PREFIX_NAMES,
} from '../spec/onepage.mjs';

const spec = new URL('../spec/', import.meta.url);
const source = readFileSync(new URL('onepage-naming.md', spec), 'utf8');
const descriptions = new Map([...source.matchAll(/^\| ([a-z]+)\/ \| ([^|]+?) \|$/gm)]
  .map(([, name, text]) => [name, text]));

const groups = [
  ['搭页面骨架', [['sec', '2-奖励'], ['title', '奖励标题'], ['grp', '活动说明'], ['fix', '悬浮导航@from=2'], ['ref', '对齐参考']]],
  ['分素材与文字', [['img', '奖励图'], ['bg', '背景'], ['kv', '主视觉']]],
  ['找行为入口', [['btn', '下一屏@sec=next'], ['hot', '详情热区@go=modal/详情'], ['modal', '详情'], ['dropmenu', '语言菜单'], ['dyn', '页码@part=pager@for=switch/奖励轮播']]],
  ['排列表和切换', [['list', '奖励@data=list:rewards'], ['item', '奖励卡@template'], ['scroll', '活动记录@y'], ['switch', '奖励轮播'], ['tab', '奖励分类@for=switch/奖励分类'], ['ind', '奖励进度@for=switch/奖励轮播']]],
];

const params = [
  [['link'], 'btn / hot', '登记的链接键；正式地址不写进稿', 'btn/了解更多@link=details'],
  [['go'], 'btn / hot', '直接引用弹窗，其他非外链动作用登记的动作键', 'btn/详情@go=modal/详情'],
  [['sec'], 'btn', '正整数屏号或 next；next 跳到下一个可见屏，末屏回首页', 'btn/下一屏@sec=next'],
  [['from'], 'fix', '正整数屏号；从该屏起显示固定块', 'fix/导航@from=2'],
  [['parallax'], 'kv', '0～1；系数不能代替明确的视差规则', 'kv/主视觉@parallax=0.4'],
  [['x', 'y'], 'scroll', '无值、互斥：横向（默认）／纵向', 'scroll/活动记录@y'],
  [['lang'], '独立 btn / hot', `精确小写：${LANG_CODES.join('、')}；逗号分隔，不重复、不留空。只限制入口出现，不负责换素材或切页`, 'btn/地区提示@go=modal/地区提示@lang=cn,tw'],
  [['part'], '按职责选对象', `${PARTS.join('、')}。前景：img/kv/grp；页码外层：dyn；空态：grp/img；当前／总页数：TEXT 或 dyn`, 'img/装饰@part=foreground'],
  [['show'], '有产品职责的对象或 TEXT', '布尔字段路径；不用在 ref 或固定素材内部，也不负责打开弹层', 'sec/3-奖励@show=is_rewards_visible'],
  [['data'], 'list 或明确的数据容器', `${DATA_KINDS.join(' / ')}:字段路径；可变／固定槽只用于 list，对象上下文不增减条目`, 'list/奖励@data=list:rewards'],
  [['field'], 'TEXT / img / 明确链接入口 / 有功能合同的 dyn', '字段路径；链接仍须明确动作，不能拆绑 bg/kv 内的文字', '奖励名称@field=name'],
  [['state'], '有已画状态的产品对象', '字段路径；明确变体和值映射，不代替语言、弹层或轮播控制', 'grp/报名@state=status'],
  [['template'], '可变列表里的 item', '无值；同一列表只标一个模板', 'item/奖励卡@template'],
  [['for'], '有明确关联职责的产品对象', '同范围唯一对象；必要时写明跨屏范围；只定目标，不产生动作', 'dyn/页码@part=pager@for=switch/奖励轮播'],
  [['action'], 'btn / hot 等已声明动作入口', '非外链动作键；只用已支持的动作，不写脚本', 'btn/查看结果@action=show-results'],
  [['motion'], '有明确动效职责的模块或视觉对象', '已登记的动效键；规则、触发与作用单位另确认，不在图层名里写时长', 'list/奖励@motion=rewards-entry'],
];

function checkNames(label, actual, expected) {
  if (actual.length !== expected.length || new Set(actual).size !== actual.length || expected.some(name => !actual.includes(name))) {
    throw new Error(`${label}覆盖与正式规范不一致`);
  }
}

checkNames('前缀', groups.flatMap(([, rows]) => rows.map(([name]) => name)), PREFIX_NAMES);
checkNames('前缀正文', [...descriptions.keys()], PREFIX_NAMES);
checkNames('参数', params.flatMap(([names]) => names), PARAM_NAMES);
if (!source.includes(CONTRACT_VERSION) || PREFIX_NAMES.length !== 19 || PARAM_NAMES.length !== 17 || NEW_PARAMS.length !== 9
    || params.length !== 16 || LEGACY_ONLY.join(',') !== 'mix' || !PREFIX_NAMES.includes('title') || PREFIX_NAMES.includes('mix')) {
  throw new Error('one-page 速查的版本、计数或新旧链边界已变化');
}

const intro = [
  '先分屏，再给模块和需要交互的对象命名。写法：§前缀/用途名称[@参数]§，方括号只表示可选，不抄进图层名。先写已有身份，不要求每层都补参数。',
  '名字尽量写用途。枚举用精确小写；字段路径和配置键保留原大小写，同一参数不重复。带 @ 或引号的参数值用双引号，内部按 JSON 字符串转义。',
  '普通 TEXT 保留原文，不加 §txt/§。自动层名等于正文时，哪怕正文有 @，也不当命令；真要绑定，另起用途名，例如 §奖励名称@field=name§。',
  '§title/§ 是每屏主标题的外层 Frame；不在内部再加标题标记。§mix/§ 仅属旧游戏链，one-page 禁用。',
];
const quoted = [
  '文案@field=' + JSON.stringify('["说明@版本"]'),
  'btn/更多@link=' + JSON.stringify('details@event'),
];
const scenarios = [
  ['screen', '分屏、标题与前景', '固定背景和主视觉整图；img 中能改的文字独立保留。前景是身份标记，不改变 Figma 遮挡顺序，也不自动加动画。',
    ['sec/2-奖励', '├─ bg/背景', '├─ title/奖励标题', '│  └─ 活动奖励（普通 TEXT）', '├─ img/奖励图', '└─ img/装饰@part=foreground'], ['分屏', '标题 / 背景', '素材 / 前景']],
  ['data', '可变列表与固定槽', '可变列表只标一个模板，并画 Auto Layout 或明确等价排布；固定槽补明确映射和少值处理，不靠数据条数增删。相对字段从最近上下文取值；$.路径 才从接口根取。',
    ['list/奖励@data=list:rewards', '└─ item/奖励卡@template', '   ├─ 奖励名称@field=name', '   └─ img/奖励图@field=image', '', 'list/展示位@data=slots:featured', '├─ item/左槽', '└─ item/右槽'], ['数据集合', '可变模板', '固定槽位']],
  ['carousel', '轮播、页签、页码与空态', 'tab 连到对应 switch；ind 和页码只连已分页的 switch。一个 TEXT 可承载整段页码；若拆两段，在 pager 外层声明目标，子值分别标 page-current、page-total。明确 0 条时隐藏页码、显示已设计空态；加载失败不等于空，1 页有设计时显示 01/01。',
    ['sec/2-奖励', '├─ switch/奖励轮播', '│  └─ list/奖励', '├─ ind/进度@for=switch/奖励轮播', '├─ dyn/页码@part=pager@for=switch/奖励轮播', '│  ├─ 当前页@part=page-current', '│  └─ 总页数@part=page-total', '├─ grp/暂无奖励@part=empty@for=switch/奖励轮播', '├─ switch/奖励分类', '└─ tab/分类@for=switch/奖励分类'], ['分页切换', '页码 / 进度', '空态']],
  ['languages', '多语言：换素材、换整组、只限制出现', '① 同位置换图：img 组件集用 lang 变体；② 按语言换不同的动作组：无前缀组件集用 lang 变体，内部按钮各标动作；③ 仅个别语言出现的独立入口才在 btn/hot 上写 @lang。前两种保留变体名，页上只放一个实例；不用 @lang 标图片、组内按钮或弹窗内容。语言菜单链接独立语言页。',
    ['① img/标题图（组件集）', '   ├─ lang=cn', '   └─ lang=en', '② 首屏行动区（无前缀组件集）', '   ├─ lang=cn', '   │  └─ btn/预约@go=modal/预约', '   └─ lang=en', '      └─ btn/了解更多@link=details', '③ btn/地区提示@go=modal/地区提示@lang=cn'], ['多语职责', '换图 / 换组', '独立入口显隐']],
  ['overlays', '独立弹窗与开合菜单', '按钮目标明确。弹窗默认隐藏且只开一层，画好关闭入口；菜单画小写 on/off 两个状态并明确各选项动作。@show 只是可用或可见的门，不会打开弹层。',
    ['btn/查看详情@go=modal/详情', 'modal/详情', '└─ btn/关闭@action=close-details', 'dropmenu/语言菜单', '├─ state=off', '└─ state=on', '   ├─ btn/简体中文@link=cn-page', '   └─ btn/English@link=en-page'], ['点入口', '独立弹窗', '菜单 on/off']],
  ['motion', '动效与数据状态入口', '只引用已确认的标准动效，说明整体还是条目、何时触发；不叠加不明的父子动效。状态先画，再确认数据值映射，不自动造状态。',
    ['sec/2-活动', '├─ list/奖励@motion=rewards-entry', '└─ grp/报名@state=status', '   ├─ state=on', '   └─ state=off'], ['已有身份', '标准动效', '设计状态']],
];

const boundaries = [
  ['结构和素材', '分屏、模块、可编辑文字、整图、组件状态与实际排布。', '结构有歧义就回稿确认，不用 B2 重画。'],
  ['接数据', '标数据种类、准确字段、唯一模板与实际槽位；画需要的空态和设计默认。', '确认字段合同、样例、槽位映射、缺省和状态值映射；正式接口地址由开发填。'],
  ['操作与动效', '画出入口、对象和已有状态；关系不唯一时明确标目标，动效有已定规则才引用。', '确认动作、正式地址和动效规则／作用范围／触发；不得凭按钮名或效果外观猜。'],
  ['语言与字体', '保留实际要交付的变体、语言素材和可改文字。', '补问实际语言、素材缺项、字体来源与授权、语言页地址。'],
];
const checklist = [
  '我用的是 one-page 入口；没有用 mix/ 或自造前缀、参数。',
  '每屏标题外层、固定素材、可编辑文字和参考层各有清楚的职责。',
  '数据列表分清模板和固定槽；已画出的空状态、页码和页签都能定位目标。',
  '菜单、弹窗、语言入口和所有动作都有明确对象；没有把 B2 待确认事项当成已定。',
];

const title = 'one-page 设计师命名速查';
const summary = `${CONTRACT_VERSION} · ${PREFIX_NAMES.length} 个现役前缀 · ${params.length} 条参数速查，逐名覆盖 ${PARAM_NAMES.length}/${PARAM_NAMES.length}（旧 ${PARAM_NAMES.length - NEW_PARAMS.length} 名、新 ${NEW_PARAMS.length} 名；@x/@y 合为一条）`;
const chapters = [['start', '30 秒上手'], ['prefixes', '按功能找前缀'], ['params', '参数速查'], ['scenes', '典型图层树'], ['handoff', 'Figma 与 B2 的分工'], ['check', '交稿自查']];
const esc = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const code = value => `<code>${esc(value)}</code>`;
const rich = value => value.split('§').map((part, index) => index % 2 ? code(part) : esc(part)).join('');
const mdCode = value => '\x60' + value + '\x60';
const mdRich = value => value.replace(/§([^§]+)§/g, (_, part) => mdCode(part));
const fence = values => ['\x60\x60\x60text', ...values, '\x60\x60\x60'].join('\n');
const heading = (index, level = '##') => `<a id="${chapters[index][0]}"></a>\n\n${level} ${chapters[index][1]}`;
const markdown = [
  `# ${title}`, summary, '做稿时查写法，规则以[正式命名与绑定规范](onepage-naming.md)为准。',
  chapters.map(([id, label]) => `- [${label}](#${id})`).join('\n'),
  heading(0), intro.map(line => `- ${mdRich(line)}`).join('\n'), fence(quoted),
  heading(1), ...groups.map(([label, rows]) => `### ${label}\n\n${rows.map(([name, example]) => `- ${mdCode(name + '/')} — ${descriptions.get(name)}。例：${mdCode(name + '/' + example)}`).join('\n')}`),
  heading(2), ['| 名称 | 适用对象 | 值与边界 | 示例 |', '| --- | --- | --- | --- |', ...params.map(([names, roles, detail, example]) => `| ${names.map(name => mdCode('@' + name)).join(' / ')} | ${roles} | ${detail} | ${mdCode(example)} |`)].join('\n'),
  heading(3), ...scenarios.map(([, label, text, tree]) => `### ${label}\n\n${text}\n\n${fence(tree)}`),
  heading(4), ['| 场景 | 必须在 Figma 标 | 留给 B2 补问 |', '| --- | --- | --- |', ...boundaries.map(row => `| ${row.join(' | ')} |`)].join('\n'),
  heading(5), checklist.map(line => `- [ ] ${line}`).join('\n'),
].join('\n\n') + '\n';

function section(index, body) {
  const [id, label] = chapters[index];
  return `<section id="${id}"><h2><span>0${index + 1}</span> ${label}</h2>${body}</section>`;
}

function diagram([root, left, right]) {
  return `<svg viewBox="0 0 320 98" role="img" aria-label="${esc([root, left, right].join(' → '))}">
<path d="M160 31v14H80v14m80-14h80v14" fill="none" stroke="currentColor"/>
${[[96, 3, root], [16, 59, left], [176, 59, right]].map(([leftEdge, top, label]) => `<rect x="${leftEdge}" y="${top}" width="128" height="29" rx="3"/><text x="${leftEdge + 64}" y="${top + 19}" text-anchor="middle">${esc(label)}</text>`).join('')}</svg>`;
}

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${title}</title><style>
:root{color-scheme:light;--paper:#f7f4ea;--ink:#242b23;--green:#18513e;--rule:#c7cfc1;--panel:#fffdf5;--serif:"Songti SC","Noto Serif CJK SC",Georgia,serif}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.65 var(--serif);overflow-wrap:anywhere}a{color:var(--green);text-underline-offset:.22em}a:focus-visible,input:focus-visible{outline:2px solid var(--green);outline-offset:3px}
.wrap{width:min(1120px,100%);margin:auto;padding:0 clamp(16px,4vw,56px)}header{border-top:8px solid var(--green);border-bottom:1px solid var(--rule);padding:clamp(28px,6vw,78px) 0 clamp(22px,4vw,48px);background:linear-gradient(120deg,#e6ebdf,var(--paper) 72%)}
.kicker,h2 span,.tag{font:700 .78rem/1.4 ui-monospace,monospace;letter-spacing:.08em;color:var(--green)}h1{font-size:clamp(2rem,6vw,4.65rem);line-height:1.07;margin:.15em 0 .26em}header p{max-width:62ch}.summary{font-weight:bold}
.search{display:grid;gap:.3em;max-width:38rem;margin-top:1.5rem}.search input{width:100%;min-width:0;border:1px solid var(--green);border-radius:3px;padding:.65em .8em;background:var(--panel);color:inherit;font:inherit}.search p{margin:0;min-height:1.65em}
nav{padding:1rem 0;display:flex;gap:.55rem 1.4rem;flex-wrap:wrap;border-bottom:1px solid var(--rule)}section{margin:2.6rem 0;scroll-margin-top:1rem}h2{font-size:clamp(1.38rem,3vw,2.25rem);border-bottom:1px solid var(--rule);padding-bottom:.4em}h2 span{vertical-align:middle;margin-right:.6em}h3{margin:.15rem 0 .55rem}p{margin:.45rem 0 .8rem}ul{padding-inline-start:1.2em}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.7rem}.group{margin:1.45rem 0}.card{padding:.85rem 1rem;border:1px solid var(--rule);border-radius:3px;background:var(--panel);min-width:0}.prefix h4{font-size:1.15rem;margin:0}.params .card{display:grid;grid-template-columns:minmax(7rem,1fr) minmax(0,3fr);gap:.3em 1em;margin:.4em 0}.params p,.params h3{margin:0}.params code{font-size:.95em}
code,pre{font-family:ui-monospace,"SF Mono",Menlo,monospace}code{color:#164b38;background:#e5eee4;padding:.08em .26em;border-radius:2px;box-decoration-break:clone;-webkit-box-decoration-break:clone}pre{margin:.45rem 0 1rem;padding:.75em 1em;background:#eaece3;border-left:3px solid var(--green);white-space:pre-wrap;overflow-wrap:anywhere;font-size:.9rem}
.scene{margin:.8em 0;display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);column-gap:1rem}.scene h3,.scene p{grid-column:1/-1}.scene svg{width:100%;max-width:320px;height:auto;color:var(--green);align-self:center}.scene rect{fill:#e5eee4;stroke:var(--green)}.scene text{fill:var(--ink);font-size:13px}.handoff p{margin:.4rem 0}.handoff strong{color:var(--green)}footer{border-top:1px solid var(--rule);padding:1rem 0 2.5rem}
@media(max-width:560px){.scene,.params .card{grid-template-columns:minmax(0,1fr)}.scene svg{grid-row:3}}
</style></head><body>
<header id="top"><div class="wrap"><div class="kicker">FIGMA FIELD GUIDE / ONE-PAGE</div><h1>${title}</h1><p class="summary">${esc(summary)}</p>
<p>先按功能找前缀，再对照图层树。拿不准时回到<a href="onepage-naming.md">正式命名与绑定规范</a>。</p>
<div class="search" hidden><label for="search">在速查里找</label><input id="search" type="search" placeholder="例如：空态、title/、@field" autocomplete="off"><p id="results" role="status"></p></div></div></header>
<main class="wrap"><nav aria-label="目录">${chapters.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}</nav>
${section(0, `<ul>${intro.map(line => `<li data-find>${rich(line)}</li>`).join('')}</ul><pre data-find>${esc(quoted.join('\n'))}</pre>`)}
${section(1, groups.map(([label, rows]) => `<div class="group" data-group><h3>${label}</h3><div class="grid">${rows.map(([name, example]) => `<article class="card prefix" data-find data-prefix="${name}"><h4>${code(name + '/')}</h4><p>${esc(descriptions.get(name))}。</p><p>${code(name + '/' + example)}</p><small class="tag">${esc(ACTIVE_PREFIXES[name].group)}</small></article>`).join('')}</div></div>`).join(''))}
${section(2, `<div class="params">${params.map(([names, roles, detail, example]) => `<article class="card" data-find data-params="${names.join(' ')}"><h3>${names.map(name => code('@' + name)).join(' / ')}</h3><div><p><strong>${esc(roles)}</strong> · ${esc(detail)}</p><p>${code(example)}</p></div></article>`).join('')}</div>`)}
${section(3, scenarios.map(([id, label, text, tree, nodes]) => `<article id="scene-${id}" class="card scene" data-find><h3>${label}</h3><p>${esc(text)}</p><pre>${esc(tree.join('\n'))}</pre>${diagram(nodes)}</article>`).join(''))}
${section(4, `<div class="grid handoff">${boundaries.map(([label, figma, question]) => `<article class="card" data-find><h3>${label}</h3><p><strong>Figma 必标</strong> · ${esc(figma)}</p><p><strong>B2 补问</strong> · ${esc(question)}</p></article>`).join('')}</div>`)}
${section(5, `<ul>${checklist.map(line => `<li data-find>${esc(line)}</li>`).join('')}</ul>`)}
<footer><a href="#top">回到顶部 ↑</a></footer></main>
<script>
const search = document.querySelector('#search');
const status = document.querySelector('#results');
const entries = Array.from(document.querySelectorAll('[data-find]'), node => ({node, text: node.textContent.normalize('NFKC').toLowerCase()}));
const groups = document.querySelectorAll('main section, [data-group]');
search.closest('.search').hidden = false;
function filter() {
  const words = search.value.normalize('NFKC').toLowerCase().trim().split(/\\s+/).filter(Boolean);
  let count = 0;
  for (const entry of entries) {
    entry.node.hidden = !words.every(word => entry.text.includes(word));
    if (!entry.node.hidden) count += 1;
  }
  for (const group of groups) group.hidden = !group.querySelector('[data-find]:not([hidden])');
  status.textContent = !words.length ? '' : count ? '找到 ' + count + ' 项' : '没有匹配；试试前缀、参数或功能名。';
}
search.addEventListener('input', filter);
for (const link of document.querySelectorAll('a[href^="#"]')) {
  link.addEventListener('click', () => {
    const target = document.getElementById(link.hash.slice(1));
    if (target?.hidden) { search.value = ''; filter(); }
  });
}
</script></body></html>
`;

export function renderGuide() {
  return { html, md: markdown };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [extension, content] of Object.entries(renderGuide())) {
    writeFileSync(new URL(`onepage-naming-guide.${extension}`, spec), content);
  }
}
