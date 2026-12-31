---
name: auto-one_page
description: Run the fixed one-page Gameweb workflow from a Figma page link. Start with the scope confirmation card, write versioned scope and stage records after explicit confirmation, and only then continue to B.
---

# auto-one_page

Use this Skill when the user invokes the fixed one-page workflow with the trigger word auto-onepage or explicitly asks to run the one-page standard workflow.

This Skill owns the fixed A–H chain:

A scope contract → B design extraction and complete handoff pack → C single-language complete page (static, interaction, responsive, motion, compression) → D first complete review → E multi-language complete page (static, interaction, responsive, motion, compression) → F second complete review → G final package consistency review → H frozen delivery.

Do not jump directly to B, C, or a review stage. A must pass first.

## A. Scope confirmation

A 只确认四项输入，用户明确确认后写出范围记录和 A 环节记录。不问模块、字段、交互、动效或页面结构。

1. Figma 页面链接：必须是 CANVAS 页面，带 node-id。
2. 语言集合：精确小写 `cn/tw/en/jp/kr`，复用命名规范 `LANG_CODES`，不要另抄一份。
3. 基础语言：必须在集合内；只有一种语言时基础语言即该语言。
4. 端别：`pc` / `mobile` / `pc+mobile`。

范围与稿件内容是否一致、是不是规范稿、设计集合是否唯一，由 B 在来源核对时停。

### 范围确认卡

Cindy 对话：用卡片收上述四项。上下文可预填，但未点确认不算数。用户点确认后，Agent 先跑第一步校验（不写记录）：

```bash
npm --prefix standards/one-page run a:scope -- --url "<链接>" --languages <cn,tw> --base-language <cn> --platform <pc|mobile|pc+mobile>
```

新任务不要带 `--run-dir`：第一步生成运行目录并写入身份文件。同一任务改范围时第一步带 `--run-dir` 沿用原目录，身份（fileKey/nodeId/分支）不一致会拒绝。

校验通过则向用户展示摘要、完整指纹、展示用前 12 位，以及运行目录。摘要里的链接是规范化后的页面链接（去掉文件名 slug 和 t= 等其它 query）。用户明确确认后，再跑第二步写记录（必须带至少 12 位小写十六进制指纹前缀、确认原话、以及该运行目录）：

```bash
npm --prefix standards/one-page run a:scope -- --url "<链接>" --languages <...> --base-language <...> --platform <...> --shown-fp "<至少12位指纹前缀>" --confirm-quote "<用户原话>" --confirm-source cindy-card --run-dir "<第一步返回的目录>"
```

非 Cindy 界面改为逐项文字询问，校验、指纹、确认原话、运行目录规则不变。指纹不足 12 位、含大写或非十六进制、与当前摘要不符、缺少确认旗标、缺少 --run-dir、或目录身份与当前稿件不一致，均拒绝写记录。

token 走 `standards/figma-naming/tool/.env` 的 `FIGMA_ACCESS_TOKEN`，可用 `--env-file` 指向该文件；token 不得写入任何记录或日志。运行目录：仓库根 `runs/<日期>-<fileKey前8位>-<nodeId>-<短随机>/`（已 gitignore），内含 `run.json` 身份。新任务由第一步生成目录；改范围时第一步和第二步都带同一 `--run-dir`。不得使用 `runs/` 根目录、没有身份文件的目录、`runs/` 之外的路径，或把 `runs/` 本身做成符号链接。改范围：同一运行目录写 `scope.v2.json` 等新文件，旧文件不覆盖。同一范围版本重复确认会拒绝，不覆盖原记录。换稿：不带 `--run-dir` 重新跑第一步拿新目录。

### A 停止条件

A 停止并报告原因（不算通过、不写范围记录）当：

1. 链接无效、是原型或 FigJam、没有 node-id、node 不是 CANVAS（含 Frame；不自动上找）、token 过期（401）、无权限（403）、文件或节点不存在（404）、网络超时。
2. 语言重复或非法、基础语言不在集合、端别非法。
3. 未做第二步确认，缺少 `--run-dir`，目录身份与当前稿件不一致，或 `--shown-fp` 不足 12 位小写十六进制（含大写即拒）/ 与当前摘要指纹不符。
4. 确认后用户改了语言或端别：第一步带同一 `--run-dir` 再第二步确认，写出新的 `scope.vN.json`；同一范围版本重复确认拒绝。换稿件不要沿用旧目录。未确认不得沿用旧合同继续。

以下三条不在 A 判断，由 B 在来源核对时停：范围与稿件冲突、非规范稿、多套设计无法唯一识别。

不要猜测、自动缩小范围、把缺件标成 n_a、挑第一个候选、复活未规范流程，或拿旧范围合同继续。

### A 通过条件

页面链接可访问且 node 为 CANVAS，四项输入自洽，已展示摘要和至少 12 位指纹前缀，用户已明确确认，范围记录与 A 环节记录已写入第一步的运行目录。B 开工前用 `standards/one-page/src/stage-record.mjs` 的 `loadCurrentA` / `checkEntry` 核对这些记录，必须传入 `expectedStage`、`expectedOutputVersion` 与 `expectedOutputKind`：最新 `scope.vN` 自洽；对应 A 环节 `stage=A`、`result=pass`、`kind=scope`、`output.version` 等于最新 `scopeVersion`、`output.digest` 等于最新 `recordDigest`、`output.path` 与最新范围文件同一真实路径。确认字段不计入 `scopeVersion`；同版本不同确认摘要或复制到新路径的最新范围，不能借用旧 A。损坏、缺失或不通过的最新 A 不得回退旧候选。

A 不改 HTML v1、不选出页方法、不定义 B 交接包字段。

## B1. 来源核对与事实抽取

B 只读 A 已确认的运行目录。开工前用 `checkEntry` 核 A：`expectedStage='A'`，`expectedOutputKind='scope'`，`expectedOutputVersion` 为该目录最新范围记录的 `scopeVersion`。不通过就停，不猜、不取第一个候选。运行身份除 fileKey/nodeId 外还核 `branchKey`：以范围记录里受摘要保护的规范化链接解析出的分支为准，不拿 `run.json` 自己的值自证。旧范围记录没有单独 `branchKey` 字段；无 `/branch/` 的链接视为空分支。

```bash
npm --prefix standards/one-page run b:extract -- --run-dir "<A 的运行目录>"
```

新任务不要省略 `--run-dir`。token 同样走 `standards/figma-naming/tool/.env` 的 `FIGMA_ACCESS_TOKEN`，可用 `--env-file` 指向该文件；token 不得写入任何记录或日志。真稿节点树较大时 B1 取快照可能超过默认 20s，加 `--timeout-ms 180000`（不改代码默认值）。

完成标准：

1. 按范围记录重新取快照。`fileVersion` 与范围记录不一致 → 停并退回 A。快照写入运行目录。
2. 页面内设计集合按出清单同一规则识别（`pc` / `mobile` / `cn_pc` / `cn_mobile`）。非规范稿、设计集合不唯一、范围端别不在稿上 → 各自停止并说明。
3. 读取仓库根 `projects/<fileKey前8位>-<nodeId>/config.json`（不存在当空配置），复制快照进运行目录，调用 `compileOnePage` 抽取事实。双端按 sec 范围与唯一名称配对：已配对 / 真单端 / 歧义分开记录；双端未匹配不自动当单端。
4. 清单与问题清单写入运行目录的 `b1.rN/`（N 为 B 轮次，同一运行目录重跑不覆盖旧轮）。问题每条含端、屏号、节点 ID、对象、缺什么、影响、退回去向（A／设计稿／B2）。
5. 写 B 环节记录：`stage=B`，正整数 `round`，`output.kind='b-extract'`，inputs 恰好一项范围与一项快照（path/version/digest，不得缺、重复或夹带未知 kind），`result` 为 pass／fail／stopped。抽取清单绑定范围、快照、配置、各端 inventory、problems、pairing 的内容摘要。`checkEntry` 重算摘要，核当前最新范围及其精确对应的 A 环节 pass，并按生产者合同校验材料：快照 `document.id` 等于范围 `nodeId` 且 `type=CANVAS`；清单 schema 仅 `inventory/onepage-v1`，`contract`/`specVersion` 为 `onepage-naming/v1.3`，允许 blocked；端别由范围 platform 与快照设计集重算，未选端不得有 inventory；pairing 与 `pairEnds` 一致，problems 与清单 issues／配对派生一致。拒绝被改、被换路径、成果文件自身是符号链接、解析后越出本 run／错轮、缺文件或内容形状错误。父目录别名若 realpath 仍在本轮且摘要有效，不单独当越界。范围输入的 digest 用范围记录 `recordDigest`；快照/清单等材料 digest 用整份 JSON 的 canonical sha256，二者不要混比。

