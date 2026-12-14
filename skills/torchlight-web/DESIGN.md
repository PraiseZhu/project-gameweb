---
schema: gameweb-design-policy/v1
designWidths:
  mobile: 750
  pad: 3840
  pc: 3840
officialRootFontVw: 10
heroViewportFillVh: 100
composition:
  - key: mobile
    min: 0
    max: 1126
  - key: desktop
    min: 1127
    max: null
qaBuckets:
  - key: mobile
    min: 0
    max: 750
  - key: tablet
    min: 751
    max: 1023
  - key: desktop
    min: 1024
    max: null
inventPadTree: false
padUsesPcTree: false
localeFontScale:
  body:
    zh-CN: 1
    en: 0.8
    ja: 0.8
    ko: 0.8
    zh-TW: 1
  card-title:
    zh-CN: 1
    en: 1
    ja: 0.833
    ko: 1
    zh-TW: 1
  heading:
    zh-CN: 1
    en: 1
    ja: 1
    ko: 1
    zh-TW: 1
tierRules:
  bodyMaxWeightExclusive: 600
  cardTitleMinSourcePxExclusive: 40
shrinkMode: integer-px
shrinkSteps:
  - 1
shrinkFloorPercent: 1
hugNoShrink: true
openFlowNoShrink: true
modalViewportFill: cover
modalScrimOpacity: 0.8
modalLockPageScroll: true
letterSpacingPolicy:
  keepSourceLangs:
    - zh-CN
    - zh-TW
  zeroLangs:
    - en
    - ja
    - ko
localeFontFamily:
  zh-CN:
    title: FZVariable-YouHeiS WT W H
    button: FZVariable-YouHeiS WT W H
    body: FZVariable-YouHeiS WT W H
  en:
    title: Noto Sans
    button: Noto Sans
    body: Noto Sans
  ja:
    title: Noto Sans JP
    button: Noto Sans JP
    body: Noto Sans JP
  ko:
    title: Noto Sans KR
    button: Noto Sans KR
    body: Noto Sans KR
  zh-TW:
    title: Noto Sans HK
    button: Noto Sans HK
    body: Noto Sans HK
localeInvariantFamilies:
  - Bebas Neue
localeFitPolicy:
  decision: 2026-12-13 用户决定
  chain:
    - box-grow
    - semantic-wrap
    - letter-spacing
    - font-scale
  boxGrowMaxRatio: 4
  letterSpacingStepEm: 0.02
  letterSpacingMaxEm: 0.06
  fontScaleFloorRatio: 0.75
  fontScaleFloorPx: 12
  captionScaleFloorPx: 10

---

# 火炬之光宣发页 DESIGN.md

本文件是火炬做页的**政策入口**。清单仍是数据入口：它回答这一稿画了什么。本文件回答窗口怎么切、尺子怎么量、外文用哪套字体、怎么缩。数字与家族名写在这里，不焊进 inventory JSON，也不替代 `figma:from-handoff`。切树、稿宽、`10vw`、`100vh`、外文比例、缩字阶梯、字体家族以文首 YAML 为准。PC 列在 `1127–1920` 冻 1920（`k=0.5`）写在第 5.0 节；当前 parser 尚未收这条，实现合同听第 5.0 节，不得另开一套 `k`。产品切树是 `composition`（0–1126 / ≥1127），QA 样品桶是 `qaBuckets`，两表不得并成一张。

## 1. 权威边界

| 入口 | 回答什么 | 不回答什么 |
|---|---|---|
| 交接包 / inventory | 数据：`pageBox`、`fonts`、`role` + `params`、`variants`、`determined` / `unknown` | 断点、`k`、`100vh`、外文比例、字体家族、Auto Layout 上限、字距、主 CTA 字样跟谁 |
| 本文件 DESIGN.md | 政策：断点、`k`、`100vh`、外文比例、字体家族、Auto Layout 上限、弹窗铺满与遮罩、字距、主 CTA 字样跟谁 | 这一稿有哪些图层、哪条关系 determined、哪句对哪语 |
| `docs/copy-extraction-adapter.md` | 切语言时怎么取字 | 断点、`k`、外文缩字比例、字体家族、字距 |

- 做页只吃 `kind=ready` 的交接包。`unknown` 只画不接线。
- 吃包命令仍是 `figma:from-handoff`（只验包、打印消费计划，不写 HTML）。出页命令是 `figma:html-from-handoff`。
- 没有 ready 包就停下来要包。禁止把清单 JSON 焊进本文件当数据源。
- 本文件不替代 `figma:from-handoff`，也不改 naming spec。政策进 YAML 后，路由 / `_routeFontFamily` 必须读 YAML，不许另开字体名单。

## 2. 正式产品入口

完成标准原句不能改口径：吃 ready 包 → 写出 demo/`index.html` → `preview:first` 必须绿 → 清单对账必须绿 → 政策镜像必须绿 → 才给人 QA `index.html`（带工具栏）。`?product=1` 只给机器闸和截图。

- `preview:first` 红：不许给人打开 QA `index.html`，不许开 Interaction / Resize。
- 给人的地址是命令结束后仍可打开的 QA `file://.../index.html`。`?product=1` 只给机器闸和截图。内部检查可以走 HTTP。
- Main 静态停下来等人验收。翻译轴只在有文案表时才算；简中装字体不是翻译通过。

## 3. 吃包判定

- 合法 ready 包：`schema: handoff/v1`，`kind=ready`，`ready: true`，指纹非空。
- `figma:from-handoff` 是唯一吃包闸。`inventory:check` 只对单份 `status=ready` inventory JSON 做五项诊断，不是出页入口。
- `determined`：接线、切图、滑动、切换。`unknown`：只画样子，不点、不弹窗。
- 禁止手改 inventory `status` 把 draft 变成 ready。无包出页不合法。
- 直接拉 Figma 节点做本地 extract 是 `figma-showcase` 候选，必须标 `latest-Figma local extract baseline`，不是交接包基线。

## 4. 视觉听谁的

- 几何、切图、简中字号、图层结构听清单 + Figma 源。
- 窗口切树、宽度尺子、首屏高度、三平面听本文件第 5 章（官方自适应尺寸模型）。外文档位比例、字体家族、Auto Layout 上限听第 6 章。
- 实现合同（resize / locale / typography）描述怎么做；政策数字以本文件第 5、6 章为准。YAML 管切树 / 稿宽 / `10vw` / `100vh` / 外文比例与字体家族；第 5.0 节管 PC 冻列。
- 官方 `is-pc` / `is-mobile` 是 UA body class，不选树。哈希 class / 季节切图 URL 不是产品选择器。

## 5. 画幅与平面（官方自适应尺寸 = 产品拉伸规范）

