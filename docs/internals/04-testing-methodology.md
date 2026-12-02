# D · tomind 测试方法论与项目现状（AGENTS.md 素材）

> 代码库：`/Users/wuyiwei/Projects/tomind`（main @ `e7370bc`，2026-12-02）。本地实测 `pnpm test` = **41 文件 / 402 用例全绿，2.87s**。SB = Snowbrush，XMind 桌面版参考实现（外部私有库，仓内不可得）。本文所有锚点为 文件:行号 或 commit hash，均可回查。

## 1. tests/ 43 个文件分类地图

43 = 41 个 `*.test.ts` + `setup.ts`（环境固化）+ `snowbrush-layout-ref.ts`（参考实现，非用例）。按主题归类（代表文件各一句话）：

**A. SB 对齐回归锁（核心资产，约 24 个）** —— 每个文件头是一段「SB 源码口径 + 探针实测值 + TM 旧实现错在哪」的注释，再配合成 fixture 像素锁：
- *callout*：`callout-subtree-layout.test.ts`（callout 是正常 branchView，定侧 `<=`、bb 并入父分支）、`callout-style-inherit.test.ts`（line-* 父值压本节点默认值，SB protectedParentStyleValue）。
- *treetable/matrix*：`treetable-host-multilevel.test.ts`（SB 整树摊表算法，修前 235 节点只布 13 个）、`treetable-style-override.test.ts`（单元格 margin 覆盖决定盒宽）、`matrix-cell-title.test.ts`（单元格标题度量含小数）。
- *org-chart / tree*：`org-chart-up-layout.test.ts`（上侧 calAttachedChildrenPos 口径）、`org-chart-mixed-structure.test.ts`（子结构逐节点判定）、`org-chart-tree-delegation.test.ts`（通用委派入口，第五轮）、`tree-children-origin.test.ts`（子节点 X 原点=父盒中心非右边缘）。
- *timeline*：`timeline-through-vertical-layout.test.ts`（轴同列+双约束递推精确移植）、`timeline-branch-spacing.test.ts`（上侧 LINECOLPOS vs 下侧 PADDING 常量分裂）。
- *map 对齐*：`map-host-xoffset-weight.test.ts`（X 偏移逐子节点分流 + 分侧权重=bb 高+30）、`map-realign-threshold.test.ts`（非中央层重对齐阈值两套口径）。
- *委派入口*：`subtree-delegate-entries.test.ts`（第七轮补齐最后五个委派入口，n 造假归零）、`host-layout-part-aware.test.ts`（宿 part-blind × 委派子树 part-aware 混帧）。
- *labels / 主题盒*：`labels-box.test.ts`（labels 计入 topicView.bounds）、`labels-origin-layout.test.ts`（盒 y 原点=shape 顶边、布局原点=shape 中心）。
- *numbering / 测宽*：`numbering.test.ts`（阿拉伯/罗马/字母格式）、`headless-numbering.test.ts`（headless 入口根编号生效）、`measure-text-ceil.test.ts`（标题取整、编号宽不取整）。
- *collapse / 连线 / 线尾*：`collapse-chrome.test.ts`（COL_GAP 13 等常量锁）、`connection-geometry.test.ts`（锚点/线型/END_OFFSET=-1）、`line-end-spacing-patch.test.ts`（brace 无箭头回缩 16）。
- *自由定位/自由主题*：`free-position-layout.test.ts`（两趟绝对坐标混用致每层 635px 漂移）、`detached-topic-layout.test.ts`（children.detached 落位与结构继承）。
- *样式*：`topic-style-parity.test.ts`（fontColor 浮点 HSL 全程不四舍五入等 4 处）、`orphan-branch-smart-colors.test.ts`（无 mainTopic 祖先按 figure.lineColor 派生）、`brace-lineclass-override.test.ts`（structuredescriptor BEFORE_USER 强制线型）、`structure-preset.test.ts`（skeleton 按 className 精确取，无 mainTopic 回退）。
- *文本换行*：`text-wrap.test.ts`（leafer 设 width 会二次换行，SB titleView 从不二排）。

**B. 基础引擎冒烟测试（约 12 个，早期遗产）**：`core.test.ts`（SheetState/Step）、`state 相关`（`plugins.test.ts` 插件系统）、`commands.test.ts`、`decoration.test.ts`、`class-list.test.ts`（类名解析/序列化）、`style-engine.test.ts`（级联/颜色变量）、`layout.test.ts`（createTreeLayoutAlgorithm 冒烟）、`cell-layout.test.ts`（CellLayout/CellGridLayout 19 例）、`text 基础`、`formats.test.ts`（OPML/FreeMind/Markdown/Lighten/MindNode 往返）、`special-nodes.test.ts`（callout/boundary/summary/relationship 解析）、`colord.test.ts`（colord 替 tinycolor2 的验证性测试）。

