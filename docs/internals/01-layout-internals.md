# A-layout：packages/layout 架构笔记（给编码代理）

> 代码根：`/Users/wuyiwei/Projects/tomind`。锚点均为 `文件:行号`（src = `packages/layout/src`，tests = 仓库根 `tests/`）。
> 包规模：src 32 个 ts、约 10.7k 行；最大文件 map-layout.ts（1140 行）。SB = Snowbrush（XMind 桌面版参考实现）。

## 1. 布局管线全貌

**引擎入口**：`LayoutEngine.compute(state, customOptions)`（`src/default-layout-engine.ts:88`）。流程：

1. `options = {...DEFAULT_LAYOUT_OPTIONS, ...customOptions}`（default-layout-engine.ts:89）。
2. **结构自动选择**：`resolveLayoutNameFromDoc` 读 `doc.attrs.structureClass`，查 `STRUCTURE_CLASS_TO_LAYOUT` 表（default-layout-engine.ts:10-48）；显式声明但不受支持时回退 `logic-right`（:55，对齐 SB allstructures.getStructure）。autoName 优先于 `_activeLayout`（:92-94）。
3. 调 `algorithm.layout(doc, options, styleEngine, state)`（:115）。每个算法是一个 `LayoutAlgorithm{name, layout()}`（`src/layout-engine.ts:63-71`）。
4. **后置 detached 落位** `placeDetached`（:128-156）：对齐 SB `abstractstructure.calDetachedChildrenPos`，挂在 AbstractStructure 上所以对全部结构生效，统一在引擎做（注释 :119-127），无 detached 时原样返回零影响（:130）。

**算法注册**：不在 layout 包内，而是 `@tomind/extensions` 每个结构一个 extension 的 `addLayout()`（如 `packages/extensions/src/treetable.ts:4-11`），由 editor 注册：`packages/editor/src/sheet-editor.ts:551`。

**主算法 map 的步骤机**（`src/map-layout.ts`，SB basemap/calSidePos 复刻）：
- `layout()` = **两趟 bottom-up**：pass1 填 `localBBMap`（位置无关的子树包围盒），导出 subtreeHeightMap；pass2 用真实子树高重算 outward（:156-194，两趟调用 :171/:181）→ 再 `placeAllCallouts` 后置平移（:185）。
- `layoutNode`（:466）：先算 callout 局部帧（:488-504），折叠/叶子直接返回自身盒 bb（:511-516）；中央主题走分侧、非中央走 `forceSide` 单侧（:537-545）；递归排完两侧后**并集子节点 bb 得自己的 bb**（SB mergeBounds，:604-628），并把 `branchHeight` 更新为 bb.height（:630-632）。
- `layoutSide` 单侧步骤机（:648-883）：
  - **Step a**：给每个子节点设 `outsidePadding = computeOutsidePadding(...)`（boundary 留白，:675-679）；
  - **Step b**：每个子节点在**临时 y=0** 帧递归 `layoutNode`（或整棵委派，:681-719）；
  - **Step c/d**：读子 bb，换算到「相对子节点原点」帧（`topicYs=-originY`，:721-748）；
  - **Step e**：Y 定位两套口径——中央主题走 basemap.calSidePos 双约束递推（boundary 候选 vs topic 候选 + sumTopicSpacing/(n-i)，:757-809，含 `n===1` 单子特例 :796-804）；非中央层走 logicleftandright 的等距堆叠居中（:810-821）；
  - **Step e2**：`posYoffsetToClosestChild` 重对齐，阈值 `min(30, childrenHeight×0.15)`（:77-78, :823-833）；
  - **Step f**：Y 由 centers 定、X 按列对齐，`shiftSubtree` 整体平移到最终位置；`topicPositioning=free` 的中央直子节点尊重 `attrs.position`（:835-867）；
  - **Step g**：X offset 对齐（SB getOffsetForChildBranchView），经 `calcSideXOffsets`（:869-882）。

**LayoutOptions 关键字段**（`src/layout-engine.ts:33-49`）：`horizontalGap=22 / verticalGap=0 / nodePadding={5,6,5,6} / rootOffsetX=50 / lineHeight=1.34 / charWidthFactor=0.8 / maxTitleWidth=300 / canvasWidth/Height=10000`，可选 `fontFamily/fontWeight/measureText/getSpacingMajor`（DEFAULT 见 :51-61；默认字体栈 `SNOWBRUSH_FONT_FAMILY` :76）。实际运行时 padding 多被样式层覆盖（见 §7 坑 5）。

## 2. 文本测量三级链路