产品页 `?product=1` 按 `https://torchlight.xd.cn/` 的自适应尺寸模型拉伸。来源：框架 `poster.xd.cn/4.0.1` + `#main-style` + `#global-style` + `entry.js`，SS13 现测 2026-09-02。

### 5.0 尺寸模型（先抄这个）

官方不是「一个 k 打天下」，是四层叠在一起：

| 层 | 规则 | 证据 |
|---|---|---|
| 根尺子 | `html { font-size: calc(10vw * var(--moo-root-scale, 1)) }` → `1rem = 10vw`，`10rem = 100vw` | 默认 `height:5.4322916667rem` × 192px = 1043px，与 `max-width:1920px` 的 `height:1043px` 同一层。78 个默认 rem 尺寸里 74 个在 1920 上是整像素 |
| 视口窗 | 官方**首屏**背景槽 + UI 叠层是字面 `height:100vh`；后屏 `>1920` 是 `5.625rem` 盒子，冻档后屏锁成 1920 上的那一格。`#poster { overflow:hidden }` 裁溢出 | 产品页跟 100vh **首屏槽高**，不跟官方 `#poster` 把整页 Y 裁死。首屏槽 = 当前窗口高：短 hero 垫高，高稿裁到 100vh。标题 / 预约钉在这一屏底下。后屏从窗口底边往下滚，两屏 CSS 贴齐（官网 gap:0），不叠像素。后屏 `bg` 和后屏 UI 在同一个 stage 里。overflow-y 保持 auto |
| 切树 | 只有 `@media screen and (max-width: 1126px)` 写了 `display` | 245 个选择器里 5 条 display：none 51 / flex 23 / block 24，另加 flex 1 + block 1。`1920/1440/1024/750/650` 的 display = 0 |
| 档内尺寸 | `>1920`：PC 列 `align-self:stretch`，随视口。`≤1920` 且仍是 PC 树：把默认 rem **冻成 px**（211 条，`width`/`height` rem 次数变 0；字号从 `calc(.15625rem * --moo-font-rem-scale)` 改成 `calc(30px * --moo-font-scale)` 等 31 条）。手机树：回到 rem，按当前 `10vw` 继续缩 | 1440 现测：背景 1440×900，PC 列 CSS 宽 1920 被裁。1126 现测：换手机树，列宽跟视口 |
| 级联顺序 | `#main-style` 的 `@media` 按源码顺序叠：`192dpi → 1920 → 1440 → 1126 → 1024 → 750 → 650`。后档覆盖前档。1126 仍匹配 `max-width:1920px`，但 display:none 把 PC 列关掉 | 源码顺序；1126 块在 1920 块之后 |

两套宽度不要混：

| 谁 | 宽 | 干什么 |
|---|---|---|
| Figma / 产品树 | 手机 750 / PC 3840 | 清单 `pageBox`。产品列内 `k` 按下面分段表，不是全程 `viewportW/3840`。1920 视口上 PC `k = 1920/3840 = 0.5`，等于官方根字号 192px；`html` 仍永远 `10vw` |
| 官方海报 CSS | PC rem 按 **1920** 写 | `#main-style` / 框架 **没有** 3840，**没有** `min-width:1127px`。HTML 里的 `3840`/`1127` 是序列化下标，不是稿宽、不是断点 |

产品页映射：

