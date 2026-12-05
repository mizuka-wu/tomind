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
- starter-vanilla 的 `builtInExtensions` 会同时装进 wb mgr 与 sheet mgr
  （standalone 与嵌入两用途）。**事件处理注意双实例**：ViewDesc 事件打在
  sheet emitter 上由 sheet 层实例处理；`VIEW_EVENT_BRIDGE`
  （workbook-editor）只转发 `contextmenu:show`（收集制菜单是 wb 层职责）。
  把 sheet 已有的事件再转给 wb = 双实例双处理（edit:start 曾因此 prompt 双弹）。
- UI 事件流向速查：
  - 双击编辑：ViewDesc → sheet emitter → sheet 层 edit-bridge 实例
  - F2/topic.edit：keymap → wb.executeCommand → wbMgr → wb 层实例
  - 右键菜单：DOM contextmenu → 桥 → wb 层收集制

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
