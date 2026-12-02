# Tomind 架构文档（现状版）

> tomind = Snowbrush（XMind 桌面版内部代号）渲染/编辑引擎的 TS 重写。
> 本文是**现状综述**（2026-12），取代 2026-07 的 API 罗列版（git 历史可查）。
> 每个机制都给了 `文件:行号` 锚点；逐行级深读见 [internals/](internals/)，
> 工程纪律（SB 对齐方法论、测宽铁律）见 [../AGENTS.md](../AGENTS.md)。

---

## 1. 一句话数据流

```
.xmind(ZIP) ──parseXMind──▶ ModelTree ──modelToNodeDesc──▶ NodeDesc 树（六槽 children）
                                                              │  buildTree
                                                              ▼
   SheetState（不可变） ◀── apply(Transaction{Steps→Transform}) ── editor/commands/扩展
        │ analyzeSteps → DirtyFlag 位图
        ▼
   ViewDesc 树（脏驱动 updateNodeRecursive）──getLeaferStyle──▶ LeaferJS 画布
        ▲
   LayoutEngine.compute（每次 state 变更全量重算，坐标写 attrs.x/y）
```

四层事务链：**Step**（语义意图，`packages/state/src/step.ts:24-140`）→ **Transform**（可组合几何变更，
只写 attached 通道）→ **Transaction**（Transform+Selection+Meta+可插拔插件 `appendTransaction`）→
**SheetState.apply** 产出新不可变状态。重画**不以 history 为依据**，只以 `analyzeSteps` 推出的
DirtyFlag 位图 + doc 实际 diff 为依据（`docs/EVENT_SYSTEM.md` 的原则在现架构的落地）。

技术栈不变：LeaferJS 2.x 渲染 / 自研 ProseMirror 风格状态 / Tiptap 风格扩展 / Vite+pnpm+Turbo /
Vitest（Playwright E2E 尚未启用，`.pw.test.ts` 仅 vitest exclude 预留）。

## 2. 包分层（22 包 monorepo）

| 层 | 包 | 一句话 |
|----|----|--------|
| 类型 | `schema` | NodeDesc / SelectionState / Viewport，全仓共用词汇 |
| 状态 | `state` | ProseMirror 风格四层事务 + Plugin 系统（proseMirrorPlugins 直通） |
| 渲染 | `view` | ViewDesc/NodeViewDesc/PartViewDesc + dirty 路由 + renderers |
| 布局 | `layout` | LayoutEngine + 26 算法注册 + map 主算法 + 子树委派 |
| 样式 | `style` | StyleEngine 十步级联、COLOR/SKELETON 双色表、structure-class |
| 格式 | `formats` | XMind/FreeMind/OPML/MD/Lighten/MindNode/MindManager ↔ ModelTree |
| 扩展 | `extension` / `extensions` | 框架（Tiptap 风格）/ 51 个具体扩展 + theme-data |
| 编辑 | `editor` / `commands` / `plugins` | SheetEditor、WorkbookEditor、CommandChain、history |
| 资源 | `xap` / `assets` | 宿主注入的资源契约 / 内置静态资源表 |
| 门面 | `core` / `startkits/vanilla` / `apps/*` | 统一 re-export / 预装包 / 宿主示例 |

依赖严格单向（低层不 import 上层）；已知例外：`formats/model-to-node.ts` 因不能 import style，
自带 calloutLineClass 分派拷贝——改一边必须同步另一边。

## 3. 数据模型：六槽 NodeDesc

节点 children 有六个通道：`attached / callout / detached / summary / boundary / relationship`
（`packages/formats/src/xmind.ts:48-56`）。三种形态：

- **callout / detached**：完整子树，解析走全递归（历史大坑：曾被解析层整棵丢弃，
  `model-to-node.ts:170-184` 注释有节点数对账）。
- **summary / boundary**：轻量 range 节点（title+rangeStart/rangeEnd），测试锁死
  （`tests/formats.test.ts:122`）。
- 类型判定三路兜底：`node.type` → `attrs.topicType` → 父槽位归属（`style/classify.ts:36-61`），
  全为让样式类名对齐 SB `getSuggestedClassName`。
- 不可变、无 parent 引用（pos 定位）、无 depth（遍历算）——沿用旧设计。

## 4. 布局引擎

- **入口**：`LayoutEngine.compute` → structureClass 路由表（`default-layout-engine.ts:10-56`，
  不支持的结构回退 logic-right）→ 具体算法 `layout()` → 引擎级 detached 落位。
- **map 主算法**：两趟 bottom-up + Step a–g 步骤机（outsidePadding → 临时帧递归 → 读 bb →
  双约束 Y 递推 → realign → shiftSubtree → X offset 对齐），`map-layout.ts`(1140 行) 全解在
  [internals/01](internals/01-layout-internals.md)。
- **子树委派契约**：宿主算法在格子里"停"住并委派子树时，统一契约 = 接收节点 children 原点 `(0,0)`、
  返回 bb 与 SB `boundaryBounds` 同形。五个委派入口（sided.horizontal / through.vertical /
  timeline.vertical / spreadsheet(.column) / fishbone）修掉了 treetable/matrix/fishbone 宿主
  "只放一个盒不递归"的 n 造假路径（235/235 归位）。
- **测宽**：measureText → canvas → `charWidthFactor(0.8)` 三级链路（`layout-engine.ts:157-223`）；
  测试环境强制 fallback（见 AGENTS.md 铁律二）。
- 坐标帧：Leafer 节点 (x,y) 相对父 (0,0)；盒用左上角、shape 用中心/originY——跨层对值先确认帧。