1. **根尺子**：`html` 永远 `10vw`（现测字号 = `0.1 × viewportW`）。**列内 `k` 按下面分段表，不是全程 `viewportW/3840`。** 不要写成 `viewportW/1920`（那会把 3840 稿缩成官方的两倍）。
2. **PC 列宽**：`viewportW > 1920` → 列宽 = 视口（官方 stretch）。`1127 ≤ viewportW ≤ 1920` → 列按 **1920 设计宽** 排，盒子居中，左右一起裁（官方 `left: (viewportW-1920)/2`；1494 宽 → `left: -213`）。**窗口 / 裁切盒是当前视口宽**；1920 列是窗口里的子层。不得把 `.frame` 做成 1920 再 `left: 负值`（那会把裁切盒推出 QA 屏框）。QA wrap 也按视口宽，不要按冻列 1920 撑外框（1275 屏会在右侧空一截）。这一档水平尺锁死 `k = 1920/3840 = 0.5`。不得把 1920 列贴左再 hidden。
3. **切树**：`viewportW ≤ 1126` 换手机树。没有 pad 树。
4. **手机列宽**：`viewportW ≤ 1126` 列宽 = 视口，首屏和后屏同一把尺 `k = viewportW / 750`（官网 `html { font-size: 10vw }`，751–1126 按钮/奖卡跟着窗口走，不是冻在 750 再 leftover 居中）。后屏组件和长 `bg/mobile` 按同一把 `viewportW/750` **等比**一起走（官网这一档后屏图宽高比锁死，宽变高一起变）；不要只把背景横向铺开、高度锁死，那会相对后屏 UI 往上/往下走。page 裁切盒跟窗口，不要锁 750 再 `overflow-x:clip`（800 档会在右侧空一截褐底）。后屏 Y 在后屏尺子上贴 100vh 接缝（`designTop = viewportH/laterScale`），不要把 k 边再乘 page zoom（900 会往下走）。KV cover 用首屏 k 量窗口，不要用后屏尺子（右侧会空）。继续 `10vw`。
5. **首屏高**：官方首屏 = `innerHeight`，后屏 `>1920` 是 rem 盒子（现测 `5.625rem`），冻档后屏锁成 1920 上的那一格（1080px @1080 高）。层和层顶底相接（现测 1920×1080 / 1440×900 / 2399×1080 均 gap:0），不叠像素。产品页首屏槽 = 当前窗口高。KV cover 进这扇窗；标题 / 预约大小走该档 `k`，稿里下半屏的块底边钉在槽底。后面分区从窗口底边开始：`scrollTop=0` 时下一屏顶边贴齐窗口底边。后屏 `bg` 和后屏 UI 在同一个 stage 里；section 里的 `bg/pc背景*` 不得再跟一次 `layoutOffsetDesign`。后屏 cover 对着后屏盒子。`>1920` extra 为负时，后屏 paint-root 跟着缩短，页面底对齐 `bg/pc背景2`，不在 sec/3 下面留 `#180f02`。冻档 `zoom(k)` 若把交界栅成半像素细缝，只吸 used 边，不加 1px 重叠。禁止把整页（含后屏）再按窗口高缩一次。
6. **字号**：默认 `calc(Nrem * --moo-font-rem-scale)`（`.15625rem` = 30px @1920）。PC 冻宽档改 `calc(Npx * --moo-font-scale)`（现测 18/23/25/30）。手机树回到 rem。产品页用 Figma 字号 × 该档 `k`，不抄 31 条官方 calc。
7. **背景**：首屏 KV / 长 `bg/*` 按 cover 填**真实视口**（官方 1440 背景槽 = 1440×900，不是冻列 1920）。后屏 `bg/pc背景*` cover 填后屏 stage 盒子，不是第二扇视口窗。产品页用清单长 `bg/*`，不抄官方 PC/手机两张 URL。首屏 cover 公式是 `max(viewportW/designW, viewportH/heroH)`，UI 仍走该档 `k`。cover 不得把首屏 UI 裁出视口外当消失；放不下的 UI / 后屏随 pageBox 往下滚，overflow-y 保持 auto。
8. **锁缩放**：`width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover`。
9. **固定叠层**：官方另有 `position:fixed` 的顶栏 `.i_14pfw1l3`（`top:0;width:100%;justify-content:flex-end`）、底 CTA `.i_cwyomnms`、粒子 `.i_h6wakwff`。产品页对应 Figma overlay，不跟它们的 `vh`/`bottom` 季节补丁。区域语言壳（Interaction 按名字整理，Resize 只消费结果）：稿是 Global 布局且带着简中。`region=cn` 藏 `dropmenu/多语言`、锁 `zh-CN`；`region=global` 去掉简中，韩文进简中槽。CN 顶栏右距每季保留（PC 44 / 手机 14，钉页宽）。PC 剩余顶栏齐 `img/奖励底框` 右缘（含该板溢出子层），不要写死本季 node-id。手机 CN `btn/进入官网` 占语言 `img/icon` 位。缺这些名字时探针 `not-claimed`。
10. **临时 lock-1920 名单**（不是长久命名，也不是 `@fit=`）：`fix/` 前缀、组件集 `btn/主要按钮`、组件集 `首屏主按钮`。身份只认前缀 / 组件集名，不认页实例 `btn/按钮`。`viewportW > 1920` 时这些层跟页 `k = viewportW/3840` 一起变大，相对 KV / 海报的大小跟冻档一样，不要再冻 1920 尺寸、也不要按颗反缩放（那会把充值字挤出正中、把右上几颗间距拉开、让按钮相对画面变小）。横版 `fix/` 顶栏在 `1127–1920` 和 `>1920` 都贴当前窗口右上角（官网 `position:fixed; width:100%; justify-content:flex-end`），不要跟 1920 列一起被裁。充值 / 地球 / 多语言是宽 `fix/` 组的兄弟层，不是组内孩子。`1127–1920` 已经是 `k=0.5`。手机树不锁。KV cover 仍跟窗口。`1127–1920` 的 `slg` 就是冻档 `k=0.5` 整体缩放再居中裁；`>1920` 也只走页 `k`，不要再按窗口宽二次拉伸（那会把标题叠到日历/播放上）。`slg` / 日历 icon / 播放按钮 / 首屏主按钮 / 手机 `btn/按钮` / 落地页 `windows下载按钮` · `window下载按钮` · `steam下载按钮` / `btn/cn立即下载` 等同档下载·预约实例 / 拆平后的赛季福利组是同一竖向簇；奖品框即使拆成首屏兄弟层也进同一簇，间距跟稿×k，100vh 余量不得插进标题和奖品之间：三个档都按**页坐标**底边一起钉；套在 `标题` 组里的 `img/标题slg` 和播放按钮跟组走。页实例不叫 `首屏主按钮` 时仍按这些落地页名字进簇，不得把下载按钮单独按槽高比例挪开。`≤1126` 日历和首屏主按钮停在手机稿 pageBox（62 / 133 叠放），不要另排一行。`≤1126` 按钮/日历/播放/奖卡跟窗口 `k = viewportW/750` 一起走，不要冻 750 再 leftover 居中；渐变字不得覆盖已写好的 leftover；弹窗内部不吃页面 leftover。不要只挪标题组、把主按钮裁在 750 右缘。简中和其它语言同一套稿坐标。再缩小才等比缩。`1127–1920` KV 仍铺真实视口，不要在 1920 列右边留空。后屏不要再垫成 100vh。≤1126 后屏组件和长 `bg/mobile` 共用 `viewportW/750` 等比，再共用 `layoutOffsetDesign`（官网这一档相对位置不变，不要只横向铺开背景）。page 裁切跟窗口，不要锁 750 再 clip；后屏 Y 在后屏尺子上贴 100vh，不要把 k 边再乘 page zoom；KV cover 用首屏 k 量窗口。页面滚动锁到偏移后的视觉终点，不要锁未偏移的稿底板，不要用最后一颗 CTA 截短。后面赛季先沿用这几个名字，命名方法另议。
    `fix/` 钉视口。垂直 **Bottom**（稿上 Constraints）：底边钉视窗底，空隙 = 该层底到父画板底 × 当前档 `k`（槽高 = 视窗高 / `k`，不跟 cover 首屏裁切窗）。所相对画板 = 直接父 frame 的 `pageBox`。视窗变高空隙不拉长，滚走仍钉着。水平 **Center / Right / Left** 同样按父画板空隙 × `k`。顶栏仍按名字 `顶部信息|顶部固定` 当视口 chrome（含 `左侧/右侧顶部信息`；手机 366×374 仍是右侧栏，不要改写成画板原点 0,0）。紧凑 `fix/箭头`（`w ≤ h×4`）同样是视口 chrome，即使 Constraints 是 TOP 也不能打成目录轨。尺寸仍走该档 `k`，不跟 cover。里面的 `img/` 只负责切图。
11. **弹窗跟窗口**：官方 named popup 是 `position:fixed` 铺当前窗，拉伸时不关。产品 named modal 轻拖要重新钉到当前 frame；松手全量重建前记下打开的 `data-modal-name`，重建后再 `__fxOpenNamedModal`。拖拽不是关闭。`≤1126` 切手机树时弹窗也不关：按同一主题换成手机稿弹窗（`pc_cn订阅赛季日程` → `mobile订阅赛季日程`，`pc_播放弹窗` → `mobile视频弹窗`），对不上才保持关。

视口分段（产品必须按这个拉）：

| 视口宽 | 树 | 列宽 | UI 水平尺 | 背景窗 | 官方对应 |
|---|---|---|---|---|---|
| `>1920` | PC | `viewportW` | `k = viewportW / 3840` | **真实视口** `W×H` cover（2560×1080 → 2560×1080），不是列宽 | 默认 rem × 当前 10vw；列 stretch |
| `1127–1920` | PC | **1920**，居中裁到视口 | **`k = 1920 / 3840 = 0.5`**（列内不再随视口变） | **真实视口** `W×H` cover（1440×900 → **1440×900**，不是 1920×1071） | `@media (max-width:1920px)` 冻 px |
| `0–1126` | 手机 | 视口（KV 铺满；后屏等比） | 首屏和后屏同一把 `k = viewportW / 750` | **真实视口** `W×H` cover | `@media (max-width:1126px)` display 切树 + rem；整档跟 `10vw` 走 |