`b-extract` 只表示 B1 抽取子步骤完成，供 B2 读取；两端清单 blocked 时也可能完成抽取。只有经 B3 出包且独立收包检查通过的 `b-handoff` 才能作为 C 的开工依据。缺类型或未知 kind 一律失败。

B1 不出交接包（归 B3）。不写回 Figma，不新增命名前缀。项目配置与运行记录不进 git。

## B2. 补充说明收集

B2 读最新有效 B1（`checkEntry`：`expectedStage='B'`，`expectedOutputKind='b-extract'`）。稿上已写清的自动采用；其余合并成 Cindy 卡片。用户点选确认后由 Agent 整理答案文件，用户不手写 JSON。卡片未点确认不算数。

**空态不问人**。列表或轮播的空态以稿上 `@part=empty` 为准：可以画在列表旁，也可以画成 switch 组件集的一个状态变体（变体里标 `@part=empty`），工具自动关联，0 条时显示它。稿上没画就不显示任何空态，不编文案、不出卡。任何任务不得再就「这个列表有没有空态 / 空态显示什么」向用户提问；只有出现 `EMPTY_VARIANT_UNMARKED` 或 `EMPTY_VARIANT_AMBIGUOUS` 时，报出组件集、变体与节点事实。

```bash
npm --prefix standards/one-page run b:supplement -- --run-dir "<A 的运行目录>" --l10n-snapshot "<运行目录内的表快照>"
```

Agent 用已连接的 XD Feishu 账号只读需求方页签，把原始表格与来源信息存进运行目录快照；工具只读这份快照，不联网、不改表。

翻译表按段识别表头：Agent 通读整表，判断有几段、每段表头在哪一行、每种语言占哪些列（一种语言占两列时两列都列上，第一列必须是表头语言格、其后为成对列），认不出的列标 `skip: true` 跳过（不出现在 columns 里也可）。判断结果写进 `l10n-columns` 确认卡由人确认，代码只做硬校验：表头格确实是对应语言名、延续列表头格为空、列号在表内、各段行区间递增不重叠。组首列表头格为空的放宽（2026-12-14 Lead 决定，用户授权全权推进）：columns 只可能来自人在卡片或修订通道里的明确指定，组首列即使是空格也接受（合并单元格结构常见）；但表头格写了别的语言名的照旧拒收，未人工指定的表照旧出卡不静默猜。答案 `value.columns` 每项 `{ row, index, lang }`（row 为所属段表头行号，单段表可省略）——不按固定行号猜，认不出就出卡问人，不报错卡死也不静默猜。
行号口径（2026-12-14 D 任务）：内部字段（`row` / `start` / `end`）一律是 values 数组 0-based 索引；卡片 label/prompt 里给人类看的行号一律是飞书表格 1-based 行号（0-based + 1）。写答题文件、改 config 用内部口径；对照飞书表格时用显示口径。l10n-columns 答案合法后要修订（如加 fallback 补充列），用保留卡 id `l10n-columns` + 指纹 `l10n-columns-revision` 走修订通道，修订记录留在 `meta.l10n.columnRevisions`。

外语闸分流（2026-12-14）：B 阶段外语字形问题（FONT_GLYPH / FONT_FILE）与外语 img/ 变体缺失（LANG_VARIANT_MISSING）不拦简中链——收集进 B3 包 `production/locale-gate.json`，E 多语言入口硬拦（`LOCALE_GATE`），绝不静默放过。简中（baseLanguage）问题照常拦 B。槽位配对（2026-12-14 bug 修复）：多列组 cn 第 k 个槽严格配外语第 k 个槽（indices 数组位次），空槽即缺译不压缩递补；外语 fallback 只在该外语 primary 整行无文案时回退。字体映射修订通道：font-map 答过后要改映射（换字重/换语言字体），用保留卡 id `font-map-revision` + 指纹 `font-map-revision`，`value.mappings` 形状 `{ "<family>/<weight>": { "<lang>": spec } }`（spec 同 font-map 卡，含 file/weights/format/source/license/digest），审计留在 `meta.fontMapRevisions`。修订登记后的核验口径（2026-12-14 Lead 决定）：已登记修订的 family/weight/lang 行，FONT_IDENTITY 不再拿稿面 family 比对（目标字体 family 不同正是修订目的），FONT_FILE 身份核验按登记 sha 找公共库条目；字形覆盖、字重、文件可用性、许可与登记一致性全部照常用目标字体查——修订只豁免「身份与稿面 family 不一致」这一项，测试 `test/font-revision-gate.test.mjs`。

Cindy 卡片按 `b2.rN/questions.json` 展示：类型、对象名、出现位置、选项、建议写法。用户确认后：

```bash
npm --prefix standards/one-page run b:answer -- --run-dir "<同一运行目录>" --answers "<Agent 整理的答案文件>"
```

`b:answer` 校验卡片编号与内容指纹，原子写入 `projects/<fileKey前8位>-<nodeId>/config.json`（记录来源卡片与时间），再复查一轮。过期指纹拒绝；稿上已删对象的旧答案标失效。

完成标准：

1. 输出 `questions.json`、`translations.json`、`todos.json`、`font-audit.json`、`data-contract.json`、`data-samples.json`、`data-check.json` 与 B 环节记录。`output.kind='b-supplement'`，带 `completionContract=b2-input-completion/v1`。结果 `needs-input`（卡片未答完或网页字体未定/缺字/缺字重/身份不符）、`pass`（阻断项清零，可交 B3）、`stopped`（B1 缺失或被改）。稿件问题退回设计稿，结果 `fail`，不交 B3。缺补缺合同的旧 pass 不能冒充新合同通过。
2. 缺译、外链 `url=null`、链接名中英混用进 `todos.json`，不阻断。
3. 动效按编译器内置 MOTIONS 按元素类型自动套用，标准分层组合写 `composition=nested-standard`，不出卡；识别不唯一或组合未定的进 `todos.json`（动效未套用），不阻断。字体核验覆盖基础语言与外语，含 img 内 live 文字、混合样式和隐藏产品状态；bg/kv 例外。按文件真实身份/字重/字形核验，不信配置自报。数据字段说明与样例自动汇总；无动态数据记 n_a。数据未标 `@field` 但含数字/日期/金额的出「写死/会变」卡；会变须退回设计补 `@field`，不能用配置代替。
4. 不出交接包、不导出素材、不写回 Figma、不新增依赖。