## 2. SB 对齐测试模式精读

代表文件：`tests/callout-subtree-layout.test.ts`、`tests/map-host-xoffset-weight.test.ts`、`tests/map-realign-threshold.test.ts`。完整模式四件套：

**(a) 注释即口径档案**。文件头用 SB 的源码路径+函数名写死口径（如 `abstractstructure.getOffsetForChildBranchView`、`basemap.getWeight = boundaryBounds.height + PADDING/2*3`，map-host-xoffset-weight.test.ts:4-15），并记录「探针实测值与轮次」：如 callout-subtree-layout.test.ts:18-23 记 `test-callout-branch.xmind` 244 节点上四个 callout 的定侧/rel-x 读数，以及「加这个 x<0 的 callout 后 SB 把整个右侧 130 个节点平移 +286px」；:119 的 `⚠️ 2026-10-30 第六轮` 记录权重源改成 bb+30 后 numRight 2→1 的连锁变化及「这是 SB getWeight 的直接后果，不是回归」。轮次（第五轮 10-22 org/tree 委派 `43248b6`，第六轮 10-30 treetable/matrix/fishbone + map 公式，第七轮 10-31 五委派入口 `c61cf0d`/`a3f2fba`）是按日期分轮的探针对比批次号，直接写进注释供回溯。

**(b) 合成文档 fixture**。不加载 .xmind 文件，而是用几行的 `node()` 工厂现搭最小 NodeDesc（callout-subtree-layout.test.ts:31-52），只保留能触发目标公式的形态；典型手法是「对照双布局」：`lay(withCallout)` vs `lay(without)` 做差，把整侧平移量隔离成一个可锁数字（:118 `expect(a.get('m1').x - b.get('m1').x).toBeCloseTo(300, 6)`）。

**(c) 像素锁 `toBeCloseTo(x, 6)`**。6 位精度 ≈ 逐 bit 相等，位置/宽度/间距全按亚像素锁死（map-realign-threshold.test.ts:44、:53）。前置断言保鉴别力：measure-text-ceil.test.ts:31-35 先断言原始宽**确为小数**，再锁 ceil 关系 —— 若环境变化让前提失效，测试先红在断言上而不是静默失去意义（这正是 e7370bc 把 FONT_SIZE 15→14 的原因：15px 在 fallback 下宽恰为整数 24）。

**(d) 「真实 fixture 与 demo 逐项仍为 0」话术的含义**（callout-subtree-layout.test.ts:122-123）。TM 的全量验证尺是外部 render-compare 工程里的 20+ 个真实 .xmind fixture 与 demo.xmind，逐节点 diff avgΔX/avgΔY；「逐项仍为 0」= 本 commit 改的分侧行为虽然翻转了合成用例里 m2 的归属，但在所有真实文档上布局输出与 SB 仍逐像素零差异 —— 这是「锁值变了但不是回归」的免责证据链：合成锁护公式、真实 fixture 护整体，两者互证。

## 3. tests/snowbrush-layout-ref.ts 参考实现机制

426 行独立可跑的 SB map/map.clockwise 布局算法「影子实现」（tests/snowbrush-layout-ref.ts:1-13 头注）：把 SB 的 `structures/basemap.ts`（calcNumRight/calSidePos/getWeight）、`mapclockwise.ts`、`layoutstyleoptimization.ts`、`layoutconstant.ts`（PADDING=20、LINECOLPOS=13，:17-18）用纯数据结构重写，绕开 SB 的 backbone/jQuery/SVG 运行时。入口 `runSnowbrushMapLayout(root: RefNode)`（:329），自带与 TM fallback 同口径的 measureTextSize（charWidthFactor 0.8，:52）。**引用者不是测试而是脚本**：`scripts/compare-layout.ts:6` 与 `scripts/debug-compare.ts:6` —— 读 `../render-compare/public/demo.xmind`（compare-layout.ts:9），同文档分别跑 TM 的 mapClockwiseLayoutAlgorithm 与这份参考实现，逐节点输出 dx/dy/dw/dh diff 表；它锁定的是 `c2a1614`（BaseLayout 抽象重构）时期 map 布局的正确性，属「双实现互搏」工具，与「注释档案+像素锁」互补。当前 41 个 test 文件不 import 它，改 map 布局时应手动跑这两个脚本回归。

## 4. fixture 体系与运行姿势