现测对照（`html` 字号 = `10vw`；两层 hero 高 = `innerHeight`）：

| 视口 | 树 | `html` 字号 | 背景槽 | 首屏后列 |
|---|---|---|---|---|
| 2560×1080 | PC | 256px | 2560×1080 cover | 2560 stretch |
| 1921×1080 | PC | 192.1px | 1921×1080 | 1921（刚过冻宽） |
| 1920×1080 | PC | 192px | 1920×1080 | 列冻 1920px |
| 1440×900 | PC | 144px | **1440×900**（背景跟视口） | CSS 1920，被裁 |
| 1127×800 | PC | 112.7px | 1127×800 | CSS 1920，裁到 1127 |
| 1126×800 | 手机 | 112.6px | 1126×800，换手机图 `center 0` | PC 列 `display:none` |
| 750×1334 | 手机 | 75px | 750×1334 | 手机列 = 视口 |

`body.is-pc` / `is-mobile` 来自 UA，不选树（1126 时桌面仍是 `is-pc`）。`device-horizontal` / `device-vertical` 只比宽高。QA 设备桶 `0–750 / 751–1023 / ≥1024` 不是产品切树。**不发明 pad 树。**

`--moo-root-scale` 只补偿 Android / HarmonyOS 系统字体；桌面现测为空。`--vh` / `100dvh` 是框架管道，SS13 的 `100vh` 节点没用这个变量。

### 5.1 官方适配闭包清单（SS13，2026-09-02）

复刻方法：**先抄全量，再标跟/不跟。** 来源三份必须都扫完才许写产品规则：框架 `poster.xd.cn/4.0.1` CSS、`#main-style`、`#global-style`，外加 `entry.js` 的 body class / `--vh` / 字体补偿。抽样视口不能替代这份清单。哈希 class 只作本季证据，不是产品选择器。

**A. 结构规则（无 `@media`）**

| # | 规则 | 文件 | 产品 |
|---|---|---|---|
| A1 | `html {-ms-text-size-adjust:100%; -webkit-text-size-adjust:100%; box-sizing:border-box; font-size:calc(10vw * var(--moo-root-scale, 1)) }` | 框架 `html{` col 3809；`font-size:calc(10vw…)` col 3961 | 跟 `10vw` 数字。产品页不要把 `html` 真改成 10vw（Figma 舞台用 px） |
| A2 | `:root { --moo-body-overflow:visible; color-scheme:only light; --moo-font-scale:1; --moo-font-rem-scale:1 }` | 框架 col 4007 | 跟默认 1。补偿只在 Android/HarmonyOS。`color-scheme` 详见 A21 |
| A3 | 两条 `body` 规则：`body { font-size:12px }`（框架 col 243）和 `body { overflow: var(--moo-body-overflow) }`（框架 col 4107，默认 visible） | 框架 | 不跟 12px。rem 链走 html，不走 body |
| A4 | `#poster { font-family:var(--rocket-screen--font-family); overflow:hidden }` | 框架 col 4146 | 跟 X：产品页 `overflow-x: hidden`。官方是两轴都裁 |
| A5 | `.widget-frame { align-items:center; display:flex; flex-direction:column; min-height:100vh }` | 框架 col 419 | 跟整页列 + 最小高度。`align-items:center` 是居中壳，产品页不抄 auto-adaptive 阴影 |
| A6 | `.widget-frame .adaptive-width { display:flex; height:100%; max-width: var(--auto-adaptive-width, unset); min-height:100vh; position:relative; width:100% }` | 框架 col 504 | 跟 100% 宽。默认 `unset` 不限宽，不抄 QR / auto-adaptive 壳 |
| A7 | 两条相邻规则：`.widget-image { display:block; overflow:hidden }`（col 740）和 `.widget-image>img { display:block; height:100%; width:100% }`（col 784） | 框架 | 跟：切图填满 owner box，不按图片内在尺寸 |
| A8 | `.widget-text { font-family:inherit; font-size:calc(12px*var(--moo-font-scale)); font-weight:400; line-height:normal; overflow:hidden; text-overflow:ellipsis; white-space:pre-wrap }` | 框架 col 839 | 不跟 12px。产品字号听 Figma / 第 6 章 |
| A9 | 背景槽两段：`.i_6ifbjzru { height:100vh; align-self:stretch }`（col 1204）和 `{ align-items:flex-start; justify-content:flex-start }`。UI 叠层两段：`.i_0x7fer0f { height:100vh; align-self:stretch }`（col 270）和 `{ align-items:center; justify-content:flex-end }`（col 38429） | `#main-style` | 跟两层 `100vh` 和 UI 底锚。不要写成单条合并声明。不跟官方切两张背景 |
| A10 | 裁切盒 **三条**规则，不是一条：`{top:0;left:0;overflow:hidden;width:100%;height:100%}`（col 206）；`{position:absolute;flex-direction:column;display:flex}`；`{align-items:center;justify-content:flex-start}`。没有 `inset` / bottom / right | `#main-style` | 跟「内容在盒内裁」。产品页用页面级 hidden + owner `overflow:hidden` |
| A11 | 首屏后 PC 列默认 `.i_pbt8jqem { align-self:stretch }`。手机列默认在 34 个选择器的一组里：`.i_v0jjewid,... { flex-direction:column; display:none; position:relative }`（col 34951 起，含 `.i_6ifbnl1e`）。这不是 B4 那组 51 个 `display:none` | `#main-style` | 跟默认 PC 树。切树见 B4 |
| A12 | PC 导航四段：`{top:14.81481vh;right:0;z-index:11}`（col 745）；和 `.i_cwyomnms,.i_h6wakwff` 共用 `{position:fixed;flex-direction:column;display:flex}`（col 34823）；`{align-items:center;justify-content:space-between}`；`{width:fit-content}` | `#main-style` | 不跟 `vh` 微调。产品导航走 Figma overlay + 宽度尺 |
| A13 | 粒子层 `#main-style` 三段：`{top:0;left:0;z-index:10000;width:100%}`（col 943）；共用 fixed 组（见 A12）；`{align-items:flex-start;justify-content:flex-start}`。`#global-style` 另写 `{width:100vw;height:100vh;pointer-events:none}`（col 5782） | 两份 | 不跟。装饰层，不是切树 |
| A14 | `body.is-pc::-webkit-scrollbar { display:none }` | `#main-style` | 不跟切树。UA class 不选树 |
| A15 | viewport meta `width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover` | HTML | 跟锁缩放 |
| A16 | 顶栏 `.i_14pfw1l3` 三段：`{top:0;left:0;z-index:11;width:100%}`（col 793）；`{position:fixed;display:flex}`（col 34911）；`{align-items:flex-start;justify-content:flex-end}`。底 CTA `.i_cwyomnms`：`{left:calc(50% - .09375rem);bottom:.2291666667rem}`（col 840）+ 共用 A12 的 fixed 组。1440 档改 `{bottom:28px}`（col 53891） | `#main-style` | 跟「顶/底 overlay 钉在视口」。不跟季节 `bottom`/`vh` |
| A17 | 默认字号 31 条全是 `calc(Nrem * var(--moo-font-rem-scale))`。`.15625rem` @1920 = 30px | `#main-style` | 跟 rem×10vw。冻宽后见 B5 |
| A18 | 其它 `vh` 尺寸（不是切树）：`.i_cd2yjvqu { height:74.07407vh }`、`.i_lty4ntf0yu { width:16.75926vh }`、`.i_njfbhm4q { width:21.66667vh; height:6.2963vh }` | `#main-style` | 不跟逐层 vh。B11/B12 还把后两个改成 `vw`/`vh` |
| A19 | 页面裁切是 `#poster { overflow:hidden }`。`overflow-x:hidden` 只出现在内层 `.i_m1w01qay`（再加 1440 `overflow-y:auto`） | `#main-style` | 产品页级跟 A4。不要把内层 overlay 的 overflow 当成切树 |
| A20 | `#auto-adaptive-package .background { position:fixed; width:100vw; height:100vw; filter:blur(80px); transform:scale(1.4); z-index:-1 }` | 框架 col 22668 | 不跟。宽屏壳装饰，不是产品列宽 |
| A21 | `:root { color-scheme: only light }` | 框架 `:root` col 4007；`color-scheme` col 4041 | 不跟切树。只锁亮色 |