B3 从同一运行读取当前 A、B1 及 `kind=b-supplement`、`result=pass` 的 B2 成果，不回退旧版。两条 CLI、外部消费者声明及证据边界见 [B3 出包与收包](README.md#b3-出包与收包)。这一步不导图、不生成页面，不从包内文件反推调用方预期。

## G→H 交付与断点

完整链使用 [A→H 编排与续跑](README.md#a→h-编排与续跑)。按 `waiting` 输出的组别展示当前证据；等真人确认再按原断点重跑。遇 `stopped` 返回该阶段，不用旧凭证继续。H 以同版 G 合格、真实冻结确认和隔离解压核对为发布条件；成功返回 `pass`、H 凭证及冻结版本。只交同名产品目录和 ZIP，内部证据独立留存，不把设计侧静态交付当作正式上线。

## 翻译表多行格拆行匹配（2026-12-14 Lead 裁定）

翻译表一格内多行文案（\n 分隔），稿上拆成多个节点时：节点文字等于某格某一行（按规范化比较，空白、标点、大小写不计）即命中，取外语格同序号那一行。行数不一致显式拦下报错，不静默退回整格。汇报「没有译文」前必须先按简中原文（含多行格拆成的单行）在快照里搜过一遍。

### 标题+日期成对拆分（2026-12-14 Lead 裁定，第二轮补充）

稿面把多行格的行进一步拆成「标题」「日期」两个相邻节点（pc 1944:12236~40 / mobile 1944:13331~35 实证）时，行级匹配永远命不中。确定性规则：简中行按连续空白（2+）切成正好两段、且两段分别等于稿上相邻两个节点文字（规范化比较，忽略空白）时，外语同序号行按分隔冒号切成两段、去首尾空白，前段给标题节点、后段给日期节点。分隔冒号的唯一性：digit 前后的冒号是时间（时间写法里 digit 紧贴冒号）不是分隔，候选为「前一个字符不是数字的半/全角冒号」，必须正好一个。外语日期写法（含外语时区/日期写法）是译者给的，照抄原文，不要求与简中节点同形态。有一处对不上就拦下报错，不猜：没有候选冒号、多个候选、简中侧不是两段、对不上相邻节点、或多行命中但译文不一致。

## 连续行拼接 + 错别字一次性容忍 + 适龄隐藏确认（2026-12-15 Lead 裁定）

- **连续行拼接**：稿面把同一多行格里连续几行并成一个节点（pc 1944:12358 实证：第 2、3 行合一）时，外语取同序号同范围的几行、用换行拼接写回；行数对不上拦下报错。实现：`translationsForSource` 在单行循环后追加连续窗口（span≥2）扫描。
- **错别字一次性容忍**：mobile 1944:12854 稿上「订间」是错别字，与表格同行「订阅」是同一句；只有这一对在规范化后整句恰好只差一个字时容忍命中，登记在 `TYPO_TOLERANCE`。简中页不改，Lead 已转告用户。新增条目必须有 Lead 裁定，不得自行扩充。
- **适龄提示节点不需要译文**：快照 rows 21/76 外语列为「/」或空，用户已定外语页隐藏适龄徽章与弹窗；现有 hiddenInLocales 机制已闭环——入口按钮（pc 1944:12251 / mobile 1944:13339）标注 `['tw','en','kr']`，open-modal 触发器全隐藏→弹层连带隐藏→内部文本不做外语制作也不计缺译文。无需补登。
- **P 压缩环境加固**：Windows 长链 spawn python 出现 STATUS_DLL_INIT_FAILED（0xC0000142）顽固性崩溃（桌面堆/句柄耗尽型）。对策按 Lead 裁定分层：spawn 一律 `windowsHide:true`（实证右相一次通过）；保留窄门重试 8 次指数退避；耗尽才启用 `cmd.exe` 壳层 fallback（最多 3 次），启用证据（素材、原始退出码、次数）写入压缩报告 `shellFallback` 字段。其他退出码不重试不兜底。

## 外语变体框适配（2026-12-14 Lead 裁定）

适配链第 0 步 box-grow 取「稿给 frame 的尺寸」时，稿上带 lang 轴组件集（如导航、下载按钮）的外语变体框就是设计师给的外语上限：对稿上真有 lang 变体（组件集有 lang 轴、variantOptions 含该语言）的容器内 copy，ceiling 取该语言变体内同位置 copy 的框，按变体根/cn 根宽度比折算，与 maxWidth/maxHeight ceiling 并存取宽者。变体内部节点 id 各语言不复用，按结构路径（祖先链 名字|类型|兄弟序号，叶子 copy 按类型+序号不记名）对齐；对齐唯一且译文与变体文案规范化一致（核心字符比较，标点/大小写/空白差异不否决）才采信，否则保守回落 maxWidth 链。简中布局、简中像素门、C3 语义不动；外语页不新增像素门；无 lang 变体的容器维持原四步链。

## HUG 语义适配（2026-12-15 Lead 裁定批准 A）

稿上 layoutSizingHorizontal/Vertical 为 HUG 的文本节点，简中快照尺寸只是简中内容投影、不是设计上限——HUG 就是稿上明说可以长。外文页：上限取最近 FIXED 祖先边界减相邻元素占位（同一 auto-layout 父内后排兄弟的最近左缘减 itemSpacing 是右向硬边界，静态导出兄弟不挪位，不用汇总宽度模型）；增长方向按父 auto-layout 对齐或自由容器内节点 constraints（居中可以向两边长——「两边」是包络不是强制对称，视觉居中由 box-grow 写 margin-left 钳制保持）；FIXED 节点行为完全不变，简中布局/像素门/C3 不动。碰撞核验复用既有 occlusion 检测（长完的文本撞上相邻有填充元素即拦），撞了在可长上限内继续四步链。mobile FILL 节点受 FIXED 父盒约束不可长，与 HUG 无涉。测量端 limitW/limitH 对 HUG 行恒取包络上限，不依赖 box-grow 是否已应用。测试 locale-hug-fit 8/8。

## E 入口外语闸字体修订豁免（2026-12-15 Lead 裁定）

E 的 LOCALE_GATE 消费端复用 #263（4567f7d）的 revisionTargets 语义：fontMapRevisions 登记过的 family/weight|lang → resourceId，当前映射仍指向登记资源时，FONT_IDENTITY/FONT_FILE 类移交项豁免（区域变体身份与稿面 family 不同正是修订目的）；豁免只覆盖登记条目，不做区域后缀通用放宽，映射漂移不豁免。currentFaces 取 B3 包内 config 快照（与移交项同源），fontMapRevisions 取当前 run 的项目配置（与 b-collect liveMeta 同源）。非 font/非身份类条目不受影响。真实数据：左 14→0、右 18→0。

## 实例级变体布局（step 2，2026-12-15 Lead 裁定两步授权之二）

带该语言 lang 变体的实例 copy，先行（不等链用尽）按稿上该语言变体的布局重排：margin/宽高/字号按变体×实例缩放抄稿（`uniformScaleFactor` 优先，缺省按实例宽/变体根宽折算）；锚定取简中页实例 constraints，非 LEFT/TOP 保守拒绝。rem 折算口径 = 设计坐标/200（成品根字号 1rem=200 设计 px；曾错用 /100 全部放大一倍，2026-12-15 实证修复）。译文校验保险丝后被 2026-12-15 用户原则 C 取代：变体文字与译表冲突以稿为准、采信并记入 variantConflicts（kr 下载按钮译表文案与稿面文案语义不一致的实证情形）。实例需调整尺寸/画稿几何（resizeNeeded）或与相邻元素冲突时拦下报人，不自动扩范围。

## 外语图重采样（2026-12-14 Lead 裁定）

外语变体图与已批准简中成品像素宽高不同时，E 导出环节按稿上该图节点的 scaleMode 把母版重采样到简中像素宽高再过硬闸（FILL → cover 居中裁切，FIT → contain，无 scaleMode 按 FILL）。布局不动、verifyLocaleImage 语义不放宽。纵横比比值偏差 ≤1% 直接 cover 裁切（裁定例：425×139 纵横比 3.058 vs 母版 3.077，偏差约 0.6%，每边裁约 0.3%，肉眼不可辨）；偏差 >1% 照旧拦下上报。重采样产物内容寻址 `assets/rs-<sha256>.webp`，被取代的母版在无人引用时从成品删除，避免 P 预算被高分辨率母版膨胀。

## 每语言对着自己的稿（2026-12-15 用户原则，2026-12-15/16 Lead 两步交付裁定）

用户原则：每个语言都对着自己的设计稿，不一定是四个语言同步都有东西。A) 实例母版在带 lang 轴组件集里 → 整体跟该语言变体（数量/图标/文案/布局/元素有无）；变体里没有的元素在该语言下不存在、不需要译文、不计缺译。B) 没有 lang 变体的节点 → 回退简中布局+译表+四步链+HUG。C) 变体文案与译表冲突以稿为准并记录冲突。D) 缺译统计按语言各自口径。E) 外语图硬闸：变体实例对该语言变体框比对。F) 测试与决策记录进 #266。Lead 裁定两步交付：先做减法式（隐藏/变体文案优先/统计口径/图闸/弹窗回退）跑通 E→F→xdsite:build 主链，再做加法式变体 DOM 注入（日历额外行/社媒额外图标/手机导航 -5%），两步都是交付必做。