## 5. 渲染管线与脏路由

`updateNodeRecursive` 按 DirtyFlag 位图（CONTENT/SIZE/LAYOUT/STYLE/CONNECTION/CHILDREN 六级）
逐节点消费。**现状短板**：SIZE/LAYOUT/CONNECTION/CHILDREN 四级无消费者
（`view/src/node-view-desc.ts:145-160`），布局每次全量重算，"增量渲染"只对 STYLE/CONTENT 成立。
这既是已知债，也是"布局全量重算"的兜底理由——小改勿贸然接 SIZE 消费者，会引爆整套锁值。

NodeViewDesc 24 个实现 + PartViewDesc 6 个（topic/relationship/boundary/summary/collapse/
numbering/topicTitle/information/label/image/indicator/mathjax/selectBox/resizeBox/fishbone×2/
matrixCell/treeTableCell/connection/legend/marker…），注册走 `addNodeView()`，禁硬编码。

## 6. 样式与主题

- **双色表**：`COLOR_KEYS`(28) / `SKELETON_KEYS`(15)（`style-keys.ts:10-59`）驱动
  「骨架主题 vs 颜色主题」分治合并；merge 规则：骨架只许 `fillColor:'none'`、色表只走
  COLOR_KEYS 且不得覆盖 skeleton 的 none 填充、优先级 color > skeleton > base
  （`style-engine.ts:1422-1462`）。
- **computeStyle 十步级联**（`style-engine.ts:451`）：Default → Theme+levelN → treetable 结构覆盖 →
  compact/loose → 多行彩线 → 父继承（calloutShapeClass 防泄漏 + protected 键逆序链）→
  smart colors（孤儿分支从 lineColor 派生）→ 特殊值（inherit/initial/none）→
  Sheet/UserClass/UserStyle → `$VAR$` 替换 + normalizeClassName。
- **数据**：235 色彩 + 43 骨架预设在 `extensions/src/theme-data.ts`（31786 行自动生成，勿手编）。
- XMind URI 类名剥 5 前缀（`style-converter.ts:399-422`），宿主加载 XMind 主题三步曲在
  `apps/demo/src/main.ts:71-107`（setup 后 / 遍历 properties / refreshStyles）。

## 7. 扩展系统

`createExtension` 可注册面：commands、快捷键（新旧两种风格）、**addLayout（布局算法）**、
**addNodeView**、onCreate/onDOMMount/storage、query 请求-响应。`ExtensionManager.setup` 单一路径
初始化（`extension-manager.ts:144-192`）。陷阱：setup 后 `register` 会重跑 onCreate——history 扩展
借 onCreate 清 undo 历史，运行期动态注册会清空用户 undo。

事件系统沿用：ViewEvent{type,targetId,position,修饰键,preventDefault/stopPropagation}，
Leafer 映射 tap/doubletap/righttap/pointer*，沿 ViewDesc 树冒泡。

## 8. 格式层保真度现状

| 方向 | 状态 |
|------|------|
| XMind 导入 | 保真基线高（六槽/markers/image 七细节/notes 双轨/unbalanced/skeletonStructure 全收）；仅支持新版 content.json，XMind 8 content.xml 无兼容 |
| XMind 导出 | **最大缺口**：丢 style/主题/五特殊槽/position，单 sheet、无 round-trip 测试、无调用方（`xmind.ts:523-602`） |
| 其余 7 格式 | 只保 标题/备注/链接/折叠/标签 五件套，round-trip 不保样式（矩阵见 internals/03 §2） |

## 9. 测试体系（402 用例的安全网怎么读）

- 41 个测试文件按"回归锁"组织：每个锁的注释写明 SB 来源与事故 commit；
  生态地图与演进时间线在 [internals/04](internals/04-testing-methodology.md)。
- `tests/snowbrush-layout-ref.ts` 不被任何测试引用，是双实现互搏手动工具
  （`scripts/compare-layout.ts`）的基准（见 AGENTS.md 铁律一）。
- 外部量尺 fixture（render-compare 工程）不在本仓，仓内改动只依赖合成锁。

## 10. 已知 bug / 待办速查

见 [../AGENTS.md 已知 bug 清单](../AGENTS.md)（redo 死代码、DirtyFlag 四级闲置、导出降保真、
map/timeline-sided 无锁等）与 `docs/TODO.md`（P2 的 ~375 处 `as`、P3 的 12 项布局对齐验证）。

## 11. 与旧架构（snowbrush-render）对比

| 维度 | 旧（Backbone 时代） | 现在 |
|------|--------------------|------|
| 依赖 | Backbone/jQuery/underscore/SVG.js/MobX | leafer-ui、mitt |
| 状态 | 可变 Model + Backbone.Events | 不可变 SheetState + 四层事务 |
| 视图 | Backbone.View + SVG | LeaferJS + ViewDesc 脏驱动 |
| 扩展 | 15 模块硬编码 | Tiptap 风格 Extension（51 个） |
| 类型 | 1,450 处 `any` | strict，新增 `as` 禁 |
| 布局 | 43 结构耦合 | 26 注册算法 + 委派契约 |

旧架构细节见 [CODEMAP.md](CODEMAP.md)（已标 deprecated）。

## 12. 开发规范（沿用有效条款）

- 新功能一律走 Extension（addNodeView/addCommands/ctx.emit 通信），禁硬编码注册
- 禁在 NodeDesc 加 parent 引用；禁改存储格式
- `sheet-editor.ts` 禁硬编码 NodeView 注册
