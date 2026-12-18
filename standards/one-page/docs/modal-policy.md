# 弹窗通用规范（issue #271）

这四条是做页和验收的同一口径。代码在 `c-page-render.mjs`、`c-page-runtime.mjs`、`c-check/overlay-reference.mjs` 与 `c-check/browser-audit.mjs` 里执行，不另设一套口头标准。

## 1. 60% 黑遮罩

普通弹窗打开时，弹层自身背景是 `rgba(0,0,0,.6)`（黑，透明度 60%）。验收读到的 alpha 必须落在 0.55–0.65。

全屏弹窗不叠第二层 60% 遮罩，底层用实底 `#0a0b10`（与 `OVERLAY_COMPOSITE_RULE.fullscreenBackdrop` 相同）。全屏弹窗如果再乘 0.6，会和实底叠脏。

## 2. 弹窗跟随自适应缩放，关闭按钮保持自身尺寸

弹窗内容放在 `.overlay-layout` 里，随视口和弹层布局缩放。关闭按钮（`[data-dialog-close]`）不放进这个内容层，样式是 `transform: none; flex-shrink: 0`。内容层被缩放时，关闭按钮的缩放系数保持 1，不能跟着内容层一起缩小。

## 3. 切换端别或语言不意外关闭当前弹窗

同一端里改变窗口尺寸，当前弹窗保持打开。

切到另一端时，若另一端有相同 `data-modal-pair` 的弹窗，打开它，而不是把用户直接扔回页面。菜单（`data-menu`）仍按原规则在切端时关掉。

切语言时，当前弹窗保持打开；如果这个触发按钮的 `langTargets` 指向当前语言的另一扇弹窗，就换成那一扇，而不是关掉。

## 4. 内容与背景分层

遮罩 / 背景（弹层背景或 `.overlay-backdrop`）和内容（`.overlay-content`）是两层，不能收成一张分不开的图。背景层在内容层下面（`.overlay-backdrop` 的 `z-index: 0`，`.overlay-content` 的 `z-index: 1`）。

## 验收

- 清单来自真实 `open-modal` 动作和 `@go=` 义务，不按弹窗名字挑选。
- 每一扇都从真实触发按钮打开，核对 `modalId`、嵌套父子层级、关闭按钮、Esc、遮罩外点击、关闭后无残留、弹窗内滚动、resize、切端和切语言。
- 页面主体和每个弹窗根下的可见矢量（填充路径和 `strokeGeometry` 纯描边）都记入清单：节点 ID、所属弹窗、语言、输出方式（内联 SVG 或文件）、位置。缺产出、透明空画布，或打开弹窗后该在的位置看不见，验收失败。
