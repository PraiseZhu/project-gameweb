# 2026-12-17 变体注入上下文决策记录

（本文件由 flex 渲染实施任务创建——实施时仓库内无既有版本，按规格「追加一节」语义
新建并以本节开篇。）

## Lead (c) 裁定：弹窗内 auto-layout frame 外语页用 CSS flex 原生语义渲染

**裁定要点：**

1. 订阅弹窗内 4 个说明区 frame 是 auto-layout VERTICAL + HUG 高度（pc 1944:12354 /
   1944:12359，mobile 1944:12847 / 1944:12850），编译时作为「无角色普通 frame」被
   压平，children 直接成为 grp 元素的 DOM children 一层叠放（grid-area:1/1 +
   align/justify-self:start + margin 偏移定位）。外语译文 2-3 倍长时装不下：
   叠字、超弹窗、压页面按钮。
2. **外语页用 CSS flex 原生语义渲染这些 frame**：DOM 上把 children 包回
   `<div class="flex-frame flex-frame-<id>">` wrapper，wrapper 钉稿面位置
   （grid-area:1/1、align-self:start、justify-self:start + 稿面 margin-left），
   `display:flex;flex-direction:column;gap:itemSpacing/200`，margin-bottom 负值把
   底缘钉在设计稿底缘——内容变高向上长（BOTTOM/HUG 语义），grp 是 display:grid
   overflow visible，长高画出 grp 外可接受（弹窗是浮层本来就能长高）；
   overlay-content 已有 overflow:auto max-height viewport，超视口出滚动条。
3. **简中页不动**：c-page-render.mjs / c-page-runtime.mjs 编译产物字节不变，
   flex 化只发生在外语页制作（localeHtml evaluate 内 DOM 包裹 + locales.css 规则）。
4. **BOTTOM 锚定 margin 上移方案废除**：此前「BOTTOM 锚定纵向钉底」pass
   （bottom-anchor-shift，实测驱动按 BOTTOM 祖先分桶、超高总量记账上移）试图在
   绝对定位+固定盒高模型上修补，越修越坏（说明行压按钮、总量记账在多轮间漂移）。
   作废原因：绝对定位一层叠放的模型与 auto-layout 的流式语义本质不相容——
   正确的做法是把流式语义还给浏览器（flex），而不是在冻结坐标上用增量 margin
   模拟流式排布。e-build.mjs 的该 pass 与 locale-html.mjs 的
   bottomAnchored/bottomAncestorId 行标记整体移除。
5. 适配链豁免：flexAuto 行（flex frame 子孙 copy）跳过 overflowW/overflowH 判定
   （自然换行 + HUG，宽恒等于容器、高合法增长）与 box-grow/semantic-wrap/
   letter-spacing/font-scale 全部链步；**遮挡判定保留**。
6. 按钮内注入文本（变体 DOM 注入）`white-space:nowrap`，其他注入文本保持
   pre-wrap——按钮标签折行会让多词文本上下堆叠，与稿面单行按钮语义不符。
7. justify-self FIXME 的裁定：counterAxisAlignItems=CENTER 时**不做重居中**——
   frame 有固定稿面位置，justify-self 统一 start + 稿面 margin-left；
   CENTER 只影响 children 的 align-self（wrapper 内居中）。

实施落点：locale-flex-frames.mjs（collectModalFlexFrames 检测 + flexFrameRules
CSS 生成）、locale-html.mjs（flexFrames 收集/行标注/DOM 包裹）、e-build.mjs
（规则写入 + 旧 pass 移除 + 链豁免）、e-check.mjs（measure 豁免）、
locale-variant-dom.mjs（按钮文本 nowrap）。

## 追加（2026-12-17 晚，Lead 复审三条裁定）

1. **母语弹窗原文取字**（commit ce05ab6）：open-modal langTargets 命中的弹窗是该语言的母语稿——稿面原文即定稿，不走译文表也不落虚线兜底。此前预约弹窗（无译文的母语稿）整窗虚线是误判。只有既非母语弹窗、又无变体、表里也没有的行才保留虚线并逐条上报。
2. **订阅弹窗引言缺译文**（裁定 2 查实）：引言 copy（pc 1944:12360 / mobile 1944:12848）在译表 pending 区，missingLanguages=tw/en/kr，稿面无该语言变体——虚线是裁定 1 的合法兜底，已逐条上报 Lead。
3. **flex 说明区钉底缘改实测驱动**（commit ce05ab6）：静态 margin-bottom 负值钉底在 grid 零高轨道里语义不成立（grid 外边距不收容偏移），废；改实测驱动 margin-top calc 负补偿：外语内容底缘钉在 cn 同槽位实测底缘（同视口同缩放），超高向上长，绝不低于 cn 底缘压页面按钮。总量记账重写不叠加。wrapper 的 margin-top 经 --flex-margin-top 变量承载，pass 生成 calc 规则。

## 追加二（2026-12-17 深夜，三条裁定落地过程实证）