**交互判定依据（Lead 2026-12-16 更正）**：外语社媒图标（Facebook/Discord/YouTube/X/Twitch/巴哈姆特/Naver/TapTap）与外语日历多出的 Outlook.com/Google 按钮只显示、不赋交互——依据是既有规则「unknown 只画不赋交互」，与简中页处理一致，不是用户确认的决定；稿上和 ready 包里都没有定义这些元素的跳转。链接后补时只改配置，不为补链接重跑整条链。外语无视频号 → 按原则 A 隐藏视频号弹窗与触发器；外语 TapTap 是否沿用简中链接待用户给链接时确认。

**分隔线与换行门控（2026-12-16 Lead 复查两处 bug 修复）**：横向包络若条带分隔线是**烘焙在背景图里**（img/时间背景 750×109 内 x=371 的 1px 亮线），图层扫描不到。`c-assets-image.py` 新增 `dividers` 扫描模式（亮度偏离基线>30/薄列 1-4px/纵向存在率>60%/两侧 flank 回归基线/排除边缘 3% 条纹），invisibleContainerCeiling 对宽≥条带一半的 IMAGE 节点扫描并把包络收紧到分隔线减稿面间隙（实证 mobile 时间组 750→347/355）。小装饰图（宽不足半）与边缘条纹不参与。另修复 semantic-wrap 步 starvation：纯高度溢出行被行级跳过后步号被空耗、链条死循环耗尽——applicable 判断补上「整组无宽溢出行时换行步不适用」，直接进字距/字号。回归测试：locale-hug-fit 4 条 + e-multilang 1 条。修后 mobile 时间组 en/kr 在 0.75 底线内收敛（en 标题底线 ink 226 < 包络 347），mobile 日历弹层长句同样收敛。剩余 blocker 是 pc 顶部导航：外语变体整个 list/顶部导航按钮 簇左移（cn x8290.6 → en x7860，差 430.6 设计 px），文本在按钮框内居中——链内 width 增长表达不了跨兄弟簇重排，向右增长会把墨迹顶出实例右缘（x3522+334=3856 > 3840）。簇重排属于 ① 变体 DOM 注入范围。更正（Lead 2026-12-16 再裁定）：pc 导航簇重排**不属于 ①**——导航元素结构四种语言相同、没有新增元素，正是原则 A 实例级变体布局的整体应用。已实现 `variantClusterLayout`：带 lang 变体的实例在外语页所有子元素位置/尺寸跟随外语变体，实例尺寸与锚点不变（导航整实例 CENTER 占满屏宽，簇内相对移动天然满足靠右锚向左扩）；变体布局后与未随簇移动的可见兄弟（logo 等）重叠即拦下报人（满铺背景豁免）。定位通道实证教训：成品里节点在 flex 流/grid-area/绝对定位三通道间无静态可判规律（exactRow 纠偏、margin-var 链、字面 left/top 并存），统一改为 `position:absolute` + 变体相对「最近被 trace 祖先」上下文的 left/top（.module 皆 relative，该祖先即真实定位上下文；fix-unit 与 1rem 恒等——`--fix-unit:1rem` 基底、16:9+ 媒体的 nav-unit=min(100vw/19.2, 1.08rem) 与 rootPx=100vw/19.2 同值）。

## 多语言独立真源正向规则与翻译表四态契约（2026-12-18，issue #270）

承接「每语言对着自己的稿」一节的用户原则，本条把真源正向化并补上翻译表四态契约；完整语义见 figma-naming 消费假定 A17（`standards/figma-naming/spec/consumer-assumptions.md`）。

### 正向规则（三句话，禁止反推）

1. 每个语言以**本语言自己的设计稿、组件变体与翻译表列**为唯一依据；允许不同语言按钮数量不同、单语独有组件或文案；不允许用简中结构/数量/文案反推或质疑外语，外语也不反推简中。
2. 外语变体多出的内容：有交互定义照交互，无交互定义按 unknown 画出不赋交互，均不算简中侧缺失；变体里没有的元素在该语言下不存在——不存在≠缺译，不产生缺译待办。
3. 表格该语言列**显式允许为空**（B2 列确认勾选 allowEmpty，仅外语列可豁免，简中列不可）时，空槽位不算缺译、不出质疑；**未豁免**的空槽仍然 fail-visible 进缺译待办。豁免不等于跳过：有译文照旧核验。

### 翻译表四态（B2 核验与交接记录口径）

| 状态 | 含义 | 约束 |
|---|---|---|
| 正式表 formal | 行级元数据无未确认条目 | 严格核验照常 |
| 临时表 provisional | 存在 `confirmed:false` 行 | 每条必须带来源版本；B3 包 `unconfirmed` 显式列出，E 侧无登记显式失败 |
| 受控无表 missing | 范围有外语目标时，人显式确认过「本项目无翻译表」 | B2 出卡确认后落 `meta.l10n.noTable`；缺译待办照旧保留，无表不是无文案豁免 |
| 未确认无表 missing-unconfirmed | 无表且未确认 | B2 出卡问人（needs-input），不是静默也不是卡死 |

**空表显式报错**：快照 values 为空、或除表头外没有任何数据行（「/」「-」「—」「N/A」等占位符不算数据行）→ `L10N_EMPTY_TABLE` fail-fast，严禁静默跳过。坏行级元数据（confirmed 非布尔、行号越界、未确认缺来源版本）显式报错。

### 校验落点

- **B2 核验**：列确认阶段可勾选外语列 allowEmpty；无表确认卡记入 `meta.l10n.noTable`；行级 confirmed/sourceVersion 存进翻译快照 rowMeta。
- **交接契约**：`production/translations.json` 带 `tableState`/`allowEmptyLanguages`/`unconfirmed`（每条含 stage/end/nodeId/characters/byLang/confirmed:false/sourceVersion）；`handoff-check` 校验四态合法、豁免语言在目标范围内、未确认记录与行数据一致；B4 delta 参与比较。
- **E 消费硬闸**：`assertTranslationTableContract` 拒收空表/未确认状态、缺来源版本的未确认项、超出目标范围的豁免语言；旧包（无 tableState 字段）跳过新校验保持向后兼容。

## 弹窗通用规范（2026-12-18，issue #271）

完整口径见 `standards/one-page/docs/modal-policy.md`。下面四条与 `c-page-render` / `c-page-runtime` / `c-check` 的校验是同一套，不能只写在对话里。

1. **60% 黑遮罩**：普通弹窗（含**背景透明但外框尺寸等于整屏画布**的居中弹窗）打开时背景统一为 `rgba(0,0,0,.6)`（核验黑色 RGB `0,0,0` 与透明度 `0.55–0.65`），像素合成按「实测底图 + 60% 黑 + 参考图 alpha」比对；仅具备自身不透明填充、非 `ref/` 满铺不透明背景层或明确全屏导航语义（`close-modal` + ≥2 个 `go-section` 垂直导航组）的弹窗才判为 `overlay-fullscreen` 实底 `#0a0b10`，不得仅凭画布尺寸或 DOM 类名自证全屏。
2. **弹窗缩放，关闭按钮不缩放**：内容在 `.overlay-layout` 里跟随自适应缩放；`[data-dialog-close]` 留在内容层外（全屏及全画布外框弹窗均保留角标锚定），保持自身尺寸（`transform: none`），不跟着内容层缩小。
3. **切端 / 切语言不意外关闭**：同一端 resize 保持当前弹窗；切到另一端时，若该端有相同 `data-modal-pair` 的弹窗就继续打开。切语言不关闭；`langTargets` 命中时换成该语言的弹窗。
4. **内容与背景分层**：遮罩或 `.overlay-backdrop` 与 `.overlay-content` 分成两层，背景在下、内容在上，不能收成一张图；透明全画布普通弹窗的外围空白区必须可点透至 `.overlay` 关闭。

