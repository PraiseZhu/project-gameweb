/** one-page 设计师命名速查生成器：同一份结构化内容生成离线自包含 HTML 与 Markdown。零第三方依赖。 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVE_PREFIXES, CONTRACT_DATE, CONTRACT_VERSION, DATA_KINDS, LANG_CODES, LEGACY_ONLY,
  NEW_PARAMS, PARAM_NAMES, PARTS, PREFIX_NAMES,
} from '../spec/onepage.mjs';

const spec = new URL('../spec/', import.meta.url);
const source = readFileSync(new URL('onepage-naming.md', spec), 'utf8');
const descriptions = new Map([...source.matchAll(/^\| ([a-z]+)\/ \| ([^|]+?) \|$/gm)]
  .map(([, name, text]) => [name, text]));

const EDITION = '2026-12-23';

// [prefix, 想要做什么, 简短职责, 标在哪, 照着写, 注意边界, 依据, badge?]
const prefixGroups = [
  {
    id: 'structure',
    label: '结构 · 页面骨架与区块',
    items: [
      [
        'sec', '把页面分成第 1、2、3 屏', '页面分屏',
        '标在每一屏的最外层 Frame。编号是排序和导航跳转的依据。',
        'sec/2-奖励',
        '编号以正整数开头、同页不重号；不要嵌套 sec/，也不要放进 img/、switch/、modal/ 内。新 one-page 按最终标准切屏。',
        '前缀总表 / §二、§三',
      ],
      [
        'title', '标出这一屏的主标题模块外层', '每屏主标题外层',
        '标在每屏主标题组合的外层 Frame（含装饰与文字）。',
        'title/奖励标题',
        'one-page 新增前缀。只标外层容器，内部文字保留普通 TEXT，不要再套一层标题标记；需要动效时，普通分区配合 @motion 引用 section-title，首屏标题随首屏组合走 first-screen（不可给首屏套 section-title）。',
        '前缀总表 / 动效目录', '新增',
      ],
      [
        'grp', '把一组有独立语义的内容当成整体', '独立通用内容模块',
        '标在需要独立识别、显隐、绑定状态或作为空态/前景组的模块容器。',
        'grp/活动说明',
        '纯排版编组、遮罩和技术 wrapper 不要标；有更具体类型（如 list/、switch/）时优先用具体前缀。不自造 card/、panel/。可选 @lang=<语言码> 只在指定语言出现，禁挂其它参数。',
        '前缀总表 / §一、§二',
      ],
      [
        'fix', '让导航、悬浮按钮钉在屏幕上', '视口固定块',
        '标在悬浮层外框容器；里面可点击的按钮仍各自标 btn/。',
        'fix/悬浮导航@from=2',
        '不写 @from 表示进页即固定；@from=2 表示从第 2 屏起显示。全页对象按全页范围解析，复用与显示范围须明确。',
        '前缀总表 / §三',
      ],
      [
        'ref', '放标注、滚动示意等说明稿，不给前端做', '参考说明稿',
        '标在整块说明图或对齐参考的外层 Frame。',
        'ref/对齐参考',
        '整个子树不参与产品呈现，也不能成为 @for、@show 或任何动作的目标。不要把真正要交付的素材放进去。',
        '前缀总表 / §二、§三',
      ],
    ],
  },
  {
    id: 'visual',
    label: '视觉 · 素材、底图与主视觉',
    items: [
      [
        'img', '放需要导出的插图、图标或美术字', '视觉素材',
        '标在需要导出的视觉素材层；含可改文字时文字仍保持独立 TEXT。',
        'img/奖励图',
        'one-page 中 img/ 内部可编辑文字按分离规则排除出底图，不会把字压死在图里；多语言换图用 img 组件集 + lang 变体，不挂 @lang。',
        '前缀总表 / exportPolicy',
      ],
      [
        'bg', '放整块固定背景底图', '固定背景素材',
        '标在实际的大背景素材层，不包住前面的按钮和可改文案。',
        'bg/背景',
        '整图导出，内部文字不拆、不能在里面加 @field 或 @show 要求分离文字。',
        '前缀总表 / §二',
      ],
      [
        'kv', '放主视觉分层，或做分层视差', '主视觉固定层',
        '标在主视觉独立的固定素材层；需要视差时各层同父级分别命名。',
        'kv/主视觉@parallax=0.4',
        '整层导出、内部文字不拆；仅写 @parallax 系数不能代替明确的视差规则，规则明确后才接入视差。',
        '前缀总表 / §二、§四',
      ],
    ],
  },
  {
    id: 'interactive',
    label: '交互 · 点击、弹窗与开合菜单',
    items: [
      [
        'btn', '让一个可见控件可以被点击', '可见点击部件',
        '标在可点击按钮的根层；动作通过 @link、@go、@sec、@action 或配置明确。',
        'btn/下一屏@sec=next',
        '只写 btn/ 不等于已定义动作，动作和目标必须明确；外链正式地址写进配置，不要把 URL 写死在图层名里。',
        '前缀总表 / §三',
      ],
      [
        'hot', '在画面上方盖一块透明点击区域', '透明点击热区',
        '标在透明命中区域层本身，不要标在底下的视觉图上。',
        'hot/详情热区@go=modal/详情',
        '可用 @link、@go、@action、@lang，不能挂 @sec；可见按钮请用 btn/，并遵守焦点与防误触标准。',
        '前缀总表 / §三',
      ],
      [
        'modal', '点击按钮后弹出一扇独立弹窗', '独立弹窗',
        '标在页面正常稿之外的独立弹窗 Frame，窗内画好关闭按钮。',
        'modal/详情',
        '默认隐藏、一次只开一层。入口用 @go=modal/详情 抄完整图层名（不写 Figma ID）；@show 不会主动打开弹窗。',
        '前缀总表 / §二、§三',
      ],
      [
        'dropmenu', '点击展开菜单，再点选具体项', '开合菜单',
        '标在菜单组件集根层，用精确小写 on / off 变体表达展开与收起。',
        'dropmenu/语言菜单',
        '不要写 @on / @off / @state / @link / @go / @sec；可挂 @lang=<语言码> 只在指定语言出现（组件集根声明后未单独声明的页实例继承，自身优先）。每个选项动作须明确，语言菜单用于链接各独立语言页。',
        '前缀总表',
      ],
    ],
  },
  {
    id: 'composite',
    label: '复合与动态 · 列表、轮播与程序内容',
    items: [
      [
        'list', '把同类条目组织成列表或固定槽位', '同类条目集合',
        '标在列表容器根层；直接子项使用 item/。',
        'list/奖励@data=list:rewards',
        '静态列表按设计呈现；接数据时必须用 @data=list: 或 @data=slots: 明确种类，可变列表须有 Auto Layout 或等价排布。',
        '前缀总表 / §二',
      ],
      [
        'item', '标出列表里的一条完整卡片或条目', '列表完整条目',
        '标在 list/ 的直接子项；可变列表只在唯一样板条目上加 @template。',
        'item/奖励卡@template',
        '只作为 list/ 的直接条目边界；可变列表不靠条目数量猜测重复关系，固定槽位也不随数据增删格子。',
        '前缀总表 / §二',
      ],
      [
        'scroll', '让一块局部区域可以横滑或竖滑', '局部滚动区',
        '标在可滚动的视口外框，第一个子层作为内容轨道。',
        'scroll/活动记录@y',
        '默认横滑（@x），竖滑写 @y，两者互斥；用于局部连续滚动，不混同整页切屏（sec/）或翻页轮播（switch/）。',
        '前缀总表 / §三',
      ],
      [
        'switch', '切换整组面板或做翻页轮播', '切换器 / 轮播容器',
        '标在切换内容的容器外框；配页签用 tab/，配圆点用 ind/，配页码用 dyn/@part=pager。',
        'switch/奖励轮播',
        '页签、指示器、页码和空态如果不是嵌套在对应 switch/ 内部，就必须用 @for 明确指向目标 switch/，不靠位置猜归属。',
        '前缀总表 / §三',
      ],
      [
        'tab', '用一整排页签点击切换内容', '整组页签条',
        '标在页签条容器，并确保与对应 switch/ 的内容对应和选中态清楚。switch 组件集的变体属性值就是每个面板的页签状态（例：Property 1=国服 的面板对应国服页签）；每个面板变体内嵌的页签条实例，其变体属性值必须等于该面板变体值；页签按钮对象名（去掉 btn/ 前缀）等于哪个变体值就切到哪个面板，画稿时保持两边名字一一对应。',
        'tab/奖励分类@for=switch/奖励分类',
        '只关联 switch/；仅当嵌套在目标 switch/ 内部时可省略 @for，作为兄弟摆放时须显式写 @for=switch/名称。按钮名对不上任何变体值、对出多个变体、或页签条变体值与面板变体值不一致时工具报 TAB_VARIANT_MISMATCH，不会猜。这套对应只适用于组件集里带 tab/ 页签条的 switch/；不嵌页签条的 switch/（如只有有视频/空状态的数据状态变体）不适用。选中态直接画在页签条各变体内，不用另外声明。',
        '前缀总表 / §三',
      ],
      [
        'ind', '用圆点或指示条显示轮播进度', '轮播进度指示',
        '标在指示器组件或实例；只关联已分页的 switch/。',
        'ind/奖励进度@for=switch/奖励轮播',
        '指示器数量和激活态跟随实际页数；仅嵌套在目标 switch/ 内时可省略 @for，作为兄弟摆放时须显式写 @for=switch/名称。',
        '前缀总表 / §三',
      ],
      [
        'dyn', '放程序动态渲染的页码、倒计时等对象', '程序动态对象',
        '标在运行时由程序更新内容的功能容器（例如轮播页码外层）。',
        'dyn/页码@part=pager@for=switch/奖励轮播',
        '具体功能按项目需求与合同实现，不设通用业务参数；不把普通可编辑文案随手标成 dyn/。',
        '前缀总表 / §一、§三',
      ],
    ],
  },
];

const allPrefixCards = prefixGroups.flatMap(group => group.items.map(item => ({
  groupId: group.id,
  groupLabel: group.label,
  name: item[0],
  want: item[1],
  shortTitle: item[2],
  where: item[3],
  example: item[4],
  boundary: item[5],
  sourceRef: item[6],
  badge: item[7] || '',
})));

const sortedPrefixCards = [...allPrefixCards].sort((a, b) => a.name.localeCompare(b.name));

// 分组参数表：默认展开「日常常用（12行13名）」+ 2 个默认折叠「进阶选填（5行 + 2行）」，共 19 行覆盖全部 20 个参数
const paramGroups = [
  {
    id: 'param-core',
    advanced: false,
    title: '日常常用参数（默认展开 · 覆盖跳转、定位、语言、空态/页码/前景与轮播连线）',
    note: '画常规静态活动页只看这一张表就够了；不写参数也能先画好前缀骨架，正式外链 URL 留给配置。',
    rows: [
      [['link'], '@link=<配置键>', 'btn / hot', '外链跳转入口', '填已登记的链接键，正式 http(s) 地址由配置提供；links 项须自有 url 属性，仅显式写 url: null 时不阻断并进入开发待办，缺 url 字段会报错（LINK_CONFIG）。', 'btn/了解更多@link=details', ''],
      [['go'], '@go=<目标或键>', 'btn / hot', '开弹窗或触发非外链动作', '开弹窗直接抄完整弹窗名（如 modal/详情）；其它非外链动作填已登记的 actions 配置键。', 'btn/详情@go=modal/详情', ''],
      [['sec'], '@sec=<N | next>', 'btn', '滚动跳转到第 N 屏或下一屏', '英文 next 必须照写（AI 直接按英文识别）；只用于页面分屏滚动，不用于轮播翻页。', 'btn/下一屏@sec=next', '扩展', [
        ['N', '指定第 N 屏', '填正整数屏号（如 @sec=2），跳到对应分屏'],
        ['next', '下一屏', '跳到下一个可见屏，到最后一屏再点会回到首页'],
      ]],
      [['from'], '@from=<N>', 'fix', '从第 N 屏起显示固定块', 'N 为正整数且对应分屏存在；不写表示进页即固定。', 'fix/悬浮导航@from=2', ''],
      [['parallax'], '@parallax=<0–1>', 'kv', '声明主视觉视差系数', '取值 0～1；系数不能代替明确的视差规则，规则确认后才接入。', 'kv/主视觉@parallax=0.4', ''],
      [['x', 'y'], '@x / @y', 'scroll', '局部滚动方向（横滑 / 纵滑）', '纯标记无值、两者互斥；不写默认横滑。', 'scroll/活动记录@y', '', [
        ['@x', '横向滚动', '默认横滑，一般可省略'],
        ['@y', '纵向滚动', '局部区域上下滑动时标在 scroll/ 上'],
      ]],
      [['lang'], '@lang=<语言码>', 'btn / hot / grp / dropmenu', '仅在指定语言显示该节点（dropmenu 可挂组件集根由页实例继承）', `精确小写 ${LANG_CODES.join(' / ')}，逗号分隔、不重复无空格；不用于图片、语言组内按钮或弹窗内容；dropmenu 禁挂 @on/@off/@state/@link/@go/@sec 等其它参数（中文对照见文末多语言码表）。`, 'dropmenu/多语言@lang=en,kr,tw', ''],
      [['part'], `@part=<${PARTS.join(' | ')}>`, '按职责选对象', '标明前景、页码或空态身份（画了才标）', '英文关键字必须照写（AI 直接按英文识别）；不改变图层遮挡顺序，没画就不用标。', 'img/装饰@part=foreground', '新增', [
        ['foreground', '前景装饰层', '飘在主体或内容前面的点缀元素（标在 img/、kv/、grp/）'],
        ['pager', '轮播页码（常用）', '实时变化的页码，如 1/5（外层标 dyn/；单层一个 pager 就够）'],
        ['empty', '空状态', '列表或轮播暂无数据时的占位图/文案（标在 grp/、img/）；也可以画成 switch 组件集的一个状态变体，变体里照常标 @part=empty，两者等效，0 条时自动显示它'],
        ['page-current', '当前页数字（拆层才用）', '仅当“当前页”和“总页数”做成两个样式不同的文字层时标在当前页 TEXT 上'],
        ['page-total', '总页数数字（拆层才用）', '拆成两层时标在总页数 TEXT 上；合在同一层用 pager 就不用写'],
      ]],
      [['layer'], '@layer=top', '前景装饰', '让这一层压住本屏正文', '只接受 top，并且只能挂在可以标前景的对象上。它只抬高本屏里的这一层，不能挡住菜单和弹窗。', 'img/装饰@part=foreground@layer=top', '新增'],
      [['for'], '@for=<目标对象>', 'pager / ind / empty / tab 等', '指明“我归哪个轮播/列表管”', '仅嵌套在目标 switch/（或 list/）内部时可省略；作为同屏兄弟摆放须显式写 @for=switch/名称，跨屏写 sec/2::switch/名称。只定目标，不产生点击动作。', 'dyn/页码@part=pager@for=switch/奖励轮播', '新增'],
      [['back'], '@back=modal/<弹窗名>', 'btn / hot（弹窗内）', '多级弹窗返回上一层弹窗', '只允许写在弹窗内部按钮上，值必须指向 modal/<弹窗名> 的其它弹窗；不能指向当前弹窗自身，不能与 @go / @link / @action 等动作来源冲突。', 'btn/返回@back=modal/主弹窗', '新增'],
      [['align'], '@align=v-center', 'grp / switch / item / copy', '轮播或说明正文区域垂直居中', '只接受 v-center；在清单中记录为垂直居中契约，供多语言等长文案区域对齐。', 'grp/说明正文@align=v-center', '新增'],
    ],
  },
  {
    id: 'param-data',
    advanced: true,
    summary: '进阶选填 ① · 接后台动态数据才用（5 个参数：@data / @template / @field / @show / @state）— 纯静态页可跳过',
    title: '进阶选填 ① · 接后台动态数据（one-page 新增 5 个参数）',
    note: '文案和卡片数写死的纯静态页一个都不用写；只有内容需随后台接口增减或替换时才展开照抄。做稿时拿不准可先画静态，B2 问“静态还是动态”选动态后再按提示补标。路径区分大小写，相对路径取当前条目，$.路径 取接口根。',
    rows: [
      [['data'], `@data=<${DATA_KINDS.join('|')}>:<路径>`, 'list / 数据容器', '告诉程序这里要接后台列表或对象', '冒号前的英文前缀必须照写（AI 直接按英文识别），冒号后接后台字段路径。', 'list/奖励@data=list:rewards', '新增', [
        ['list:', '动态列表', '后台返回几条就排几张卡（仅用于 list/，须配 1 张 @template 样板卡）'],
        ['slots:', '固定槽位', '稿上格子数写死，只往里依次填后台数据（仅用于 list/）'],
        ['object:', '单条对象容器', '不循环，只给内部 @field 提供统一的路径起点'],
      ]],
      [['template'], '@template', '可变列表里的 item', '指定可变列表唯一的样板卡片', '纯标记无值；同一个 @data=list: 下只挑一张样板 item/ 标 @template，且列表须有 Auto Layout 或等价排布。', 'item/奖励卡@template', '新增'],
      [['field'], '@field=<字段路径>', 'TEXT / img / 链接入口 / 合同 dyn', '指明哪段字、哪张图要换成后台字段', '相对路径取当前条目字段，$.路径 取根字段；不能拆绑 bg/、kv/ 内文字，普通 TEXT 绑定前先另起用途名。', '奖励名称@field=name', '新增'],
      [['show'], '@show=<布尔路径>', '产品对象或 TEXT', '按后台开关控制是否显示', '不用在 ref/ 或 bg/kv 内部；只做显示开关，不会主动打开 modal/ 或 dropmenu/。整屏隐藏时对应导航同步隐藏。', 'sec/3-奖励@show=is_rewards_visible', '新增'],
      [['state'], '@state=<字段路径>', '已画状态的组件对象', '按后台状态值切换已画出的变体', '必须在配置中明确变体属性与值映射；只切稿上已画状态，不自动造状态，也不替代语言、弹窗或轮播控制。', 'grp/报名@state=status', '新增'],
    ],
  },
  {
    id: 'param-overrides',
    advanced: true,
    summary: '进阶选填 ② · 特殊按钮动作与动效覆写（2 个参数：@action / @motion）— 平时可留给 B2 卡片和系统自动配',
    title: '进阶选填 ② · 特殊动作与动效覆写（one-page 新增 2 个参数）',
    note: '按钮只写 btn/上一页、btn/复制 不写 @action 完全可以，B2 会弹卡片让你点选；标准动效系统也会按 sec/、title/、list/ 等前缀自动配。只在你要提前手动指定特例时才写。',
    rows: [
      [['action'], '@action=<动作键>', 'btn / hot 动作入口', '引用外链/开窗/跳屏之外的非外链动作', '只支持规范动作类型（关窗、翻页、复制文本、显隐目标、切态等），不写脚本，也不用它冒充外链。', 'btn/关闭@action=close-details', '新增'],
      [['motion'], '@motion=<动效键>', '有动效职责的模块或视觉对象', '手动指定项目已登记的标准动效键', '只写配置键，不在图层名写毫秒或曲线；普通分区标题用 section-title，首屏走 first-screen；父子同时加动效原则上阻断，普通正文不逐段加动效。', 'list/奖励@motion=rewards-entry', '新增'],
    ],
  },
];

const allParamRows = paramGroups.flatMap(group => group.rows);

// 强校验：与 onepage.mjs / onepage-naming.md 零漂移
function checkNames(label, actual, expected) {
  if (actual.length !== expected.length || new Set(actual).size !== actual.length || expected.some(name => !actual.includes(name))) {
    throw new Error(`${label}覆盖与正式规范不一致`);
  }
}

checkNames('前缀', allPrefixCards.map(card => card.name), PREFIX_NAMES);
checkNames('前缀正文', [...descriptions.keys()], PREFIX_NAMES);
const glossaryTokens = param => (allParamRows.find(([names]) => names.includes(param))?.[7] ?? []).map(([token]) => token);
checkNames('@part 枚举对照', glossaryTokens('part'), PARTS);
checkNames('@data 枚举对照', glossaryTokens('data').map(token => token.replace(/:$/, '')), DATA_KINDS);
checkNames('参数', allParamRows.flatMap(([names]) => names), PARAM_NAMES);
if (!source.includes(CONTRACT_VERSION) || PREFIX_NAMES.length !== 19 || PARAM_NAMES.length !== 20 || NEW_PARAMS.length !== 12
    || allParamRows.length !== 19 || LEGACY_ONLY.join(',') !== 'mix' || !PREFIX_NAMES.includes('title') || PREFIX_NAMES.includes('mix')) {
  throw new Error('one-page 速查的版本、计数或新旧链边界已变化');
}

const quotedExamples = [
  '文案@field=' + JSON.stringify('["说明@版本"]'),
  'btn/更多@link=' + JSON.stringify('details@event'),
];

const languageRule = '稿上值只认精确小写：cn 简体中文 · tw 繁體中文 · en English · jp 日本語 · kr 한국어。页面映射：zh-CN→cn、zh-TW→tw、en→en、ja→jp、ko→kr。CN、tc、ja-JP 均不合法。';

const scenes = [
  {
    code: 'A',
    id: 'screen',
    advanced: false,
    title: '一屏骨架：分屏、主标题、固定底图与前景装饰',
    visual: 'screen',
    tree: [
      'sec/2-奖励',
      '├─ bg/背景                         ← 整图含字，内部文字不拆',
      '├─ title/奖励标题                  ← 每屏主标题外层（one-page 新增）',
      '│  └─ 活动奖励（普通 TEXT）',
      '├─ img/奖励图                      ← 视觉素材，可编辑文字自动分离',
      '└─ img/晶体装饰@part=foreground    ← 独立前景身份，不改变遮挡顺序',
      '',
      'fix/悬浮导航@from=2                ← 第 2 屏起固定在视口',
      '└─ btn/下一屏@sec=next             ← 跳到下一个可见屏，末屏回首页',
    ],
    notes: [
      'title/ 标在每屏主标题外层 Frame，内部文字保持普通 TEXT，不再另加标题前缀。',
      'bg/ 与 kv/ 整图导出不拆字，不能往里面挂 @field；img/ 里的可编辑文字独立保留。',
      '@part=foreground 记录前景身份。默认放在背景之上、正文之下；需要压住本屏正文时再写 @layer=top。不会自动添加动画，也不能挡住菜单和弹窗。',
    ],
    ref: '前缀总表 / §一、§三',
  },
  {
    code: 'B',
    id: 'carousel',
    advanced: false,
    title: '轮播与分页：switch、tab、圆点、页码与空态联动',
    visual: 'carousel',
    tree: [
      'sec/2-奖励',
      '├─ tab/分类@for=switch/奖励轮播',
      '├─ switch/奖励轮播',
      '│  └─ list/奖励',
      '├─ ind/进度@for=switch/奖励轮播',
      '├─ dyn/页码@part=pager@for=switch/奖励轮播',
      '│  ├─ 当前页@part=page-current     ← 拆两段时分别标注',
      '│  └─ 总页数@part=page-total',
      '└─ grp/暂无奖励@part=empty@for=switch/奖励轮播',
    ],
    notes: [
      '单段 TEXT 显示“01/04”须标 dyn/页码@part=pager（带 dyn/ 前缀）；拆两段时在外层 dyn/ 标 pager 和 @for，子文字标 page-current / page-total。',
      '页码按两位补零，明确 0 条时隐藏页码并显示已画的 @part=empty；加载失败不等于空态，1 页有设计时显示 01/01。',
      '仅嵌套在目标 switch/（或 empty 嵌套在目标 list/）内部时可省略 @for；作为同屏兄弟摆放须显式写 @for，跨屏写 @for=sec/2::switch/奖励轮播。',
    ],
    ref: '§一、§三',
  },
  {
    code: 'C',
    id: 'overlays',
    advanced: false,
    title: '弹层与菜单：独立 modal 弹窗与 on/off 开合菜单',
    visual: 'overlays',
    tree: [
      '页面内入口',
      '└─ btn/查看详情@go=modal/详情',
      '',
      '页面稿外独立 Frame',
      '└─ modal/详情                      ← 默认隐藏、单弹层',
      '   └─ btn/关闭                     ← 可在 B2 选关闭动作或写 @action=close-details',
      '',
      'dropmenu/语言菜单（组件集）',
      '├─ state=off',
      '└─ state=on',
      '   ├─ btn/简体中文@link=cn-page    ← 语言菜单链接独立语言页',
      '   └─ btn/English@link=en-page',
    ],
    notes: [
      'modal/ 独立放在正常页面稿之外，入口 @go 完整抄弹窗图层名；窗内名字含「关闭」或 close 的按钮自动关闭该窗，「×」仍可在 B2 选关闭。',
      'dropmenu/ 变体值必须精确小写 on / off，不写 @on / @off；每个菜单项动作明确。',
      '@show 只是可用/可见门，绝不会主动打开 modal/ 或 dropmenu/。',
    ],
    ref: '前缀总表 / §二、§三',
  },
  {
    code: 'D',
    id: 'languages',
    advanced: false,
    title: '多语言三招：换单图、换整组、只限制指定语言出现（btn/、hot/、grp/、dropmenu/ 支持 @lang）',
    visual: 'languages',
    tree: [
      '① 同位置换图：img 组件集 + lang 变体',
      'img/标题图（组件集）',
      '├─ lang=cn',
      '└─ lang=en                         ← 页面上只放一个实例',
      '',
      '② 按语言换不同动作组：无前缀组件集 + lang 变体',
      '首屏行动区（无前缀组件集）',
      '├─ lang=cn → btn/预约@go=modal/预约',
      '└─ lang=en → btn/了解更多@link=details',
      '',
      '③ 仅特定语言才出现：btn/、hot/、grp/、dropmenu/ 上写 @lang（dropmenu/ 仅此一个参数）',
      'btn/地区提示@go=modal/地区提示@lang=cn,tw',
    ],
    notes: [
      '① 和 ② 保持 Figma 变体名 lang=cn / lang=en，页上只放 1 个实例；不要写成 img/标题@lang=cn。',
      '@lang 可挂 btn/、hot/、grp/、dropmenu/（dropmenu 仅此一个参数），不挂在图片、语言组件集内部按钮或弹窗内容上。',
      '语言菜单负责切到独立语言页；切到缺失变体的语言显式报错，不默默回退中文。',
    ],
    ref: '§二、§三 / 多语言规则',
  },
  {
    code: 'E',
    id: 'scroll',
    advanced: false,
    title: '局部滑动：scroll 视口套 list 内容轨道',
    visual: 'scroll',
    tree: [
      'scroll/活动记录@y                  ← 竖向滑动视口（横滑写 @x 或省略）',
      '└─ list/记录列表                   ← 第一个子层作为内容轨道',
      '   ├─ item/记录行1',
      '   └─ item/记录行2                 ← 接后台动态条数时再加 @data 与 @template',
    ],
    notes: [
      'scroll/ 只负责局部连续滚动，不用于整页切屏（sec/）或整块分页切换（switch/）。',
      '@x 与 @y 都是纯标记，不写等号、不能同时出现；仅有 list/ 不会自动变成可滑动区域。',
    ],
    ref: '前缀总表 / §二',
  },
  {
    code: 'F',
    id: 'data',
    advanced: true,
    title: '接数据两种列表：可变模板 list vs 固定槽位 slots',
    visual: 'data',
    tree: [
      '① 按数组条数动态增减（可变列表）',
      'list/奖励@data=list:rewards        ← 须有 Auto Layout 或等价排布',
      '└─ item/奖励卡@template            ← 同列表只标一个样板 item',
      '   ├─ 奖励名称@field=name          ← 相对路径取当前条目字段',
      '   └─ img/奖励图@field=image',
      '',
      '② 格子数量写死，只往格子里填值（固定槽位）',
      'list/展示位@data=slots:featured    ← 不随数据条数增删格子',
      '├─ item/左槽',
      '└─ item/右槽',
    ],
    notes: [
      '可变列表必须明确唯一 @template，工具不会随便拿第一个 item 当模板；缺 Auto Layout 会报错。',
      '固定槽位不增删格子，数据与槽位的对应方式及少值缺省在 B2 明确，不靠对象键顺序猜。',
      '相对字段路径默认取最近数据上下文，写 $.字段 才从接口根对象读取。',
    ],
    ref: '§二',
  },
  {
    code: 'G',
    id: 'motion',
    advanced: true,
    title: '动效与数据状态：引用标准键，只切已画出的状态',
    visual: 'motion',
    tree: [
      'sec/2-活动',
      '├─ title/活动标题                  ← 普通分区标题（需动效时在配置登记 section-title）',
      '├─ list/奖励@motion=rewards-entry  ← 规范示例配置键（config.motions 映射到 9.2）',
      '└─ grp/报名@state=status           ← 按接口字段切已画变体',
      '   ├─ status=on',
      '   └─ status=off',
    ],
    notes: [
      '@motion 引用的键必须先在项目 config.motions 登记并映射到标准目录（8.1 / 8.2 / 9.1 / 9.2 / 9.3）；不在图层名里写毫秒、缓动曲线，也不编未登记键。',
      '普通分区标题用 section-title，首屏走 first-screen 组合规则；父子同时加 @motion 原则上阻断，普通正文不逐段加动效。',
      '@state 必须对应设计稿里真实存在的组件变体，值映射在 B2 确认，不会替你凭空造状态。',
    ],
    ref: '§二、§四 / 动效目录',
  },
];

const handoffRows = [
  [
    '结构与素材',
    '分屏（sec/）、主标题外层（title/）、模块（grp/）、固定整图（bg/kv）、可分离文字的图（img/）与真实排布。',
    '结构有歧义直接回稿修改确认，不用 B2 口头重画页面。',
  ],
  [
    '接数据与列表',
    '标清数据种类（list / slots / object）、准确字段路径（@field）、唯一样板（@template）、固定槽位与空态稿（@part=empty）。',
    '确认字段合同、数据样例、固定槽位映射、少值缺省与正式接口地址（地址由开发填）。',
  ],
  [
    '按钮、链接与动作',
    '画出入口（btn/hot）、弹窗（modal/）、菜单 on/off；用 @link / @go / @sec / @action 标出明确动作或目标，歧义时补 @for。',
    '补填正式外链 URL（links 项须自有 url 属性，仅显式设 url: null 才进开发待办，缺 url 字段会报错）与动作配置详情；绝不凭按钮文案猜测链接或动作。',
  ],
  [
    '动效与数据状态',
    '画出所有需要的状态变体（@state），有已确认动效规则的模块标 @motion=键。',
    '确认状态值映射、标准动效规则号（8.1～9.3）、作用单位（整体/条目）与触发时机。',
  ],
  [
    '多语言与字体',
    '保留交付范围内的语言变体（img / 无前缀组件集 + lang 轴）、@lang（btn/、hot/、grp/、dropmenu/）和可编辑 TEXT。',
    '确认交付语种、缺失素材处置、外语字体资源映射与授权、各语言页跳转地址。',
  ],
];

const checks = [
  ['确认走的是 one-page，绝不用 mix/', '本速查专用于新 one-page 流程：新增 title/ 标每屏主标题外层，旧链的 mix/ 已禁用；不要自造 txt/、card/、panel/、swpage/。'],
  ['只命名需要识别的层，保护普通 TEXT', '普通排版编组保持原名，可改文字不加 txt/。TEXT 自动名等于正文时就算含 @ 也不当命令；要绑定字段时先起用途名再写 @field=...。'],
  ['固定底图与可编辑素材分清楚', 'bg/ 和 kv/ 整图导出，里面文字不拆、不加 @field；img/ 内的可编辑文字会自动排除在底图外，别把要改的字压成位图。'],
  ['带 @ 或引号的值用双引号转义', '枚举值用精确小写，字段路径和配置键保留原大小写，同一参数不重复写两次；值里含 @ 或引号时用双引号按 JSON 字符串转义。'],
  ['分清可变列表与固定槽位', '按数据增减的列表标 @data=list: + 唯一 @template + Auto Layout；格子数固定的标 @data=slots:，不标 @template。'],
  ['页码、空态、页签都要找得到唯一目标', 'tab/、ind/、@part=pager 和 @part=empty 如果不是嵌套在目标 switch/（或 list/）内部，作为同屏兄弟摆放必须显式写 @for 指向确切目标；跨屏写 sec/N::switch/名称。'],
  ['多语言入口不混用', 'modal/ 放页面外并画关闭入口；dropmenu/ 只认小写 on/off 且只可额外挂 @lang；img/ 换图走组件集 lang 变体；@lang 可挂 btn/hot/grp/dropmenu，禁挂 img 与语言组内按钮。'],
  ['不做 B2 和开发的活', '设计稿里不写死正式 URL、接口地址、Figma 节点 ID 或动画毫秒数；这些统一留给 B2 问答与项目配置收口。'],
];

const chapters = [
  ['lookup', '功能索引'],
  ['prefixes', '命名卡片'],
  ['params', '参数对照'],
  ['scenes', '场景示例'],
  ['handoff', 'Figma/B2 分工'],
  ['check', '交稿自查'],
];

const title = 'one-page 设计师命名速查 · Gameweb';
const summary = `${CONTRACT_VERSION} · ${PREFIX_NAMES.length} 个现役前缀（新增 title/，停用 mix/）· ${allParamRows.length} 行参数对照，逐名覆盖 ${PARAM_NAMES.length}/${PARAM_NAMES.length}（旧 ${PARAM_NAMES.length - NEW_PARAMS.length} + 新 ${NEW_PARAMS.length}）`;

const esc = value => String(value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const code = value => `<code>${esc(value)}</code>`;
const mdCode = value => '`' + value + '`';
const fence = lines => ['```text', ...lines, '```'].join('\n');

// 专属界面结构线框 SVG（零 url() 引用，纯 path 箭头，兼容严格 CSP 与自包含测试）
function diagram(kind) {
  const box = (x, y, w, h, label, cls = '') =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8"${cls ? ` class="${cls}"` : ''}/>` +
    (label ? `<text x="${x + w / 2}" y="${y + h / 2 + 6}" text-anchor="middle">${esc(label)}</text>` : '');
  const arrowRight = (x1, y, x2) =>
    `<path d="M${x1} ${y} L${x2 - 8} ${y}" class="arrow"/><path d="M${x2} ${y} L${x2 - 10} ${y - 5} L${x2 - 10} ${y + 5} Z" class="arrow-head"/>`;
  const arrowLeft = (x1, y, x2) =>
    `<path d="M${x1} ${y} L${x2 + 8} ${y}" class="arrow"/><path d="M${x2} ${y} L${x2 + 10} ${y - 5} L${x2 + 10} ${y + 5} Z" class="arrow-head"/>`;
  const arrowDown = (x, y1, y2) =>
    `<path d="M${x} ${y1} L${x} ${y2 - 8}" class="arrow"/><path d="M${x} ${y2} L${x - 5} ${y2 - 10} L${x + 5} ${y2 - 10} Z" class="arrow-head"/>`;

  let inner = '';
  let label = '';
  if (kind === 'screen') {
    label = '分屏骨架：sec/2 内含 bg、title、img 与前景装饰，右侧 fix 悬浮导航';
    inner =
      box(18, 14, 344, 128, '') +
      '<text x="34" y="38" class="svg-tag">sec/2-奖励 · bg/背景</text>' +
      box(34, 48, 174, 34, 'title/奖励标题', 'accent') +
      box(34, 92, 174, 36, 'img/奖励图') +
      box(222, 56, 126, 72, 'foreground', 'accent') +
      box(18, 152, 344, 44, 'sec/3 · 下一屏') +
      box(388, 42, 158, 108, 'fix/导航@from=2', 'accent') +
      arrowLeft(386, 174, 366) +
      '<text x="467" y="178" text-anchor="middle" class="svg-sub">@sec=next 切屏</text>';
  } else if (kind === 'data') {
    label = '可变列表单模板生成多卡，对比固定槽位数量不变';
    inner =
      '<rect x="16" y="14" width="256" height="182" rx="10" class="viewport"/>' +
      '<text x="144" y="38" text-anchor="middle" class="svg-tag">@data=list: 可变列表</text>' +
      box(34, 52, 92, 98, '@template', 'accent') +
      arrowRight(130, 101, 160) +
      box(164, 52, 90, 42, '条目 1') +
      box(164, 106, 90, 44, '条目 2…N', 'dashed') +
      '<text x="144" y="178" text-anchor="middle" class="svg-sub">Auto Layout 按条数增减</text>' +
      '<rect x="294" y="14" width="254" height="182" rx="10" class="dashed"/>' +
      '<text x="421" y="38" text-anchor="middle" class="svg-tag">@data=slots: 固定槽位</text>' +
      box(314, 60, 98, 86, 'item/左槽', 'accent') +
      box(430, 60, 98, 86, 'item/右槽', 'accent') +
      '<text x="421" y="178" text-anchor="middle" class="svg-sub">固定格子，只填值不增删</text>';
  } else if (kind === 'carousel') {
    label = '轮播容器配顶部 tab、底部 ind 圆点与 01/04 页码，右侧 0 条时显示 empty 空态';
    inner =
      box(18, 16, 336, 38, 'tab/分类 @for=switch', 'accent') +
      box(18, 66, 336, 84, 'switch/奖励轮播 · list/奖励') +
      '<circle cx="70" cy="176" r="7" class="accent"/><circle cx="96" cy="176" r="7"/><circle cx="122" cy="176" r="7"/>' +
      '<text x="144" y="182" class="svg-sub">ind/</text>' +
      box(224, 160, 130, 32, 'pager 01/04', 'accent') +
      arrowRight(358, 108, 392) +
      '<rect x="396" y="42" width="150" height="132" rx="10" class="dashed"/>' +
      '<text x="471" y="96" text-anchor="middle" class="svg-tag">@part=empty</text>' +
      '<text x="471" y="128" text-anchor="middle" class="svg-sub">明确 0 条时显示</text>' +
      '<text x="471" y="152" text-anchor="middle" class="svg-sub">页码同步隐藏</text>';
  } else if (kind === 'overlays') {
    label = '上方按钮开独立弹窗，下方 dropmenu 从 off 展开到 on';
    inner =
      box(20, 26, 168, 52, 'btn/查看详情', 'accent') +
      arrowRight(194, 52, 260) +
      box(266, 14, 278, 78, 'modal/详情（独立 Frame）') +
      box(504, 22, 30, 28, '×', 'accent') +
      box(20, 126, 148, 50, 'dropmenu · off', 'accent') +
      arrowRight(174, 151, 240) +
      box(246, 104, 298, 92, '') +
      box(258, 114, 104, 34, 'on · 展开', 'accent') +
      box(374, 114, 156, 32, '简体中文 @link') +
      box(374, 154, 156, 32, 'English @link');
  } else if (kind === 'languages') {
    label = '多语言三种写法：换单图、换整组动作、独立入口按语言显隐';
    inner =
      box(18, 14, 158, 50, '① img lang=cn', 'accent') +
      arrowRight(182, 39, 232) +
      box(238, 14, 158, 50, 'img lang=en') +
      '<text x="478" y="45" text-anchor="middle" class="svg-sub">同图位换素材</text>' +
      box(18, 80, 158, 50, '② cn · 预约弹窗', 'accent') +
      arrowRight(182, 105, 232) +
      box(238, 80, 158, 50, 'en · 了解更多') +
      '<text x="478" y="111" text-anchor="middle" class="svg-sub">换整组动作</text>' +
      box(18, 146, 158, 50, '③ @lang=cn,tw', 'accent') +
      arrowRight(182, 171, 232) +
      '<rect x="238" y="146" width="158" height="50" rx="8" class="dashed"/>' +
      '<text x="317" y="177" text-anchor="middle" class="svg-sub">en · 不出现</text>' +
      '<text x="478" y="177" text-anchor="middle" class="svg-sub">独立入口显隐</text>';
  } else if (kind === 'scroll') {
    label = 'scroll/@y 局部竖滑视口裁剪 list/ 轨道内的多行条目';
    inner =
      '<rect x="44" y="18" width="476" height="174" rx="10" class="viewport"/>' +
      '<text x="260" y="42" text-anchor="middle" class="svg-tag">scroll/活动记录@y · 视口裁切</text>' +
      box(68, 56, 376, 36, 'item/记录行 1（@template）', 'accent') +
      box(68, 102, 376, 36, 'item/记录行 2') +
      box(68, 148, 376, 30, 'item/记录行 3…', 'dashed') +
      arrowDown(484, 62, 168);
  } else {
    label = '左侧 @motion 引用标准动效，右侧 @state 切换组件已画状态';
    inner =
      '<rect x="18" y="18" width="250" height="174" rx="10" class="viewport"/>' +
      '<text x="143" y="44" text-anchor="middle" class="svg-tag">@motion=rewards-entry</text>' +
      arrowRight(36, 92, 86) + box(92, 70, 154, 42, 'item/奖励卡 1', 'accent') +
      arrowRight(36, 144, 86) + box(92, 122, 154, 42, 'item/奖励卡 2') +
      '<rect x="294" y="18" width="252" height="174" rx="10" class="dashed"/>' +
      '<text x="420" y="44" text-anchor="middle" class="svg-tag">grp/报名@state=status</text>' +
      box(316, 78, 86, 68, 'on', 'accent') +
      arrowRight(408, 112, 436) +
      box(442, 78, 86, 68, 'off') +
      '<text x="420" y="176" text-anchor="middle" class="svg-sub">只切已画变体，不造新态</text>';
  }
  return `<svg viewBox="0 0 565 210" role="img" aria-label="${esc(label)}">${inner}</svg>`;
}

// ===== 1. 同源 Markdown 生成 =====
const mdLines = [
  '# one-page 设计师命名速查｜按功能找，按名字查',
  '',
  `${summary}。阅读版更新：${EDITION}（契约日期 ${CONTRACT_DATE}）。本页面向设计师前期命名做稿，判定以[正式命名与绑定规范](onepage-naming.md)为准。`,
  '',
  chapters.map(([id, label]) => `- [${label}](#${id})`).join('\n'),
  '',
  '## 30 秒上手',
  '',
  '- **写法公式**：`前缀/用途名称[@参数]`（方括号只表示可选，不抄进图层名）。只命名需要程序识别的层，不要求每层补参数。',
  '- **普通 TEXT 保护**：普通可编辑文字不加 `txt/`。自动图层名等于自身正文时，哪怕正文含 `@` 也不当命令；真要绑定字段时先起用途名，例如 `奖励名称@field=name`。',
  '- **引号与大小写**：枚举值用精确小写，字段路径和配置键保留原大小写，同一参数不重复。带 `@` 或引号的值用双引号并按 JSON 字符串转义：',
  '',
  fence(quotedExamples),
  '',
  '- **新旧链边界**：`title/` 为 one-page 新增（每屏主标题外层 Frame）；`mix/` 仅属旧游戏链，**one-page 已停用**。',
  '',
  '<a id="lookup"></a>',
  '',
  '## 01 我想做什么？从这里找到命名',
  '',
  '| 我想做什么 | 命名 | 说明 |',
  '| --- | --- | --- |',
  ...allPrefixCards.map(c => `| ${c.want} | [${mdCode(c.name + '/')}](#prefix-${c.name})${c.badge ? `（${c.badge}）` : ''} | ${c.shortTitle} |`),
  '',
  '按名字查：' + sortedPrefixCards.map(c => `[${mdCode(c.name + '/')}](#prefix-${c.name})`).join(' · '),
  '',
  '> 停用提醒：`mix/` 仅用于旧游戏链，one-page 禁用。图文区块请用 `grp/` + `list/` + `item/` + `img/` + 普通 TEXT 表达。',
  '',
  '<a id="prefixes"></a>',
  '',
  '## 02 19 个现役前缀：用途、写法、边界一起看',
  '',
];

for (const group of prefixGroups) {
  mdLines.push(`### ${group.label}`, '');
  for (const card of allPrefixCards.filter(c => c.groupId === group.id)) {
    mdLines.push(
      `<a id="prefix-${card.name}"></a>`,
      `- ${mdCode(card.name + '/')} — ${card.shortTitle}${card.badge ? `（${card.badge}）` : ''}：${descriptions.get(card.name)}。`,
      `  - **想要**：${card.want}。`,
      `  - **标在哪**：${card.where}`,
      `  - **照着写**：${mdCode(card.example)}`,
      `  - **注意**：${card.boundary}`,
      `  - **依据**：${card.sourceRef}。`,
      '',
    );
  }
}

mdLines.push('<a id="params"></a>', '', '## 03 @ 参数对照：只接在允许的对象上', '');
for (const group of paramGroups) {
  mdLines.push(
    `### ${group.title}`,
    '',
    group.note,
    '',
    '| 写法 | 适用对象 | 作用与边界 | 完整例子 |',
    '| --- | --- | --- | --- |',
    ...group.rows.map(([names, , roles, action, detail, example, badge, glossary = []]) => {
      const enumSuffix = glossary.length
        ? `<br>${glossary.map(([token, zh, desc]) => `${mdCode(token)} **${zh}**：${desc}`).join('<br>')}`
        : '';
      return `| ${names.map(n => mdCode('@' + n)).join(' / ')}${badge ? `（${badge}）` : ''} | ${roles} | ${action}。${detail}${enumSuffix} | ${mdCode(example)} |`;
    }),
    '',
  );
}

mdLines.push('<a id="scenes"></a>', '', '## 04 放进具体场景：层级照着搭', '');
for (const scene of scenes) {
  mdLines.push(
    `<a id="scene-${scene.id}"></a>`,
    `### ${scene.code} · ${scene.title}`,
    '',
    fence(scene.tree),
    '',
    ...scene.notes.map(n => `- ${n}`),
    '',
    `依据：${scene.ref}。`,
    '',
  );
}
mdLines.push('### 多语言码对照', '', languageRule, '');

mdLines.push(
  '<a id="handoff"></a>',
  '',
  '## 05 Figma 必标 vs B2 补问',
  '',
  '| 领域 | 必须在 Figma 稿标清 | 留给 B2 补问 / 开发填写 |',
  '| --- | --- | --- |',
  ...handoffRows.map(row => `| ${row.join(' | ')} |`),
  '',
  '<a id="check"></a>',
  '',
  '## 06 交稿前，把这 8 条边界过一遍',
  '',
  ...checks.map(([head, body], idx) => `- [ ] **${String(idx + 1).padStart(2, '0')} · ${head}**：${body}`),
  '',
);

const markdown = mdLines.join('\n');

// ===== 2. 离线自包含 HTML 生成（复用旧版成熟骨架 + 强化分类与视觉层级） =====
const css = `
:root{--ink:#183c43;--muted:#526c70;--paper:#f7f8f4;--teal:#006e64;--line:#cddbd5;--mint:#e0eee7;--white:#fff;--warn-bg:#fdf3eb;--warn-line:#d89060;--warn-ink:#873d14;color-scheme:light}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:var(--toolbar-height,0px)}body{margin:0;background:var(--paper);color:var(--ink);font-family:"PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;font-size:18px;line-height:1.65;overflow-wrap:anywhere}
a{color:var(--teal);text-underline-offset:4px}a:focus-visible,input:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
code,pre,.prefix{font-family:"SFMono-Regular",Menlo,"PingFang SC",monospace}code{overflow-wrap:anywhere}
main{max-width:1520px;margin:auto;padding:52px 56px 48px}
header{border-top:10px solid var(--ink);padding-top:26px}
.eyebrow{font-size:15px;letter-spacing:2.6px;font-weight:700;color:var(--teal)}
h1{font-size:clamp(2.25rem,5vw,3.9rem);letter-spacing:-1.5px;line-height:1.18;margin:16px 0}
h1 span{display:block;font-size:clamp(1.25rem,2.5vw,2rem);font-weight:500;letter-spacing:0;margin-top:12px}
p{margin:10px 0}.lede{font-size:21px;max-width:56ch}.meta{font-size:15px;color:var(--muted)}
.hero-bottom{display:grid;grid-template-columns:1.15fr 1fr;gap:28px;margin:26px 0}
.formula{background:var(--ink);color:var(--white);padding:22px 26px;border-radius:8px;font-size:24px}
.formula small{display:block;font:16px/1.65 "PingFang SC",sans-serif;margin-top:10px;color:#d4e4df}
.start{padding:12px 0;font-size:17px}.start strong{color:var(--teal)}.start ul{margin:8px 0 0;padding-left:20px}.start li{margin:6px 0}
.toolbar{position:sticky;top:0;z-index:20;background:var(--paper);border-block:1px solid var(--line);padding:14px 0;display:flex;gap:12px 18px;align-items:center;flex-wrap:wrap}
.toolbar label{font-weight:700;font-size:16px;white-space:nowrap}
.toolbar input{font:inherit;font-size:16px;border:1px solid var(--teal);padding:9px 14px;border-radius:6px;min-width:220px;flex:1 1 280px;background:var(--white);color:var(--ink)}
.toolbar .count{font-size:15px;color:var(--teal);font-weight:600;min-height:1.4em}
.toolbar nav{display:flex;gap:10px 16px;flex-wrap:wrap;align-items:center}
.toolbar nav a{font-size:15px;font-weight:600;white-space:nowrap}
section{margin-top:46px;scroll-margin-top:12px}
h2{display:flex;align-items:baseline;gap:16px;border-bottom:2px solid var(--ink);padding-bottom:10px;font-size:30px;margin:0 0 18px;line-height:1.3}
h2 span{font-family:Georgia,serif;font-size:38px;color:var(--teal)}
.section-note{font-size:17px;color:var(--muted);margin-top:-6px;margin-bottom:18px}
.group-title{font-size:20px;color:var(--ink);margin:26px 0 14px;padding-left:12px;border-left:4px solid var(--teal)}
.badge{display:inline-block;font:700 12px/1.2 "PingFang SC",sans-serif;padding:3px 7px;border-radius:4px;vertical-align:middle;margin-left:6px;letter-spacing:.5px}
.badge-new{background:var(--teal);color:var(--white)}
.badge-ext{background:var(--mint);color:var(--teal);border:1px solid var(--teal)}
.badge-group{background:var(--paper);color:var(--muted);border:1px solid var(--line);font-weight:600}
.finder{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line)}
.find{background:var(--white);padding:16px 18px;display:flex;flex-direction:column;justify-content:space-between;text-decoration:none;color:var(--ink);font-size:16px;transition:background .12s}
.find:hover{background:var(--mint)}
.find b{font:700 23px/1.35 Menlo,monospace;color:var(--teal);margin-top:8px;display:flex;align-items:center;flex-wrap:wrap;gap:4px}
.prefix-index{font-size:16px;margin-top:14px;line-height:2;display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center}
.prefix-index a{white-space:nowrap}
.legacy-notice{margin-top:16px;padding:14px 18px;background:var(--warn-bg);border:1px solid var(--warn-line);border-left:5px solid var(--warn-ink);border-radius:6px;color:var(--warn-ink);font-size:16px}
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.card{padding:22px 24px;border:1px solid var(--line);border-radius:8px;background:var(--white);min-width:0;scroll-margin-top:12px}
.card-head{display:flex;align-items:baseline;gap:12px;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:10px;margin-bottom:14px;flex-wrap:wrap}
.card-head-left{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.prefix{font-size:28px;letter-spacing:-0.8px;font-weight:700;color:var(--teal)}
.card-head h3{font-size:21px;margin:0;font-weight:600}
.card p{font-size:17px;margin:8px 0}
.label{display:inline-block;font-size:14px;font-weight:700;color:var(--muted);margin-right:8px;letter-spacing:.8px}
.example{background:var(--mint);padding:10px 14px;border-radius:5px;font-size:17px;margin:12px 0;overflow-wrap:anywhere}
.boundary{color:var(--muted);font-size:16px!important}
.source{font-size:14px;color:var(--muted);margin-top:10px}
.param-group{margin:24px 0}
.param-group h3{font-size:20px;margin:0 0 6px;color:var(--ink)}
.param-group .group-note{font-size:15px;color:var(--muted);margin:0 0 12px}
details.advanced{margin:18px 0;border:1px dashed var(--teal);border-radius:8px;background:var(--white);padding:0}
details.advanced>summary{cursor:pointer;list-style:none;padding:15px 20px;font-size:16px;font-weight:700;color:var(--ink);display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--mint);border-radius:7px}
details.advanced[open]>summary{border-bottom:1px solid var(--line);border-radius:7px 7px 0 0}
details.advanced>summary::-webkit-details-marker{display:none}
details.advanced>summary::after{content:'点击展开 ▾';flex-shrink:0;font-size:13px;font-weight:700;color:var(--teal);background:var(--white);padding:3px 9px;border-radius:999px;border:1px solid var(--line)}
details.advanced[open]>summary::after{content:'收起 ▴'}
.advanced-body{padding:16px 20px 20px}
.advanced-body .group-note{font-size:15px;color:var(--muted);margin:0 0 14px}
table.params,table.handoff-table{width:100%;border-collapse:collapse;font-size:16px;table-layout:fixed;background:var(--white);border:1px solid var(--line)}
th{text-align:left;background:var(--ink);color:var(--white);font-size:15px;padding:12px 14px}
td{vertical-align:top;padding:13px 14px;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
td small{display:block;color:var(--muted);font-size:14px;line-height:1.55;margin-top:4px}
.enum-list{margin:8px 0 0;padding:0;list-style:none;display:grid;gap:5px}
.enum-list li{font-size:14px;line-height:1.5;color:var(--ink);padding:5px 8px;background:var(--paper);border-left:3px solid var(--teal);border-radius:0 4px 4px 0}
.enum-list code{background:var(--mint);color:var(--teal);padding:1px 5px;border-radius:3px;font-weight:700;font-size:13px}
.enum-list b{font-weight:700;color:var(--ink);margin-left:4px}
.enum-list span{color:var(--muted)}
table.params th:nth-child(1){width:20%}table.params th:nth-child(2){width:14%}table.params th:nth-child(3){width:42%}
table.handoff-table th:nth-child(1){width:16%}table.handoff-table th:nth-child(2){width:42%}table.handoff-table th:nth-child(3){width:42%}
.quoting-box{margin-top:20px;padding:16px 20px;background:var(--white);border:1px solid var(--line);border-left:4px solid var(--teal);border-radius:6px}
.quoting-box p{margin:0 0 8px;font-size:16px}
.quoting-box pre{margin:0}
.compare{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-bottom:22px}
.compare>div{padding:16px 20px;background:var(--mint);border-radius:6px;font-size:16px}
.compare strong{display:block;font-size:19px;margin-bottom:4px;color:var(--ink)}
.compare code{display:block;margin-top:6px;color:var(--teal)}
.scene-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}
.scene{background:var(--white);border:1px solid var(--line);border-radius:8px;padding:22px;min-width:0;scroll-margin-top:12px}
.scene-head{display:flex;gap:14px;align-items:center}
.scene-head b{display:grid;place-items:center;flex-shrink:0;background:var(--ink);color:var(--white);width:38px;height:38px;border-radius:50%;font-family:Georgia,serif;font-size:21px}
.scene h3{font-size:20px;line-height:1.4;margin:0}
.scene svg{display:block;width:100%;height:auto;margin:16px 0;background:var(--paper);border-radius:8px}
svg rect,svg circle{fill:var(--white);stroke:var(--line);stroke-width:2}
svg .accent{fill:var(--mint);stroke:var(--teal)}
svg text{font-family:"PingFang SC","Noto Sans CJK SC",sans-serif;font-size:16px;fill:var(--ink)}
svg .svg-tag{font-size:14px;font-weight:700;fill:var(--teal)}
svg .svg-sub{font-size:14px;fill:var(--muted)}
svg .arrow{fill:none;stroke:var(--teal);stroke-width:2}
svg .arrow-head{fill:var(--teal);stroke:none}
svg .viewport{fill:var(--paper);stroke:var(--teal);stroke-dasharray:6 4}
svg .dashed{fill:var(--paper);stroke:var(--line);stroke-dasharray:6 4}
pre{font-size:14px;line-height:1.75;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--paper);border-left:3px solid var(--teal);padding:14px;margin:0 0 16px;border-radius:0 4px 4px 0}
.scene ul{padding-left:20px;margin:0}.scene li{font-size:16px;margin:8px 0}
.language{padding:16px 22px;border-left:5px solid var(--teal);background:var(--mint);font-size:16px;margin-top:20px;border-radius:0 6px 6px 0}
.checks{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 28px}
.check{padding:16px 0;border-bottom:1px solid var(--line)}
.check h3{font-size:18px;margin:0 0 6px}.check p{font-size:16px;color:var(--muted);margin:0}
footer{margin-top:40px;border-top:2px solid var(--ink);padding-top:20px;display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;font-size:15px;color:var(--muted)}
[hidden]{display:none!important}.empty{padding:16px;border:1px solid var(--line);background:var(--white);border-radius:6px}
@media(max-width:960px){main{padding:28px 22px}.finder{grid-template-columns:repeat(2,minmax(0,1fr))}.cards,.scene-grid,.hero-bottom,.compare,.checks{grid-template-columns:1fr}.hero-bottom{gap:14px}}
@media(max-width:560px){body{font-size:16px}main{padding:18px 14px}h2{font-size:22px;gap:10px}h2 span{font-size:28px}.card,.scene{padding:16px}.prefix{font-size:24px}.formula{font-size:18px;padding:16px}.find{font-size:14px;padding:12px}.find b{font-size:19px}pre{font-size:13px;padding:10px}.toolbar{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 8px;padding:8px 0}.toolbar label,.toolbar nav a{font-size:13px}.toolbar input{min-width:0;width:100%;padding:5px 8px}.toolbar .count,.toolbar nav{grid-column:1/-1}.toolbar .count:empty{display:none}.toolbar nav{gap:4px 10px}table.params,table.params tbody,table.params tr,table.params td,table.handoff-table,table.handoff-table tbody,table.handoff-table tr,table.handoff-table td{display:block;width:100%}table.params thead,table.handoff-table thead{display:none}table.params tr,table.handoff-table tr{margin-bottom:14px;border:1px solid var(--line);background:var(--white);border-radius:6px;overflow:hidden}table.params td,table.handoff-table td{border:0;padding:8px 12px}table.params td:first-child,table.handoff-table td:first-child{background:var(--ink);color:var(--white);padding:10px 12px}table.params td:first-child code{color:var(--white)}table.params td:nth-child(2)::before{content:'适用：';font-weight:700;color:var(--muted)}table.params td:nth-child(3)::before{content:'说明：';font-weight:700;color:var(--muted)}table.params td:nth-child(4)::before{content:'示例：';font-weight:700;color:var(--muted)}table.handoff-table td:nth-child(2)::before{content:'Figma 必标：';display:block;font-weight:700;color:var(--teal);margin-bottom:2px}table.handoff-table td:nth-child(3)::before{content:'B2 补问：';display:block;font-weight:700;color:var(--muted);margin-bottom:2px}footer{display:block}}
`;

const badgeHtml = text => text === '新增'
  ? '<span class="badge badge-new">新增</span>'
  : text ? `<span class="badge badge-ext">${esc(text)}</span>` : '';

const finderHtml = allPrefixCards.map(c =>
  `<a class="find" href="#prefix-${c.name}"><span>${esc(c.want)}</span><b>${c.name}/${badgeHtml(c.badge)}</b></a>`).join('');

const prefixIndexHtml = sortedPrefixCards
  .map(c => `<a href="#prefix-${c.name}">${c.name}/</a>`).join('');

const prefixGroupsHtml = prefixGroups.map(group => {
  const cards = allPrefixCards.filter(c => c.groupId === group.id).map(c =>
    `<article class="card" id="prefix-${c.name}" data-find data-prefix="${c.name}">` +
    `<div class="card-head"><div class="card-head-left"><span class="prefix">${c.name}/</span><h3>${esc(c.shortTitle)}${badgeHtml(c.badge)}</h3></div><span class="badge badge-group">${esc(ACTIVE_PREFIXES[c.name].group)}</span></div>` +
    `<p><span class="label">想要</span>${esc(c.want)}</p>` +
    `<p><span class="label">标在</span>${esc(c.where)}</p>` +
    `<div class="example">${code(c.example)}</div>` +
    `<p class="boundary"><span class="label">注意</span>${esc(c.boundary)}</p>` +
    `<div class="source">规范定义：${esc(descriptions.get(c.name))} · 依据：${esc(c.sourceRef)}</div>` +
    '</article>').join('');
  return `<div class="group" data-group><h3 class="group-title">${esc(group.label)}</h3><div class="cards">${cards}</div></div>`;
}).join('');

const paramGroupsHtml = paramGroups.map(group => {
  const rows = group.rows.map(([names, syntax, roles, action, detail, example, badge, glossary = []]) => {
    const glossaryHtml = glossary.length
      ? `<ul class="enum-list">${glossary.map(([token, zh, desc]) =>
          `<li>${code(token)}<b>${esc(zh)}</b>：<span>${esc(desc)}</span></li>`).join('')}</ul>`
      : '';
    return `<tr data-find data-params="${names.join(' ')}">` +
      `<td>${code(syntax)}${badgeHtml(badge)}</td>` +
      `<td>${esc(roles)}</td>` +
      `<td><strong>${esc(action)}</strong><small>${esc(detail)}</small>${glossaryHtml}</td>` +
      `<td>${code(example)}</td>` +
      '</tr>';
  }).join('');
  const tableHtml = `<table class="params"><thead><tr><th>写法</th><th>适用对象</th><th>作用与边界</th><th>完整例子</th></tr></thead><tbody>${rows}</tbody></table>`;
  if (group.advanced) {
    return `<details class="advanced" id="${group.id}" data-group data-advanced>` +
      `<summary>${esc(group.summary)}</summary>` +
      `<div class="advanced-body"><p class="group-note">${esc(group.note)}</p>${tableHtml}</div></details>`;
  }
  return `<div class="param-group" id="${group.id}" data-group><h3>${esc(group.title)}</h3><p class="group-note">${esc(group.note)}</p>${tableHtml}</div>`;
}).join('');

const renderSceneCard = s =>
  `<article class="scene" id="scene-${s.id}" data-find>` +
  `<div class="scene-head"><b>${esc(s.code)}</b><h3>${esc(s.title)}</h3></div>` +
  diagram(s.visual) +
  `<pre>${esc(s.tree.join('\n'))}</pre>` +
  `<ul>${s.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` +
  `<div class="source">依据：${esc(s.ref)}</div>` +
  '</article>';

const coreScenesHtml = scenes.filter(s => !s.advanced).map(renderSceneCard).join('');
const advancedScenesHtml = scenes.filter(s => s.advanced).map(renderSceneCard).join('');

const handoffHtml = `<table class="handoff-table"><thead><tr><th>领域</th><th>必须在 Figma 稿标清</th><th>留给 B2 补问 / 开发填写</th></tr></thead><tbody>${
  handoffRows.map(([area, figma, b2]) => `<tr data-find><td><strong>${esc(area)}</strong></td><td>${esc(figma)}</td><td>${esc(b2)}</td></tr>`).join('')
}</tbody></table>`;

const checksHtml = checks.map(([head, body], idx) =>
  `<article class="check" data-find><h3>${String(idx + 1).padStart(2, '0')} · ${esc(head)}</h3><p>${esc(body)}</p></article>`).join('');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${esc(title)}</title><style>${css}</style></head><body><main>
<header id="top">
<div class="eyebrow">GAMEWEB / ONE-PAGE FIGMA NAMING FIELD GUIDE</div>
<h1>命名不用猜<span>先找功能，再选前缀，最后看场景。</span></h1>
<p class="lede">面向 one-page 设计师的命名速查：19 个现役前缀、20 个 @ 参数与 7 组典型场景。从“我想做什么”出发，也能拿一个名字直接反查怎么用。</p>
<p class="meta">契约 ${esc(CONTRACT_VERSION)}（${esc(CONTRACT_DATE)}）· 阅读版 ${EDITION} · 图示为结构示意，非 Figma 真稿截图 · 完整条文见<a href="onepage-naming.md">正式命名与绑定规范</a></p>
<div class="hero-bottom">
<div class="formula"><code>前缀/用途名称[@参数]</code><small>btn/下一屏@sec=next → 点击跳到下一个可见屏<br>btn/详情@go=modal/详情 → 点击打开对应独立弹窗</small></div>
<div class="start"><strong>常规静态页只看默认展开的「日常常用」就够了。</strong><ul><li>普通编组和可编辑 TEXT <strong>都不加前缀</strong>；<code>title/</code> 标在每屏主标题外层 Frame。</li><li><code>mix/</code> 仅属旧游戏链，one-page 已禁用。</li><li>接后台数据、复杂动作和动效已收进<strong>进阶选填（默认折叠）</strong>，不写也能由 B2 卡片和系统补齐，搜关键词会自动展开。</li></ul></div>
</div></header>
<div class="toolbar search" hidden>
<label for="search">快速查找</label>
<input id="search" type="search" placeholder="输入功能、前缀或参数，如：空态、title/、@field、弹窗" autocomplete="off">
<span id="results" class="count" role="status" aria-live="polite"></span>
<nav aria-label="目录">${chapters.map(([id, label]) => `<a href="#${id}">${esc(label)}</a>`).join('')}<a href="onepage-naming.md">完整规范</a></nav>
</div>
<section id="lookup"><h2><span>01</span>我想做什么？从这里找到命名</h2>
<p class="section-note">点一下需求格子直接跳到对应详卡，也可以按字母索引反查；带绿色「新增」角标的是 one-page 新引入规则。</p>
<div class="finder">${finderHtml}</div>
<div class="prefix-index"><strong>按名字查：</strong>${prefixIndexHtml}</div>
<div class="legacy-notice"><strong>停用提醒：</strong><code>mix/</code> 仅用于旧游戏链，one-page 已禁用。图文区块请按真实结构使用 <code>grp/</code>、<code>list/</code>、<code>item/</code>、<code>img/</code> 与普通 TEXT 表达。</div>
</section>
<section id="prefixes"><h2><span>02</span>19 个现役前缀：用途、写法、边界一起看</h2>
<p class="section-note">按「结构 → 视觉 → 交互 → 复合与动态」分组。每张卡写清想要做什么、标在哪一层、怎么写以及常见踩坑。</p>
${prefixGroupsHtml}
</section>
<section id="params"><h2><span>03</span>@ 参数对照：常用在前，进阶按需展开</h2>
<p class="section-note">全部 20 个参数（19 行，<code>@x</code> / <code>@y</code> 同行）已按使用频率分层：日常常用默认展开；接后台数据与特例覆写默认收起，搜关键词会自动展开。</p>
${paramGroupsHtml}
<div class="quoting-box" id="start" data-find><p><strong>特殊字符转义与普通 TEXT 保护：</strong>枚举用精确小写，字段路径和配置键保留原大小写；同一参数不可重复。参数值含 <code>@</code> 或引号时，用双引号并按 JSON 字符串转义；普通 TEXT 绑定字段前先另起用途名：</p><pre>${esc(quotedExamples.join('\n'))}</pre></div>
</section>
<section id="scenes"><h2><span>04</span>放进具体场景：层级照着搭</h2>
<p class="section-note">先看日常高频 5 组界面结构线框图，照着图层树落名字；接后台数据与动效/状态场景收在下方折叠区。</p>
<div class="compare"><div><strong>多语言① 换图片 → 场景 D</strong>同一个图位按语言换素材。<code>img/ 组件集 + lang 变体</code></div><div><strong>多语言② 换整组 → 场景 D</strong>同一槽位不同语言不同动作。<code>无前缀组件集 + lang 变体</code></div><div><strong>多语言③ 控制出现 → 场景 D</strong>独立入口只在特定语言显示。<code>btn/ / hot/ / grp/ / dropmenu/ + @lang</code></div></div>
<div class="scene-grid">${coreScenesHtml}</div>
<details class="advanced" id="scenes-advanced" data-group data-advanced><summary>进阶场景 · 接后台动态列表 &amp; 手动指定动效/数据状态（2 组，需要时展开）</summary><div class="advanced-body"><p class="group-note">纯静态活动页无需这两组；涉及后台动态列表或手动指定动效/数据状态时展开照抄。</p><div class="scene-grid">${advancedScenesHtml}</div></div></details>
<div class="language" data-find><strong>五语码只认精确小写</strong><br>${esc(languageRule)}</div>
</section>
<section id="handoff"><h2><span>05</span>Figma 必标 vs B2 补问：清楚分工不白做</h2>
<p class="section-note">设计稿只负责视觉身份、结构与字段声明；正式链接、接口地址、状态值映射与动效细节统一在 B2 补问和配置里完成。</p>
${handoffHtml}
</section>
<section id="check"><h2><span>06</span>交稿前，把这 8 条边界过一遍</h2>
<p class="section-note">交稿前花 1 分钟对照排查，能避开绝大部分命名体检阻断。</p>
<div class="checks">${checksHtml}</div>
</section>
<footer><div>规则真源：<a href="onepage-naming.md">onepage-naming.md</a>（${esc(CONTRACT_VERSION)}）<br>本页是设计师阅读速查入口，不改写原规范语义，也不替代正式清单编译与验收。</div><div>19 个现役前缀 / 20 个参数名 / 7 组场景<br>阅读版 ${EDITION} · <a href="#top">回到顶部 ↑</a></div></footer>
</main>
<script>
const search = document.querySelector('#search');
const status = document.querySelector('#results');
const entries = Array.from(document.querySelectorAll('[data-find]'), node => ({node, text: node.textContent.normalize('NFKC').toLowerCase()}));
const groups = document.querySelectorAll('main section, [data-group]');
const advanced = document.querySelectorAll('details[data-advanced]') || [];
const toolbar = search.closest('.search');
toolbar.hidden = false;
function syncToolbarOffset() {
  document.documentElement.style.setProperty('--toolbar-height', toolbar.getBoundingClientRect().height + 'px');
}
syncToolbarOffset();
new ResizeObserver(syncToolbarOffset).observe(toolbar);
function filter() {
  const words = search.value.normalize('NFKC').toLowerCase().trim().split(/\\s+/).filter(Boolean);
  let count = 0;
  for (const entry of entries) {
    entry.node.hidden = !words.every(word => entry.text.includes(word));
    if (!entry.node.hidden) count += 1;
  }
  for (const group of groups) {
    if (group.id === 'lookup') { group.hidden = words.length > 0; continue; }
    group.hidden = !group.querySelector('[data-find]:not([hidden])');
  }
  for (const panel of advanced) {
    panel.open = words.length > 0 && !panel.hidden;
  }
  status.textContent = !words.length ? '' : count ? '找到 ' + count + ' 项' : '没有匹配；试试前缀、参数或功能名。';
  syncToolbarOffset();
}
search.addEventListener('input', filter);
for (const link of document.querySelectorAll('a[href^="#"]')) {
  link.addEventListener('click', () => {
    if (search.value) { search.value = ''; filter(); }
    const target = document.getElementById(link.hash.slice(1));
    const panel = target?.closest?.('details[data-advanced]');
    if (panel) panel.open = true;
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
