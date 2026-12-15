# 现场总结（2026-12-17，变体 DOM 注入集成期间多轮中断恢复用）

分支：`feat/e-locale-variant-box-fit`（PR #266）。本文件是 worker 的恢复笔记，不是用户文档；稳定后应删除或并入正式文档。

## 已完成（均已 commit）

1. `cc96dee` 合并 cindy/keen-babbage 变体 DOM 注入模块（locale-variant-dom.mjs）。
2. `f5b5944` 前一笔：通用约束锚定（constraintAnchorShift，LEFT/RIGHT/CENTER×TOP/CENTER/BOTTOM）+ 社媒整组替换（按变体属性值认身份，不序号配对，cn 子元素 absent 隐藏）+ mobile 语言菜单注入（只画不赋交互，records 有 language-menu-draw-only）。
3. `f5b5944`：e-build 集成——计划预计算先于素材导出、toAssetExportPlans 并入 exportSelectedAssets、imagePlan.path 按实物格式改写、注入节点按 sourceBox/scope 注册 byId、订阅弹窗 domId 按模态祖先动态推导（Apple/Microsoft 365 沿用 open-modal）、社媒 absent 生成 display:none + excluded、簇布局跳过社媒实例、compositeTextExcluded 自动声明。

## 关键事实

- 订阅弹窗 domId：pc `modal-96bc68847f0c8bfe`（node 1944:12337）、mobile `modal-c3a4d5ab80f6b594`（node 1944:12836）——左侧 run，右侧 run 不同，必须动态推导（已实现）。
- cn 日历按钮 config action 是 open-link key=apple/ms/ical（targets 空、链接 null）；Lead 规定注入的 Apple/Microsoft 365 沿用「打开订阅弹窗」。pc kept 配对 text 成功（btn/苹果→Apple、btn/微软→Microsoft 365）。
- 社媒变体属性值：facebook/discord/utb/twitter/twiitch/tap；naver 隐藏不注入。pc cn 4/en 6（v8 实测 additions 6）；mobile 同。
- mobile 日历 en 有重复 btn/苹果日历（13105）是设计事实，照稿注入。
- pc en 日历无 ical 行 → cn btn/ical absent 隐藏；mobile en 有 ical。
- mobile 语言菜单：dropmenu/多语言 1944:13421(en) 只有闭合态箭头两 Vector（on 态菜单在独立组件集 1944:12616），义务体系不覆盖注入节点 → 只画不赋交互。
- split(':') 审计已做：仓内其余用法（c-check waiver、c-references scale:bounds、dynamic-wizard kind:path）都不是 figma nodeId 键，安全。

## 未完成（Lead 最新指令顺序）

1. pc 时间组标题：宽度按**卡片中心和卡片可见边界**（右界分隔线），不用简中墨迹中心；高度允许 2 行往上长到条带上内沿、下不碰日期行；优先语义 2 行（WATCH THE / PREVIEW）；不批 <0.75。放不下出 cn/en/kr pc-1366 对照截图+数字报 Lead。
2. kr 导航裁切核查（ink 右缘须在实例框内+kr 变体右内边距）。
3. en-mobile 日历图标与下载按钮重叠核查（对照该语言稿）。
4. 全量诊断开关（e-build diagnose 模式：收集全部外语×端×节点失败成总表，不放行不写正式产物）。
5. 两侧全量诊断 → 12 张截图逐张自审 → 一张总表报 Lead；全绿走 F → xdsite:build，报 #266 最新 commit。
6. 6 个 Chromium 用例在本地真跑（keen-babbage 交付时是 skip）。

## 工作方式（Lead 最新）

不再「第一个红就停」：先全量诊断收集总表，按根因归批修，裁定项一次列全。每完成一项 commit 一次。
