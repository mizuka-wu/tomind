# UI 壳层蓝图（用户拍板 2026-12-13）

编辑体验的五区交互全景，全部零框架 vanilla，组件与令牌在 `packages/ui`（shadcn 设计体系）：

| 区域 | 形态 | 内容 | 数据面 |
|---|---|---|---|
| 顶栏 | 固定顶条 | 文件/编辑/视图 菜单、插入（子题/外框/概要/联系）、主题、缩放 | 只调 `executeCommand` |
| 底栏 | 悬浮工具条（现有 toolbar.ts） | 面包屑、缩放组、编辑/浏览模式 | 同上 |
| 右键菜单 | `tm-menu`（现有 contextMenu 收集制） | 按 targetId/type 出不同菜单 | provider 注册制 |
| 侧边栏 | 右推式 inspector | 选中节点的样式控制（填充/边框/形状/字号…） | 读 state，写走 `node.setStyle` |
| 悬浮胶囊 | 选区上方浮出 | 选中态/标题编辑态各一套；点的 part 不同菜单不同 | 见下 part 上下文 |

## 上下文与 part 粒度（核心路由）

菜单"看谁被选中/被点"分派，上下文五元组：

- `selection.elements[].type` = topic | relationship | boundary | summary（schema/types.ts:46）
- **topic 子类**从 attrs 派生：`callout` / `detached`（自由主题）/ `summary-topic`（topic 槽 part）
- 编辑态：`keymap.isEditing` 查询为 true → 标题编辑菜单（粗斜体/字号/颜色/清除格式）
- 多选（elements.length > 1）→ 批量菜单（同色/同宽/删除/对齐）

右键已经吃 targetId+type（ViewDesc righttap 直给 part 节点 id）；悬浮胶囊复用同一分派器
`resolveUiContext(state, ctx)` → contextMenu provider 按 context 出 items，胶囊只渲染
items 的前 N 个 + 溢出「⋯」开完整菜单。**一套 provider 两处消费，禁双写菜单逻辑。**

## 分层纪律

- `packages/ui`：纯 CSS 令牌 + 类（`tm-` 前缀）+ `injectUiStyles()` 幂等注入。零行为、零依赖。
- 行为组件（Menu 键盘导航等）在 extensions 现有 DOM 里就地长，禁止引框架（用户拍板：不上 React）。
- 所有 UI 只走 `executeCommand` / `query`，禁碰 state 内部；UI 态（开合、tab）放 extension storage，不进 Transaction。
- 顶栏/侧栏挂 demo 壳（sheet-bar 同层），不塞进 extensions——它们属于宿主装配，不属于编辑器内核。

## 批次

1. ✅ tokens/ui.css + 右键菜单 class 化 + 键盘导航（↑↓/Enter/Esc）+ toolbar/sheet-bar 换装
2. ✅ 顶栏（Menubar 四下拉：文件/编辑/插入/视图）+ 右侧栏（inspector：填充/边框/形状/
   字号/富文本组，老 style-panel 退役）（s22 锁）
3. ✅ 悬浮胶囊（选中态复用 contextMenu items 前 6 + ⋯ 溢出；编辑态切富文本组）（s23 锁）

## 余项（已开 GitHub issues）

- 多选（elements.length > 1）批量菜单（同色/同宽/删除/对齐）
- 胶囊/右键 part 级分派补全（boundary/summary/relationship/callout/label 各套菜单）
- 顶栏 Menubar 键盘导航（↑↓/Enter/Esc）