`measureTextSize`（`src/layout-engine.ts:157-223`）三级回退，全部共用 `wrapTextLines`（按宽折行 + CJK 闭合标点不落行首 `NO_LINE_START`，:113-146）：

1. **`options.measureText` 注入**（:178-194）：宿主注入真实测量；font 串拼成 `[style, weight, px, family]`。
2. **jsdom/浏览器 canvas**（:196-212）：模块级缓存单个 2d context（:73-91）。
3. **charWidthFactor fallback**（:214-222）：`w = 字符数 × fontSize × 0.8`。

共同规则：fontSize<12 时按 12 测量再乘 ratio（:171-174）；行高 = `floor(fontSize × lineHeight)`（:191）；宽度默认 `Math.ceil`，**编号测量必须传 `ceilWidth=false`**——SB 的 topicBounds = ceil(标题宽) + 小数编号宽 + spacing + margin（参数文档 :148-156；回归测试 `tests/measure-text-ceil.test.ts` 头部，编号 51.16015625 取整会导致左向分支逐层 2px 位移）。

**tests/setup.ts 强制 fallback 的原因**：把 `HTMLCanvasElement.prototype.getContext` 打成 `() => null`（setup.ts:11-13），屏蔽 jsdom canvas——jsdom 的 2d context「时灵时不灵」，callout 锁值曾出现 **MacBook=299.5 / Studio=301.5 / CI=300 三环境三值**事故（setup.ts:4-7 注释），而全部锁值的原生语境就是 fallback 路径，测试里显式固化它。写新断言时注意：测试世界里宽度恒是 `ceil(len × fontSize × 0.8)`，`tests/snowbrush-layout-ref.ts:52-97` 复刻的就是同一条 fallback（含相同的 <12 号 ratio、floor 行高）。

## 3. 布局算法清单（结构族 → 文件 → 注册名 → SB 对应）

SB 对应关系指 `structures/*.ts`（AbstractStructure 子类）。26 个注册名、约 14 个结构族：

