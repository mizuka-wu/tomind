# TODO — 已知问题与待办事项

> 基于 2026-07-29 全面 Code Review 生成，2026-08-24 更新。按优先级排列。

---

## ✅ 已完成

### P0 — 严重 Bug（已修复）
- [x] CopyPasteExtension 快捷键死代码
- [x] topic.edit 命令签名错误
- [x] selection.selectAll 子节点遍历 Bug
- [x] RemoveNodeStep.invert() 生成损坏节点
- [x] dirty-analysis removeNode 步骤不标脏
- [x] viewport setupViewportInteractions() 空桩
- [x] context-menu 事件绑定未注册
- [x] Transform.filter/map 不重新计算 doc
- [x] SheetEditor._workbookEditor: any

### 布局系统重写（2026-08-24）
- [x] **P0: 自适应 spacingMinor** — 对齐 snowbrush getMinSumTopicSpacing
- [x] **P0: 权重平衡左右分配** — 对齐 snowbrush calcNumRight
- [x] **P1: 扇形外扩** — 子节点≥8个时自动撑开（calcOutwardDistance）
- [x] **P1: X offset 子树对齐** — 对齐 snowbrush getMapOfXOffSetByBranchIndex
- [x] **P2: mapAnticlockwise 变体** — 前 N 个子节点在左侧
- [x] **P2: mapUnbalanced 变体** — 支持 attrs.numRight 手动分割点
- [x] **公共模块提取** — layout-utils.ts（7 个共享函数 + measureSimpleNode/Subtree）
- [x] **布局工具函数抽取** — 消除 12 个文件中的重复代码（净减 ~600 行）

### 架构改善（2026-08-24）
- [x] `exchangeSibling()` 完全空实现 — 已实现兄弟节点交换逻辑
- [x] `WorkbookState.renameSheet()` 空操作 — 已实现重命名逻辑
- [x] SheetState.findParent() O(n²) 性能 — 已维护 parentMap 缓存
- [x] NodeViewDesc 静态依赖注入反模式 — 已改为构造函数注入
- [x] Renderer 封装被破坏 — 已暴露公共 API
- [x] `matrix.ts` 类型系统完全缺失 — 已重建类型系统
- [x] `RelationshipRenderer.render()` 未实际渲染曲线 — 已实现曲线渲染
- [x] `ViewDesc.emit()` 事件冒泡无终止机制 — 已实现 stopPropagation
- [x] `PartViewDesc.update()` 浅比较不可靠 — 已改为深比较
- [x] `WorkbookEditor.createExtensionContext()` 命令注册委托不稳定 — 已修复
- [x] `ExtensionManager.setup()` 与 `setupExtension()` 快捷键处理不一致 — 已统一
- [x] `collapse.ts` 通过 `(tr2 as any).doc = newDoc` 绕过事务变更追踪 — 已修复
- [x] NodeViewDesc 静态注入 → 构造函数注入 — 已完成
- [x] Renderer 公共 API — 已暴露 `getPathRect()`/`getCircleFill()` 等方法

### 功能实现（2026-08-01 ~ 08-23）
- [x] 25+ topic shapes + 16 link styles + 13 boundary shapes + 10 arrow types
- [x] Numbering 功能（NumberingPlugin + NumberingExtension）
- [x] colord 替代 tinycolor2
- [x] Part-Aware Layout 系统（cell-layout + part-measure + part-cell-builder + part-node-size）
- [x] ImageData 扩展对齐 snowbrush（7 个新属性）
- [x] Note 富文本渲染（realHTML 格式）
- [x] Comments 功能（CommentData + CommentsExtension）
- [x] Labels 流式布局 + tooltip + 去重 + 溢出 "N+"
- [x] Legend 图例渲染器
- [x] handDrawnEllipse 形状
- [x] 括号/引号形状（8 个）
- [x] 所有 PartView 通过 Extension 注册（5 个 Extension）

---

## ✅ Vana 差距 P0 连打（2026-12-07）
- [x] **P0-1 多画布标签栏**：sheet.add/setActive/remove/next/prev + SheetBarUI(demo) + Cmd+Alt+N / Shift+Cmd+[]（s15 e2e；addSheet 运行时补 renderInitial）
- [x] **P0-2 导出插件化**：ExportExtension——markdown/opml/freeplane/tree 零 DOM（headless query 面新增，node 直用）；image 走 leafer 原生 export（scale/width/height/padding/fill），Cmd+Shift+P PNG；**不做菜单**（用户定向：能力在插件，宿主决定入口）。Node 图像渲染 = 宿主注册 getLeaferApp（@leafer/node 2.3.4 可用）
- [x] P0-3 超链接编辑 Cmd+K：对话框+落库+回显+undo（s16）；**闭环补全（2026-12-07）**：
  part 元素级 tap 桥（syncParts 代桥，PartViewDesc 无 ctx）→ link 扩展 window.open；
  图标换真链环 glyph（旧 16×16 蓝方块占位废弃）；有链图标 cursor pointer；
  右键菜单 打开/编辑(⌘K)/删除链接
- [x] P0-4 插入本地图片 Shift+Cmd+I：image.openPicker 文件选择→dataURL 落库（s17）
- 顺带修：viewport.moveDelta 缺参 NaN 防御（undefined 混入 viewport 全树坐标炸掉）

## 🔴 P0 — 当前阻塞

无

---

## 🟡 P1 — 中等问题

### State 层
- [x] **Transaction.docChanged** — 正确行为：selection/viewport 变更不算 doc 变更（对齐 ProseMirror）
- [x] **Transaction 组合重构** — 从 extends Transform 改为持有 Transform 实例（组合优于继承），消除 `_meta` 私有字段访问