**B. 全部 `@media`（框架 2 + main 7 + global 4 = 13，没有第 14 条）**

| # | 查询 | 文件 | 选择器数 / display | 现测 | 产品 |
|---|---|---|---|---|---|
| B1 | `(hover:hover)` `.m-tap:hover { opacity:.9 }` | 框架 col 374 | 1 / 0 | 桌面 tap 变淡 | 不跟季节视觉 |
| B2 | `(hover:hover)` 两段：`.btn { cursor:pointer; transition:filter .2s }` 和 `.btn:hover { filter:brightness(1.1) }` | `#global-style` | 2 / 0 | 按钮提亮 | **跟通用反馈**：hover `brightness(1.12)`、press `0.88`；transition none；不跟季节 `.m-tap { opacity:.9 }` |
| B3 | `(max-width: 812px)` `#auto-adaptive-package .qr-code { display:none }` | 框架 | 1 / 1 | 藏侧边 QR | 不跟 |
| B4 | `screen and (max-width: 1126px)` | `#main-style` col 54145 | 245 / **5 条 display**：`none` 51 名、`flex` 23 名、`block` 24 名，另加 `.i_mr4nvo8bj2{display:flex}` 和 `{position:absolute;display:block}` 各 1 名 | **唯一切树档**。另有约 240 条 rem。1126 时 PC 列 `width:17.0515097691rem` = 1920 但已 `display:none` | **跟 display 切树**。列宽改走手机 `10vw`（§5.0），不抄这档里残留的 1920 rem |
| B5 | `screen and (max-width: 1920px)` | `#main-style` | 211 / 0 | PC 列冻 `1920px`；下一节 `1043px/104px`；31 条 font 从 rem 改 `calc(18/23/25/30px * --moo-font-scale)` | **跟列宽冻结 + 字号冻 px**（§5.0 `1127–1920`）。不抄 211 条逐层 px，产品用 Figma 几何 × `k=0.5` |
| B6 | `screen and (max-width: 1440px)` | `#main-style` | 7 / 0 | `bottom` / 下载钮 / `overflow-y:auto` | 不跟逐层；列宽仍走 B5 |
| B7 | `screen and (max-width: 1024px)` | `#main-style` | 185 / 0 | 已在手机树内，只改 rem | 不跟逐层。树和尺走 §5.0 手机档 |
| B8 | `screen and (max-width: 750px)` | `#main-style` | 182 / 0 | 只改 rem | 同上 |
| B9 | `screen and (max-width: 650px)` | `#main-style` | 191 / 0 | rem + **6** 处 `object-fit:cover` | 同上 |
| B10 | `(min-resolution: 192dpi)` | `#main-style` | 1 / 0 | 换 PC 背景 URL | 不跟 |
| B11 | `screen and (min-width: 1126px) and (max-aspect-ratio: 1920/1080)` | `#global-style` col 618 | 3 / 0 | PC 导航 `top:9.375vw` 等。**含 1126**，与 B4 `max-width:1126px` 在 1126 重叠；该导航在 B4 已 `display:none` | 不跟 |
| B12 | `screen and (max-width: 1440px)` | `#global-style` | 3 / 0 | 导航改 `vh` | 不跟 |
| B13 | `screen and (max-width: 1126px) and (min-aspect-ratio: 674/796)` | `#global-style` | **7** / 0 | `.i_7g1g4c41` / `img`、`.i_7lu1oleo` / `img`、`.i_7iv2yz08` 两条、`.i_c5kqo9n9` | 不跟 |

**C. JS（不在 CSS 里）**

| # | 规则 | 产品 |
|---|---|---|
| C1 | `initBodyClass`：`os.name` → `body.is` + 去空格的系统名（现测桌面 `ismacOS`）；HarmonyOS 额外加 `isAndroid`；`device.type === "mobile"` → `is-mobile`，否则 `is-pc` | `entry.js` 行 2 col 61454 | 不跟切树。CSS 只用 `body.is-pc::-webkit-scrollbar` |
| C2 | `updateDirection`：`clientHeight > clientWidth` → `device-vertical`，否则 `device-horizontal` | `entry.js` 行 2 col 61871 | 不跟切树 |
| C3 | `--vh`：`CSS.supports("height","100dvh")` 则 `1dvh`。否则 `shouldUseNative = !IS_MOBILE \|\| IS_IN_TAPTAP`。`initVhFix` 还要求 `typeof moo.vhCheck === "function"`。不原生时 `measureScreen` 用隐藏 `100vh` 探针和 `innerHeight` 的差当 offset | `entry.js` 行 2：`SUPPORTS_DVH=` col **62441**；`shouldUseNative` col 62575；`initVhFix` col 62951。旧表把 idx 62563 误当列号 | 产品槽用视口高。SS13 两个 `100vh` 节点都没用 `var(--vh)`，桌面现测 `--vh` 空 |
| C4 | `initFontScale` 只在 `/Android/i` 或 `/HarmonyOS/i` 跑。测 `font-size:16px;width:1rem`：若计算字号已是 16 则 return；若 `width !== 16` 写 `--moo-root-scale=16/a` 且 `--moo-font-rem-scale=1`；否则 `--moo-root-scale=1` 且 `--moo-font-rem-scale=16/a` | `entry.js` 行 2 col 87001 | 跟「仅系统字体缩放时补偿」。桌面不跑 |

