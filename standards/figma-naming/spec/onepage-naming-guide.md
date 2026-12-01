# one-page 设计师命名速查

onepage-naming/v1 · 19 个现役前缀 · 16 条参数速查，逐名覆盖 17/17（旧 8 名、新 9 名；@x/@y 合为一条）

做稿时查写法，规则以[正式命名与绑定规范](onepage-naming.md)为准。

- [30 秒上手](#start)
- [按功能找前缀](#prefixes)
- [参数速查](#params)
- [典型图层树](#scenes)
- [Figma 与 B2 的分工](#handoff)
- [交稿自查](#check)

<a id="start"></a>

## 30 秒上手

- 先分屏，再给模块和需要交互的对象命名。写法：`前缀/用途名称[@参数]`，方括号只表示可选，不抄进图层名。先写已有身份，不要求每层都补参数。
- 名字尽量写用途。枚举用精确小写；字段路径和配置键保留原大小写，同一参数不重复。带 @ 或引号的参数值用双引号，内部按 JSON 字符串转义。
- 普通 TEXT 保留原文，不加 `txt/`。自动层名等于正文时，哪怕正文有 @，也不当命令；真要绑定，另起用途名，例如 `奖励名称@field=name`。
- `title/` 是每屏主标题的外层 Frame；不在内部再加标题标记。`mix/` 仅属旧游戏链，one-page 禁用。

```text
文案@field="[\"说明@版本\"]"
btn/更多@link="details@event"
```

<a id="prefixes"></a>

## 按功能找前缀

### 搭页面骨架

- `sec/` — 页面分屏；新one-page按最终标准切屏。例：`sec/2-奖励`
- `title/` — 每屏标题模块外层；内部不增加标题标记。例：`title/奖励标题`
- `grp/` — 独立通用内容模块。例：`grp/活动说明`
- `fix/` — 视口固定块；复用与显示范围明确。例：`fix/悬浮导航@from=2`
- `ref/` — 不参与产品呈现的参考说明。例：`ref/对齐参考`

### 分素材与文字

- `img/` — 视觉素材；可编辑文字按已定分离规则处理。例：`img/奖励图`
- `bg/` — 固定背景素材，整图导出、内部文字不拆。例：`bg/背景`
- `kv/` — 主视觉独立固定素材层，整层导出；视差规则明确才接入。例：`kv/主视觉`

### 找行为入口

- `btn/` — 可点击部件；动作和目标必须明确。例：`btn/下一屏@sec=next`
- `hot/` — 透明点击范围；动作、焦点与防误触遵守标准。例：`hot/详情热区@go=modal/详情`
- `modal/` — 独立弹窗；默认隐藏、单弹层、关闭/焦点按标准。例：`modal/详情`
- `dropmenu/` — on/off点开合菜单；选项动作明确，语言菜单链接独立语言页。例：`dropmenu/语言菜单`
- `dyn/` — 程序动态更新内容的功能对象；具体功能按项目需求，不设通用业务参数。例：`dyn/页码@part=pager@for=switch/奖励轮播`

### 排列表和切换

- `list/` — 同类条目集合；排布与数量行为明确。例：`list/奖励@data=list:rewards`
- `item/` — 列表中的完整条目；重复关系不按数量猜。例：`item/奖励卡@template`
- `scroll/` — 局部滚动区域；不混同整页切屏或轮播。例：`scroll/活动记录@y`
- `switch/` — 切换内容容器；普通切换/轮播按实际功能与标准处理。例：`switch/奖励轮播`
- `tab/` — 整组页签条；内容对应与选中状态明确。例：`tab/奖励分类@for=switch/奖励分类`
- `ind/` — 轮播进度指示；数量与状态跟实际页数。例：`ind/奖励进度@for=switch/奖励轮播`

<a id="params"></a>

## 参数速查

| 名称 | 适用对象 | 值与边界 | 示例 |
| --- | --- | --- | --- |
| `@link` | btn / hot | 登记的链接键；正式地址不写进稿 | `btn/了解更多@link=details` |
| `@go` | btn / hot | 直接引用弹窗，其他非外链动作用登记的动作键 | `btn/详情@go=modal/详情` |
| `@sec` | btn | 正整数屏号或 next；next 跳到下一个可见屏，末屏回首页 | `btn/下一屏@sec=next` |
| `@from` | fix | 正整数屏号；从该屏起显示固定块 | `fix/导航@from=2` |
| `@parallax` | kv | 0～1；系数不能代替明确的视差规则 | `kv/主视觉@parallax=0.4` |
| `@x` / `@y` | scroll | 无值、互斥：横向（默认）／纵向 | `scroll/活动记录@y` |
| `@lang` | 独立 btn / hot | 精确小写：cn、tw、en、jp、kr；逗号分隔，不重复、不留空。只限制入口出现，不负责换素材或切页 | `btn/地区提示@go=modal/地区提示@lang=cn,tw` |
| `@part` | 按职责选对象 | foreground、pager、empty、page-current、page-total。前景：img/kv/grp；页码外层：dyn；空态：grp/img；当前／总页数：TEXT 或 dyn | `img/装饰@part=foreground` |
| `@show` | 有产品职责的对象或 TEXT | 布尔字段路径；不用在 ref 或固定素材内部，也不负责打开弹层 | `sec/3-奖励@show=is_rewards_visible` |
| `@data` | list 或明确的数据容器 | list / slots / object:字段路径；可变／固定槽只用于 list，对象上下文不增减条目 | `list/奖励@data=list:rewards` |
| `@field` | TEXT / img / 明确链接入口 / 有功能合同的 dyn | 字段路径；链接仍须明确动作，不能拆绑 bg/kv 内的文字 | `奖励名称@field=name` |
| `@state` | 有已画状态的产品对象 | 字段路径；明确变体和值映射，不代替语言、弹层或轮播控制 | `grp/报名@state=status` |
| `@template` | 可变列表里的 item | 无值；同一列表只标一个模板 | `item/奖励卡@template` |
| `@for` | 有明确关联职责的产品对象 | 同范围唯一对象；必要时写明跨屏范围；只定目标，不产生动作 | `dyn/页码@part=pager@for=switch/奖励轮播` |
| `@action` | btn / hot 等已声明动作入口 | 非外链动作键；只用已支持的动作，不写脚本 | `btn/查看结果@action=show-results` |
| `@motion` | 有明确动效职责的模块或视觉对象 | 已登记的动效键；规则、触发与作用单位另确认，不在图层名里写时长 | `list/奖励@motion=rewards-entry` |

<a id="scenes"></a>

## 典型图层树

### 分屏、标题与前景

固定背景和主视觉整图；img 中能改的文字独立保留。前景是身份标记，不改变 Figma 遮挡顺序，也不自动加动画。

```text
sec/2-奖励
├─ bg/背景
├─ title/奖励标题
│  └─ 活动奖励（普通 TEXT）
├─ img/奖励图
└─ img/装饰@part=foreground
```

### 可变列表与固定槽

可变列表只标一个模板，并画 Auto Layout 或明确等价排布；固定槽补明确映射和少值处理，不靠数据条数增删。相对字段从最近上下文取值；$.路径 才从接口根取。

```text
list/奖励@data=list:rewards
└─ item/奖励卡@template
   ├─ 奖励名称@field=name
   └─ img/奖励图@field=image

list/展示位@data=slots:featured
├─ item/左槽
└─ item/右槽
```

### 轮播、页签、页码与空态

tab 连到对应 switch；ind 和页码只连已分页的 switch。一个 TEXT 可承载整段页码；若拆两段，在 pager 外层声明目标，子值分别标 page-current、page-total。明确 0 条时隐藏页码、显示已设计空态；加载失败不等于空，1 页有设计时显示 01/01。

```text
sec/2-奖励
├─ switch/奖励轮播
│  └─ list/奖励
├─ ind/进度@for=switch/奖励轮播
├─ dyn/页码@part=pager@for=switch/奖励轮播
│  ├─ 当前页@part=page-current
│  └─ 总页数@part=page-total
├─ grp/暂无奖励@part=empty@for=switch/奖励轮播
├─ switch/奖励分类
└─ tab/分类@for=switch/奖励分类
```

### 多语言：换素材、换整组、只限制出现

① 同位置换图：img 组件集用 lang 变体；② 按语言换不同的动作组：无前缀组件集用 lang 变体，内部按钮各标动作；③ 仅个别语言出现的独立入口才在 btn/hot 上写 @lang。前两种保留变体名，页上只放一个实例；不用 @lang 标图片、组内按钮或弹窗内容。语言菜单链接独立语言页。

```text
① img/标题图（组件集）
   ├─ lang=cn
   └─ lang=en
② 首屏行动区（无前缀组件集）
   ├─ lang=cn
   │  └─ btn/预约@go=modal/预约
   └─ lang=en
      └─ btn/了解更多@link=details
③ btn/地区提示@go=modal/地区提示@lang=cn
```

### 独立弹窗与开合菜单

按钮目标明确。弹窗默认隐藏且只开一层，画好关闭入口；菜单画小写 on/off 两个状态并明确各选项动作。@show 只是可用或可见的门，不会打开弹层。

```text
btn/查看详情@go=modal/详情
modal/详情
└─ btn/关闭@action=close-details
dropmenu/语言菜单
├─ state=off
└─ state=on
   ├─ btn/简体中文@link=cn-page
   └─ btn/English@link=en-page
```

### 动效与数据状态入口

只引用已确认的标准动效，说明整体还是条目、何时触发；不叠加不明的父子动效。状态先画，再确认数据值映射，不自动造状态。

```text
sec/2-活动
├─ list/奖励@motion=rewards-entry
└─ grp/报名@state=status
   ├─ state=on
   └─ state=off
```

<a id="handoff"></a>

## Figma 与 B2 的分工

| 场景 | 必须在 Figma 标 | 留给 B2 补问 |
| --- | --- | --- |
| 结构和素材 | 分屏、模块、可编辑文字、整图、组件状态与实际排布。 | 结构有歧义就回稿确认，不用 B2 重画。 |
| 接数据 | 标数据种类、准确字段、唯一模板与实际槽位；画需要的空态和设计默认。 | 确认字段合同、样例、槽位映射、缺省和状态值映射；正式接口地址由开发填。 |
| 操作与动效 | 画出入口、对象和已有状态；关系不唯一时明确标目标，动效有已定规则才引用。 | 确认动作、正式地址和动效规则／作用范围／触发；不得凭按钮名或效果外观猜。 |
| 语言与字体 | 保留实际要交付的变体、语言素材和可改文字。 | 补问实际语言、素材缺项、字体来源与授权、语言页地址。 |

<a id="check"></a>

## 交稿自查

- [ ] 我用的是 one-page 入口；没有用 mix/ 或自造前缀、参数。
- [ ] 每屏标题外层、固定素材、可编辑文字和参考层各有清楚的职责。
- [ ] 数据列表分清模板和固定槽；已画出的空状态、页码和页签都能定位目标。
- [ ] 菜单、弹窗、语言入口和所有动作都有明确对象；没有把 B2 待确认事项当成已定。
