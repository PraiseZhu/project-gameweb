# one-page标准流程

Gameweb 的独立流程分组，服务于整屏切换（onepage）页面，不隶属于伊瑟、火炬等具体游戏项目。

## 目标与范围

以已确认的 HTML v1 成品要求为目标，倒推设计输入、清单、页面生成、验收与最终交付。为达成目标，可以重新设计流程和标准工具；具体方案逐项讨论后实施。

2026-11-17 用户确定在 Gameweb 内新建本分组，独立于现有项目。因此，本次流程改革在这里推进，现有游戏包保留各自流程和维护归属；新流程如何复用公共工具、是否迁移旧项目，另行确定。

本分组沿用 v1 的 onepage 适用范围、实际端别与语言范围，以及设计交付／开发上线的职责划分。

## 规范与讨论入口

| 内容 | 来源与用途 |
|---|---|
| 当前流程讨论与决策 | [讨论记录](task_plan.md)：确认原话、完整提案、理由、待答问题与变更；恢复会话先从这里看当前状态 |
| 事实与进度 | [事实依据](findings.md)、[进度记录](progress.md)：区分来源观察、实际完成和未验证事项 |
| 输入来源对账 | [制作输入来源矩阵](input-source-matrix.md)：先列全页面所需信息、现有来源和缺口，再逐项决定归属；不直接改命名规范 |
| 完整整合规范 | [最终交付与验收标准](delivery-and-acceptance.md)：完整纳入三份正文，分清已定要求、待讨论事项和资料要求；H01～H43 及全部细则、F／C／D 待办、四类资料接收条件均在正文 |
| 逐项来源对账 | [来源对账表](source-reconciliation.md)：87 个内容段逐段定位，保留原文参数、状态和例外；另有机器对账表及校验命令 |
| 已定成品细则来源 | [HTML 最终交付规范 v1](../../docs/web-page-spec/html-standard-checklist.md)：完整参数、行为细节和职责边界，供新标准引用与追溯 |
| 流程待办 | [流程讨论清单](../../docs/web-page-spec/gameweb-workflow-discussion.md)：继续承接 F／C／D 事项，具体做法尚待确定 |
| 开发资料 | [制作资料交付说明](../../docs/web-page-spec/developer-handoff.md)：核对四类制作资料，缺件按影响环节补齐 |
| 原始讨论索引 | [交接总览](../../docs/web-page-spec/README.md)：已定结论与历史依据 |
| 远端规范快照 | [aiweb-deliverables/standards](https://github.com/xindong/aiweb-deliverables/tree/main/standards)：对外参考副本，不自动同步 |

完整整合版可直接阅读，来源链接只负责追溯。原文是本版的对账依据；修订要求须有用户决定，并同步来源、整合正文和对账记录。校验会阻断未经核对的来源漂移，不会自动采用新说法。

## 当前状态与下一步

**2026-12-12 现役状态：A～H 全链及 `auto-onepage` 总编排已在 `main`（最新 `b5eb4f9`，含 #253/PR #254、#255/PR #256、#252/PR #257 修复），唯一入口为 [auto-one_page](SKILL.md)。** 真稿 `FMGPo4jD` 节点 `1429-3019` 已首次完整跑通 A→H（单语，E 按单语跳过），H 的 ZIP、隔离解压核对与 dev-todos 均为首次实跑通过；交付包基于 `9e1a1ea` 打出（未含只涉及 B 阶段的 #257）。总 Issue `#151` 已于 2026-12-09 在真稿收口 PR #218 合入后按用户确认关闭。#218 收口过程中真稿走过 E（多语言制作）与 G；但 2026-12-09 的正式交付包为单语，尚无多语交付包从 A 到 H 的完整验收。设计侧静态交付完成不等于正式上线或开发侧验收。

### 已知问题（2026-12-12 记录，暂不修，后续合并处理）

- B2 字体答案变成过期后，`fontSubstitutions` / `fonts.faces` 里的旧字体声明仍会残留。

> 下方 2026-11-17～2026-11-20 段落保留为历史讨论与整合快照，不再代表当前实现状态。

2026-11-20（历史快照）：D自动检测覆盖以最终页面符合开发标准为约束已确认（R212），A～H整体方案已全部确认并汇总为[整体方案](overall-plan.md)（R220），当时尚未进入实施。[B输入交接方案](b-input-handoff-plan.md)和[C单语言制作方案](c-page-production-plan.md)作为确认快照保持不变，批准及后续修订以[讨论记录](task_plan.md)为准。

此前2026-11-19本地命名/绑定工具做过局部代码同步和自测（历史记录）；2026-11-19 新词表逐项复核见[词表结果与落地状态](task_plan.md#vocabulary-review-20261119)，同步草案见[四类规则与同步草案](naming-binding-draft.md)，独立建设原则见 [讨论记录 R006](task_plan.md#r006)。

2026-11-17 完整性复核：三份正文全文及 README 已拍板前提，共 87 段逐段一致；全文对账与本地链接测试入口如下（无需安装依赖）：

```bash
node standards/one-page/scripts/check-integration.mjs
npm --prefix standards/one-page test
```

当前入口：[auto-one_page](SKILL.md)。A～H 各阶段及 `auto-onepage` 命令见下文；真稿单语全链已跑通一次；多语交付包的完整验收和正式上线仍未验证。

## B2 重选翻译表段落

普通补问沿用同一候选指纹的选择。需要调整范围时，用同一份译文快照重新出卡，收到用户确认后按最新卡片的编号和指纹提交答案及确认回执。

```sh
npm --prefix standards/one-page run b:supplement -- --run-dir <目录> --l10n-snapshot <快照> --reselect-l10n-batches
npm --prefix standards/one-page run b:answer -- --run-dir <目录> --l10n-snapshot <快照> --answers <答案文件>
```

重开只影响本轮，确认前保留原选择。勾选会排除标题并纳入其后到下一候选前的行。非空选择也纳入首个候选前的数据。空选只保留可能是正文的候选单行，不扩到整表。

## B2 三级找字

- 已存在的项目字体映射保留并照常校验。待补项先读运行根目录的 `fonts-library/`，复查唯一真实身份、原文件摘要、字重/轴、许可和当前文案字形；只有全部通过才直接复用。
- 公共库未命中才扫本机。macOS 默认扫 `~/Library/Fonts`（含子目录）与 `/Library/Fonts`；Windows 扫系统的 `Fonts`。可用 `ONEPAGE_FONT_DIRS` 按操作系统路径分隔符指定替代目录（macOS 用冒号、Windows 用分号；空值禁扫），或由调用方传 `fontDiscovery.directories`。只读本地，不下载，不读 TTC。
- 单页扫描结果合并为一张 `font-candidates` 卡。红标表示系统、限制或未知许可，不代表可用。用 `b:answer` 回答当前卡的 ID 和指纹；`confirmed` 每项包含 `{ id, license, evidence }`，也可用 `mappings: [{ key, lang }]` 仅确认卡内部分字重/语言；`rejected` 是拒绝的候选 ID 数组。只有确认允许商用并允许网页再分发才入库；拒绝或未答不交付。
- 无候选的条目按语言列出处和缺字。手工补件用相对项目配置目录的原文件，并在 `font-map` 的资源中提交 `licenseReview: { status: "confirmed", evidence }`，或改稿替换。不做近似替代。
- `fonts-library/registry.json` 与字体原件、许可说明一起保存；扫描缓存仅用于索引，不能给字体放行。项目内另存一份按摘要命名的完整原件供 B3 打包；B3 包迁移后无需公共库或原扫描目录。若进程中断遗留 `.registry-lock`，先确认没有写入者，再按授权处置，不手改登记绕过许可或摘要失败。

## B3 出包与收包

```bash
npm --prefix standards/one-page run b:handoff -- --run-dir <运行目录> --b2-version <B2成果SHA-256>
npm --prefix standards/one-page run handoff:check -- --pack <包目录> --expect-version <包版本SHA-256> --scope-version <范围版本SHA-256> --consumer-contract <外部JSON文件>
```

- `--b2-version` 用 `b-supplement.json` 的 `version`，不是 B2 环节记录的版本。打包只读同一运行的当前 A/B1/B2 通过链，核配置、译文、字体和输入漂移。当前失败、损坏或有未完成的上游轮次时，不回退。
- `onepage-b-handoff/v1` 发布到 `runs/<run>/b3.rN/`。交接目录内的 `stage-record.json` 跟目录一起原子发布，绑定 `manifest.json` 的实际字节；旧包保留，同输入重出版本不变。中断留下的 `.b3-writing-*` 不是交付物；若有 `.b3.lock`，先确认原进程已结束再按工作区清理授权处置。
- `production/` 是制作资料，`resources/fonts/` 是实际使用的完整原字体及来源许可。素材只交 Figma 来源、节点视觉指纹和导出计划。`validation/` 的 `testData: true` 样例只供该版本测试/QA，不得发布到产品；`evidence/` 留追溯摘要和待办，原稿快照、飞书整表留在 B。
- 收包方通过独立交接取得 `--expect-version`、`--scope-version`，不要读取待验包反填这两个参数。消费者 JSON 声明 `schema: "onepage-b-handoff/v1"`、`contract: "onepage-naming/v1.3"` 和它真正支持的 `capabilities`，能力名见 `src/handoff-check.mjs` 的 `HANDOFF_CAPABILITIES`。包可原样迁移，收包无需访问原 B 目录。
- 可用 `npm --prefix standards/one-page test` 复跑黄金合成与反例。通过证明可出包和收包，不证明已生成产品页，也不代替独立审核、CI 或 #151 新真稿全链验收。

## B4 变化交接包

npm --prefix standards/one-page run b:delta -- --run-dir <运行目录> --base-pack <B3包目录> --expect-version <B3包版本> --scope-version <B3范围版本> --consumer-contract <消费者合同JSON>

B4 只消费外部传入且经 handoff:check 核验的 B3 基线，比较当前最新 B1/B2 与基线的节点事实、visualFingerprint、译文、字体和配置。产物写入 runs/<run>/b4.rN/，包含 delta-manifest.json 与 stage-record.json，使用 onepage-b-delta/v1。变化包只保存相对路径和摘要，可在断开原运行目录后独立通过 checkEntry。范围、端别、语言或跨端配对扩大时返回 upgrade-to-full-pack，不发布残缺小改包；fileVersion 变化但无法定位差异时明确返回 unlocated-version-change。

## C1 素材包

    npm --prefix standards/one-page run c:assets -- --pack <B3包目录> --expect-version <B3包版本> --scope-version <范围版本> --consumer-contract <外部合同JSON> --run-dir <runs/运行目录> [--retained-dir <H23素材目录>]

C1 先验证外传的 B3 版本、范围和消费契约，再按同一 Figma 版本只读核对视觉指纹并导出。调用 Figma 时沿用现有环境配置；不写回或保存 token、签名下载地址。素材中若有必须分离的独立网页文字，而只读导出不能剥离，明确阻断而不烘焙文字。没有导出计划时不访问 Figma。

- 符合矢量子集的节点保留 SVG；不符时记录原因并保留完整无损 PNG。展示用 WebP 由现有 Python 3 / Pillow 编码：任何一个像素的 Alpha 小于 255 就走无损并复验每个 RGBA 字节；全不透明则走有损，并记录通道平均绝对误差。固定 quality=90、method=6，不缩放或裁切，解码后复验格式及尺寸。编码器不可用则停止。
- 只复制 B3 索引中本语实际使用的字体及许可到 css/font/。额外保留的历史资料按 original/、backup/、history/ 分类放入独立的 H23 输入目录，支持中文和空格。清单的 source 原样记录相对源路径，path 使用按源路径生成的安全包内文件名；原字节保留，不改之前发布的轮次。单视频超过 15 MB 或素材与字体文件合计超过 120 MB 只告警，不删改素材。
- 每轮先独立验暂存包、再原子发布到 c1.rN/。assets/manifest.json 使用 onepage-c-assets/v1，记录摘要、来源、尺寸与 POSIX 相对路径。迁移后用 checkEntry 对包内 stage-record.json 传 expectedStage=C、expectedOutputKind=c-assets、外部预期输出版本及 scopeVersion，无需原 B3、字体库、Figma 或编码器。C1 不生成页面。

## C3 单页检查（开发验证）

    npm --prefix standards/one-page run c:check -- --pack <C2包> --expect-version <C2版本> --scope-version <范围版本> --out <现有独立目录> --references <参考索引JSON> --references-sha256 <SHA-256> --handoff-pack <B3包> --consumer-contract <合同JSON>

- 浏览器复用本地已安装的 Playwright/Chromium；可用 PLAYWRIGHT_MODULE_ROOT 和 CHROME_PATH 指向可信安装。检查在隔离的浏览器上下文与回环静态服务运行。
- 参考索引使用 onepage-pixel-reference/v1，含 baseLanguage、scopeVersion、b3Digest 和 screens。每项给出 end/nodeId/viewport/path/sha256；可附本屏 TAB 状态 {kind:"tab",tabId}、局部 local:[{domId,region}] 与 live 文字遮罩 textMasks:[{domId,rect}]。矩形均为基准 CSS 像素 [x,y,width,height]。不得以待测页面截图作参考。
- 通过 --handoff-pack 与 --consumer-contract 传入 C2 对应的 B3；缺 B3 不签发通过凭据。HTTP 样例只在隔离 Chromium 上注入，不改产品。报告按 D01～D13 聚合：同项任何必需场景缺证，不能以同项其它场景通过顶替。像素用 6% / 0.1 暂定口径，不替代 #151 真稿与阈值验收。
- 检查记录、日志及三图在产品目录外；收包用 checkEntry 的 c-single-page 分支，外传 pagePack、pageVersion、scopeVersion 与 expectedOutputVersion。可由程序提供修订函数以生成新 C2 版本、触发全量复测；命令本身不改产品或签发豁免。

## C4 局部改稿（开发验证）

    npm --prefix standards/one-page run c:patch -- --base-check <C3环节记录> --base-check-version <C3版本> --page-pack <C2包> --page-version <C2版本> --scope-version <范围版本> --delta-pack <B4包> --delta-version <B4版本> --handoff-pack <原B3包> --consumer-contract <合同JSON> --references <新参考索引> --references-sha256 <索引SHA-256> --run-dir <独立现有目录>

- 换图沿用 C1 的只读、定版导出；仅请求 B4 指定节点，不重新生成 B3 或整页。独立参考索引额外绑定经 B4 验包返回的 b4Digest；变化节点、可定位的关联模块和原 C3 必验项保留局部或整屏比较。
- 新版 c4.rN 原子发布；只部署 build/page/。check/c4-patch-meta.json、检查报告和三图都在产品外。历史素材保留原字节。迁移整轮后，用 c-single-page 的 checkEntry 验 check/stage-record.json，传 build、外传 pageVersion、scopeVersion 与 expectedOutputVersion，不需原来源目录或 Figma。
- 已声明外链改动读取 B4 绑定的现行配置，复核原字节和语义摘要，只改集中配置，并重验所有屏与 TAB 状态；离网验打开动作，不请求外站。
- 已有的原生文案叶节点可以按新版 B1 权威几何和对应节点指纹修改文字或同屏直接子节点的布局；结构、排版或来源不能唯一验证则阻断，不从截图猜坐标。基础语言已有字族的替换重新核对 B2 字体审计、原件和许可证，并扩大复验。仅目标语发生变化的译文不会写入基础语言页面；需要在对应语言阶段消费。
- 从同一 B3 上的设计改稿接 B4 时，同端同屏上不论是否同一对象，只要换图对象与手调范围相交，就须附 --decision 和 --decision-fingerprint。keep-manual 保留冲突对象的旧素材与手调；overwrite 应用新素材并移除相交的手调规则；未参与冲突的对象继续保留。像素确认绑定输入成品版本、区域和实际裁决后的内容，不移用旧确认。共用依赖扩验由实际字节变化产生证据，不接受任意脚本或样式文本作为改稿指令。
- B4 成品可接设计指令，同步核验继承的 B4 材料证据和当前设计指令；参考索引同时绑定 b4Digest 与 c4DesignDigest。连续 B4 换图须沿同一 B3 及当前 B1 累计声明，复用指纹未变的素材，只导出本轮指纹变化的对象；遗漏已更新对象、重复稿件版本或不能安全重放的混合变更明确拒绝。布局与手调相交时按权威旧/新框分别定位，裁决只影响已定位的对象。

| 共用依赖 | C4 内合法生产路径 |
| --- | --- |
| styles.css、mobile.css、css/font/ | 已定位叶节点的相应端布局；已审计字体更新连同原件和许可；设计师指令只生成已知透明度规则。实际变更触发全部已声明屏/TAB 复验。 |
| js/config.js | 已验 B4 的受约束外链更新，实际变更触发全部已声明屏/TAB 复验。 |
| js/main.js、locales.css | 当前 C4 无合法生产者：运行时来自 C2，目标语变化另走对应语言环节。任意脚本/样式字段明确拒绝；仅覆盖摘要探测和缺关键屏/TAB 证据拒绝，不代表生产改写已验证。 |
- 设计师入口用 --design <指令JSON> --design-sha256 <独立SHA-256> 替换 B4 参数。目前支持给已定位图片设 opacity。指令包括 schema: onepage-c4-design/v1、base: {pageVersion, checkVersion, checkDigest, scopeVersion}、target: {end, module, nodeId, domId}、property 和 value。可附 confirmation: {caseId, viewport, rect, basis, fingerprint}，其中指纹基于 {target, property, value} 的规范 JSON。参考索引绑定 c4DesignDigest。确认只豁免同屏、同状态、同视口的指定像素区域，仍实测目标几何和样式，不免其他局部复比。冲突时必须附指纹和 overwrite 或 keep-manual 裁决后才发布。

## C2 基础语言原生页

    npm --prefix standards/one-page run c:generate -- --pack <B3包> --expect-version <B3版本> --scope-version <范围版本> --consumer-contract <外部合同JSON> --assets-pack <C1包> --assets-version <C1版本> --assets-sha256 <C1清单SHA-256> --run-dir <runs/运行目录>

- 从交接方独立取得预期值，不读取待验包反填参数。B3 核验通过且 C1 确实绑定同一 B3、范围和基础语言，才制作；本命令只读本地包，不请求 Figma／飞书，不复制 QA 样例。仅部署 `page/`，其中 `js/config.js` 是开发配置入口。`c2-build-meta.json` 和 `stage-record.json` 位于成品外，绑定源版本、节点和每个交付文件的摘要。
- 成品与追溯一起原子发布到 `c2.rN/`。迁移整个轮次后，用 `checkEntry` 对包内 `stage-record.json` 传 `expectedStage=C`、`expectedOutputKind=c-page-generate`、外传 `expectedOutputVersion` 与 `scopeVersion`；不需要 B3/C1 原目录。轮号不参与内容版本。
- B2 的逐 TAB 补问收集同端面板、来源和选中方式：使用该 TAB 已计划导出的素材节点，或明确填滑动条、无独立选中图。声明写入现有项目配置的 dataContract.c2，绑定设计文件版本与已确认范围（含基础语言）。范围变化后须重新回答当前卡；仅当 B2 核实没有适用对象，才自动移除过期声明。B3 输出核验后的声明；C2 仅从已验 B3 读取，按端、节点及视觉指纹与 C1 对账。同图按文件摘要判断。没有相关功能的旧包可以照常使用；有 TAB 却缺明确关系时不猜。
- 组件字段同样经过 B2 补问。当前支持叶节点的 text-content 接收器、scalar 形态，以及 string、number、boolean 的非空类型集合。缺值保留初始展示，非法值阻断响应投递，不执行自由文本合同。
- 已明确母版、唯一状态轴及变体内容时，C2 可制作开合菜单与数据／动作驱动的状态；缺特定变体、实例覆盖对应关系或组件接收器时按对象阻断。不能把阻断当作该需求通过。
- 浏览器回归需现有 `ego-browser`：`ONEPAGE_C2_BROWSER=1 node --test standards/one-page/test/c-page-generate.test.mjs`。合成夹具和本地静态测试只证明已测场景，不代表真实设计还原、开发组件、正式接口或 C3/C4 已验收。

## D：单语言设计验收

三个命令都接收外传的 `--check <C3 或 C4 的 stage-record.json>`、`--page-pack <C2 轮次或 C4 build>`、`--page-version`、`--check-version`、`--scope-version`。不要从待验包反填预期值。命令只复核当前成品、浏览器日志和像素三图，不重跑 C 的检查。

- `npm --prefix standards/one-page run d:accept -- <公用参数>`：输出验收指纹和逐文件摘要。核对不通过，退回 C。
- `d:preview`：打开它输出的本机 HTTP 地址。默认在外置同源 iframe 操作实际成品，不对照设计稿；不支持 `file://`。可选 `--handoff-pack` 提供同版 B3 样例；模拟时显示橙色横幅，只有 HTTP 响应替换数据入口。未传 B3 时只提供实际成品配置。预览和模拟均不写成品目录。
- 在工具栏点选位置，再填写意见；无法定位时可直接添加。导出 JSON 区分已定位／未定位意见，包含验收指纹、节点、屏/TAB、视口与 iframe 内坐标。意见在当前壳页面内暂存，刷新或关闭前请导出。
- 当前结构化局部改稿沿用 C4 支持的图片 `opacity`。按导出意见取精确 `target`，把 `target/property/value/fingerprint` 写入请求 JSON；设计师明确同意覆盖原稿局部基线时，另写对应的 `caseId` 和对话依据 `basis`。用 `d:accept --design <请求JSON> --design-sha256 <外传SHA-256>` 生成原生 C4 指令。坐标仅作定位用；可覆盖范围由已核验的源几何及参考视口计算，不能以点选坐标自报范围。新版 C4 必须重新验收。
- D 和 F 新签发时，先把本版预览和变化展示给设计师。将 preview 或 accept 返回的 `reviewReply` 原样作为确认按钮的发送内容，按钮可显示“确认通过”。也可以由用户直接回复完整选项。把用户本次选择的原文写入 `basis`，不要用旧回复拼接新版编号。缺少本版回复时停下。已有签发记录仍按原规则回读。
- 设计师在对话中确认**当前验收指纹**后，人工记录 `{"schema":"onepage-d-dialogue-confirmation/v1","designer":"…","basis":"用户本次选择的完整确认项","fingerprint":"…"}`。用 `d:approve --confirmation <确认JSON> --confirmation-sha256 <外传SHA-256> --output <外置新目录>` 签发；页面没有签发入口，CLI 不代替设计师确认，也不认证对话身份。消费时 `checkEntry` 指定 D、`d-design-approved`、外传批准版本及上述 C 凭证参数；任一成品或证据漂移即拒绝。
- D 浏览器定向：`ONEPAGE_D_BROWSER=1 node --test standards/one-page/test/d-accept.test.mjs`。浏览器全量同时开启 C2/C3/C4/D；不启用开关时只运行非浏览器覆盖。合成确认不代表真实设计师签发。

## P 预览压缩（XD Site 旁路副本）

D 签发之后、E 之前运行，只为 XD Site 预览产出旁路压缩副本，不写主链任何成品：

    npm --prefix standards/one-page run p:compress -- --approval <D阶段记录> --approval-version <D版本> --check <C检查阶段记录> --check-version <C检查版本> --page-pack <单页包> --page-version <单页版本> --scope-version <A范围版本> --translations <B3翻译表路径> --output <副本目录> [--evidence <证据目录>] [--quality 70] [--budget-bytes 15000000]

- 压缩只作用在副本：有损 WebP（默认 quality 70、保留 alpha）、字体子集为「全部目标语言文案（translations.json 全文字符）+ ASCII」并输出 woff2，引用原地改写。不得为预算丢任一语言字体或静默换字体族；子集缺字即停。
- 简中阶段即按全语言预估体积：超出预算（默认 15,000,000 字节）返回 fail 停下等人处理（调 quality 或按语言拆目录），不会等到多语言之后才发现。
- 阶段记录 kind 为 `p-preview-compress`；compression-report.json 与逐文件体积证据放在副本之外。副本消费时可用 checkEntry（stage P）回验。
- G/H 交付包不消费 P 副本，仍是完整字库与切片期 q90/无损 WebP——H19/H22 约束只针对交付包；H22 的 quality=90/无损口径不适用于 P 预览副本（P 副本在交付-and-acceptance 中有专门说明）。
- `xdsite:build` 接受 `--p-record <P证据目录> --p-version <P版本>`：按同一份参数与子集文字对多语言成品自动重压，无需再确认；只有实际字节超出 P 预估或预算时才停。不传则保持未压缩副本。

## E 多语言制作

在同一范围取得 D 阶段批准、C3/C4 单页检查记录、B3 和 C1 后，使用：

    npm --prefix standards/one-page run e:build -- --approval <D阶段记录> --approval-version <D版本> --check <C检查阶段记录> --check-version <C检查版本> --page-pack <单页包> --page-version <单页版本> --scope-version <A范围版本> --handoff-pack <B3包> --handoff-version <B3版本> --consumer-contract <当前消费契约JSON> --assets-pack <C1包> --assets-version <C1版本> --assets-sha256 <C1清单SHA256> --run-dir <独立运行目录>

E 只读上述凭证；无外语返回 `skipped`，不创建页面。语言可见性（issue #253）：B2 卡片确认某节点在哪些语言不出现（写 `config.bindings` 的 `visibility.hiddenInLocales`，短语言码数组），编译投影进清单节点 `hiddenInLocales`。E 在这些语言页排除该节点（hidden+inert），其 open-modal 触发器全部隐藏的弹层连带隐藏；隐藏节点内的文案与图片不做外语制作、不计缺译缺图，外语核验按「不该出现」验——隐藏失效（成品里未 hidden+inert）即失败。简中页不受影响：渲染层不看标注，成品字节不变；标注含基础语言或范围外语言按数据矛盾拒绝。生成成功时在独立 `e.rN/page` 写基础页和每个目标语言的独立 HTML，并保留共用样式和脚本。阶段记录及 `locale-guide.json`、`locale-adjustments.json` 和浏览器证据在成品目录外。使用 E 阶段记录、期望成果版本及范围版本可独立回验清单与文件摘要。仅在外语图存在明确导出计划时复用 C1 的只读版本化导出；未匹配则不按名称或顺序猜。

本地 Chromium 定向验证使用 `ONEPAGE_E_BROWSER=1`。检查失败不发布 E 目录；缺译标记、字体、排版锁和数据过滤失败应依据输出的对象定位核对，不可手工改通过记录。

## F 多语言设计验收

四个 F 命令沿用上述 D、C、B3、C1 参数（不传运行目录），另传 `--e-record` 与 `--e-version`。F 会复核 E 当前规则的实测报告及截图；旧 E 包没有截图须正常重跑。单语返回 `skipped`。

- `f:accept` 输出语言组验收指纹和四类导览。`f:preview` 返回本机 HTTP 地址；独立语言页在同源 iframe 中保屏切换。模拟资料只经过本机代理。它不是用于加载不受信脚本的安全沙箱。
- `f:accept --edit <JSON> --edit-sha256 <SHA-256>` 接受绑定当前指纹的 `scope: locale`（`rows` 各有 `lang/end/module/nodeId/domId/declarations`）或 `scope: shared`（`file/note`）。共用意见先回 C4 复验，再同步 E；单语样式意见保存返回的 `lock` 对象，以 `e:build --locale-locks <JSON> --locale-locks-sha256 <SHA-256> --previous-e <旧E记录> --previous-e-version <旧E版本>` 重跑，只有已核验声明进入锁区。
- 经用户决定，`f:strip-lang --lang <外语> --decision <JSON> --decision-sha256 <SHA-256> --output <外置新目录>` 写派生包，不改原包。决定对象包含 `schema: onepage-f-strip-decision/v1`、`fingerprint`、`lang`、`basis`。后续以返回的 `--strip-record`、`--strip-version` 验证投影。
- 整组对话确认后，`f:approve --confirmation <JSON> --confirmation-sha256 <SHA-256> --output <外置新目录>` 签发 `f-design-approved`。确认对象包含 `schema: onepage-f-dialogue-confirmation/v1`、`designer`、`basis`、`fingerprint`、`languages`。页面没有签发按钮；CLI 不核验设计师身份，也不能替代确认。用同版上游、E 及剥离参数配合 `checkEntry` 验签；任一文件漂移会失效。

F 的真实浏览器正例与 E 共用真实上游夹具，开启 `ONEPAGE_E_BROWSER=1 ONEPAGE_F_BROWSER=1`；云端不启用浏览器开关。

## XD Sites 需求方预览

四个入口用 `npm --prefix standards/one-page run xdsite:<命令> -- --help` 查看参数。单语只用原 D/C/B3/C1；多语另传同版 E 和 F 阶段记录及各自的版本，如有剥离同时传对应凭证。以下步骤均不写原包。

1. `xdsite:build`：给出已存在的外置 `--output` 父目录。锁保护轮次分配，在 `xdsite-deploy.rN` 生成独立副本、同源 HTTP QA 壳和 Worker。请求默认用真实配置；模拟入口藏在“预览选项”，模拟时有橙色提醒。分享复制只保留版本参数。壳不是不受信任脚本的安全沙箱。

**单语预览轮**：范围含外语、但简中先行交付给人看时，传 `--monolingual-preview true`。`xdsite:build` 只消费 D 凭证与 P 副本、不要求 E/F 记录，轮次清单写入 `monolingualPreview: true` 与 `deferredForeignObligations`（C3 延期外语弹窗义务随行保留，待 E/F 阶段处理）。单语预览轮只用于部署给人看：`xdsite:approve` 拒绝签发此类轮次作为终审交付，多语言交付必须走完整 E/F 链。不传该开关且范围有外语时，仍强制要求 E/F 凭证（缺则拒绝）。
2. `xdsite:deploy`：给出轮次目录、外传的轮次清单 SHA、项目固定目标、正式插件只读回读及真实部署确认；若目标轮次为 P 压缩轮次，须同时传外部 `--p-record <P证据目录> --p-version <P版本>`（禁止 manifest 自证）。CLI **仅输出发布计划，不联网执行**。项目目标 schema 为 `onepage-xdsite-project-target/v1`：`project` 是 B3 的 `fileKey:nodeId`，另有 `siteId/slug/url/exposure/accessMode/acl`。仅允许 `https://<slug>.workers.xd.team/`、`internal` 及 `org` 或 `acl`（名单须与可信读取一致）。插件回读 schema `onepage-xdsite-plugin-readback/v1` 附同一组目标字段和当前 `deploymentId`（站点未曾部署时为 `null`）。部署确认 schema `onepage-xdsite-deploy-confirmation/v1` 附 `manifestSha256/target/previousDeploymentId/basis`。由确有授权的操作者按官方插件当轮计划与确认步骤另行发布；实际域名、权限、版本或现网基线不符即停，不替代插件的校验。
3. `xdsite:triage`：QA 可把当前页内未解决意见导出。刷新前先导出。重复传 `--comments`，按首次快照、处理期间回收快照的顺序读取；若目标轮次为 P 压缩轮次，须同时传外部 `--p-record <P证据目录> --p-version <P版本>`。失效锚点降为未定位、保留原话和原锚点，新增与冲突显式标出。可选 `--decisions` 提供按 ID 的人工分类及 `basis`；`locale` 外语回 E，`shared-css/shared-script/base-language` 或基础语意见回 C4 后再同步适用的 E。未分类、新需求、歧义、冲突留人工，既不删也不标解决。
4. `xdsite:approve`：另传已核插件回执与真实终审对话确认，只由 CLI 签发；若目标轮次为 P 压缩轮次，须同时传外部 `--p-record <P证据目录> --p-version <P版本>`。回执 schema `onepage-xdsite-plugin-receipt/v1` 保留插件成功的 `result`，以及受信回读的 `target/previousDeploymentId/manifestSha256/verifiedFiles/previewUrl`；版本 URL 保留 `?v=<12位清单摘要>`，资产哈希必须从已登录站点独立对账，不能用本地文件冒充远端。确认 schema `onepage-xdsite-stakeholder-dialogue/v1` 附 `stakeholder/basis/fingerprint/manifestSha256/receiptSha256/previewUrl`。目标与回执摘要须由信任来源外传；CLI 校验绑定与一致性，不认证对话身份，不签造插件回执。下游用 `checkEntry` 指定阶段 `xdsite`、kind `xdsite-stakeholder-approved`、外传批准版本及原上游参数；回验只定位原 D/F 成品，绝不消费预览副本。默认不下线留档站；版本链接是缓存标识，不是历史部署寻址保证。

本地浏览器全量开启 `ONEPAGE_C2_BROWSER/ONEPAGE_C3_BROWSER/ONEPAGE_C4_BROWSER/ONEPAGE_D_BROWSER/ONEPAGE_E_BROWSER/ONEPAGE_F_BROWSER/ONEPAGE_XDSITE_BROWSER`。合成回执和本机 Worker 桩仅用于验收，不代表真实 SSO、发布或需求方签发。真实站点及 #151 真稿未在本切片部署。

## G 干净交付包

用 `npm --prefix standards/one-page run g:package -- --help` 查看参数。传原 D/C/B3/C1 凭证，多语另传原 E/F 及适用的语言剥离凭证。默认还必须指定 `--xdsite-record` 和 `--xdsite-version`，绝不读取 `xdsite-deploy.rN/` 下的副本。缺凭证、输入漂移或链接路径会停止。

- `--output` 是已存在且与输入物理分离的父目录。成功后发布 `g-package.rN/`；`dist/` 与原成品路径和字节一一对应，包括原 README 和已批准的 H23 历史、备用素材。轮次根目录的独立交付 `README.md` 在存在 R243 占位时首行标红，列出语言文件、标记、对象 ID 和行号；原 README 不改。
- 交付内容中的 QA、模拟数据、Worker、草稿、交接包、系统文件、本机路径、链接、未使用字体及不精确的本地引用会阻断。运行时从只绑定回环端口的静态服务复验屏幕、交互和各独立语言入口；截图与核验报告只留在轮次证据区，不混入 `dist/`。问题退 C4 或 E，不在 G 修改页面。
- 仅在明确获同意后，使用 `--skip-xdsite --skip-confirmation <文件> --skip-confirmation-sha256 <外传SHA>`。确认 JSON 的 `schema` 为 `onepage-g-skip-confirmation/v1`，并含 `actor/basis/fingerprint/details`。指纹与 XD Sites 对原 D/F 生成的源指纹相同；`details` 必须等于同版批准对象 `binding.approval`。跳过决定随报告留档。
- 视频大于 15,000,000 字节或 `dist/` 大于 120,000,000 字节时返回 `needs-input`、黄色、指纹、超限明细及 Top 10，不发布轮次。明确确认后传 `--size-confirmation` 和 `--size-confirmation-sha256`；schema 为 `onepage-g-size-confirmation/v1`，使用暂停输出的指纹和 `details: { warnings,top10,totalBytes }`，另记 `actor/basis`。不删图、不裁字体或降画质。
- 回验时 `checkEntry` 指定 G、`g-package`、外传的成果版本、原上游凭证及启用的确认摘要。浏览器集成测试沿用真实 E/F/XD Sites 夹具，另开 `ONEPAGE_G_BROWSER=1`；测试确认全为合成，不代表真实需求方签发。

## H 冻结与交接

`npm --prefix standards/one-page run h:freeze -- --input <JSON> --input-sha256 <SHA-256>` 接收 G 验包参数（键使用 camelCase），另加 `gRecord/gVersion/slug/version/output/confirmation/confirmationSha256`。输出父目录必须是已经存在且与输入分离的 `deliverables/`。项目简名仅用小写英文、数字和段间连字符；首版 `v1.0`，后续必须递增。

冻结确认文件含 `schema: onepage-h-freeze-confirmation/v1`、`actor/basis/slug/version/gVersion/gDigest`；新版还须绑定最后冻结版的 `previousZipSha256`。只有实际确认后才写此文件。ZIP32 采用存储模式、UTF-8 名称和普通文件权限。先在私有临时目录完整解压核对，再发布同名原字节产品目录、ZIP 及 `handoff-evidence/`。内部留档不交付为网站内容。用 `checkEntry` 指定 H、`h-freeze`、CLI 返回的验包版本及同版上游参数复核。设计侧静态交付完成不等于正式上线。

## A→H 编排与续跑

`npm --prefix standards/one-page run auto-onepage -- --input <JSON> --input-sha256 <SHA-256>`。输入含已存在的外置 `stateDir`，以及 `stages`（按阶段键 A、B1、B2、C1、C2、C3、D、E、F、xdsite、G、H，传各原模块参数，键用 camelCase）。A 必须有明确的 `runRoot`；C1/C2/E 提供各自 `runDir`，C3 提供 `out/references/referencesSha256`，其余目录与确认按各阶段要求提供。不要将 token 写入输入或断点。续跑沿用同一 `stateDir`，输入变更后重新计算外传摘要；不能手改断点替代实际阶段凭证。

- `exit 2 / waiting` 表示待人：A 范围；B2/FONT 缺项；C3 复验取舍及 D/F 确认；xdsite 授权、评论与终审；G 超限及 H 冻结。将当前结果展示给用户，只在取得对应真实输入后续跑。
- `exit 1 / stopped` 时读具体阶段错误；不得回用旧凭证。单语由 E 入口判定并跳过 E/F。XD Sites 只生成计划并消费真实外置回执；不会自行发布。
- `exit 0 / pass` 返回已冻结版本和 H 凭证路径。改稿用已冻结断点及 `revision: { id, runDir }` 指向新一轮已完成必要前置的运行目录，按 B4→C4→D/E/F→xdsite（或确认跳过）→G→H 处理，保留旧发布目录。

中断后用同一输入重跑。编排只认正式断点文件，不从孤立的临时检查点恢复。本机同次开机且能确认持有进程不存在时，才回收该持有者的未提交目录；活进程（包括复用 PID）、跨宿主或无法证明归属的锁一律不抢占。不按锁的年龄删除，保留锁代际标记。

- 阶段已发布但还没写入收据时，编排按发布前保存的精确路径、摘要、输入与上游绑定复核，只有原 checker 通过才补写收据。要只对账不执行后续阶段，在同一条命令追加 `--reconcile-only`；成功返回 `reconciled`。
- 未登记发布信息、产物缺失或核验不符时停止，不扫描别的目录挑产物、不重做旧调用。核对报告所指路径；确实没有可接回产物时，保留旧运行，重新确认并使用独立的新 `stateDir` 与输出路径。不要手改断点，不重复部署。
- H 同输入可重建未发布的临时包；若发布完成但断点未记账，则只接回与同一确认完全匹配的已冻结版本。此流程用正常续跑，不用只对账模式。

## 工具栏来源对照

保存 d:preview、f:preview 的成功结果 JSON，或取站点轮次中的 xdsite-manifest.json。在 standards/one-page 下传一个文件查看记录，传两个文件只列差异。

```sh
node bin/review-shell.mjs ./A/xdsite-manifest.json ./B/xdsite-manifest.json
```

reviewShell 记录工具栏版本、生成入口和模式、语言、设备、调试选项、评论配置和站点轮次。旧包缺项显示“未记录”。配置共享评论后仍需双账号验证同步。记录一致但表现不同时，继续核对窗口尺寸、缓存和实际加载的资源。

工具栏静态文件变化时，检查 qa-shell/shell-files.mjs 的 SHELL_VERSION 并同步维护 test/review-shell.test.mjs 的版本快照。

### 历史站点升级与回退

1. 保留旧工具、原验收输入和凭证、完整轮次目录、站点部署记录、原入口及评论快照。记录评论页编号，先核对所属项目、回复、处理状态和定位，确认待同步意见已保存。旧包用原工具核验。
2. 从已验输入构建新轮，沿用完整的轮次历史，确认轮号递增、产品内容未改。不要在旧包内替换脚本。旧版浏览器缓存可能仍持有原入口，首次升级必须使用新轮生成的带版本参数的链接。
3. 从工具栏 1.0.1 起，站点将工具栏资源放在含版本和评论页编号的虚拟目录下。浏览器会重新验证，产品图片缓存策略不变。保留缓存打开新链接，与冷启动核对。若提示轮次不一致，停止提交评论，核对整包和实际加载路径。
4. 回退时按原部署记录恢复整包，使用对应入口。核验原轮评论、回复、处理状态、定位和新轮记录各自独立。缺旧包或快照归属不明时，不认定回退通过。