**D. 没有的东西（不要再从 HTML payload 误读）**

- `#main-style` / 框架 CSS **没有** `3840`、**没有** `min-width:1127px`、**没有** pad 树。
- HTML 里的 `3840` / `1127` 是序列化下标。
- `1024 / 750 / 650` **没有** `display`，不能当切树。

### 5.2 不进拉伸尺的官方细节

这些在闭包清单里，但**不是**列宽 / `k` / 切树：

- B6 / B11 / B12 / B13 / A16 / A18：固定顶栏、导航、底 CTA、下载钮的 `vw`/`vh`/`bottom`。产品 overlay 钉在视口，不跟这些季节偏移。
- B7 / B8 / B9：手机树内再写一遍 rem。产品已经按 `viewportW/750` 连续缩，不必再为 1024/750/650 开布局。
- B3：812 藏 QR。A20：auto-adaptive 模糊底。B1/B2：hover。B10：换背景 URL。A8：框架 `12px` 字。A13：粒子层。A21：`color-scheme: only light`。
- 不为 360 / 375 / 390 / 412 / 414 / 430 发明中间布局。

哈希 class（`i_*`）只作本季现测证据，下季会变，不是产品选择器。

### 5.3 三平面

- bg / KV：cover-crop 进 `100vh` 窗。官方 PC `center center`；官方手机 `center 0`。若清单给了 skipped 矩形 `coverAnchor`，用该底边贴首屏底，不把整张 1472 KV 当底锚。产品页居中裁。不要和 UI 共用一个 transform。
- UI：按 §5.0 的水平尺。Hero 底边钉在槽底（官方 `justify-content: flex-end`），禁止 `y×k` 抬到上半屏。滚动槽只记账，不得给 hero 加 `%` 假离场（`-6%` 只挪 sec/1、后面屏钉在原地就是缝）。
- 海 / K1：按源比例，居中裁。

切图填满 Figma owner box（官方 `.widget-image>img { width:100%; height:100% }`），不按图片内在尺寸。

## 6. 语言与字号

zh-CN 锁 Figma 字号 / 几何 / 手动换行，静态 P0 只验这一条。

外文档位比例（`tier × language`，不按字重单独改）：

| 档 | 判定 | 比例 |
|---|---|---|
| body | 字重 < 600 | en / ja / ko `0.8`，zh-TW `1.0` |
| card-title | 字重 ≥ 600 且源字号 > 40px | ja `0.833`，zh-TW / en / ko `1.0` |
| heading | 字重 ≥ 600 且源字号 ≤ 40px | 全语 `1.0` |
| 按钮 / 顶栏折扣条 | 祖先名含 `btn/`（含下载/预约按钮）或 `折扣信息`，不进 body / card-title | 全语 `1.0`：清单源字号。书面 max 放得下就不预缩 |
| 首屏日期行 | 祖先同时含 `sec/1` 与 `slg`（PC）或 `标题`（手机），不进 body 0.8 | 全语 `1.0`：与繁中同号。CENTER 单句时英/韩不再比繁中小 |
| 领取次数脚注 | 祖先含 `switch/模块8`，源字是 `*每个账号限领取一次…`（稿上 Medium 500） | 全语 `1.0`：与繁中同号。不进 body 0.8 |

外文框听稿上包着文案的那层 Auto Layout：`maxWidth` 是宽度硬限；写了 `maxHeight` 的，高度也是硬限。没写的那一轴不拿来当缩字理由，也不发明框。`TEXT.autoResize=HEIGHT` 是文字框可长高，不是 Frame 竖限。约束轴（用户 2026-09-17）：**横限制**（只写 `maxWidth`）已采用外文按书面 `maxWidth` 单行缩字，禁止用更宽父框 / `ownerWidth` / `box.w` 盖掉书面上限；**竖限制**（只写 `maxHeight`）换行，禁止走 `_fitText` 的 maxHeight 减字号，禁止发明宽 cap；**双轴**（同时有 `maxWidth` 与 `maxHeight`）用户待确认，维持现有「先按宽折行，超高再缩」。6.2 英文主 CTA 在已采用译文时仍单行缩字。禁止用「是不是 btn / 是不是英文」当通则。zh-CN 仍锁稿。禁止把页面 translateY 或后来撤销的锁高缩字写进本政策。换语言后文案必须**完整**落在这些已写的上限里，禁止裁切、省略号、截断顶过关。

字重听清单：`fontWeight` / `fontStyle` / `fontPostScriptName`。仅当源是优黑 Regular（稿上 600 或 `fontStyle` Regular）且目标是 Noto 系列时，映射为 Noto Regular 400；繁中目标 `Noto Sans HK` 例外，保持 600，与简中优黑 Regular 同重（字号表简繁均为 1，不改 `localeFontScale`）。稿上已是 Noto 600 的语言变体不降。任意非优黑 600 不降。简中优黑仍 600。Bold 900、缺译保源，都不改。可变优黑用元素上的 `font-variation-settings` 走 wght 轴。禁止 `@font-face` 写 `font-named-instance:"Regular"`：Regular 是 wght=600，稿上 Bold/900 会被钉死再假粗。

溢出就缩：先套档位比例，再按整数 px 减字号（行高同比），直到完整放下。不走 `100→92→85→78→75`，没有 75% 地板。组内兄弟共用同一整数字号，取最严的那档。没有 B 的 owner 就停，不缩。

字距听本文件，不听 copy 适配器。`zh-CN` / `zh-TW` 共用稿上 `letterSpacing`（简繁一致）；`en` / `ja` / `ko` 强制 `0`。缺 YAML 时才退回稿值。切语言后必须重写 `letter-spacing`，禁止把中文拉开的字距带到拉丁/韩文。

切语言换字体家族听文首 `localeFontFamily`（语言 × title/button/body）。角色仍按稿上源字体认：优黑 / 数黑体当标题或按钮，其余走正文。稿上源家族名落在 `localeInvariantFamilies`（现为 `Bebas Neue`：兑换码 / 日期）时，全语言不换、字重 400；实现必须按 YAML 列表精确匹配源家族名，禁止另开 `/Bebas/i` 名单。有对应稿的文字对源家族；源家族 cmap 盖不住的韩文，以及翻译表新增、没有对应语言稿的韩文，走已确认的 `localeFontFamily.ko`。只有稿上或规则明确要求 Apple SD Gothic Neo 时才查本机 `local()`，不得把所有韩文写成必须装这套系统字。不按语言改大小写；只有稿上 `textCase=UPPER` 才 `uppercase`。识别出的主 CTA / 首屏主按钮在 `en` 强制 `uppercase`，详见 6.2。