验收清单只从真实 `open-modal` 与 `@go=` 义务生成，不按弹窗名称过滤。每个弹窗从真实触发按钮打开，并核对目标 `modalId`、嵌套层级、关闭按钮 / Esc / 点遮罩外、关闭无残留、内部滚动、resize 与切端切语言。页面和每个弹窗根下的可见矢量（含填充与 `strokeGeometry` 纯描边）要有非空产出，打开后在记录的位置可见；缺勾、分隔线、加号或透明空画布直接失败。外语弹窗核验（`e-multilang/overlay-proof.mjs`）在强制开层/像素/真入口检查前复用 `reachableModalIds` 按端与目标语种的真实页面配置求页面触发器传递闭包：对无可达入口或仅属他语种的弹窗显式写入 `browser-screenshots.json` 的 `overlayExclusions`（记录 `unreachable-parent` / `not-target-locale` / `unreachable-modal` / `locale-hidden` 原因，其中 `locale-hidden` 仅用于被 `hiddenDomIds` 真实隐藏的语种弹窗，且 `e-check` / `f-proof` 会与 `hiddenDomIds` 真相源交叉核验，不放进 `overlayProofs` 以兼容下游 `f-proof` 与旧版 C3 `deferredOverlayProofs` 直接续跑 E）；不得通过 DOM 缺失推断不可达，确实可达的弹窗若入口缺失、不可点或打开目标错误，即使另一路入口成功也必须 fail。

## Wave 1 共用选择器与状态契约（A/B/G，2026-12-29）

本小节是 Wave 1-A、Wave 1-B 与 Wave 1-G 共用的唯一测试契约。渲染、布局和门禁均使用下列实际 DOM 选择器，不再新增同义标记。

### 语言与可见变体

- 页面语言根使用 `html[lang="zh-CN|zh-TW|en|ja|ko"]`。每个语种独立 HTML 与 `window.OnePageConfig.language` 保持一致，语言作用域 CSS 统一写成 `html[lang="…"]` 前缀。
- 当前页的 `lang` 变体必须真实进入当前语言 HTML，或保持 `hidden` 与 `inert` 双属性隐藏。注入变体节点保留 `data-variant-slot` 与 `.variant-injected`，外语专属节点保留 `data-foreign-lang-node` 与 `data-foreign-langs="cn,tw,en,kr"`。同一 `data-variant-slot` 只允许一个可见节点，非当前语言节点不得可见。
- 状态宿主使用 `[data-state][data-state-host]`，直接子面使用 `[data-variant-value]`。同一时刻只允许一个可见面，其 `data-variant-value` 必须等于宿主 `data-state`。语言切换不得借用 `data-state` 充当语言键。

### 屏幕、导航与控件状态

- 当前有效设备使用 `[data-device]:not([hidden])`。当前屏使用 `[data-screen].is-current:not([hidden]):not([inert])`，并保留 `aria-hidden="false"`。非当前屏同时设置 `inert` 与 `aria-hidden="true"`。
- `go-section` 当前项使用 `[data-action][data-nav-control][aria-current="true"]`，并同时带 `.is-selected`。非当前项移除 `aria-current`。`aria-current` 的当前值固定为字符串 `"true"`。
- TAB 当前项使用 `[data-tab-group][aria-selected="true"]:not([hidden]):not([inert])`。
- 菜单触发器使用 `[data-action][aria-controls][aria-expanded]`。展开时 `aria-expanded="true"`，目标 `[data-overlay][data-menu]` 非 `hidden` 且非 `inert`。收起时 `aria-expanded="false"`，目标同时带 `hidden` 与 `inert`。
- 下拉选项按 `window.OnePageConfig.actions[id].type` 分工。`toggle-menu` 负责开合，`menu-select` 更新 `targets` 显示文案并收起，`open-link` 触发后收起。语言、区号、福利和表单下拉都走同一状态契约。
- 折叠侧栏与抽屉沿用同一 `toggle-menu` 或 `[data-state]` 契约。不得只改 `display` 或类名而遗漏 `aria-expanded`、`hidden`、`inert`。
- 顶栏、贴边悬浮块与前景锚点使用 `[data-viewport-rail="top"]`、`[data-viewport-side="left|right"]`、`[data-foreground][data-fg-anchor]` 与当前屏 `img.cover`。顶栏右侧操作区和同侧悬浮块均以当前视口为边界，横向滚动量必须为 0。

### 弹窗层级、关闭与返回

- 非菜单弹层统一使用 `[data-overlay]:not([data-menu])`，并具备 `role="dialog"`、`aria-modal="true"`、`tabindex="-1"`。关闭态必须同时带 `hidden` 与 `inert`，打开态必须去掉两者。
- 叠层顺序由可见弹层当前 `z-index` 与 DOM 顺序从低到高确定。层级栈契约由 A 运行时实现并由 G 严格门禁核验。打开的第一层挂 `data-modal-stack-depth="0"`，第 n 层挂 `data-modal-stack-depth="n"`，子层同时挂 `data-modal-parent="<上一层弹窗 id>"`，各层以 `data-modal-stack-state="background|active"` 标记状态。关闭后移除该层标记，上一层恢复可见与可交互。
- 关闭入口统一使用 `[data-dialog-close]`、配置动作 `close-modal` / `close-menu` 或 `Escape`。每次只关闭最上层。次级弹窗关闭后，父弹窗必须可见且非 `inert`，焦点回到子层 opener。
- `data-modal-pair` 只表示跨端续开身份，不能代替层级栈或返回关系。

### G1/G2 门禁口径

- SC-B1 视口矩阵共 10 档。PC 为 `1158×768`、`1366×768`、`1440×900`、`1888×768`、`1920×1080`、`2560×1080`。移动为 `375×667`、`390×844`、`768×1024`、`975×768`。基线语种与全部目标语种都需覆盖，Wave 1 验收基线为 `cn`、`tw`、`en`、`kr`。
- G1 动态交互必须通过真实点击或键盘完成并留存证据。覆盖语言菜单、区号或表单选择菜单、福利或其它折叠菜单的展开与收起，时间前后态或多状态宿主切换，切屏后的 `aria-current` 更新与导航弹层打开，以及次级弹窗关闭返回上一级。每档同时记录 0 横向滚动、cover 无黑边、同侧悬浮块不重叠且间距至少 `16px`、顶栏右侧图标组跨语种右边距偏差不超过 `2px`。
- G2 视觉签核覆盖全部目标语种与其全部可达弹窗，双端都要计数。每个组合要么具备 `pass` 像素证明和三图工件，要么具备经过真相源校验的显式排除。漏一条、缺工件或任一 `fail` 都阻断。
- 旧版 `onepage-e-browser/v1` 证据继续兼容。A/B 合入前 G 门禁可独立启用做合成验证，A/B 合入后再切为 E/F 默认强制门禁。

## Record keeping

范围记录和 A～H 统一环节记录写在仓库根 `runs/`（不进 git）。项目配置在 `projects/`（不进 git）。token 不得出现在记录或日志里。B 起用 `checkEntry` 做开工前检查。

## tab/switch 对应不问人

**tab/switch 对应不问人**。`switch/` 组件集的变体属性值即每个面板的页签状态；`tab/` 页签按钮对象名等于哪个变体值就切哪个面板，内嵌页签条变体值与所在面板变体值必须同值。任何任务不得再就「哪个页签对哪个面板」向用户提问。只有在以下情形把具体事实报出来：按钮对象名对不上任何变体值、对出多个变体、或面板变体与内嵌页签条变体值不一致——报出具体节点与两边实际值（TAB_VARIANT_MISMATCH），不猜、不静默选边。

