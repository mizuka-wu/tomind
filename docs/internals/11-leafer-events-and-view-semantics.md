# 11 · leafer 事件名考古与 view 语义（2026-12-05）

## leafer 事件名：'doubletap' 是死事件

leafer-ui 2.2.8 真实事件名（见 `leafer-ui/dist/web.module.min.js` 常量表）：

| 想监听 | 错误写法（曾遍布全仓） | 正确写法 |
|---|---|---|
| 双击 | `'doubletap'` | `'double_tap'`（另有别名 `double_click`，一次双击两个都 emit） |
| 单击 | — | `'tap'` / `'click'` |
| 右键菜单 | `'righttap'` | web 层走 DOM `contextmenu`（context-menu 已按 DOM 路线接通） |
| 指针进出 | — | `'pointer.enter'` / `'pointer.leave'`（带点！`pointerenter` 待核实，node-view-desc 仍有存量） |

**教训**：给 leafer 元素 `on_('name')` 前必须先查 dist 常量表核实事件名；
死事件不报任何错，功能只是静默不工作。历史上双击编辑、双击选中 relationship
从未生效过。`view-event.ts`/`event-delegator.ts` 里的 `dblclick→doubletap` 映射表
是无消费者死代码（delegator 从未装配）。

**同型坑**：leafer 元素子数组是 `list`（`children` 需配置开启否则空）；
Text 元素 `tag` 是大写 `'Text'`。

## view 语义：宿主 vs 场景树根

```
SheetEditor（view 宿主，唯一）
├── .dom   真实 DOM 容器
├── .app   leafer App（new App({ view: this.dom })）
└── .docRootView（曾用名 docView，易误导）
      = doc 的场景树根 ViewDesc，ProseMirror view.desc 的角色，
        下挂整棵 topic/boundary/... ViewDesc 树
```

- `ctx.getView()`（wb 层与 sheet 层）**一律返回宿主本体**，不返回树根。
  extensions 取 App 用 `getViewLike(ctx)?.app`，取场景根用 `app.tree`。
- **单 manager 架构（R2/R3）**：workbook 为主，sheet 只是画布
  （dom + App + viewport 状态 + docRootView 树）。扩展只实例化一份，
  驻 workbook 层 extensionManager；`sheet.extensionManager` 是 getter——
  嵌入态直接代理宿主那一个，standalone 才懒建自有的（本画布即宿主）。
  历史上 `registerExtensionsToSheet` 双份注册 = 双 onCreate/双监听/双弹根源，已删；
  `VIEW_EVENT_BRIDGE` 白名单桥同步废除。
- **事件分界一句话**：ViewDesc 发出的 = UI 交互事件，经
  `sheet._ctx.eventEmitter` 直通宿主总线（嵌入态打 workbook manager 总线并
  注入 `payload.sheetId`；standalone 走内部 emitter）；SheetEditor 自发的
  `stateUpdate`/`viewportChange` = 画布状态事件，走内部 emitter 供 wb 同步。
- **画布维度资源在 wb 层的同源出口**（缺一即静默失灵，历史事故各一桩）：
  query `getContainer`/`getLeaferView`（缺 getContainer：wheel/drop 监听根本不绑）、
  query `coordinate:viewportToMindMap`（缺它：drop 把 client 坐标当场景坐标，
  命中测试恒 miss 走浮动分支）、ctx 工厂 `getContainer`、插件广播
  `ctx.registerPlugin → _sharedPlugins 表 → 现有与未来画布`
  （曾是 no-op，undo 栈靠双注册偷生）。**规律：sheet 层 mgr 注册过的每个
  query，wb 层单实例宿主必须同源补注册**——加新 query 时两处对照检查。
- 命令路由：`sheet.executeCommand` 嵌入态代理 `wb.executeCommand`
  （workbook extensionManager 命令优先，`sheet.executeCommandLocal` 兜底，
  Local 不走路由防回环）。
- UI 事件流向速查：
  - 双击编辑：ViewDesc → eventEmitter → workbook 总线 → edit-bridge
  - F2/topic.edit：keymap → wb.executeCommand → workbook extensionManager
  - 右键菜单：DOM contextmenu → workbook 总线 → 收集制菜单
- **外框事件语义分层**：标题（titleText double_tap）是唯一编辑入口；
  **本体 tap → `selection:select`**（外框是选择对象，供调整范围等拓展功能），
  本体永不 emit edit:start。summary 同构。
  **重叠命中让位靠标准冒泡**：leafer 是单路径同步冒泡（实测 title→各层
  group→tree，target 恒为被击中的 Text），标题 handler 里 **`e.stop()`**
  即 stopPropagation 等价物——**leafer 事件对象没有 stopPropagation/
  preventDefault，`e.stopPropagation?.()` 会静默空转**（曾因此标题让位
  失效、一次双击冒泡出多条 edit:start；2025-12 全仓统一替换为 `e.stop?.()`，
  34 处）。截停在事件层完成，总线侧不做裁决。

## 标题编辑的数据键

`boundary`/`summary` 的标题渲染读 `attrs.title`（summary 经 `getTitleText(attrs)`，
title 优先于 label）。`boundary.add`/`summary.add` 写入必须同时给
`title + attributeTitle`（label 保留兼容）。`BoundaryTitleNodeViewDesc` 是
doc 中无对应节点的闲置类，真正渲染在 `boundary-renderer` 的 `titleText`。

## E2E 探针姿势（canvas 内命中）

- `waitForFunction` 必须 `polling: 500`——raf 轮询在 leafer headless 页面不可靠；
  timeout 给足 60s（vite 冷编译风暴期首载可 >20s）。
- leafer 内元素屏幕坐标：沿 `parent` 链累加 `x/y`（worldBox/getBounds 不可用）；
  目标在视口外时直接改 Leafer 层节点的 `x/y` 平移对位。
- 编辑弹窗（prompt 降级）用 `page.on('dialog')` 的 `defaultValue` 断言编辑目标。

## leafer fill 陷阱："none" 字符串 = 实心黑色渲染

leafer 的颜色解析不接受 CSS 语义的 `'none'`/`'transparent'` 之外的哨兵值：
样式引擎的无填充哨兵 `"none"` 直写 `Path.fill` 会被折叠成**黑色实心填充**
（'transparent' 会被 parse 成 none 对象、是安全的；'none' 字符串不是）。

- 事故现场（2026-12-08）：demo 左半屏 98k px 橄榄黑块 = boundary-shape
  （238×419）面积填充黑 + 黄虚线描边叠加；constructor 初始 `'transparent'`
  正常，render(style) 期 `getStringStyle(style,'fill')` 返回 `"none"` 覆盖后才翻黑。
- 纪律：**任何 style→leafer paint 的写入口必须先滤 `'none'`**，无填充写
  `undefined`（leafer 类型是 `IFill | undefined`，null 不过编译）。
  已有守卫：boundary-renderer / connection-renderer / matrix-cell-renderer。
- 取证姿势：`toDataURL('image/png')` 会把 canvas 透明像素合成成**黑色**，
  审查截图必须用页面合成截图（playwright `page.screenshot()`），
  否则 stage 无 fill 时整屏假黑 + 半透明色全部变色，视觉审查结论全废。