缺目标文案输出 `unverified-no-locale-copy`，禁止拿简中顶上当通过。切语言、对文案时取字纪律听 [`docs/copy-extraction-adapter.md`](docs/copy-extraction-adapter.md)，本文件不写哪句对哪语。

### 6.1 执行清单

四项按这个顺序落地。extract 先写 `layout.maxWidth` / `layout.maxHeight`，再改 `_fitText`。本清单授权改 extract 这两键的接线，renderer 的 `_fitText` / 镜像 `_fitAuthorization`，以及 `_routeFontFamily` 去读 YAML 字体家族；不改 naming spec、Interaction、Pack、语义换行。

#### A. 数据字段

清单 `inventory/v2` 已经提这些键（Figma REST 原名，单位稿 px）：`layout.maxWidth`、`layout.maxHeight`、`layout.minWidth`、`layout.minHeight`、`layout.layoutMode`、`parentId`。

做页 `figma-geo.mjs` 必须把 `maxWidth` / `maxHeight` / `minWidth` / `minHeight` 写进 truth `entry.layout`，键名与清单一致。稿上没写则整键缺席：禁止补 `0`，禁止用 `box.w` / `box.h` 冒充上限。

TEXT 自己写了 max 也算数；外层 Auto Layout 写了算外层。两处都写时，数字听 B 找到的那一层。

#### B. owner 查找

从该 TEXT 沿 `parentId` 往上走。extract 写的 `parentId` 是最近仍进 truth 的祖先：被穿过的纯容器自身不出节点，不能出现在这条链上，否则查找会在缺失节点处断掉、外层 max 永远走不到。命中层必须同时满足：

1. `layout.layoutMode` 是 `HORIZONTAL` 或 `VERTICAL`
2. `maxWidth` 或 `maxHeight` 至少有一个有限正数

取**最近**一层，不许跳过近层去用更外层。近层只写了一轴，就只听那一轴，缺的轴不向外借。整条链都没有 → 该节点不缩字，也不发明框。

禁止用 section 宽、页面宽、源 `box.w` 当 `maxWidth`。

#### C. `_fitText`

基准字号仍是档位比例之后的 `data-locale-base-fontsize`（zh-CN 用源字号）。

没有 B 的 owner 就停，不缩。有 owner 才量换语言后的完整墨水：宽对 `maxWidth`，高只对已写的 `maxHeight`。超了就把 `fontSize` 减 `1px`，`lineHeight` 同比，再量，直到完整放下。不要 `100→92→85→78→75`，不要 75% 地板，不要停在 `floor-exceeded` 当通过。

横限制（只有 Frame `maxWidth`）：外文 `pre` + 整数 px 缩到书面上限。`TEXT.autoResize=HEIGHT` 即使只有横限也仍是折行盒：宽钉在 `maxWidth` 上 `pre-wrap`，不 nowrap 缩字。竖限制（只有 Frame `maxHeight`）：折行，不把 maxHeight 交给 `_fitText`。双轴用户待确认：维持先折行再缩。`HEIGHT` 双轴先把宽钉在 `maxWidth` 上折行，再只对折完后的高度对照 `maxHeight` 缩；禁止用折行盒的 `scrollWidth` 当宽度溢出。`HEIGHT` + 垂直 HUG **且没有 Frame 横限**时按定宽长高折行，不把 `autoResize=HEIGHT` 当成竖限。禁止 flex 竖对齐把长英文撑出框。禁止组统一把双轴折行句压到兄弟最小字号。 skipped 竖排 HUG 框折行后按稿源间距重排兄弟；CENTER 在高度未涨时保持稿坐标，不把 `box.h` 冒充 `maxHeight`。HEIGHT HUG 外文按真实行高收盒，不把源高当空板把字垂直居中吊在偏上。

同一 owner、同一档位的兄弟，共用缩完后最小的那个整数字号。省略号、`text-overflow`、clip 当放下 = 失败。

#### D. 测试与验收

- extract：fixture `maxWidth: 400` → truth `layout.maxWidth === 400`；没写的键必须缺席。
- owner：近层无 max、外层 `maxWidth: 400` → 用 400；近层 `maxWidth: 200`、外层 400 → 用 200；外层 AL max 与 TEXT 之间夹着被穿过的纯容器 → `parentId` 挂到外层，owner 仍是外层，不得在缺失 wrapper 处断链。
- `_fitText`：基准 24px、宽放不进 `maxWidth` → 23、22… 直到放下；只有 `maxWidth`、高度变长 → 不因高度缩；缩到源基准的 75% 仍超 → 继续减 1px，不许打 `floor-exceeded` 当绿。
- 门：外文主张必须带 owner id、用到的 `maxWidth`（有则加 `maxHeight`）、缩完整数 px、实际字体家族名。`data-fit-scale` 百分比和 `floor-exceeded` 不再当通过证据。省略号 / clip 过关即红。
- 旧单测里「HUG 永不缩」「75% 地板」「阶梯档」按本清单改口，不许留两条规则。

### 6.2 主 CTA 字样（`btn/主要按钮` 跟 `首屏主按钮` 该语言）

`btn/主要按钮` 跟同端 `首屏主按钮` 该语言变体的 `fontFamily` / `fontWeight` / `letterSpacing`。身份只认组件集名与 owning INSTANCE 的 `componentId`，不认页实例名；类型跟随发生在已采用译文之后。

- 缺变体为 `not-applicable` / `anchor-variant-absent`，不报红；变体在但没有活字为 `unverified-primary-cta-type`。
- `en` 主 CTA / 首屏主按钮强制 `text-transform: uppercase`，即使 `textCase` 为空、文案为 `View More`；不改文案表。缺译保留源家族/字重但仍强制大写，不走类型跟随。 有采用译文时英文主 CTA 保持单行，按按钮框宽整数 px 缩字，不把空格后的 NOW 折到第二行。

单行缩字只给 **en + status matched + 已采用译文**，且只在没有已写 `maxHeight` 时。主 CTA 若双轴都有书面上限，用户待确认，保持先折行再缩，不得丢掉高度。`zh-TW` / `ja` / `ko` 即使 matched 也不走这条。缺译、`uppercase` 本身、所有 `btn/` 标签，都不是 nowrap 授权。skipped AL 继承必须在转换时记下逐轴 `axisSource` / `layoutCapSelf`，禁止用数值相等猜测来源。

## 7. 不许改的