这条规则只适用于组件集内嵌 tab/ 页签条的 switch/；没有 tab/ 页签条的 switch/（如只有有视频/空状态这类数据状态变体）不进入页签对应，也不报 TAB_VARIANT_MISMATCH。

## Fixed-chain boundary

This Skill preserves the legacy Gameweb sequence. The scope card is the first gate inside A; it is not a new production stage outside the fixed chain. QA material, inventory, handoff records, screenshots, and diff artifacts remain outside the final product package.


## Reuse-first premise

auto-one_page must inspect existing Gameweb／ews Skills, templates, scripts, checks, and reusable page capabilities before designing new implementations for any module A–H.

- Reuse existing capability when it already satisfies the HTML v1 standard.
- Adapt and extend existing capability when it is close and the difference is explicit.
- Record source, version, reused parts, and differences in the module evidence.
- If no usable capability exists, continue with the independent one-page design; missing developer Skill is not a workflow blocker.
- Do not silently weaken HTML v1 to match an existing implementation.
- Do not silently overwrite a Skill or project owned by another project or maintainer; use an adapter, copied working unit, or the agreed handoff path and record the boundary.

This premise applies to every module, not only B0.

## 热修小验收通道与交付 SHA-256 字节指纹门禁

严禁在验收通过后绕开门禁直接修改成品目录、`dist/`、冻结目录或 XD Sites 部署副本。临近 DDL 确需点对点人工热修时，必须走统一热修小验收入口：

```bash
npm --prefix standards/one-page run c:hotfix -- --baseline-pack "<已验收基线目录>" --candidate-dir "<热修候选目录>" --declaration "<变更声明JSON>" --declaration-sha256 "<声明SHA-256>" --run-dir "<运行输出目录>" [C/D 阶段必传: --handoff-pack <B3包> --references <参考索引> --references-sha256 <SHA-256>；可选外传 --scope-version <SHA-256> 核对（缺省回退基线 c2-build-meta.json 同值）]
```

- **显式变更声明（必填）**：`schema` 为 `onepage-hotfix-declaration/v1`，必须声明 `reason`、`actor`、`stage`、`changedFiles`（非空相对路径清单）以及完整的 `affectedScope`（含 `stage` / `languages` / `ends` / `widths` / `modals`，可选 `domIds` / `assets` / `relatedModules`）。工具逐文件计算基线与候选的字节 `sha256` 差异，与 `changedFiles` 必须精确一一对应；发现未声明修改、未实际变更的虚报路径、符号链接、空文件或低报受影响范围（如改共用 CSS/JS 却漏报端别或语言）立即硬失败。
- **受影响范围重测**：只读复用 `c-check/pixel-scope.mjs`（`affectedDomIds` / `pixelScope` / `overlayCases`）定位受影响 DOM 与屏/弹窗范围；声明的 `stage` 必须与基线产物阶段一致（`c2-build-meta.json` 仅允许 C/D 阶段，禁止改报 E/G 绕过 `c:check`）。C/D 阶段强制复用 `c-check/index.mjs`（`runCCheck`）执行真实复验（缺 `references` / `handoffPack` 立即阻断，禁止跳过像素门；C/D 素材替换仍须走 `b:delta → c:patch` 溯源链）；E/F/G/xdsite 阶段强制执行干净度审计、静态/弹窗/配置核验与受影响范围浏览器核验。任一检查未通过或 `not_run` 一律硬失败，拒绝写入 pass 凭证且自动清理暂存目录。
- **独立轮次落盘文件**：全部通过后在 `--run-dir` 下原子发布递增轮次目录 `hotfix.r<N>/`（不覆盖旧轮、不改写原基线），内含：
  - `hotfix-record.json`（完整热修记录、改前后逐文件 `sha256` diff、受影响范围检查证据与重封全量 `files` 字节清单）
  - `hotfix-summary.json`（面向人审与下游消费的验收摘要）
  - `stage-record.json`（绑定 `hotfix-record.json` 摘要的 pass 凭证）
  - `build/`（C/D 阶段可重新进入验收的成品包）或 `page/`（E/F/G/xdsite 阶段新版本产物副本），以及 `check/` 或 `scoped-check.json` 复验证据。
- **全链路交付物 SHA-256 硬门**：`d-preview.mjs`、`f-accept.mjs`、`g-package/`、`h-freeze/` 与 `xdsite/` 在验收、本地预览（启动与请求期）、打包、冻结解压与 XD Sites 构建/部署/终审前均全目录复算逐文件 `sha256`。压缩部署轮次在 `inspectRound` / `verifyDeployRound` / `deploymentPlan`（`xdsite:deploy`）/ `xdsite:triage` / `approveXdsite`（`xdsite:approve`）中必须外传位于轮次目录之外的已验 `--p-record` 与 `--p-version` 凭证（禁止仅凭 `xdsite-manifest.json` 自证）。验收通过后任意修改 1 字节、删除文件或新增未登记文件均立即硬失败阻断，并提示必须重新验收（或走 `c:hotfix` 通道重新小验收）。

## B1/B2 门禁：自身切换、按钮修订与设计稿硬错误早停

勾选框来回切换用 `toggle-state`。共享组件要每个实例切自己时，答案 `target` 填 `self`（卡片选项里有这句提示）。工具按卡片上的每个实例写成 `node:<id>`，目标也是 `node:<id>`，不再把组件集 ID 写进组件级绑定。显式跨节点 `target` 与 `split` 分开回答保持原样。

`toggle-state` / `set-state` 在写入项目配置前必须对上当前编译结果里的运行时对象，并且变体属性真实存在。指向组件定义、不存在的节点，或没有这根变体轴，直接 `answer-invalid`，配置文件不改。

已经答过的按钮要改，走修订通道，不靠把旧卡片再答一遍：

- 答案 id：`button-action-revision`
- 指纹：`button-action-revision`
- `value.componentKey`：`component:<id>` 或 `node:<id>`
- `value.choice`：合法按钮动作，或 `split`
- `choice` 为 `split` 时清掉对应的 `component:<id>` 绑定，并记下拆卡，下一轮按实例重问
- 审计在 `meta.buttonActionRevisions`

分屏缺失、分屏重号（`SECTIONS`），双端配对里的重复屏号（`pair-ambiguous` 且原因是 `duplicate-section`），以及必然或已绑定状态变体展开的组件实例（`dropmenu/*`、`toggle-state`/`set-state` 目标、多值 `tab` 实例）带了非白名单结构覆写或未声明的组件属性（`VARIANT_OVERRIDE`），B1 直接 `fail`，B2 同样 `fail` 且不再发问答卡片。其它要人补的动作、字体、外链仍走 `needs-input`。重复模块名（`duplicate-module`）不是这条早停。

## XD Sites 预览壳：共享评论、蓝框点选跳回与仅草稿离开提示

XD Sites 预览站（`xdsite/worker-template.js` + `src/xdsite/build-preview-site.mjs` + `qa-shell/`）内置同源共享评论与可视化标注能力：