| 族 | 文件 | 注册名 | SB 结构 |
|---|---|---|---|
| Map | map-layout.ts:1112-1140 | `map-clockwise` / `map-anticlockwise` / `map-unbalanced` / `map` | basemap.ts + mapclockwise.ts / mapanticlockwise.ts / mapunbalanced.ts / map.ts |
| Logic | logic-layout.ts:630-632 | `logic-right` / `logic-left` | logicleftandright.ts |
| Brace | brace-layout.ts:22-23 | `brace-right` / `brace-left` | braceleftandright.ts（`extend({}, logicLeftAndRight)`，仅 spacingMajor 补 LINE_SPACING=16） |
| Tree | tree-layout.ts:660（`createTreeLayoutAlgorithm`） | `tree`/`tree-left`/`tree-down`/`tree-up`（extensions/src/tree/*.ts） | treetree.ts 系 |
| Org | org-chart-layout.ts:518,543 | `org-chart-down` / `org-chart-up` | orgchartdown/up.ts |
| Timeline 水平轴 | timeline-layout.ts:334 | `timeline-horizontal` | timelinehorizontal.ts |
| Timeline 上下 | timeline-horizontal-up/down-layout.ts:78,77 | `timeline-horizontal-up` / `-down` | timelinehorizontalup/down.ts |
| Timeline 双边横 | timeline-sided-horizontal-layout.ts:261 | `timeline-sided-horizontal` | timelinesidedhorizontal.ts |
| Timeline 穿透竖 | timeline-through-vertical-layout.ts:235 | `timeline-through-vertical` | timelinethroughvertical.ts |
| Timeline 竖 | timeline-vertical-sided-layout.ts:217 | `timeline-vertical` | timelinevertical.ts（SB TREESIDED 同串） |
| Treetable | treetable-layout.ts:686-690 | `treetable` / `treetable-toptitle` | treetable.ts / treetabletoptitle.ts |
| Matrix | matrix-layout.ts:305-308（网格数据结构在 matrix.ts） | `matrix` / `matrix-column` | spreadsheet.ts / columnSpreadsheet（`_needTranspose`） |
| Fishbone | fishbone-layout.ts:480,514 | `fishbone-leftHeaded` / `fishbone-rightHeaded` | fishbone.ts |
| 支撑层 | base-layout / subtree-delegate / cell-layout / part-* / spacing-utils / boundary-padding / summary-layout / detached-placement | — | LayoutCell/GridLayout、utils/layoutconstant.ts 等 |

结构名互转唯一表：default-layout-engine.ts:10-48。`org.xmind.ui.map`（不 reverse、两侧 isUpToDown=true）曾有缺口回退 logic-right 致 avgΔY 678.8（map-layout.ts:1130-1135）；legacy `fishbone.left/right` 在 SB 不存在，映射到 logic-right（default-layout-engine.ts:43-45）。

## 4. 子树委派机制（subtree-delegate.ts + 宿主 stop 格）

**背景**：SB 里 `utils/branch.getViewStructure` 对每个 attached 子分支解析「生效结构」，生效结构的 `calAttachedChildrenPos` 由它自己的 structure 对象跑，父结构只用 `child.boundaryBounds` 把它摆到位（subtree-delegate.ts:5-9）。TM 早期只有 logic 一个委派口，其它组合整棵退回宿主递归——最大残差 dx -483（:7-9）。

**统一契约**（subtree-delegate.ts:11-13, 43-52）：`layoutDelegatedSubtree(child, del, ...)` 返回 `{nodes, bb, originY, own}`——**节点表以 child 主题盒原点（shape 中心）为 (0,0)**，`bb` = SB `child.boundaryBounds`（同帧），`originY` = shapeHeight/2（有 labels 时 ≠ height/2）。宿主只需 `placeDelegatedSubtree` 平移（:147-156）。tree/org 出口做了「盒左缘→中心」的重心化（:114-124），logic/brace 出口只挪 X（centerY 已 0，:126-140）。

**委派判定链**：节点 preset = 自身 `structureClass` || skeleton 样式（structure-resolve.ts:32-37）→ `resolveChildStructure(parentEff, preset)` 按父结构 available 表解析（不在 @tomind/layout，结构表在 `packages/style/src/structure-class.ts`）→ `delegationOf(eff)`（child-structure.ts:67-122）给出 11 种 `DelegableStructure` kind。`resolveStructures`（structure-resolve.ts:46-77）逐节点算 `eff/delegate` 两表，被委派的子树宿主**不再深入**（:68-72）——preset 缺失继承父结构，兜底 skeleton 会污染被委派子树（实测残差 91.9/185.7，:6-10）。

**「五个委派入口」= 近期 commit c61cf0d 的核心工作**：treetable/matrix/fishbone 这类**有 stop 格/cell 的宿主**，在 `delegationOf(eff)===null` 时 fallback「只放一个盒、不递归」⇒ **丢节点（n 造假）**——treetable 13/235、matrix 63/235（skeleton-delegate.ts:5-12 记录了被废弃的原因）。第六轮清了宿主侧三处，但「被委派方 = sided.horizontal / through.vertical / timeline.vertical / spreadsheet(.column) / fishbone」这五个生效结构 TM 没有子树入口，换人声明照旧丢；第七轮把五个 `layout*Subtree` 入口全部补齐（child-structure.ts:51-53 及 :97-119 各 case 注释；量化表见 tests/subtree-delegate-entries.test.ts:1-21，全部 n=235/235、Δ=0）。**每补一个入口都要回头看三处 stop 格 fallback**（child-structure.ts:58-60）。

**stop 格语义**（treetable-layout.ts:13-17）：SB `getBranchLayoutTreeInfo` 的 `stopFlag = 生效结构 !== 表格 targetStructure || shouldCollapse()`（实现 :488-489）。非 stop 格继续摊进同一张表（尺寸用 topicBounds）；stop 格=「一格塞一棵子树」，尺寸用子树 bb，由 `layoutDelegatedSubtree` 布局好交回（:17），单格宽/高取 `stopFlag ? bounds : topicBounds`（:253-260），stop 格不再往里递归排 item（:374）。⚠️ 唯一到不了 delegationOf 的是 map 系：`MAP_LIKE_STRUCTURES` 被 ATTACHED_EXPOSED 排除，attached 分支生效结构不可能是 map.*（child-structure.ts:54-56，声明无效对照组 n=235/235 Δ=0）。

## 5. 特殊节点布局语义

**callout**（map-layout.ts:89-101, 885-1070）：SB 里是一条正常 branchView，位置 = 父主题盒原点 + `model.position`；其 attached 子树按父结构 `getCalloutStructure` 定侧——basemap 系（中央主题）`position.x <= 0 ? LOGICLEFT : LOGICRIGHT`（**<=**，x=0 归左，:998-1005）；其余结构**继承父分支的侧**，与 position 符号无关（:993-996）。关键设计：callout 的 bb 在 SB 会并进父分支 `newBounds` → 影响父层 **Step g X 对齐**与 outward 子树高（:93-96, :485-486），所以子树必须在 bottom-up 阶段先在**局部帧**算好（`computeCalloutLocals` :1033，ox/oy=盒宽一半/originY + position :1063-1065），绝对定位到最终位置后再由 `placeAllCallouts` 后置遍历平移（:909）。旧实现两处 bug（内联调用拿临时 y=0 差 1532px、不布 callout 子树缺 18 节点）见 :902-907 与 tests/callout-subtree-layout.test.ts:11-23。SB 的 OldHitDetect 防重叠未移植，用 model.position（:1030-1031，已知差距）。

**summary**（summary-layout.ts）：挂在 `getSummaryChildren`，**在 attached 排完后**定位（map-layout.ts:1074-1107）；bracket 在范围子节点远侧，间距 `SUMMARY_PADDING_WITH_TOPIC = 40`（PADDING20+TOSUMMARY10+TORANGE10，summary-layout.ts:10, 118-127）；rangeStart/rangeEnd 圈定范围子节点，摘要盒 y 取范围包围盒中线。

**boundary**（boundary-padding.ts）：不占节点位，转化为**宿主给范围内子节点加的 outsidePadding**：`BOUNDARYGAP=10`、有标题时补 `BOUNDARY_TITLE_HEIGHT=floor(12×1.34)=16`（:13-15）；range 内全体补垂直于堆叠向的 gap，rangeStart/rangeEnd 各补朝父/背父的帽（LR 堆叠 :107-135，UD :111-155）；`range:'master'` 走 `computeMasterOutsidePadding` 补父自身（:165-184）。bb 展开公式 `x=-pad.left …`（:189-199）。map 宿主在 Step a 消费（map-layout.ts:675-679）。

**detached**（detached-placement.ts）：仅中央分支的 `children.detached`；侧向 = preset 优先，否则 `position.x < 0 ? left : right`（**严格 <**，x=0 归右，与 callout 的 `<=` 相反，:4-6 注释 + :58-63）；子树整棵 logic 布局（非 logic preset 是已知差距 :49-52），局部帧平移到「中央原点+position」（:69-105）；HitDetect 未移植，前提「放得足够远」时 SB 原样返回 model position（:18-21）。

## 6. map-layout.ts 深读（分侧逻辑）

- **calcNumRight 权重分侧**（:429-458）：权重 `getWeight = bb.height + 30`（SB `boundaryBounds.height + (PADDING/2)*3`，:389-393；PADDING=20 见 tests/snowbrush-layout-ref.ts:17）。累加过半点时比较「含本块 vs 不含本块」谁更接近 halfWeight 决定切 i 还是 i+1。⚠️ **权重源必须是子树布局完的 bb 高**（pass1 的 localBBMap / subtreeHeightMap，:547-549），「Σ 子节点盒高」近似对被委派子树会算错分侧点（234/235 节点错位、avgΔ 329，:379-388；回归 tests/map-host-xoffset-weight.test.ts）。
- **map.unbalanced 恒为 1**（:394-426）：SB 探针实测 `calcNumRight` 首次调用在 branchView 构造期、只挂 1 个子分支，结果被 `setUnBalancedInfoContent` 写回模型 ⇒ 无 right-number 扩展时**恒「1 右 N-1 左」**，与权重无关（:406-417）。`calcUnbalancedNumRight` 只信 `attrs.numRight`（解析层 right-number 扩展），否则返回 1（:422-426）。
- **三方向变体只差两处**（:47-53, 557-567）：clockwise 左侧 `.reverse()`、anticlockwise 右侧 reverse、map 不 reverse；`isUpToDown` **只**在单子特例消费（:796-804）。参考实现（简化无 boundary 版）在 tests/snowbrush-layout-ref.ts：getWeight :113、calcNumRight :124、calSidePos :224、getMinSumTopicSpacing :161（80/180/230 三常量 :22-24，也见 base-layout.ts:84-86）、runSnowbrushMapLayout :329。
- **间距**：fold 系线型 spacingMajor=`LINECOLPOS×3=39`+线尾补丁（:122-132），其余 spacingMajor+`getLineEndPatchGap`（箭头时 `lineWidth×4+16`，:367-375）；map 系不翻倍（翻倍仅 logic/org，:146-148）。
- **outward 扇出**（:201-230）：子数≥8 且总**子树高**>400 时 `0.15×(min(总高,800)-400)`，elbow 线型不外扩（:216-220）。
- **Step g**（base-layout.ts:205-235）：xOffset 是 branch 局部量（right=`-bb.x`、left=`bb.x+bb.w-盒宽`，对 `localBBMap` 同帧相减，:212-221）；普通分支取同侧 max，**表格类特殊分支（生效结构 ∈ TABLE_LIKE_STRUCTURE_LIST）用自身 xOffset 且不参与 max**（:187-196, 223-232）。

## 7. 隐坑清单

1. **两套原点帧**：NodeLayout 是「盒左上角」绝对坐标；SB 一切公式基于「shape 中心原点」，换算靠 `originY=shapeHeight/2`——有 labels 时盒高>shape 高，**绝不能用 height/2 当 originY**（map-layout.ts:60-68；subtree-delegate.ts:48）。localBBMap 的 bb 相对**盒左上角**、委派 bb 相对**原点**，交接要 `+w/2 / +originY`（map-layout.ts:708-715）与 `-originY`（:744-746）。
2. **两趟布局**：outward/calcNumRight 依赖子树 bb，第一趟拿不到 ⇒ map 布局整树跑两遍，callout 子树靠 ctx.subs 缓存跨趟复用（map-layout.ts:167-185）。改任何影响 bb 的代码都会同时改变 pass2 的分侧与扇出。
3. **Step g 的历史坑**：曾用「pass1 绝对 bb − pass2 绝对 x」，自由定位分支 Step f 才平移 ⇒ 每层叠 635px 假偏移（base-layout.ts:183-185；tests/free-position-layout.test.ts）。xOffset 只能同帧计算。
4. **测试坐标系≠浏览器坐标系**：setup.ts 把测量钉死在 charWidthFactor fallback，测试里的宽度与注入 measureText 的宿主不同；写锁值前先确认走的是哪条测量链路（§2）。
5. **padding 双源**：`DEFAULT_LAYOUT_OPTIONS.nodePadding` 只是四边全 0 时的兜底；有 styleEngine 时 padding 来自 margin（统一 margin 优先于分侧值）+borderWidth（map-layout.ts:264-307），`ResolvedStyle` 没有 margin 键、要回原始 `attrs.style.margin`（:276-279）。
6. **measureTextSize 的字号下限**：<12px 按 12 测再乘 ratio（layout-engine.ts:171-174），行高却用**原** fontSize floor（:191）——两边不是同一个 fontSize。
7. **命名陷阱**：注册名 `tree` = tree.right、`matrix` = spreadsheet、`timeline-vertical` = SB TREESIDED（timeline-vertical-sided-layout.ts:3）、`treetable-toptitle` 的注册名带连字符而结构类是 `treetable.toptitle`；fishbone 注册名是驼峰 `fishbone-leftHeaded`（与 structureClass 后缀一致），互转只看 default-layout-engine.ts:10-48 那张表。
8. **matrix 默认格宽 40 不是 120**：只在空 NULL_CELL 用到，非转置表被 head 撑住看不出，转置表（spreadsheet.column）它是第 0 列宽的决定项，写错整表右移 80（matrix.ts:15-23）。
9. **skeleton-delegate.ts 已废弃**：无内部调用方，新代码一律 `resolveStructures + delegationOf + layoutDelegatedSubtree`，用旧模块会复现四条 n 造假（skeleton-delegate.ts:5-12）。
10. **eff 解析必须过父结构 available 表**：节点自带 structureClass 不等于生效（preset 不是一律生效，commit 652c668；structure-resolve.ts:64 的 `resolveChildStructure` 返回 null 时继承父）。map 宿主的 eff==logic.同侧时**不委派**——宿主本身就走那套，委派反而绕开 outsidePadding/callout/summary（map-layout.ts:686-688, 699）。
11. **branchHeight ≠ 盒高**：layoutNode 完成后被改写为子树 bb.height（map-layout.ts:630-632），下游连线按它画；叶子/折叠才是盒高（:514）。
12. **折叠语义**：`isCollapsed` 的子树 bb=自身盒（:511-516），但 detached/callout 的后置遍历仍会 walk attached——walkAttachedForCallouts 对折叠节点 return（:981），placeAllCallouts 对未折叠节点才递归。

## 总结（≤200字）

layout 包是「SB 算法逐条移植层」：LayoutEngine 按 structureClass 表路由 26 个注册算法，map 主算法用两趟 bottom-up + Step a–g 步骤机复刻 basemap.calSidePos。子树委系统一契约（child 原点为 0、bb=boundaryBounds）已消灭全部「stop 格只放一个盒」的 n 造假（第七轮补齐五入口，探针 235/235、Δ=0）。测试经 setup.ts 钉死 charWidthFactor 测宽保证锁值跨平台确定。最大隐坑是双坐标帧（盒左上角 vs shape 中心 +originY）、两趟布局、map.unbalanced 分侧恒 1 与表格类特殊分支的 X 对齐分流。
