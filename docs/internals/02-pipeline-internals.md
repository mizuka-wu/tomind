# tomind 数据管线解剖：schema / state / view / editor / commands / plugins / core

> 面向 AI 编码代理的架构笔记。仓库：/Users/wuyiwei/Projects/tomind（pnpm+turbo monorepo，@tomind/* scope）。
> 所有锚点为 `文件:行号`（基于 2026-12 当前 HEAD，只读勘察，未改任何仓库文件）。

## 0. 包依赖总览

`@tomind/core` 只是向后兼容的 re-export 聚合包，无逻辑（`packages/core/src/index.ts:20-30`）。依赖方向大致是：
`schema ← state ← {plugins, commands, layout, style} ← view ← editor ← apps`。
state 层不依赖 view/editor（`packages/state/src/index.ts` 全量导出可证）；editor 是唯一把 state、view、commands、extension、plugins 全部装配起来的地方（`packages/editor/src/sheet-editor.ts:17-44`）。

## 1. 核心数据类型（packages/schema）

### 1.1 NodeDesc —— 多通道 children 树

`NodeDesc = { id, type, attrs, children }`，无 depth、无 parent、无 marks——位置关系全部靠遍历推导（`packages/schema/src/types.ts:1-27`）。关键设计：`children` 不是数组，而是 **Record<slot名, NodeDesc[]> 的多通道结构**（types.ts:19-26），实际存在的槽位（从 XMind 导入器归纳）：

- `attached`：常规子主题（主通道，`packages/formats/src/model-to-node.ts:128`）
- `callout`：标注，**type 仍是被展开成完整 topic 结构**的正常分支（可带自己的 attached 子树），`model-to-node.ts:131,173-177`
- `detached`：自由主题，同样展开为完整分支结构，`model-to-node.ts:134,179-182`
- `summary` / `boundary`：**轻量节点**，只保留 title/rangeStart/rangeEnd/style/position，`children: {}`（`model-to-node.ts:183-191`）
- `relationship`：贝塞尔连线节点，attrs 携带 sourceId/targetId/controlPoints（types.ts:127-137），挂在根节点 `children.relationship`（model-to-node.ts:97 注释）

callout/detached 早期被当轻量节点处理导致整棵子树丢失（SB 244 节点只解析出 235），修复注释在 `model-to-node.ts:169-182` 与 `packages/editor/src/sheet-editor.ts:80-88`——两处都强调「不注册/不展开 → 递归被跳过 → 整棵子树一个元素都不画」。

类型收窄接口 `TopicNodeDesc/RelationshipNodeDesc/BoundaryNodeDesc/SummaryNodeDesc` 在 types.ts:111-174。**偏差警告**：schema 声称 boundary/summary 用 `topicIds: string[]`（types.ts:155,170），但导入器实际产出 `rangeStart/rangeEnd`（model-to-node.ts:186-188），两者不一致，别信 typed interface。

`NodeRole`（root/central/main/sub/floating/callout/...）不是存储字段，而是 `SheetState.resolveRole()` 沿 parentMap 现场推理（types.ts:92-102；`packages/state/src/sheet-state.ts:108-133`）。

### 1.2 SelectionState 与 Viewport

- `SelectionState = { elements: SelectionElement[], options? }`，element 是 `{id, type: 'topic'|'relationship'|'boundary'|'summary'}`，options 支持 `append`（多选追加）与 `range`（范围选）（types.ts:46-65）。
- `Viewport = { x, y, zoom }`（types.ts:72-76），是 SheetState 的一等公民（见 §2.4），但渲染端实际把它翻译为 LeaferJS `app.tree` 的 x/y/scale（`sheet-editor.ts:792-806`）。

## 2. 事务链：Step → Transform → Transaction → SheetState（packages/state）

严格仿 ProseMirror 四层，全部不可变：

### 2.1 Step（`packages/state/src/step.ts`）

5 种 StepType：3 个 Doc Step（insertNode/removeNode/updateNode，修改 NodeDesc 树）+ 2 个 Meta Step（setSelection/setViewport，`apply()` 直接原样返回 doc）（step.ts:19,30-32,285-286,319-320）。树操作是三个纯函数 `replaceNodeInTree/findNodeById/removeNodeFromTree`（step.ts:60-126）——**每次都是 O(N) 全树重建路径拷贝，没有 pos/index 寻址**。`InsertNodeStep` 只会插进 `attached` 通道（step.ts:131-157），**没有任何 Step 能改 callout/summary/boundary/relationship 通道**——结构的增量编辑能力目前只覆盖主通道。

坑：`RemoveNodeStep` 违背「Step 不可变」——`apply()` 把被删节点快照写进私有字段 `_deletedNode` 供 `invert()` 用（step.ts:197-217），且 `toJSON()` 不序列化快照（step.ts:226-231），序列化往返后 undo 只能 fallback 到空壳节点（step.ts:218-224）。同一 Step 实例 apply 两次会污染快照。

### 2.2 Transform（`transform.ts`）

持有 `(doc, steps, docs, meta)`，`docs[i]` 是第 i 步后的中间快照（transform.ts:21-37）。`append` 逐步 apply 累积（44-59）；`filter/map` 都**从 docs[0] 重放**（64-101）；meta 是 `Map<string, unknown>` 键值总线（106-124）；便捷层 insertNode/deleteNode/moveNode/exchangeSibling/setAttrs/setSelection/setViewport（131-217）——其中 moveNode 是 remove+insert 两步拼的，注释自认「简化实现」（145-154）。`invert(doc)` = steps 逆序逐个 `invert()`（223-226）。

### 2.3 Transaction（`transaction.ts`）

**has-a 组合** Transform，不继承（transaction.ts:4,26）。附加业务上下文：`before: SheetState|null` 快照、`docChanged`（按 stepType 是否为三种 Doc Step 判定，43-47）、`time`、`source`。所有链式方法经 `fromTransform` 重建（205-220）。`before` 字段目前没有任何消费者（grep 无引用），是死重。

### 2.4 SheetState（`sheet-state.ts`）

字段：doc、`_nodeMap`（id→NodeDesc）、`_parentMap`、selection、viewport、decorations、plugins、`_pluginStates`（sheet-state.ts:56-63）。`apply(tr)` 流程（200-246）：

1. 依次过 plugin `filterTransaction`，任一拒绝则整 tr 作废（201-206）；
2. 逐 plugin 调 `state.apply` 迁移插件状态（208-220）；
3. **每次 apply 全树重走一遍重建 nodeMap/parentMap**（223, 296-312）；
4. 扫描 steps 提取最后的 SetSelectionStep/SetViewportStep 更新 selection/viewport（225-234）——即 Meta Step 的真实生效点在 State.apply，而不是 Step.apply；
5. decorations 原样透传，只能靠 `setDecorations()` 显式换（244,251-262）。

插件协议是 ProseMirror 式 `Plugin<T> = { key: PluginKey<T>, state?: {init, apply}, filterTransaction? }`（44-51），`field(key)` 取插件状态（187-193）。

### 2.5 undo/redo（packages/plugins + packages/extensions）

- `HistoryState` 是 `PluginState`，`apply` 把非 undo/redo 事务压 undo 栈、清 redo 栈、maxDepth 截断（`packages/plugins/src/history.ts:50-65`）；
- `createUndoTransaction` 取栈顶 `invert()` 后打上 `meta history='undo'`（144-150），`createRedoTransaction` 取 redo 栈顶原事务打 `history='redo'`（157-162）；
- 键盘接线在 `packages/extensions/src/history.ts`：注册 `history.undo/history.redo` 命令 + Mod-z / Mod-Shift-z（extensions/src/history.ts:1-16,51-77），plugin key 全局单例（extensions/src/history.ts:29）。

**结构性 bug**：undo 事务应用时 `HistoryState.apply` 对 `history=undo` 直接 `return this`（plugins/src/history.ts:52-54），**既不把被撤销事务弹出 undo 栈，也不压入 redo 栈**（全仓 grep：undoStack/redoStack 除该类外零引用）。后果：连续 undo 会对同一事务反复求逆（doc 在 A↔B 震荡）；redoStack 永远为空 → `canRedo` 恒 false → redo 整体是死代码。另外 dispatch 进来的**每个** tr 都入栈，包括 viewport/selection 的 Meta-Step 事务，平移画布也会污染 undo 栈。

### 2.6 其他 state 件

- `DecorationSet`：widget/node/inline 三类装饰，非破坏性渲染注入（`packages/state/src/decoration.ts`，导出见 state/src/index.ts:21-33）；`addAll` 是纯 append，不清旧（decoration.ts:173-175）。
- `numbering-plugin`：每次 apply **全树重算编号文本**（`packages/state/src/numbering-plugin.ts:1-12,44+`），headless 场景由 `createHeadlessSheetState` 显式带上内建插件并空事务初始化（`packages/state/src/headless.ts:24-50`）。
- `WorkbookState`/`WorkbookTransaction` 存在于 state 包（state/src/index.ts:55-58），但 **editor 层完全没用它们**——WorkbookEditor 只是 `Map<string, SheetEditor>`（见 §4），WorkbookTransaction 是孤儿接口（workbook-transaction.ts:39-49）。

## 3. 增量渲染：DirtyFlag 六级（packages/view + editor）

### 3.1 六级定义

bitmask，定义在 `packages/view/src/view-desc.ts:28-37`：

| 级 | bit | 语义 |
|---|---|---|
| CONTENT | 1<<0 | 内容（标题文本等） |
| SIZE | 1<<1 | 尺寸 |
| LAYOUT | 1<<2 | 布局位置 |
| STYLE | 1<<3 | 样式 |
| CONNECTION | 1<<4 | 连接线 |
| CHILDREN | 1<<5 | 子节点集合 |

外加 CLEAN=0 与 ALL=全集。初始 `_dirty = ALL`（view-desc.ts:55）。

### 3.2 触发链路

`SheetEditor.dispatch → state.apply → updateState → updateDocView(tr)`：有 tr 就 `analyzeSteps(tr.steps)` 推理标脏（`packages/editor/src/sheet-editor.ts:653-674`）。映射规则（`packages/view/src/dirty-analysis.ts:47-134`）：

- `UpdateNodeStep`：`title`→CONTENT|SIZE（110行）；`collapsed`→LAYOUT|SIZE|CHILDREN（113行）；`class`→STYLE（119行）；`style` 子属性细分——spacingMajor/Minor→+LAYOUT，margin*→+SIZE（18-28,148-171）；其余一律 STYLE（127-129）；`compactLayoutModeLevel` 变化 → **globalDirty 全树 markAllDirty(STYLE|LAYOUT|SIZE)**（57-66）。
- `InsertNodeStep`：新节点 ALL、父节点 CHILDREN（71-76）。
- `RemoveNodeStep`：被删 id 标 ALL（77-84）——但它已不在 ViewDesc 树里，`findById` 必然 miss（sheet-editor.ts:667-671），等于没标。
- Meta Step 不标脏（dirty-analysis.ts:85）。

手动入口：`switchLayout` markAllDirty(LAYOUT)、`refreshStyles` markAllDirty(STYLE|CONTENT|LAYOUT)（sheet-editor.ts:824-850）。

`markDirty` 有两个自动传播：CONTENT|SIZE 脏 → 父节点 SIZE|LAYOUT；自己从 CLEAN 变脏 → 父节点 CHILDREN（view-desc.ts:112-126）。

### 3.3 Renderers 如何消费 —— 名不副实的「增量」

`NodeViewDesc.update()` 只消费两级：`isDirty(STYLE)→updateStyle()`、`isDirty(CONTENT)→updateContent()`，然后无条件 `clearDirty()`（`packages/view/src/node-view-desc.ts:135-161`）。**全仓 grep 证实 SIZE/LAYOUT/CONNECTION/CHILDREN 没有任何 isDirty 消费者**——标了也被 clearDirty 抹掉。真实机制是：

1. 每次 updateState **无条件全量重算布局** `layoutEngine.compute(state)` 并缓存（sheet-editor.ts:300-302）；
2. `updateChildrenViews` 无视脏标记，对 children 做 O(N) 全 diff（复用/重建/移除/调序）（sheet-editor.ts:686-764）；
3. 每个被 update 的 NodeViewDesc 重建自己的 LeaferJS 元素内容（TopicRenderer/RelationshipRenderer/... 每节点内部全量重画）。

所以实际粒度 = 「样式/内容按节点重画 + 布局全量重算」，DirtyFlag 目前只对 STYLE/CONTENT 有节流意义，且 `updateContent()` 在多个子类里就是再调一遍 `updateStyle()`（node-view-desc.ts:512-515,666,809…）。

## 4. 编辑器装配：SheetEditor / WorkbookEditor（packages/editor）

### 4.1 SheetEditor（sheet-editor.ts，1033 行）

一个 SheetEditor = 一个 LeaferJS App + 一棵 ViewDesc 树 + 一份 SheetState。构造顺序即生命周期契约（sheet-editor.ts:167-238）：

1. `new App({view: dom})` + `ScrollBar`（189-195）；
2. 建可变 `ViewContext {styleEngine, layoutEngine, state, eventEmitter, widgetViewFactory}`（197-206）——**ctx.state 随每次 updateState 手动同步**（298-309）；
3. `commands` Proxy、ExtensionManager、ViewPluginManager（208-215）；
4. 注册 extensions；**registerQueryHandler('getContainer') 必须先于 setupExtensions**（224-225 有注释教训）；
5. `setupExtensions()` 必须先于 `createDocView()`，否则扩展注册的 NodeView 类拿不到（227-231）；
6. standalone 模式**不在构造器里初始渲染**，由外部调 `renderInitial()`（233-234；WorkbookEditor.setup 统一调）。`renderInitial` 里先补 compute 布局再递归 `initialRender` 触发 lazy element，并把 viewport 对准根节点（471-508）。

`updateState` 的固定管线（296-318）：换 state → `layoutEngine.compute` → ViewPlugin decorations 收集合并 → `updateDocView`（标脏+diff）→ viewport 反向同步到 LeaferJS tree → emit `stateUpdate`。viewport 是双通道：LeaferJS→state 走 `tree.on_('viewport')` **绕过 dispatch 直改 _state**（避免入 history/重渲染，768-785）；state→LeaferJS 走 `applyViewportToLeaferJS`（792-806）。

NodeView 类型注册表：`root/topic/callout/detached/relationship/boundary/summary` 默认映射（76-93，callout/detached 复用 TopicNodeViewDesc）。**不传 registry 时落在模块级全局 Map 上（101-102）**——多个 standalone SheetEditor 会互相共享/污染注册表。

### 4.2 WorkbookEditor（workbook-editor.ts，490 行）

`Map<sheetId, SheetEditor>` + activeSheetId（129-130）。共享方式：构造时加载主题到 styleEngine（143-156）、`layoutEngine.setStyleEngine(styleEngine)`（166）；`addSheet` 把**同一对** styleEngine/layoutEngine/commandManager 和同一对 ViewDesc registry 注入每个 SheetEditor（190-198），因此切 sheet 零成本、样式主题全局一致。生命周期：`setup()` = Workbook 级 ExtensionManager.setup → 各 sheet setupExtensions → 各 sheet renderInitial（360-376）。命令双级分发：先 Workbook 级 extensionManager，miss 再落到活动 Sheet（318-331）；`registerPlugin/registerWidgetPlugin` 在 Workbook 级是**空实现**（451-462），插件只活在 SheetEditor 层。

## 5. 命令系统（packages/commands + extension）

`CommandDef` 对齐 MCP Tool 规范：name/description/JSON Schema input/outputSchema/category/tags/requiresSelection/idempotent + `execute(params, state, dispatch?) → CommandResult` + `canExecute`（`packages/commands/src/command-def.ts:65-82`）。`commandToFn` 降级为 extension 的 `CommandFn(state, dispatch, params): boolean`（127-132）；`commandToMCPTool` 输出工具清单（137-143）——命令即 AI 可调用面。

`CommandManager`：Map 注册表，重名覆盖并 warn（command-manager.ts:61-67）；`execute` 先 canExecute 闸门再 try/catch 包错（148-172）；`toMCPTools()` 批量导出（177-183）。另有 fluent Builder（198-214）。

与 Extension 的关系：`ExtensionManager.initializeExtension` 按 addOptions → addStorage → addNodeView → **addCommands（自动加 `<extension-name>.` 前缀）** → addLayout → onCreate 的顺序初始化，onCreate 返回 cleanup 存表（`packages/extension/src/extension-manager.ts:144-189`）。SheetEditor 把 CommandFn 包成 CommandDef 塞进 CommandManager（sheet-editor.ts:923-934）。调用面三形态：`editor.commands.xxx(params)`（Proxy 动态取，890-901）、`editor.chain().a().b().run()`（994-1032）、`editor.executeCommand('ns.name')`（916-918）。

## 6. 事件系统与编辑入口：文档 vs 代码

### 6.1 docs/EVENT_SYSTEM.md 的宣称

ViewEvent 统一封装 + EventManager 做 LeaferJS 绑定与转换 + ViewDesc `on/off/emit` 且**事件沿 ViewDesc 树自动冒泡**（docs/EVENT_SYSTEM.md:28-58,185-199）；文末「下一步」列拖拽/键盘/手势未支持（209-214）。

### 6.2 代码实际状态

- ViewDesc 的树冒泡 `emit()` 确实存在（view-desc.ts:428-436），但**生产路径没人走它**：真正的交互绑定在 `TopicNodeViewDesc.setupEvents`，对 LeaferJS 元素直接 `group.on_('doubletap'/'pointerenter'/'righttap'/'longpress')`，然后 `ctx.eventEmitter.emit(...)`（node-view-desc.ts:256-300）。
- 这个 eventEmitter 是 SheetEditor 的**扁平 EventTarget**（sheet-editor.ts:202,278-280），扩展通过 `ctx.on('edit:start')` 订阅（extension/src/event-map.ts:52 有类型化事件表；extensions/src/edit-bridge.ts:46）。**没有沿 ViewDesc 树的冒泡链**，EVENT_SYSTEM.md 的冒泡图与实际不符。
- `EventManager`/`EventDelegator`/`KeyboardEventManager`（event-manager.ts / event-delegator.ts / keyboard-event-manager.ts）唯一消费者是 `topic-renderer-with-events.ts`，而该 renderer 只被 renderers/index.ts:30 re-export、无任何生产引用——**整个「委托优化」层是死代码**。
- 文档「下一步」过期：拖拽/键盘/手势类型早已在 view-event.ts:19-41 定义齐。
- 事件双轨并存：ViewDesc 层走 LeaferJS+扁平总线；Workbook 层另有一套 extensionManager.on/emit（workbook-editor.ts:295-311），两套不通。

### 6.3 editreceiver 系列文档 vs 现状

`docs/editreceiver-rewrite-plan.md` / `-risk-solutions.md` / `-spike-conclusion.md` 描述的「1078 行全局 textarea 控制器」是 **Snowbrush 旧代码库**（src/modules/editreceiver.ts 等路径在本仓库不存在）。方案结论：LeaferJS 原生 `@leafer-in/text-editor` + `Text.text` setter 劫持 + 隐藏 input 管剪贴板（spike-conclusion.md「Risk1/Risk2」段）。当前 monorepo 里该重写**已落地**：`packages/extensions/src/edit-bridge.ts:1-9` 自述「从旧 editreceiver.ts (1076行) → editbridge.ts (555行) 精简迁移」，双击 → `edit:start` → LeaferJS TextEditor 原地编辑 → 回写 model；拖拽选中逻辑拆到 `select-drag.ts:4`。全仓除这两个文件的注释外已无 EditReceiver 残留。即：这三篇文档是历史迁移工单，不是现状描述，读时须换成「edit-bridge 扩展」。

## 7. 坑清单（写给改这个仓库的人）

1. **redo 死代码 / undo 会震荡**：HistoryState 对 undo tr 原样返回，不出栈不压 redo（plugins/src/history.ts:52-54），undoStack 无外部消费者。任何动 history 的任务先修这个。
2. **viewport/selection 事务污染 undo 栈**：dispatch 的一切入栈（history.ts:56-64），平移、选节点都算一步 undo。
3. **DirtyFlag 六级里四级无消费者**：SIZE/LAYOUT/CONNECTION/CHILDREN 标了没人读，update() 末尾统一 clearDirty（node-view-desc.ts:145-160）；别指望它们省渲染——布局每次都全量 compute（sheet-editor.ts:302）。
4. **Step 不是纯的**：RemoveNodeStep.apply 有副作用写 `_deletedNode`（step.ts:208-212），复用同一 Step 实例或序列化后 undo 都会坏。
5. **Step 写不进非 attached 通道**：InsertNodeStep 硬编码 attached（step.ts:136-153）；summary/boundary/relationship/callout 的增删改目前没有对应 Step。
6. **selection 双轨**：`SetSelectionStep`→`state.selection`（sheet-state.ts:228-231）与 selection 插件的 `meta 'selection'`（plugins/src/selection.ts:57-91）互不相通，一个是 schema 级选区、一个是插件态+Decoration，接入 UI 前必须先统一。
7. **ESM 里的 require()**：`plugins/src/selection.ts:201,217,230` 与 `sheet-editor.ts:450` 用 CommonJS `require`，纯 ESM 构建/浏览器打包下会炸。
8. **模块级全局注册表**：standalone SheetEditor 默认共享 `nodeViewDescRegistry` 全局 Map（sheet-editor.ts:101-102），多实例互污染；走 WorkbookEditor 才有 per-workbook registry（workbook-editor.ts:132-133）。
9. **registerPlugin 会重置插件态**：SheetState.create 后只补一个空事务（sheet-editor.ts:371-382），所有 plugin state 重新 init——中途动态注册新插件会清空既有 HistoryState（undo 历史蒸发）。
10. **DecorationSet 只增不减**：updateState 每次 `addAll` 收集结果并写回 state（sheet-editor.ts:305-310），addAll 是纯 append（decoration.ts:173-175），长会话下集合线性膨胀，重复 widget 靠 id 幂等掩盖了问题。
11. **schema typed attrs 与导入器不一致**：boundary/summary 的 `topicIds`（schema/types.ts:155,170）vs 实际的 `rangeStart/rangeEnd`（formats/model-to-node.ts:186-188）。
12. **RemoveNodeStep 的脏分析是空标**：给已删除 id 标 ALL（dirty-analysis.ts:77-84），findById 找不到；父 CHILDREN 靠 updateChildrenViews 全 diff 兜底（sheet-editor.ts:686-764），不是靠脏标记。
13. **editor.commands 是 Proxy**：任何属性都返回函数（sheet-editor.ts:890-901），拼错命令名要到 execute 才拿到 `{success:false}`，没有编译期防护。
14. **事件冒泡文档失真**：见 §6.2，按 ViewDesc 树找事件链会一无所获，实际是「LeaferJS on_ → ctx.eventEmitter 扁平总线 → extension ctx.on」。

## 8. 一句话架构

XMind JSON → 多通道 NodeDesc 树 → ProseMirror 式不可变事务链（Step/Transform/Transaction/SheetState + PluginKey 插件态）→ analyzeSteps 推 DirtyFlag → 每节点 ViewDesc 重画 + 全量布局重算 → LeaferJS 场景图；命令面统一为 MCP 风格 CommandDef，扩展按 Tiptap 生命周期装配，undo/redo 与增量渲染是当前两处「形似 ProseMirror、神未至」的短板。