- **同源共享评论 API**：`GET/POST /api/qa-comments?pageKey=` 由 `worker-template.js` 提供，按独立 KV 键（`qa-comments/v3/<sha256(pageKey)>/` 及回复子键 `/r/<replyId>`）持久化，返回 `{ durable: true }`。产包为确定性单文件 Worker，零外部依赖（不含 `@xd-cell/worker-sdk` 裸 `import`），内联最小平台 SSO/KV 协议适配：严格校验 `CF-Platform-Auth`（`internal_worker_jwt`）与 `CF-Platform-User`/`Site-Id`/`Site-Slug`/`Version`/`Trace-Id` 请求头一致性（未登录或匿名返回 `401`），并经 `XD_CELL_KV_GATEWAY`/`XD_PAGES_KV_GATEWAY` 与 capability 绑定/请求头读写托管 KV（缺绑定、缺能力或上下文不一致返回 `503 shared_storage_unavailable`，不做内存假共享）。
- **页面与轮次隔离**：`previewShellFiles` 确定性写入同源相对路径 `commentApi: "/api/qa-comments"` 与隔离键 `commentPageId`（基于指纹与轮次派生），保持 `renderWorkerTemplate` / `verifyRoundNonProductFiles` / SHA-256 校验确定性且无环境分叉。
- **离线回退与同步保护**：客户端支持 `localStorage` 队列与自动退避重试（`401/403` 暂停并显示「立即重试同步」），同步去重合并时保留本地未同步记录与状态变更，不覆盖草稿，兼容 `onepage-xdsite-comments/v1` / `onepage-d-comments/v1` 导出与调试摘要。
- **蓝框点选、图钉与跳回高亮**：点选模式悬停显示蓝框并支持「扩大到父级」（按钮或 `ArrowUp`/`[`）；页面及已打开弹窗顶层同步渲染编号图钉（已解决项不占编号、不画钉）；点击评论条目自动恢复端别/语言/屏/弹窗状态，等待目标帧就绪后滚动定位并短时高亮。
- **仅草稿离开提示**：`beforeunload` 仅在评论输入框存在非空未发送草稿时触发；提交成功立即清空草稿，导出已提交评论不会抹掉未发草稿。

## Wave 1-A 契约补充（多语变体、多级弹窗栈与白名单模板）

- **语言变体与外语节点选择器契约**：基础语言当前态沿用 `[aria-current="true"]`；外语变体注入元素统一携带 `data-lang-variant-node` 与 `data-lang-variant-lang`（外语专属节点同时保留 `data-foreign-lang-node` / `data-foreign-langs`）。
- **多级弹窗栈契约**：`[data-overlay]` 弹层在嵌套打开时以兄弟 DOM 压栈，`data-modal-stack-depth` 标记层级（父层 0 起为 `background`，当前活跃层为 `active`），`data-modal-stack-state` 标记状态，`data-modal-parent` 指向父层弹层 id；关闭次级弹层返回父层并恢复焦点，Escape 逐级关闭。
- **预览态免输入校验受控开关（正式交付默认关闭）**：仅当显式设置 `config.previewMode === true && config.previewBypassInputValidation === true`、或 `config.preview.mode === true && config.preview.bypassInputValidation === true`、或根元素 `data-preview-mode="true"` 且 `data-preview-bypass-validation="true"` 时，带 `validateInputs` 的表单提交跳转才跳过输入校验并在目标弹层标记 `data-validation-bypassed="true"`；只设其中一个开关不生效。
- **语言保留白名单模板**：`config/lang-whitelist.json` 为空白默认模板（`global: []`、`byLang: {}`）；项目允许保留的源语词通过局部覆盖文件或 `loadLangWhitelist({ overridePath, inline })` 合并提供，不写入公共默认模板。

## Wave 1-B B1 多视口背景铺满（#389-B1）

- **背景盖层不限于首屏**：首屏保持原有满画布/顶栏下铺满语义；后续屏仅提升真正满画布的 `kv/` 视觉层（满屏画布范围、无文字/交互子树、非透明裁切/嵌入海报）与 `bg/` 一样按屏直属 cover 盖层渲染（`img.cover`，`position:absolute; inset:0; width:100%; height:100%; object-fit:cover`），铺满视口，与内容舞台缩放解耦；非首屏顶栏下（below-rail）及非满画布 `kv/` 仍留在 `.screen-content` 内容舞台内。
- **内容舞台独立缩放**：`.screen-content` 继续按设计宽高比与根字号缩放并居中；PC 6 档（1158×768 / 1366×768 / 1440×900 / 1888×768 / 1920×1080 / 2560×1080）与移动 4 档（375×667 / 390×844 / 768×1024 / 975×768）下不拉伸内容舞台，仅背景按 cover 铺满。
- **回归**：`standards/one-page/test/issue389-b1-viewport-cover.test.mjs` 覆盖静态渲染与真实 Chromium 10 档 × 5 屏：每屏背景图像已加载、四边覆盖视口、根滚动宽度不超出视口、内容舞台保持设计比例。

## Wave 2-I 契约补充（正式交付三件套清理、预览冒烟闸与 retained 排除）

- **正式交付三件套清理**：`delivery:clean`（`src/h-freeze/clean-delivery.mjs`）读取普通静态成品目录或 `xdsite` 预览轮次目录（含 `assets/product/` 时自动提取该目录作为正文源），拒绝覆写已存在版本且不修改源目录。自动剔除 `qa-preview/**`、`assets/qa-preview/**`、`qa-shell/**`、`worker-template.js`、`site-manifest.json`、`samples.json`、`.DS_Store`、`Thumbs.db`，并清理 HTML/JS 中的 QA 预览壳标签与预览免检开关（`previewMode` / `previewBypassInputValidation` / `bypassInputValidation` 及 `data-preview-mode` / `data-preview-bypass-validation` / `data-validation-bypassed`），全部剔除与归零记录写入 `strippedArtifacts`。清洗后必须通过 `auditCleanliness`、`scanPrivacyAndSensitivity` 与 `buildModeSwitchDiff`；任一命中即清理临时目录并阻断。通过后原子产出 `<outputDir>/<slug>-<version>/` 下的交付目录、ZIP 与 `handoff-evidence/`（`checksums.sha256`、`zip.sha256`、`mode-switch-diff.json/.md`、`privacy-audit.json`、`delivery-manifest.json`）。
- **隐私与敏感内容扫描**：`src/g-package/privacy-scan.mjs` 递归扫描 `qa-preview` 残留、`preview-switch` 未关开关、`machine-path` 本机绝对路径、`personal-account` 个人/内网邮箱（跳过 `.license.txt`，支持 `allowEmails` 白名单）、`internal-url` 内网/设计稿链接、`secret-token` 令牌密钥、`test-trace` 测试数据与调试标记，输出 `onepage-privacy-audit/v1`；不误报运行时 `=== true` 只读判断。`auditCleanliness` 已接入该扫描并阻断 G 打包。`h:freeze` 的 `handoff-evidence/` 同步产出 `mode-switch-diff.json/.md` 与 `privacy-audit.json`，任一不通过即阻断冻结。
- **目标站点强锁定**：`src/xdsite/deploy-xdsite.mjs` 导出 `checkSiteLock(siteLock, target, manifest)`，校验 `onepage-xdsite-site-lock/v1` 的固定项目、`siteId`、`slug`、可选 `url` 与 `allowedSlugs`，并强比对目标与本轮成品绑定项目；`buildPlan` / `deploymentPlan` 收到 `siteLock`/`siteLockSha256` 或 `requireSiteLock` 时强制校验并在计划写入 `siteLock` 摘要；`xdsite:deploy` 支持 `--site-lock` / `--site-lock-sha256`。
- **部署后自动冒烟闸**：`xdsite:smoke`（`src/xdsite/post-deploy-smoke.mjs`）默认先执行站点锁强校验（缺失或不匹配直接硬阻断且不发出任何 HTTP 请求），随后探测全部目标语种 HTML、`/api/qa-comments`（可带 `pageKey`）、`js/*.js`/`css/*.css`/`assets/manifest.json`/关键资源与 `/qa-preview/`，要求状态 200、响应非空、HTML 合法、JSON 可解析，输出 `onepage-xdsite-smoke-report/v1`；`assertPostDeploySmoke` 不通过即抛错。
- **交付预览**：收到回执后由编排器自动核验。手动模式沿用原 `xdsite:deploy` 计划参数，带上站点锁和本轮回执再执行一次（参数见 `--help`），不重复发布。只有 `delivery.previewAllowed` 为真才可提供预览，交付时原样展示 `delivery.message`。仅评论失败时保留预览地址，明确告知评论异常、修复及复验要求。未检查不得写通过，读取正常也不能证明写入正常。报告按部署编号、轮次保存，修复后重跑并保留前后记录。站点锁、回执、页面或关键资源异常仍阻断。严格检查命令保留失败退出码。
- **P 压缩排除 retained 留档**：`p:compress` 仍对所有绑定文件校验 SHA-256 并完整保留 `sourceFiles`，但 `assets/retained/**` 不写入副本、不参与转码与体积预算统计，报告记录 `excludedRetained` 与 `excludedRetainedBytes`；若页面文本直接引用任一 retained 路径或 basename 则拒绝排除并硬失败；`checkPEntry` 禁止副本残留 `assets/retained/**`。