### View 层

无（全部已完成）

### Layout 层
- [x] **部分布局忽略 StyleEngine 间距覆盖** — fishbone/logic/org-chart/timeline 已接入 styleEngine spacingMajor/spacingMinor
- [x] **其他布局的 part-aware 测量** — logic/org-chart/fishbone 已接入 part-aware 测量
- [x] **measureTextSize 可配置** — LayoutOptions 添加 fontFamily/fontWeight，支持中英文混合宽度

### Extension 层
- [x] **`selection.ts` 模块级缓存变量** — `cachedLayoutResult`/`cachedLayoutState` 多 Sheet 场景下共享缓存（已修复：改为每次重新计算）

无（除 selection.ts 已标记外，其余已完成）

---

## 🟢 P2 — `as` 断言清理（项目规范禁止）

实测基线 **226** 处（375+ 系早期误计）。2026-12-08 四批清理后剩 **142**，全部为收敛型窄桥接或合理豁免（Proxy、DOM 收窄、泛型 invariant 注册桥）；`as any` 全仓仅 1 处。纪律已入 AGENTS.md（禁 as any、单点窄接口模式、typecheck --force）。

| 包 | 违规数 | 高频模式 |
|----|--------|----------|
| `packages/schema/` | ~5 | `attrs.attributeTitle as ...` |
| `packages/state/` | ~16 | `transform['_meta'] as Map`（9处） |
| `packages/commands/` | ~2 | `(cmd as { name: string }).name = name` |
| `packages/view/` | ~40+ | `(this as any)._contentGroup`、双断言访问 Renderer |
| `packages/layout/` | ~19 | `node.attrs.style as Record<string, unknown>` |
| `packages/extensions/` | ~270 | `state as SheetState`（几乎所有命令） |
| `packages/extension/` | ~15 | — |
| `packages/editor/` | ~18 | `_workbookEditor: any` |

**重点消除清单：**
1. `Transaction` 中 9 处 `transform['_meta']` — 在 Transform 中添加 `get meta()` getter
2. `ExtensionContext.getState()` 返回 `unknown` — 泛型化 state 类型
3. `NodeViewDesc` 双断言访问 Renderer — Renderer 暴露公共 API
4. `matrix.ts` 全文件 `any` — 重建类型系统

---

## 🟢 P3 — 布局算法 TODO

每个布局文件中的 TODO 为与原生效果对齐的验证项：

| 文件 | TODO 数 | 内容 |
|------|---------|------|
| `tree-layout.ts` | 3 | 间距/偏移对齐；折叠 branchHeight 验证；summary/boundary 联动 |
| `fishbone-layout.ts` | 2 | 斜线角度/间距对齐；leftHeaded/rightHeaded 对称性 |
| `logic-layout.ts` | 2 | 间距对齐；子分支垂直堆叠间距验证 |
| `org-chart-layout.ts` | 2 | down/up 对齐；多层嵌套水平居中验证 |
| `timeline-layout.ts` | 2 | 交替排列验证；时间线轴线偏移量 |
| `map-layout.ts` | 0 | ✅ 全部完成 |
| `matrix-layout.ts` | 1 | 行列对齐验证 |

---

## 🟢 P4 — 架构改善

- [x] **Transaction 继承 Transform → 组合** — 已改为持有 Transform 实例，`_meta` 私有字段问题消除
- [x] **ExtensionContext 泛型化 state** — `getState<T>()` 已实现，消除 10 处 `as` 断言
- [x] **`TopicData` 旧类型清理** — 已删除 TopicData 及 6 个关联迁移用类型（MarkerData/LabelData/ImageData/MathJaxData/NoteData/LinkData）

---

## 📋 Review 修改记录

| 日期 | 修改 | 文件 |
|------|------|------|
| 2026-07-29 | CopyPasteExtension 添加 addKeyboardShortcuts | `copy-paste.ts` |
| 2026-07-29 | topic.edit 命令签名修复 | `edit-bridge.ts` |
| 2026-07-29 | selection.selectAll 遍历修复 | `selection.ts` |
| 2026-07-29 | dirty-analysis removeNode 标脏 | `dirty-analysis.ts` |
| 2026-07-29 | RemoveNodeStep.invert() 保存被删节点 | `step.ts` |
| 2026-07-29 | Transform.filter/map 重新计算 doc | `transform.ts` |
| 2026-07-29 | viewport setupViewportInteractions 接入事件 | `viewport.ts` |
| 2026-07-29 | context-menu 事件注册 | `context-menu.ts` |
| 2026-07-29 | SheetEditor._workbookEditor 类型修复 + getContainer 事件 | `sheet-editor.ts` |
| 2026-08-24 | Map 布局系统重写（P0/P1/P2） | `map-layout.ts` |
| 2026-08-24 | 公共模块 layout-utils.ts 提取 | `layout-utils.ts` + 14 files |

## WebMCP 驱动在线 Demo ✅ 已落地（2026-12-07，见 docs/webmcp.md + tests/s18-webmcp.pw.test.ts）
以下为原草案：
- 目标：给 apps/demo 挂 WebMCP（navigator.modelContext / MCP browser 通道），把 workbook 命令层
  （executeCommand + 读 state）暴露成 MCP tools，让 agent 直接操控在线 mind 做同步回归测试。
- 现成料：命令面已是字符串名+JSON 参数（command catalog 即 tool schema 素材）；demo 页挂 window.__tomind 已有。
- 步骤草图：demo 页注册 modelContext tools（execute_command/get_state/set_doc/screenshot）→ 测试侧用
  WebMCP 兼容客户端连在线 Pages demo → 与本地 Playwright 套件双轨。