- **仓内 .xmind 只有一个**：`apps/demo/public/demo.xmind`（demo 加载用）。注释里点名的 `test-callout-branch.xmind`（244 节点）、`test-matrix.xmind`、`test-numbering.xmind`、`test-org-mixed/nested/tree-branch`、`test-timeline-labels`、`test-treetable-labels` 等**量尺 fixture 在外部 render-compare 工程**（`../render-compare/public/`，配 `compare-all-fixtures.sh`、`style-parity-dump.mjs`、`conn-parity.mjs`，见 subtree-delegate-entries.test.ts:12、topic-style-parity.test.ts:5、connection-geometry.test.ts:16）——该目录不在本机 Projects 下，代理**不能**指望跑全量对比，只能靠仓内合成锁回归。
- **`.pw.test.ts`**：vitest.config.ts:31 显式 exclude，Playwright 用例按约定用此后缀；**当前一个都不存在**（E2E 停留在 MIGRATION_PLAN Phase 5 的纸面计划）。
- **正确姿势**：必须在**仓库根目录**跑 `pnpm test`（= `vitest run`，package.json scripts.test；vitest.config.ts:5-28 的 `@tomind/*` alias 只在根配置里，包内直接 `npx vitest` 会解析不到包名）。环境 jsdom + `tests/setup.ts`（vitest.config.ts:32-33），testTimeout 30s。
- **测宽确定性（CI 全绿的关键教训，e7370bc）**：setup.ts:8-13 把 `HTMLCanvasElement.prototype.getContext` 打成 `() => null`，强制 measureTextSize 走 charWidthFactor(0.8) 纯算术 fallback。背景：jsdom 的 2d context 时灵时不灵，同一锁 MacBook=299.5 / Studio=301.5 / CI=300 三环境三值，CI 自 10-30 起连红五轮。修法三件：setup.ts 固化 fallback、callout 锁 299.5→300（fallback 原生值，与其余 401 锁同口径）、measure-text-ceil 字号 15→14。**不接 vitest-canvas-mock**（devDependency 装了但没用——其估宽与锁值体系不符，实测接线后 10 红，e7370bc commit body）。新写测宽相关断言时默认自己就跑在 fallback 路径上。

## 5. MIGRATION_PLAN.md 要点 + git 演进脉络

**MIGRATION_PLAN.md（265 行，自称最后更新 2026-07-16）已过时**：它规划的是「packages/core 单包新架构 vs src/ 旧架构」的六阶段迁移（Phase 0 类型错误归零 → 1 NodeView 解耦 → 2 demo → 3 七种格式迁移 → 4 stub 补全 → 5 测试补全 → 6 删 src/）。现状已跑在其前面：`src/` 已不存在（实测 ls 报错），core 已裂成 14 个包（schema/state/view/layout/style/…，见 AGENTS.md 结构图），格式迁移完成（formats.test.ts），demo/docs 两个 app 就位；唯独 Phase 5 的 E2E 没做（无 .pw 文件）。「当前状态」清单（Phase 0 剩 8 错）是历史快照。

**git 演进（384 commits，2026-07-17 `c4385ce` init → 2026-12-02）**可分四段：
1. **7-17~8-24 架构期**：monorepo 初始化、主题数据（235 色彩+43 骨架）、Extension 生命周期统一、TODO 批量打勾（`e7db904`）。
2. **9月底~10-03 parity 起步**：callout 解析放置（`1838e29` 10-02）、折叠按钮 chrome 锁（`5b83a87` 10-03）、自由定位 parity（`7db0928`）、labels/盒语义解耦系列（`dd173b7`/`8fb935d`）、matrix 网格模型（`55bee80`）。
3. **10-22~10-31 「第 N 轮」委派入口系列**：这是主线。病灶统一为「宿主 stop 格 delegationOf(eff)===null 时只放一个盒不递归 ⇒ 子树蒸发（n 造假）」。第五轮 `43248b6`/`53a71c4`/`72e8013`（生效结构逐节点解析 + logic/brace/tree/org 委派），第六轮 `02025dc`/`ebe825f`/`2cf0fa8`/`2182649`（treetable 摊表重写、timeline/map 宿主委派、X maxOffset），第七轮 `c61cf0d`+`4f4317f`+`a3f2fba`（补齐 sided.horizontal/through.vertical/vertical/spreadsheet.column/fishbone 五入口 + map 结构与 right-number 解析，测试 367→402）。期间穿插 `2745015`（skeleton-delegate 无内部调用方标记）与 `652c668`（preset 过 available 表）。
4. **11-07~12-02 收尾**：`3891cc3`「迁移前备份 — map 扩展与 timeline-vertical-sided 布局」（对应远端 `origin/backup/stash-tomind-0` 分支；timeline-vertical-sided-layout.ts 已在仓），`e7370bc` 修测宽确定性使 CI 首次全绿。
**推断**：进行中的工作线是「SB 像素级 parity 的委派/新结构补齐」，作者环境正在发生迁移（备份分支+备份 commit 的措辞），12-02 先把测试确定性修稳再迁。下一步大概率：(a) 迁移后在新环境复验 402 绿；(b) 把 map 扩展/timeline-vertical-sided 的 parity 探针与单测锁补上（这两块 11-07 只落了实现没落测试——41 个测试里没有 vertical.sided 的锁文件）；(c) 清理 AGENTS.md/文档的漂移。