## Wave 1-B B2 悬浮层与外语顶栏几何（#389-B2）

- **同侧悬浮块统一缩放**：左右 `fix` 侧栏按侧成组，共享 `--fix-unit`；`top` 按设计 y/舞台高映射进 `100dvh`，再夹在上一块实际底边+16px 与屏底预留剩余高度（含间隙）之间，首块同样受限。三块偏离中心也不重叠、不裁切。
- **移动顶栏右侧组**：仅移动顶栏端象限组保留基础 `left:auto;right`（选择器压过外语 `left`）；宽度仍由原有外语链输出。变体簇只对确认的移动顶栏直子组按基础右缘反推 `leftRem`+`widthRem`，不改 PC、弹窗、嵌套子节点。
- **回归**：`standards/one-page/test/issue389-b2-rail-locale-align.test.mjs` 与 `locale-variant-fit.test.mjs`：间距 ≥16px（15px 负例）、右边距 ≤2px（3px 负例）、非顶栏不变。

## Wave 1-B B3 弹窗缩放与抽屉贴边（#389-B3）

- **居中弹窗等比缩放**：非全屏且非 `[data-width-panel]` 的 `.overlay` 固定覆盖视口，`.overlay-layout` 用 `zoom:min(1, 100vw / 设计宽, 视口高 / 设计高)` 按 `min(w,h)` 等比缩放（只缩不放），不再被单轴 `max-width`/`max-height` 压扁；全屏弹窗与宽度面板保持原路径。
- **超宽底图横向铺满**：左右超出弹窗框的超宽底图移出缩放布局，按视口 `inset:0;width:100vw;height:100dvh` 定位并以 `object-fit:cover` 自然裁切，不暴露固定设计宽硬切边。
- **右侧抽屉贴右**：弹窗框本身窄于舞台且贴舞台右边，或透明全舞台弹窗唯一可见内容为右贴面板（排除超宽底图、bg 与角标关闭按钮）时输出 `data-overlay-drawer="right"`，内容层右锚使 `|right - viewportW| <= 1px`；居中弹窗内部右贴插图不误判。
- **回归**：`standards/one-page/test/issue389-b3-modal-drawer.test.mjs`：居中弹窗三档视口 `min(w,h)` 等比缩放与双轴居中、`3280×863` 超宽底图四边铺满与角点像素无硬切、PC/透明全舞台/移动宽屏抽屉 `<=1px` 及偏移 2px 反例被拒。

## Wave 2-H 设计双向契约与超长外文改短清单

- **5 类设计双向契约**：B1 抽取阶段生成 `b1.r<N>/design-contracts.json`，B2 补充阶段同步落盘 `b2.r<N>/design-contracts.json`，覆盖超宽弹窗底图、`disable` 时间态变体、多级弹窗 `@back=modal/<弹窗名>`、多工作表翻译表结构、轮播/说明正文 `@align=v-center` 垂直居中区域；只记录设计事实与估算，不改写原译文、原字号或设计几何。
- **SC-A3 白名单标准仓留空口径**：标准仓 `config/lang-whitelist.json` 只保留空白默认模板（`version` / `global: []` / `byLang: {}`），不写入任何业务保留词；项目需要的保留词只在项目侧局部覆盖文件提供。B 阶段核对模板保持零业务词。
- **SC-H2 超长外文改短清单**：外语译文按槽位宽度估算后若移动端 `< 10px` 或桌面端 `< 12px`，不静默缩字也不截断，B2 输出 `b2.r<N>/copy-shorten-list.json` 与 `copy-shorten-list.md`（逐条列出端别、节点、语种、原字号、估算缩后字号、底线、建议最大字数/缩短比例与文案摘要），并在待办中登记非阻断的 `copy-shorten-review` 供人工改短；该接口（`b-copy-shorten.mjs`）可被后续多语言阶段直接复用。

## Wave 2-C 多语言文字排版与字重规范

- **槽位分流与改短清单（SC-C1）**：`src/e-multilang/locale-typography.mjs` 导出 `SLOT_KIND` 与 `classifyTypographySlot(row)`，区分无限高自然换行槽位（`unbounded-wrap`）、硬单行槽位（`hard-single-line`）与标准槽位（`standard`）。无限高槽位禁止触发字号缩放（`planAdjustments` 第 3 步不适用），只写语义换行与 `height:auto`；硬单行槽位禁止折行，字号缩放严守可读底线（移动端 ≥10px、桌面端 ≥12px），触及底线时复用 `b-copy-shorten.mjs` 的 `buildSlotShortenReport` 输出结构化改短清单并挂到 `locale.lists.copyShortenRecommendations` 与错误对象的 `copyShortenList`，绝不越界缩字或截断。
- **同组同尺与垂直居中（SC-C2）**：`groupLockKey(row)` 按 `groupLock`、`switchGroup`/`parentSwitchId`、`navColumnGroup`、`cardRowGroup` 优先级生成跨卡/跨轮播/跨导航列的稳定组键，`fitGroups` 优先按组锁分组，`auditGroupLockConsistency` 校验同组字号/行高/字间距一致（误差 ≤0.01px）；`buildVerticalCenterRules` 消费 Wave 2-H `design-contracts.json` 的 `verticalCenterRegions`（`align === 'v-center'`）生成 `display:flex;flex-direction:column;justify-content:center` 规则；`auditDecoratedTitleCentering` 校验左右装饰与标题垂直中心误差 ≤2px，`flexFrameRules` 对装饰标题组默认垂直居中。
- **英文弯引号与 `:lang()` 字重映射（SC-C3）**：`normalizeEnglishQuotes` / `normalizeEnglishQuotesText` 仅对英文语种把弯引号规范为 ASCII 直引号，非英文原样保留；`config/lang-weight-map.template.json` 为 `onepage-lang-weight-map/v1` 空白模板，覆盖 `zh-CN`/`zh-TW`/`en`/`ja`/`ko` 的 `heading`/`subheading`/`body`/`caption`/`button` 通用字重且 `projectOverrides` 为空，`validateLangWeightMapTemplate` 与 `renderLangWeightMapCss` 负责校验与编译 `html:lang(<tag>)` CSS 变量。`npm run font:stem-probe`（`src/c-check/stem-width-probe.mjs`）在真实 Chromium 画布上用零业务词探测字形测量多语单笔画宽度并给出相对基准语种比值；`src/c-check/font-ready-gate.mjs` 的 `verifyFontsReadyZeroFallback` / `assertFontsReadyZeroFallback` 等待 `document.fonts.ready` 并以 CDP `CSS.getPlatformFontsForNode` 逐节点校验自定义字体与字形数，发生系统字体回退即失败；E 阶段 `verifyLocaleFontRows` 单点复用该门禁。
- **多语语义断行（SC-C4）**：`semanticWrapCssForLang(tag)` 为韩语输出 `word-break:keep-all`、其余语种 `word-break:normal`；`protectAtomicTokens` 将乘号/数字、数字/单位、英文月日绑定为不间断字符，并把 ISO 日期与型号连字符改为不间断连字符 `\u2011`；`applySemanticCopyPreparation` 按语种串联弯引号规范化与词元绑定；`auditRenderedLineBreaks` / `assertRenderedLineBreaksClean` 在真实 Chromium 中用 `Range` 提取视觉行，检出溢出、末行孤字（末行宽 `<` 前行 25%）、韩语词内劈行与不间断词元拆行。
- **回归**：`test/wave2c-multilang-typography.test.mjs` 覆盖 SC-C1～SC-C4 全部正反例与真实 Chromium 实测（Playwright 环境下 0 skip；无 Playwright 环境按 `skipWithoutPlaywright` 跳过浏览器用例）。