1. **母语弹窗原文取字生效**（ce05ab6）：open-modal langTargets 命中的弹窗稿面原文直接渲染，rsvp 预约弹窗虚线消除（PRE-REGISTER/输入/勾选/确认全部为稿面母语文）。
2. **运行时 langTargets 五码归一**（57cb4d0 + 9021240）：BCP-47 config.language（zh-TW/ko）直查五码键（tw/kr）永不命中——tw/kr 弹窗根本点不开，运行时与 e-check 审计同型修复。E 构建重印 main.js 运行时（C2 冻结快照不随源码修复更新，60a0f91/2ef6f11/c7e7858/af51b9e），豁免成品漂移闸。
3. **钉底 pass 废除**（两轮实证）：第一轮静态 margin-bottom 在 grid 零高轨道语义不成立；第二轮实测钉底缘在 mobile 把 steps frame 顶进按钮网格 60csspx（引言 en 两行、钉 cn 单行底缘向上顶）。裁定的「不压页面按钮」由 overlay-content 既有滚动天然满足，不需要底缘对齐——恢复钉顶缘照稿、内容向下长、超出出滚动。
4. **迭代预算修复**（625fcd5）：pass continue 消耗链迭代，font-scale 永远走不到——attempt-- 回退。

## 追加三（2026-12-17 深夜，母语弹窗实例母版链修复）

1. **母语弹窗内共享组件母版 copy 的归属解析三层递进**（b08917b / eaa3894 / 816a5b2 / f121236 / e2af71e / 826dc67）：
   - 实例母版 copy 按实例 id 查祖先；
   - 纯母版 copy 反向实例化匹配（复合母版路径末端段）；
   - **组件集归属回退**：off 变体母版 copy 无任何实例行（库存只展平选中变体），按「母版所在组件集 = 弹窗内实例 componentId 所属集」归属；
   - **嵌套组件集传递归属**：dropmenu 选项按钮自身是嵌套组件集（btn/号码地区选择），其母版 copy 经外层集实例传递归属。组件集内 nodes 是扁平数组，归属按 ancestorIds 链命中变体判定，递归 .nodes 走不到。
   - 母语行豁免字体分配硬闸（原文走未翻译同型字体回落，不需译文行字体分配）。
2. **母语弹窗取字的边界**：open-modal langTargets 命中的弹窗是该语言原生稿，其内部一切文字（含共享组件母版 copy）按稿面原文渲染；**非母语语言的弹窗副本**（同一弹窗出现在其它语言页面作隐藏备用）仍走译文表，真缺译文保留虚线——终审核验 en 页面 56 行虚线全部位于非母语弹窗内，页面本体零虚线。

## 追加四（2026-12-17 深夜，裁定 2 翻译匹配修复）

1. **引言行失配根因**：表格 cn 格把引言与赛季日期合并成一句（原表双逗号即拼接口音），稿面只保留引言——exact/规范化/错别字三层全不命中，整行落 pending。用户此前已确认 tw 译文照表原样用。
2. **修复**（translations.mjs）：sentenceMatchBasis 新增两类弱匹配——单行格 substring-of-cell（稿面为格内连续子串）与 cell-insertion-removed（格中段插入单次碎片，长度差 ≤24、稿面不少于半数）；均限单行格（多行格行序号语义优先，多行实证会撞出假 choice）；行级命中压过整格弱命中、单行强命中压过连行拼接弱命中。测试 49/49 绿（translations 三件套全绿）。

## 追加五（2026-12-17 深夜，翻译表重跑与闸产物解释）

1. **font-audit 9→0 / locale-gate 空解释**（Lead 质询回复）：9 条 FONT_IDENTITY（tw 映射 HK/TC、kr 映射 KR）与 9 条 FONT_FILE 全部出自 b2.r40（2026-12-15 00:00 跑），当时身份闸豁免代码 commit 8b59ab1 于同日 09:03 才进仓——r40 用的是豁免前的闸。9 条 FONT_IDENTITY 逐条在 fontMapRevisions（2026-12-14 登记，key+lang 全覆盖）里有合法登记；FONT_FILE 是同批未按登记 sha 解析的连锁误报。重跑（r41-r43）豁免生效后归零，locale-gate 随之无条目。无漏检。
2. **译文匹配修复后 B 链重跑**：右 b2.r43 pass → b3.r12；左 b2.r40 pass → b3.r7。引言行 pc/mobile 两端三语命中整句译文（未裁剪）。

## 追加六（2026-12-18，kr 手机端预约弹窗勾选项折行修复）

弹窗 flex frame wrapper 宽度按 layoutSizingHorizontal 分档：HUG 不冻结稿宽（width:auto + max-width:100%，与 Figma HUG 语义一致——稿宽是 Figma 字体下的内容快照，浏览器字体度量天然偏差，冻结稿宽会把 FILL 子文本 flex 收缩、原文也强制换行折行重叠）；FIXED 照旧冻结。实证：kr native modal 勾选项 4 行（모두 동의합니다 等）设计单行 141/174/317/273，行宽 181 hug 冻结后 flex 收缩 0.3-2px 折行且行高 25px 两行互叠。

## 追加七（2026-12-18，错别字容忍登记哈希化）

c23d87a 公开仓库清洁把错别字容忍登记对换成中性词后，真实稿面句（mobile 1944:12854）不再命中，外语页日历说明第 3 行退化为「—」。修复：登记改为整句 stripAllWhitespace 形态 SHA-256 哈希对（无序比较），哈希不可逆推出文案、满足公开仓库清洁，同时真实句恢复命中。sameSentence/sentenceMatchBasis/matchTranslations 增加 matchOptions.typoHashes 透传，测试用中性 fixture 哈希注入验证机制不扩散（未登记同形差异不命中、差两字不命中）。