## 6. docs/ 过时度评估（全部最后更新于 8-24 前，而 parity 大战在 9-12 月）

| 文档 | 判定 | 依据 |
|---|---|---|
| architecture.md (592行, 07-29) | **框架仍准，目录已过时** | §2 目录还写 `packages/core/` 单包+`src/` 待删（:35-50, :582），实际已 14 包无 src/；SheetState/ViewDesc/Extension 心智模型与代码一致 |
| CODEMAP.md (396行, 08-02) | **性质特殊：描述的是 SB 旧架构 snowbrush-render**，自我声明仅供参考（:3）；对理解 SB 侧口径仍是资产，但不是 TM 的代码地图 | 文首 ⚠️ 声明 |
| layout-engine.md (141行, 07-17) | **API 已不存在**：`layoutTree(doc,options)`、`applyLayoutToViews` 在 packages/layout 全无（现叫 layoutTreeSubtree 等 32 文件体系），坐标系一节仍有参考价值 | grep 无 layoutTree |
| ALGORITHM_SUMMARY.md (212行, 08-08) | **半过时**：measureTextSize/charWidthFactor 叙述对（layout-engine.ts:57=0.8），但常量表自相矛盾（:15 horizontalGap 20 vs :184 表 40；现值 22，layout-engine.ts:52；:192 charWidthFactor 1.0 错）；且只覆盖通用 tree 模型，未含第 N 轮的结构委派 | 行内对照 |
| TODO.md (151行, 08-24 `e7db904`) | **快照失效**：「P0 当前阻塞：无」「P3 布局 TODO 表」中的验证项几乎全被 9-12 月 parity 提交消掉（如 map-layout 标 ✅、timeline 交替排列被 6961de8 重写取代）；已完成清单部分仍是好的考古索引 | 与 git log 对照 |
| EVENT_SYSTEM.md (214行, 07-17) | **大体准**：EventManager 仍在 packages/view/src/event-manager.ts（+keyboard-event-manager.ts 未写入文档）；事件类型清单未跟 parity 期扩充，用前核对源码 | grep |
| editreceiver 三篇（plan 769行/risk 1039行/spike 70行, 07-17~29） | **历史决策档案**：spike 结论（setter 劫持、隐藏 input）已落地为 editor 包，plan/risk 的过程性内容不再维护；仅供考古「为什么这么做」 | 07-17 一次入库 |

结论：**给代理的现行事实源只有 AGENTS.md + tests/ 注释本身**；docs/ 全部要先核源码再信，MIGRATION_PLAN.md 与 docs 的「现状」章节不可作为行动依据。

## 7. CI 现状（.github/workflows/ci.yml）

单 workflow 两用：`build` job（push main/master + 所有 PR）= checkout → pnpm/action-setup@v4（packageManager: pnpm@9.0.0）→ **Node 20** + pnpm 缓存（:25-26）→ `pnpm install --frozen-lockfile` → `pnpm typecheck`（:30）→ `pnpm test`（:32）→ 构建 docs(VitePress) 与 demo(VITE_BASE=/tomind/demo/) → 合并产物传 GitHub Pages；`deploy` job 仅 push main 时发 Pages（:57-）。**测试只跑一轮**（`vitest run` 单次），无覆盖率、无多 OS 矩阵 —— 跨平台确定性完全靠 setup.ts 的 fallback 固化兜底（e7370bc 之后 12-02 首次全绿，此前 10-30 起连红五轮）。

---

**收尾总结（≤200字）**：tomind 处于「SB 像素级 parity 攻坚的收尾期」：引擎骨架、14 包 monorepo、格式迁移早已完成，9-12 月的主线是用「注释档案 + 合成 fixture + toBeCloseTo(6) 像素锁」逐公式对齐 Snowbrush，第七轮（10-31）补齐最后五个子树委派入口、n 造假归零，402 测试 12-02 首次 CI 全绿。进行中的工作线是环境迁移（11-07 迁移前备份 commit + backup 分支）。下一步：新环境复验全绿，给 map 扩展与 timeline-vertical-sided 补探针与单测锁，同步刷新已过时的 MIGRATION_PLAN.md 与 docs/，再启 E2E（.pw）工作线。