- 完成标准原句。
- `figma:from-handoff` 只验包、不写 HTML。
- `kind=ready` 才吃；`unknown` 只画不接线。
- Figma 设计宽 750 / 3840。官方 rem 按 1920 写。拉伸按第 5.0 节：`>1920` 列随视口；`1127–1920` 列冻 1920（`k=0.5`）再裁；`≤1126` 换手机树 `k=viewportW/750`（首屏按钮/奖卡和后屏同一把尺；page 裁切跟窗口，后屏 Y 在后屏尺子上贴 100vh，KV cover 用首屏 k 量窗口）。首屏槽 = 当前窗口高，后屏从窗口底开始。页面 `overflow-x: hidden`。
- 火炬产品树 `0–1126` / `≥1127`；不发明 pad 树。
- 页面滚动锁到 bg/pc（PC）或 bg/mobile（手机）板底：终点是 `pageBgBoardBottom()`，不是 `Math.max` 把板上内容抬成最低高度，也不是用最后一颗 CTA 截短。板上内容越界 fail-closed 留 `data-page-scroll-overflow`，禁止 `Math.min` 静默裁掉可见内容当绿。其它 bg/* 切片不撑页高。
- 外文 Noto Regular = 400 只在源优黑 Regular 切到 Noto 时成立；稿上已是 Noto 600 的主 CTA 语言变体不降。简中优黑 Regular 仍 600。Bold 900、缺译保源，都不改。字号档仍按源优黑字重分层，不因 CSS 变成 400 就掉进 body 0.8。
- zh-CN 锁稿；body `0.8`、card-title `0.833`、heading `1.0`；外文听 Auto Layout `maxWidth` / 已写的 `maxHeight`；溢出按整数 px 缩到完整放下。横限制单行缩字，但 `TEXT.autoResize=HEIGHT` 即使只有横限也仍折行；竖限制换行，双轴用户待确认维持先折行再缩。字距：简繁用稿上 `letterSpacing`，en / ja / ko 为 `0`。字体：简中优黑，en `Noto Sans`，ja `Noto Sans JP`，ko `Noto Sans KR`，zh-TW `Noto Sans HK`；`Bebas Neue` 全语言不换。韩文覆盖听 `localeFontFamily.ko`，不把 Apple SD Gothic Neo 写成所有韩文的硬门。优黑字重听清单 900/Bold，禁止 named-instance 钉 Regular。
- `btn/主要按钮` 的字体类型数据跟同端 `首屏主按钮` 该语言变体，不另开一套；`en` 主 CTA 页面强制大写，不听文案表大小写，也不听稿上有没有 `textCase=UPPER`；稿上没出该语言变体（如没有 `jp`）不算失败。
- 不把 inventory JSON 焊进本文件。不改 naming spec、Interaction / Pack / 语义换行。`_fitText` 与 extract 的 max 字段只按第 6.1 节改；`_routeFontFamily` 只许改成读 YAML。

## 8. 别造第二份

- 断点、`k`、`100vh`、外文比例、字体家族、Auto Layout 上限、主 CTA 字样只在本文件定政策。resize / locale / typography 合同只描述实现，不再自称 owns the numbers。
- 自适应尺寸只在第 5.0 节定政策。5.1 是官方闭包清单。resize 合同只描述实现，不得另开一套 `k`。
- 不要为样品宽度（360 / 375 / 390 / 412 / 414 / 430）发明中间布局，也不要发明 pad 树。
- 不要把 live Figma extract 当成交接包。

## 9. 怎么验收

1. 有 ready 包：`cd skills/torchlight-web && npm run figma:from-handoff -- <handoff-dir>` 必须绿。
2. 出页：`npm run torchlightweb -- --handoff <dir> --demo <dir>` 写出 demo/`index.html`。直连 `figma:html-from-handoff` / `freeze-demo` 锁死。Main 绿后冻 `demo/frozen/`，停 1 给人 `frozen/index.html`（main QA 壳，画布是冻页）。
3. `preview:first` 必须绿，才给人 QA `index.html`（带工具栏）。`?product=1` 只给机器闸和截图。机器闸仍打实时渲染页。
4. 拉伸主张要带视口 `w×h`、树（≤1126 手机 / ≥1127 PC）、列宽（`>1920` 随视口 / `1127–1920` 冻 1920 / 手机列 = 视口）、实际 `k`、两层 hero 是否都等于 `innerHeight`、`html` 字号是否等于 `10vw`。不得用 UA `is-pc` / `is-mobile` 当切树证据。`1127–1920` 若仍用 `k = viewportW/3840`（随视口变）即失败。`≤1126` 若仍用 `k = viewportW/750` 且 `k>1`，或再裁一列 750 露出两边底色（含后屏 TorchCon 贴左、Shop 浮在褐底上），即失败。
5. 外文主张要带档位 × 语言比例、实际字体家族名、B 找到的 owner id、用到的 `maxWidth`（有则加 `maxHeight`）、缩完的整数 px。超出已写上限、用裁切 / 省略号顶过关、或仍用 `data-fit-scale` / `floor-exceeded` 当通过，即失败。详见第 6.1 节 D。
6. `btn/主要按钮` 主张要带同端 `首屏主按钮` 该语言变体的 `fontFamily` / `fontWeight` / `letterSpacing`。`en` 主 CTA（锚和跟随）页面必须 uppercase；本地化不是大写也要强制大写。跟随节点仍用自己的源字族、源字重、源字距，或英文仍显示 `View More` 即失败。稿上没出该语言变体（如没有 `jp`）不算失败。变体在但没有活字才打 `unverified-primary-cta-type`。详见第 6.2 节。
7. 政策镜像闸保证 YAML 与 resize / 字号 / chrome / render 数字同源。它不保证三平面、Hero 钉底边、或缺文案不许拿简中顶上已经在页面上成立。镜像绿不是页面对。当前 YAML 尚未收录 1920 冻列，第 5.0 节仍是这条的政策入口。

绿的 Main 静态截图、QA 壳拖拽、或「页面能打开」都不能单独关掉拉伸 / 外文主张。

## 10. 怎么改、还缺什么

改政策数字与字体家族：只改本文件第 5、6 章和文首 YAML，然后让实现合同跟上。不要在 inventory、renderer、官方站 CSS 里另开一条数字或第二张字体表。第 6 章怎么落地见 6.1。

还缺什么（本文件不补）：

- 本文件不替代 `figma:from-handoff`。
- 火炬不发明 pad 树；设备选择器的 750/1024 桶不是产品页切树。
- 未观察过的 role 仍是 `official-title-body-pattern`，缺文案仍是 `unverified-no-locale-copy`。
- 6.1 A–D 已按执行清单改 extract / owner / `_fitText`；历史拷贝的 renderer 旧阶梯是接受残余，不作为火炬入口。
