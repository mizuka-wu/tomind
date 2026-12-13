/**
 * SheetEditor — 编辑器主类（对标 ProseMirror EditorView）
 *
 * 职责：
 * 1. 基础设施（DOM、App、滚动条、viewport 监听、事务分发）
 * 2. 共享引擎（StyleEngine、LayoutEngine）
 * 3. 事件系统（原生 EventTarget，对外暴露 on/off/emit）
 * 4. ViewDesc 树管理
 * 5. Extension 系统（扩展管理）
 *
 * 设计原则：
 * - 组合优于继承（内部持有一个 EventTarget 实例）
 * - 唯一事务入口（dispatch）
 * - 响应式更新（LeaferJS viewport → state.viewport）
 */

import { createLogger } from '@tomind/log'
import { App, Rect } from 'leafer-ui'
import { ScrollBar } from '@leafer-in/scroll'
import type { IAppConfig } from 'leafer-ui'

import { SheetState, Transaction, PluginKey, SetSelectionStep, SetViewportStep, UpdateNodeStep } from '@tomind/state'
import type { Plugin } from '@tomind/state'
import type { NodeDesc, SelectionState, Viewport } from '@tomind/schema'
import { ViewDesc } from '@tomind/view'
import { analyzeSteps, DirtyFlag } from '@tomind/view'
import {
  NodeViewDesc,
  TopicNodeViewDesc,
  RootViewDesc,
  RelationshipNodeViewDesc,
  BoundaryNodeViewDesc,
  SummaryNodeViewDesc,
} from '@tomind/view'
import type { ViewContext } from '@tomind/view'
import type { StyleEngine } from '@tomind/style'
import type { LayoutEngine } from '@tomind/layout'
import { CommandManager } from '@tomind/commands'
import type { CommandResult } from '@tomind/commands'
import { ExtensionManager, type CommandMeta } from '@tomind/extension'
import type { Extension, ExtensionContext, CommandFn, ViewDescConstructor, PluginLike, WidgetPluginLike } from '@tomind/extension'
import { buildExtensionContext } from '@tomind/extension'
import { ViewPluginManager } from '@tomind/plugins'
import type { ViewPlugin } from '@tomind/plugins'
import type { WorkbookEditor } from './workbook-editor'

const editorLog = createLogger('editor.sheet')

/**
 * 免重算白名单（封闭清单）：这些键只改绘制属性，不参与文本测量与落位公式，
 * 布局输出逐位不变 → tr 仅含这些键的 updateNode 时跳过 layoutEngine.compute。
 * 加键纪律：必须证明该键不影响任何结构的 box（测量宽度/高度、间距、callout 帧），
 * 拿不准就不加——漏加的代价只是多算一次，错加是布局停旧帧的事故。
 */
const LAYOUT_NEUTRAL_KEYS: ReadonlySet<string> = new Set([
  'svg:fill',
  'svg:fill-gradient',
  'svg:stroke',
  'svg:stroke-gradient',
  'fo:color',
  // node.setStyle 正门写的顶层键是 style 子对象（活体确认 2026-12-13），
  // 其变化键逐键对照 NEUTRAL_STYLE_KEYS 后才放行（见 isLayoutNeutralTransaction）
  'style',
])

/** style 子对象内的纯绘制逻辑键（fillColor/borderWidth 等尺寸键不在内） */
const NEUTRAL_STYLE_KEYS: ReadonlySet<string> = new Set([
  'fillColor',
  'fillGradient',
  'fillPattern',
  'borderColor',
  'borderGradient',
  'borderPattern',
  'foreColor',
])

function isNeutralStyleDelta(oldStyle: unknown, newStyle: unknown): boolean {
  const o = (oldStyle ?? {}) as Record<string, unknown>
  const n = (newStyle ?? {}) as Record<string, unknown>
  for (const key of new Set([...Object.keys(o), ...Object.keys(n)])) {
    if (o[key] !== n[key] && !NEUTRAL_STYLE_KEYS.has(key)) return false
  }
  return true
}

/** tr 是否为纯绘制属性变更：全部 step 都是 updateNode 且 attrs 键全在白名单内 */
function isLayoutNeutralTransaction(tr: Transaction): boolean {
  if (tr.steps.length === 0) return false
  for (const step of tr.steps) {
    if (!(step instanceof UpdateNodeStep)) return false
    for (const key of Object.keys(step.attrs)) {
      if (!LAYOUT_NEUTRAL_KEYS.has(key)) return false
      if (key === 'style' && !isNeutralStyleDelta(step.oldAttrs?.style, step.attrs.style)) return false
    }
  }
  return true
}

// ==================== 事件类型 ====================

export interface SheetEditorEvents {
  viewportChange: Viewport
  stateUpdate: SheetState
  layoutUpdated: void
  layoutChange: string
  dispatch: Transaction
}

/** 滚动条配置 */
interface ScrollbarConfig {
  theme?: 'light' | 'dark'
  padding?: number | number[]
  minSize?: number
}

// ==================== 工厂函数 ====================

type ViewDescClass = new (node: NodeDesc, role: string, ctx: ViewContext) => ViewDesc

/** 从 CustomEvent 安全提取 detail */
function getEventDetail<T>(e: Event): T {
  if ('detail' in e) {
    return (e as CustomEvent<T>).detail
  }
  throw new Error('Event is not a CustomEvent')
}

// NodeViewDesc 默认注册表（Tiptap 风格：Extension 注册 NodeView）
function createDefaultNodeViewDescRegistry(): Map<string, ViewDescClass> {
  const registry = new Map<string, ViewDescClass>()
  registry.set('root', RootViewDesc)
  registry.set('topic', TopicNodeViewDesc)
  // callout 在 SB 里是一条正常 branchView（balloon shape + 自己的 attached 子树），
  // 主题渲染与 topic 完全同一套；不注册的话 buildChildrenViews 拿不到 ViewDesc 就
  // `continue`，连**递归都跳过** → callout 及其整棵子树一个元素都不画
  // （实测 test-callout-branch：244 个节点只渲染出 235 个）。
  registry.set('callout', TopicNodeViewDesc)
  // detached（自由主题）与 callout 同理：SB 里是一条正常 branchView（floatingTopic 主题类 +
  // 自己的 attached 子树 + 一条连到中央主题的线）。不注册的话 buildChildrenViews 拿不到
  // ViewDesc 就 `continue`，连递归都跳过 → 整棵子树一个元素都不画。
  registry.set('detached', TopicNodeViewDesc)
  registry.set('relationship', RelationshipNodeViewDesc)
  registry.set('boundary', BoundaryNodeViewDesc)
  registry.set('summary', SummaryNodeViewDesc)
  return registry
}

// PartViewDesc 默认注册表
function createDefaultPartViewDescRegistry(): Map<string, ViewDescClass> {
  return new Map<string, ViewDescClass>()
}

// 模块级默认注册表（供独立 SheetEditor 使用）
const nodeViewDescRegistry = createDefaultNodeViewDescRegistry()
const partViewDescRegistry = createDefaultPartViewDescRegistry()

/** 创建带默认值的 NodeViewDesc 注册表（供 WorkbookEditor 使用） */
export function createNodeViewDescRegistry(): Map<string, ViewDescClass> {
  return createDefaultNodeViewDescRegistry()
}

/** 创建带默认值的 PartViewDesc 注册表（供 WorkbookEditor 使用） */
export function createPartViewDescRegistry(): Map<string, ViewDescClass> {
  return createDefaultPartViewDescRegistry()
}

/** 注册 NodeViewDesc（供 Extension 调用） */
export function registerNodeViewDesc(nodeType: string, viewDescClass: ViewDescClass): void {
  nodeViewDescRegistry.set(nodeType, viewDescClass)
}

/** 注销 NodeViewDesc */
export function unregisterNodeViewDesc(nodeType: string): void {
  nodeViewDescRegistry.delete(nodeType)
}

/** 注册 PartViewDesc（供 Extension 调用） */
export function registerPartViewDesc(partType: string, viewDescClass: ViewDescClass): void {
  partViewDescRegistry.set(partType, viewDescClass)
}

/** 注销 PartViewDesc */
export function unregisterPartViewDesc(partType: string): void {
  partViewDescRegistry.delete(partType)
}

function _createViewDesc(node: NodeDesc, registry: Map<string, ViewDescClass>, ctx: ViewContext): ViewDesc | null {
  const ViewDescClass = registry.get(node.type)
  if (!ViewDescClass) return null
  return new ViewDescClass(node, node.type, ctx)
}

// ==================== SheetEditor ====================

export class SheetEditor {
  readonly dom: HTMLElement
  readonly app: App
  readonly scrollbar: ScrollBar | null
  readonly plugins: readonly Plugin[]
  readonly styleEngine: StyleEngine
  readonly layoutEngine: LayoutEngine
  readonly commands: EditorCommands
  /**
   * 扩展管理器（单 manager 架构）：嵌入态直接代理 workbook 层那一个（sheet 只是画布，
   * 零自有扩展实例）；standalone 时懒建自有的，本画布即宿主。
   * 构造期访问先落自有实例——嵌入场景 wb 不传 extensions，该实例空置即成孤儿。
   */
  private _extensionManager: ExtensionManager | null = null
  get extensionManager(): ExtensionManager {
    if (this._workbookEditor) return this._workbookEditor.extensionManager
    if (!this._extensionManager) this._extensionManager = new ExtensionManager()
    return this._extensionManager
  }
  private _viewPluginManager: ViewPluginManager

  /** ViewPluginManager（只读访问） */
  get viewPluginManager(): ViewPluginManager {
    return this._viewPluginManager
  }
  private _state: SheetState
  private _docRootView: ViewDesc | null = null
  /** 上一帧布局结果（帧 diff → 位移节点补 STYLE 脏，防部分脏漏重定位） */
  private _lastLayoutFrame: Map<string, { x: number; y: number; width: number; height: number }> | null = null
  private _emitter = new EventTarget()
  /** 嵌入态事件桥：workbook 注入后 emit/emitAny 同步转发宿主总线（stateUpdate 等画布状态事件） */
  private _eventForward: ((event: string, data?: unknown) => void) | null = null
  private _handlerMap = new Map<Function, EventListener>()
  private _commandManager: CommandManager
  private _nodeViewDescRegistry: Map<string, ViewDescClass>
  private _partViewDescRegistry: Map<string, ViewDescClass>
  private _ctx: ViewContext
  _workbookEditor: WorkbookEditor | null = null
  /** 画布标识（wb 创建时注入；ViewDesc 事件直通宿主总线时随 payload 携带） */
  sheetId = ''

  constructor(options: {
    dom: HTMLElement
    state: SheetState
    plugins?: Plugin[]
    extensions?: Extension[]
    styleEngine: StyleEngine
    layoutEngine: LayoutEngine
    commandManager?: CommandManager
    nodeViewDescRegistry?: Map<string, ViewDescClass>
    partViewDescRegistry?: Map<string, ViewDescClass>
    appConfig?: IAppConfig
    scrollbarConfig?: ScrollbarConfig
  }) {
    this.dom = options.dom
    this._state = options.state
    this.plugins = options.plugins || []
    this.styleEngine = options.styleEngine
    this.layoutEngine = options.layoutEngine
    this._commandManager = options.commandManager || CommandManager.empty()
    this._nodeViewDescRegistry = options.nodeViewDescRegistry || nodeViewDescRegistry
    this._partViewDescRegistry = options.partViewDescRegistry || partViewDescRegistry

    // 创建 LeaferJS App
    // wheel.zoom 开启 leafer 原生滚轮缩放（手势层直改 viewport，全端最顺：
    // Safari gesture、触屏 pinch、外接鼠标 ctrl+wheel 各歧义路径都由 leafer
    // 内部归一）；我们 sheet-editor #bindWheelZoom 的 ctrl+wheel 处理器幂等
    // 共存（写同值短路）。zoomSpeed 1.2 对齐 XMind 灵敏度。
    this.app = new App({ view: this.dom, tree: { wheel: { zoomMode: false } }, ...options.appConfig })
    // 原生 HTML5 拖拽防护：画布内任何 DOM（含 part 的 HTMLText 图标、就地编辑 overlay）
    // 被按住拖动时浏览器会生成原生拖拽幽灵（白块）并触发 dragstart 干扰 pointer 链路。
    // 画布体系全部走 pointer/mouse 事件，原生 DnD 无用途；文件投放走 document drop，
    // 不受 dragstart 拦截影响。
    this.dom.addEventListener('dragstart', (e) => e.preventDefault())
    this.dom.addEventListener('dragover', (e) => e.preventDefault())

    // 创建滚动条
    this.scrollbar = this.app.tree
      ? new ScrollBar(this.app.tree, options.scrollbarConfig)
      : null

    // 创建 ViewContext 对象（可变引用，state 会随事务更新）
    this._ctx = {
      styleEngine: this.styleEngine,
      layoutEngine: this.layoutEngine,
      state: this._state,
      // ViewDesc UI 交互事件 → 宿主总线直通（R2：嵌入态打 workbook 层 extensionManager 并注入 sheetId；
      // standalone 时 sheet mgr 即宿主，走内部 emitter。SheetEditor 自发的
      // stateUpdate/viewportChange 等画布状态事件不走这条，仍走 emitAny）
      eventEmitter: {
        emit: (event: string, ...args: unknown[]) => this._routeUIToHost(event, args[0]),
      },
      widgetViewFactory: (widgetType: string, widgetId: string, node: NodeDesc) => {
        return this.createWidgetView(widgetType, widgetId, node)
      },
      partViewRegistry: this._partViewDescRegistry as unknown as ViewContext['partViewRegistry'],
    }

    // 创建 commands 代理
    this.commands = this.createCommandsProxy()

    // ExtensionManager：单 manager 架构——自有实例仅 standalone 生效（getter 懒建），
    // 嵌入态 getter 代理 workbook 层管理器

    // 初始化 ViewPluginManager
    this._viewPluginManager = new ViewPluginManager()

    // 注册扩展
    if (options.extensions) {
      for (const ext of options.extensions) {
        this.extensionManager.register(ext)
      }
    }

    // 注册 query handler：必须在 setupExtensions 之前，否则扩展的 ctx.query('getContainer') 返回 undefined
    this.extensionManager.registerQueryHandler('getContainer', () => this.dom)

    // 扩展声明收集（tiptap extensionManager 式）：contextMenu 等 UI 扩展右键时统一取全部扩展
    this.extensionManager.registerQueryHandler('extensions:list', () => this.extensionManager.getExtensions())

    // drop 扩展链路（历史上无应答 → 文件拖拽事件从未绑上）：
    // leafer 视图容器 + 视口坐标→模型坐标逆变换（applyViewport 的正向逆运算）
    this.extensionManager.registerQueryHandler('getLeaferView', () => ({ $el: this.dom }))
    // leafer tree 根（hover 委托挂 pointer.enter 冒泡监听、hover 预选框层挂载点）
    this.extensionManager.registerQueryHandler('getLeaferTree', () => this.app?.tree ?? null)
    this.extensionManager.registerQueryHandler('getLayout', () => this.layoutEngine.getLayoutResult())
    this.extensionManager.registerQueryHandler(
      'coordinate:viewportToMindMap',
      (clientPos: unknown) => {
        const p = clientPos as { x?: number; y?: number }
        if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return null
        const rect = this.dom.getBoundingClientRect()
        const { x, y, zoom } = this._state.viewport
        return { x: (p.x - rect.left - x) / zoom, y: (p.y - rect.top - y) / zoom }
      },
    )

    // 初始化扩展（必须在 createDocView 之前，扩展注册的 NodeView 才能生效）
    this.setupExtensions()

    // 初始化 ViewDesc 树
    this._docRootView = this.createDocView()

    // standalone 模式：不在构造器中 renderInitial，统一由外部调用
    // （WorkbookEditor.setup() 会为所有 sheet 调用 renderInitial）

    // 监听 viewport 变化
    this.setupViewportSync()

    // hover 预选框委托
    this.#bindHoverDelegate()

    // 空白点选清选（XMind 行为）。leafer 纪律：绑 canvas 的事件会被 leafer
    // 事件管线吞（skill 有案），一律 document 级 capture + 命中判界：
    // canvas 无子 DOM，凡命中浮层/面板/按钮 document 链必穿过 canvas 之外
    // 元素；拖拽位移 >4px 不清（平移手势）
    this.#bindBlankClickClear()

    // 跟手滚轮缩放
    this.#bindWheelZoom()

    // 触控板/触屏 1:1 捏合缩放（双指间距动态比例）
    this.#bindGestureZoom()

    // leafer 拖拽互斥广播：任何 draggable（蓝把手/将来节点拖拽）拖拽期间
    // window.__tomindLeaferDrag=true，viewport 扩展的画布平移据此让位
    // （实测双输事故：拖把手 120px → range 扩 3 格 + 画布平移 120px）
    // 事件从 draggable 目标冒泡到 tree，leafer 的 on 默认 capture 不截获冒泡，
    // 必须 capture=true（否则静默失听，实测 0 触发）
    this.app.tree.on('drag', () => { (window as any).__tomindLeaferDrag = true }, true)
    this.app.tree.on('drag.end', () => { (window as any).__tomindLeaferDrag = false }, true)
    this.app.tree.on('drag.cancel', () => { (window as any).__tomindLeaferDrag = false }, true)
  }

  // ===== 双指捏合 1:1 缩放（'弹性缩放'=屏幕缩放严格=双指间距比例）=====
  // Safari 系（含 WKWebView）原生 gesturestart/change/end：e.scale 即双指
  // 间距相对起始值的倍率，真·手指跟手。capture+stopImmediatePropagation 抢
  // 在 leafer 内置 gesture 处理前接管（防多通道乘数叠加）。Chrome 不派发
  // gesture（间距信息丢失），由 #bindWheelZoom 的 ctrl+wheel 指数映射兜底。
  #bindGestureZoom(): void {
    // WebKit 私有 gesture 事件（TS lib 无声明）
    interface GestureEventLike extends Event { scale: number; rotation?: number; clientX?: number; clientY?: number }
    type GestureEvent = GestureEventLike
    const zl = this.#zoomLayer()
    if (!zl) return
    const el = this.dom as HTMLElement & { addEventListener(t: 'gesturestart' | 'gesturechange' | 'gestureend', fn: (e: GestureEvent) => void, o?: unknown): void }
    const MIN = 0.1, MAX = 5
    let startScale = 1
    let lastActive = 0
    // 供 wheel 通道判"gesture 伴生事件"（Safari gesture 同时派 ctrl+wheel）
    this._gestureZoomUntil = 0
    const sync = (): void => {
      const vp = { x: zl.x, y: zl.y, zoom: zl.scaleX }
      const tr = Transaction.empty(this._state.doc).setViewport(vp)
      this._state = this._state.apply(tr)
      this._ctx.state = this._state
      this.emit('viewportChange', vp)
      this.emitAny('viewportChange', vp)
    }
    const apply = (targetZ: number, mx: number, my: number): void => {
      const z0 = zl.scaleX ?? 1
      const z1 = Math.max(MIN, Math.min(MAX, targetZ))
      if (z1 === z0) return
      const wx = (mx - zl.x) / z0
      const wy = (my - zl.y) / z0
      zl.x = mx - wx * z1
      zl.y = my - wy * z1
      zl.scale = z1
      sync()
    }
    const center = (e: GestureEvent): { x: number; y: number } => {
      const r = this.dom.getBoundingClientRect()
      const px = (e as GestureEvent & { clientX?: number }).clientX
      const py = (e as GestureEvent & { clientY?: number }).clientY
      if (typeof px === 'number') return { x: px - r.left, y: (py ?? 0) - r.top }
      // 老 WebKit 只有 page 坐标缺失时退化到盒中心
      return { x: r.width / 2, y: r.height / 2 }
    }
    const onStart = (e: GestureEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      startScale = zl.scaleX ?? 1
      lastActive = performance.now()
      this._gestureZoomUntil = lastActive + 400
    }
    const onChange = (e: GestureEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      lastActive = performance.now()
      this._gestureZoomUntil = lastActive + 400
      const c = center(e)
      apply(startScale * Math.pow(e.scale || 1, 1.6), c.x, c.y)
    }
    const onEnd = (e: GestureEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      this._gestureZoomUntil = performance.now() + 400
    }
    for (const [t, fn] of [['gesturestart', onStart], ['gesturechange', onChange], ['gestureend', onEnd]] as const) {
      el.addEventListener(t, fn, { capture: true })
    }
  }

  // ===== 空白点选清选（document 级，leafer 事件管线外的正门）=====
  #bindBlankClickClear(): void {
    let downX = 0, downY = 0
    document.addEventListener('mousedown', (e) => { downX = e.clientX; downY = e.clientY }, true)
    document.addEventListener('click', (e) => {
      if (Math.abs(e.clientX - downX) > 4 || Math.abs(e.clientY - downY) > 4) return
      const t = e.target as HTMLElement
      // 画布系 = dom wrapper / leafer-app-view 包装层 / canvas 三层；扩展挂进
      // dom 的 UI（toolbar 的 bar/button/span）className 或 tagName 都不属于
      // 这三层 → 天然豁免
      const onCanvas = t === this.dom || t?.tagName === 'CANVAS' || t?.classList?.contains('leafer-app-view')
      if (!onCanvas || !this.dom.contains(t)) return
      const sel = this._state.selection?.elements
      if (sel && sel.length > 0) this.executeCommand('selection.clear', {})
    }, true)
  }

  // ===== 选中态常在描边框（snowbrush topicShapeSelectBox__selected）=====
  // 规格（snowbrush topicselectboxview._style）：stroke #2ebdff、宽 2、
  // selected opacity 1 常在、hover 同盒降 opacity 0.5；padding 取 6
  // （用户口径'和主题之间得有点间距'，覆盖 topic 自身 border 宽度感）。
  /** leafer App.tree 运行时有 zoomLayer，leafer-ui 类型包缺声明——单点收窄 */
  #zoomLayer(): { x: number; y: number; scaleX: number; scale: number } | null {
    const t = this.app?.tree as unknown as { zoomLayer?: { x: number; y: number; scaleX: number; scale: number } } | null
    return t?.zoomLayer ?? null
  }

  /** Safari gesture 通道活跃时间戳（wheel 通道判伴生事件用） */
  _gestureZoomUntil = 0

  #selBoxes = new Map<string, Rect>()

  #syncSelectionBoxes(): void {
    const tree = this.app?.tree
    if (!tree || !this._state) return
    const sel = new Set((this._state.selection?.elements ?? []).map((el: { id: string }) => el.id))
    if (sel.size === 0 && this.#selBoxes.size === 0) return
    const layout = this.layoutEngine.getLayoutResult()
    const PAD = 6
    for (const id of sel) {
      const n = layout.nodes.get(id)
      if (!n) continue
      let r = this.#selBoxes.get(id)
      if (!r) {
        r = new Rect({
          name: 'select-border',
          strokeWidth: 2,
          stroke: '#2ebdff',
          strokeOpacity: 1,
          fill: 'none',
          cornerRadius: 8,
          pointerEvents: 'none',
        })
        tree.add(r)
        this.#selBoxes.set(id, r)
      }
      r.set({ x: n.x - PAD, y: n.y - PAD, width: n.width + PAD * 2, height: n.height + PAD * 2, visible: true })
    }
    for (const [id, r] of this.#selBoxes) {
      if (!sel.has(id)) r.set({ visible: false })
    }
    // snowbrush 同盒切态：鼠标静止在节点上时选中/清选不会再来 pointer.enter，
    // 态切换必须在这里双向落框——选中→收 hover（防双层叠加）；取消选中且
    // 鼠标仍在该节点→ 回填半透明 hover 框
    if (this.#lastHoverId) {
      if (sel.has(this.#lastHoverId)) this.#hoverRect?.set({ visible: false })
      else if (this.#hoverRect && !this.#hoverRect.visible) this.#showHoverBorder(this.#lastHoverId)
    }
  }

  // ===== 跟手滚轮缩放（XMind pinch 手感）=====
  // 旧路径每格滚轮走 Transaction→全树 updateStyle = 卡顿元凶。直写 leafer
  // zoomLayer（原生 transform，帧内生效），state 用 setupViewportSync 同款
  // 轻量引用替换回写；锚点公式 off1 = mouse − world·z1 实测光标下内容零漂移。
  #bindWheelZoom(): void {
    const zl = this.#zoomLayer()
    if (!zl) return
    const MIN = 0.1, MAX = 5
    const onWheel = (e: WheelEvent): void => {
      if (!(e.ctrlKey || e.metaKey)) return
      // viewport 扩展的 wheel 已 preventDefault 并让位；双保险
      e.preventDefault()
      // Safari gesture 激活期间的伴生 ctrl+wheel 交给 gesture 1:1 通道
      if (performance.now() < this._gestureZoomUntil) return
      const rect = this.dom.getBoundingClientRect()
      const mx = e.clientX - rect.left
      const my = e.clientY - rect.top
      const z0 = zl.scaleX ?? 1
      // deltaMode 归一：浏览器报 line/page 单位时 deltaY 只有个位数，固定
      // 指数系数下缩放几乎不可见（"没跟手/尺寸没变"事故）——折算像素当量
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * this.dom.clientHeight : e.deltaY
      const z1 = Math.max(MIN, Math.min(MAX, z0 * Math.exp(-dy * 0.004)))
      if (z1 === z0) return
      const wx = (mx - zl.x) / z0
      const wy = (my - zl.y) / z0
      zl.x = mx - wx * z1
      zl.y = my - wy * z1
      zl.scale = z1
      // 轻量 state 回写（同 setupViewportSync：换引用，不走全量管线）
      const tr = Transaction.empty(this._state.doc).setViewport({ x: zl.x, y: zl.y, zoom: z1 })
      this._state = this._state.apply(tr)
      this._ctx.state = this._state
      this.emitAny('viewportChange', { x: zl.x, y: zl.y, zoom: z1 })
    }
    this.dom.addEventListener('wheel', onWheel, { passive: false })
  }

  // ===== hover 预选框（mouseEnter 预选指示 — XMind Vana 对齐）=====
  // Group 级 pointerenter 在 leafer 2.2.8 全环境静默（viewdesc 侧实证），
  // 唯一可靠通道 = interaction 冒发到 tree 根的 pointer.enter/leave。
  //（selection 扩展层同款尝试死于 query 时序，故落编辑器层直连 tree。）
  #hoverRect: Rect | null = null
  #lastHoverId: string | null = null

  #hoverNodeIdFrom(target: unknown): string | null {
    let n = target as { name?: string; parent?: unknown } | null
    for (let i = 0; n && i < 6; i++, n = n.parent as typeof n) {
      const hit = /^(?:topic-shape|topic-title):(.+)$/.exec(String(n?.name ?? ''))
      if (hit) return hit[1]
    }
    return null
  }

  #showHoverBorder(nodeId: string): void {
    const tree = this.app?.tree
    const state = this.state
    if (!tree || !state) return
    const layout = this.layoutEngine.getLayoutResult().nodes.get(nodeId)
    if (!layout) return
    if (state.selection?.elements?.some(el => el.id === nodeId)) return
    // 选中常在框在场时 hover 半透明框不再重复画（snowbrush 同盒切态）
    if (!this.#hoverRect) {
      this.#hoverRect = new Rect({
        name: 'hover-border',
        strokeWidth: 2,
        stroke: '#2ebdff',
        cornerRadius: 8,
        strokeOpacity: 0.5,
        pointerEvents: 'none',
        visible: false,
      })
      tree.add(this.#hoverRect)
    }
    this.#hoverRect.set({
      x: layout.x - 6, y: layout.y - 6,
      width: layout.width + 12, height: layout.height + 12,
      visible: true,
    })
  }

  #bindHoverDelegate(): void {
    const tree = this.app?.tree
    if (!tree) return
    tree.on('pointer.enter', (e: { target?: unknown }) => {
      const id = this.#hoverNodeIdFrom(e.target)
      if (!id || id === this.#lastHoverId) return
      this.#lastHoverId = id
      this.#showHoverBorder(id)
      this.emitAny('selection:hoverEnter', { nodeId: id })
    })
    tree.on('pointer.leave', (e: { target?: unknown; related?: { target?: unknown } }) => {
      const id = this.#hoverNodeIdFrom(e.target)
      if (!id || id !== this.#lastHoverId) return
      if (this.#hoverNodeIdFrom(e.related?.target) === id) return
      this.#lastHoverId = null
      if (this.#hoverRect) this.#hoverRect.set({ visible: false })
      this.emitAny('selection:hoverLeave', { nodeId: id })
    })
  }

  // ==================== 事件 ====================

  on<K extends keyof SheetEditorEvents>(event: K, callback: (data: SheetEditorEvents[K]) => void): void {
    const handler = (e: Event) => callback(getEventDetail<SheetEditorEvents[K]>(e))
    this._emitter.addEventListener(event, handler)
    this._handlerMap.set(callback, handler)
  }

  off<K extends keyof SheetEditorEvents>(event: K, callback: (data: SheetEditorEvents[K]) => void): void {
    const handler = this._handlerMap.get(callback)
    if (handler) {
      this._emitter.removeEventListener(event, handler)
      this._handlerMap.delete(callback)
    }
  }

  emit<K extends keyof SheetEditorEvents>(event: K, data: SheetEditorEvents[K]): void {
    this._emitter.dispatchEvent(new CustomEvent(event, { detail: data }))
    this._eventForward?.(event, data)
  }

  /** 宿主事件桥注入口（workbook.addSheet 调用） */
  setEventForward(forward: ((event: string, data?: unknown) => void) | null): void {
    this._eventForward = forward
  }

  /** 弱类型事件注册（供 ExtensionContext 桥接用） */
  onAny(event: string, handler: (...args: unknown[]) => void): void {
    const wrapped = (e: Event) => {
      const detail = getEventDetail(e)
      handler(detail)
    }
    this._emitter.addEventListener(event, wrapped)
    this._handlerMap.set(handler, wrapped)
  }

  offAny(event: string, handler: (...args: unknown[]) => void): void {
    const wrapped = this._handlerMap.get(handler)
    if (wrapped) {
      this._emitter.removeEventListener(event, wrapped)
      this._handlerMap.delete(handler)
    }
  }

  emitAny(event: string, ...args: unknown[]): void {
    this._emitter.dispatchEvent(new CustomEvent(event, { detail: args[0] }))
    this._eventForward?.(event, args[0])
  }

  // ==================== 状态管理 ====================

  get state(): SheetState {
    return this._state
  }

  /** 文档场景树根（node-view 树，非 view 宿主；dom/App 在 SheetEditor 身上） */
  get docRootView(): ViewDesc | null {
    return this._docRootView
  }

  get commandManager(): CommandManager {
    return this._commandManager
  }

  updateState(newState: SheetState, tr?: Transaction): void {
    editorLog.log('state.apply', { tr: tr ? 'yes' : 'init' })
    // ===== 纯元数据事务快速通道（缩放/平移/选择/键盘归属热路径）=====
    // 本仓 Step 是就地 mutate 模型，doc 引用比较无意义——以 step 类型判定：
    // 只含 selection/viewport 的事务与零 step 纯 meta 事务（keyboard 归属换主等）
    // 都不动文档（layout 对 viewport 零依赖、视图树无脏），全量 compute +
    // updateDocView 是纯浪费——wheel 每格 16ms 里挤 60ms 样式重算正是缩放平移
    // 卡顿的总根源（getClassStyle 榜首事故）；且 dblclick 传播中途的 meta tr
    // 走全量分支会重排视图引出第二发 double_tap（boundary 重叠层 2026-12-11 实锤）
    const metaOnly = !!tr && tr.steps.every(
      s => s instanceof SetSelectionStep || s instanceof SetViewportStep
    )
    if (metaOnly) {
      this._state = newState
      this._ctx.state = newState
      // collectDecorations 必须保留（viewPlugin widgets 依赖其结果刷新），
      // compute/updateDocView 对纯元数据 tr 是纯浪费（layout 不读 viewport）。
      const wd = this.viewPluginManager.collectDecorations(newState)
      if (wd.length > 0) {
        this._state = newState.setDecorations(newState.decorations.addAll(wd))
        this._ctx.state = this._state
      }
      this.applyViewportToLeaferJS(newState.viewport)
      this.#syncSelectionBoxes()
      // 选择变化 → boundary/summary 抓手显隐门控（未选中隐藏；view 只读 state 不产模型）
      if (tr?.steps.some(s => s instanceof SetSelectionStep)) this.#syncRangeHandleVisibility()
      this.emit('stateUpdate', newState)
      return
    }

    this._state = newState
    // 更新 ViewContext 的 state 引用
    this._ctx.state = newState
    // 布局结果只算一次：统一 compute 后缓存到 LayoutEngine
    // 后续节点通过 getLayoutResult() 读取，不再重复算。
    // 免重算闸（P1 第一刀）：纯绘制键的 tr 不改布局输出一个字——跳过 compute
    // 与帧 diff，绘制脏由 tr 推理的 STYLE 标照常走 updateDocView。
    // 白名单是封闭清单：键不在名单内一律全量重算，漏加只是多算、错加才是事故。
    if (!(tr != null && this._lastLayoutFrame !== null && isLayoutNeutralTransaction(tr))) {
      const frame = this.layoutEngine.compute(newState)
      // 帧 diff：凡自身盒位移的节点补 STYLE 脏。tr 推理的部分脏只覆盖被改节点，
      // 但落位公式吃 layout 帧——boundary 膨胀等全局重排会让未改动节点整片停旧帧
      // （活体事故：autoscroll 命中点与像素分家 (10,24)）。子节点随父 element 一起移动，
      // 相对坐标不变，无需求父。
      if (this._lastLayoutFrame && this._docRootView) {
        for (const [id, box] of frame.nodes) {
          const old = this._lastLayoutFrame.get(id)
          if (!old || Math.abs(old.x - box.x) > 0.5 || Math.abs(old.y - box.y) > 0.5 ||
              Math.abs(old.width - box.width) > 0.5 || Math.abs(old.height - box.height) > 0.5) {
            this._docRootView.findById(id)?.markDirty(DirtyFlag.STYLE)
          }
        }
      }
      this._lastLayoutFrame = frame.nodes
    }
    
    // 收集 ViewPlugin 的 Widget Decorations
    const widgetDecorations = this.viewPluginManager.collectDecorations(newState)
    if (widgetDecorations.length > 0) {
      newState = newState.setDecorations(newState.decorations.addAll(widgetDecorations))
      this._state = newState
      this._ctx.state = newState
    }
    
    this.updateDocView(newState.doc, tr)
    // 将 viewport 状态同步到 LeaferJS 画布
    // setupViewportSync 只做了 LeaferJS → state 的单向同步
    // 这里补上 state → LeaferJS 的反向同步
    this.applyViewportToLeaferJS(newState.viewport)
    this.#syncSelectionBoxes()
    this.#syncRangeHandleVisibility()
    this.emit('stateUpdate', newState)
  }

  // ==================== 事务分发 ====================

  dispatch(tr: Transaction): void {
    const newState = this._state.apply(tr)
    this.updateState(newState, tr)
    this.emit('dispatch', tr)
  }

  // ==================== Extension 管理 ====================

  /**
   * 注册扩展
   */
  registerExtension(extension: Extension): void {
    // 避免重复注册：如果已注册则跳过
    if (this.extensionManager.getExtension(extension.name)) return

    // register() 内部判断：ctx 未就绪时仅存储，ctx 已就绪时立即初始化
    this.extensionManager.register(extension)
  }

  /**
   * 注销扩展
   */
  unregisterExtension(name: string): void {
    this.extensionManager.unregister(name)
  }

  /**
   * 获取扩展
   */
  getExtension(name: string): Extension | undefined {
    return this.extensionManager.getExtension(name)
  }

  // ==================== Plugin 管理 ====================

  /** 已注册的 Plugin 列表（动态追加） */
  private _dynamicPlugins: Plugin[] = []

  /**
   * 注册 Plugin（供 Extension 使用）
   *
   * 将 Plugin 添加到 state 中，并触发一次空事务以初始化 plugin state。
   */
  registerPlugin(plugin: PluginLike): void {
    // 避免重复注册
    if (this._dynamicPlugins.some((dp) => dp.key.name === plugin.key.name)) return
    this._dynamicPlugins.push(plugin as Plugin)

    // 重建 state，包含新 plugin
    const newPlugins = [...this.plugins, ...this._dynamicPlugins]
    const newState = SheetState.create({
      doc: this._state.doc,
      selection: this._state.selection,
      viewport: this._state.viewport,
      plugins: newPlugins,
      decorations: this._state.decorations,
    })
    // 触发一次空事务以初始化所有 plugin states
    const emptyTr = Transaction.empty(this._state.doc)
    const initializedState = newState.apply(emptyTr)
    this.updateState(initializedState)
  }

  /**
   * 注销 Plugin
   */
  unregisterPlugin(plugin: PluginLike): void {
    const idx = this._dynamicPlugins.findIndex((dp) => dp.key.name === plugin.key.name)
    if (idx === -1) return
    this._dynamicPlugins.splice(idx, 1)

    // 重建 state，排除该 plugin
    const newPlugins = [...this.plugins, ...this._dynamicPlugins]
    const newState = SheetState.create({
      doc: this._state.doc,
      selection: this._state.selection,
      viewport: this._state.viewport,
      plugins: newPlugins,
      decorations: this._state.decorations,
    })
    const emptyTr = Transaction.empty(this._state.doc)
    const initializedState = newState.apply(emptyTr)
    this.updateState(initializedState)
  }

  // ==================== ViewPlugin 管理 ====================

  /**
   * 注册 ViewPlugin（供 Extension 使用）
   *
   * 用于 Widget Decoration 系统
   */
  registerWidgetPlugin(plugin: WidgetPluginLike): void {
    if (this._viewPluginManager.has(plugin.name)) return
    this._viewPluginManager = this._viewPluginManager.add(plugin as ViewPlugin)
  }

  /**
   * 注销 ViewPlugin
   */
  unregisterWidgetPlugin(name: string): void {
    this._viewPluginManager = this._viewPluginManager.remove(name)
  }

  /**
   * 创建 Widget ViewDesc
   *
   * 查询所有 ViewPlugin 的 widgetViewFactory，返回第一个匹配的 ViewDesc
   */
  private createWidgetView(widgetType: string, widgetId: string, node: NodeDesc): ViewDesc | null {
    const factories = this._viewPluginManager.getWidgetViewFactories()
    for (const factory of factories.values()) {
      const result = factory(widgetType, widgetId, node)
      if (result) {
        // 如果结果已经是 ViewDesc，直接返回
        if (result instanceof ViewDesc) return result
        // 否则，根据 widgetType 创建对应的 ViewDesc
        return this.createWidgetDescByType(widgetType, node)
      }
    }
    return null
  }

  /**
   * 根据 widgetType 创建 ViewDesc
   */
  private createWidgetDescByType(widgetType: string, node: NodeDesc): ViewDesc | null {
    // 动态导入避免循环依赖
    const { IndicatorNodeViewDesc } = require('@tomind/view')
    
    switch (widgetType) {
      case 'indicator':
        return new IndicatorNodeViewDesc(node, 'topic', this._ctx)
      default:
        return null
    }
  }

  /**
   * 初始化扩展系统（幂等：已 setup 则跳过）
   */
  setupExtensions(): void {
    if (!this.extensionManager.isSetup()) {
      const ctx = this.createExtensionContext()
      this.extensionManager.setup(ctx)
    }
    // DOM 挂载总是尝试：mountDOM 按扩展粒度幂等，
    // workbook 场景下扩展在构造后才迟到注册（registerExtensionsToSheet），
    // 靠这里补挂它们的 onDOMMount
    this.extensionManager.mountDOM(this.dom)
  }

  /** 触发初始渲染（需在扩展注册完成后调用） */
  renderInitial(): void {
    if (this._docRootView) {
      // 首次渲染前必须先 compute 布局，否则 getLayoutResult() 返回空 Map，
      // TopicRenderer.render() 会因找不到 nodeLayout 而跳过所有节点渲染
      const result = this.layoutEngine.compute(this._state)
      this._lastLayoutFrame = result.nodes
      console.log(`[renderInitial] layout computed: ${result.nodes.size} nodes, doc=${this._state.doc?.id} docType=${this._state.doc?.type}`)
      this.initialRender(this._docRootView)

      // 初始 viewport 对准根节点：将 viewport 平移到根节点中心
      const doc = this._state.doc
      if (doc) {
        // 布局算法只计算 topic 节点，root 节点不在布局结果中
        // 优先用 doc.id 查找，找不到则用第一个 attached 子节点
        let rootLayout = result.nodes.get(doc.id)
        if (!rootLayout && doc.children?.attached?.[0]) {
          rootLayout = result.nodes.get(doc.children.attached[0].id)
        }
        if (rootLayout) {
          const rootCX = rootLayout.x + rootLayout.width / 2
          const rootCY = rootLayout.y + rootLayout.height / 2
          // 获取画布尺寸，计算偏移使根节点居中
          const canvasWidth = this.dom.clientWidth
          const canvasHeight = this.dom.clientHeight
          console.log(`[renderInitial] viewport center: root=(${rootCX},${rootCY}) canvas=(${canvasWidth}x${canvasHeight})`)
          this.setViewport({
            x: canvasWidth / 2 - rootCX,
            y: canvasHeight / 2 - rootCY,
            zoom: this._state.viewport.zoom,
          })
        } else {
          console.warn(`[renderInitial] no rootLayout for doc.id=${doc.id}`)
        }
      }
    } else {
      console.warn(`[renderInitial] no _docRootView`)
    }
  }

  /**
   * 创建扩展上下文
   */
  private createExtensionContext(): ExtensionContext {
    const editor = this
    return buildExtensionContext({
      storage: {},
      getWorkbook: () => editor._workbookEditor!,
      getState: <T = unknown>(): T | null => editor._state as T | null,
      dispatch: (tr: unknown) => {
        if (tr instanceof Transaction) {
          editor.dispatch(tr)
        }
      },
      getView: () => editor,
      executeCommand: (name: string, args?: unknown) => {
        const result = editor.executeCommand(name, args)
        return result.success
      },
      registerCommand: (name: string, command: CommandFn, meta?: CommandMeta) => {
        editor.registerCommand(name, command, meta)
      },
      unregisterCommand: (name: string) => {
        editor.unregisterCommand(name)
      },
      on: (event: string, handler: (...args: unknown[]) => void) => {
        editor.onAny(event, handler)
      },
      off: (event: string, handler: (...args: unknown[]) => void) => {
        editor.offAny(event, handler)
      },
      emit: (event: string, data?: unknown) => {
        editor.emitAny(event, data)
      },
      registerNodeView: (nodeType: string, viewDesc: ViewDescConstructor) => {
        editor.registerNodeView(nodeType, viewDesc)
      },
      unregisterNodeView: (nodeType: string) => {
        editor.unregisterNodeView(nodeType)
      },
      registerLayout: (algorithm: { name: string; layout: (node: any, options: any, styleEngine: any, state: any) => any }) => {
        editor.layoutEngine.register?.(algorithm)
      },
      unregisterLayout: (name: string) => {
        editor.layoutEngine.unregister?.(name)
      },
      registerPartView: (partType: string, viewDesc: ViewDescConstructor) => {
        editor.registerPartView(partType, viewDesc)
      },
      unregisterPartView: (partType: string) => {
        editor.unregisterPartView(partType)
      },
      registerPlugin: (plugin: PluginLike) => {
        editor.registerPlugin(plugin)
      },
      unregisterPlugin: (plugin: PluginLike) => {
        editor.unregisterPlugin(plugin)
      },
      registerWidgetPlugin: (plugin: WidgetPluginLike) => {
        editor.registerWidgetPlugin(plugin)
      },
      unregisterWidgetPlugin: (name: string) => {
        editor.unregisterWidgetPlugin(name)
      },
      getContainer: () => editor.dom,
      query: <R = unknown>(event: string, ...args: unknown[]) => editor.extensionManager.query<R>(event, ...args),
      registerQueryHandler: (event: string, handler: (...args: unknown[]) => unknown) => {
        editor.extensionManager.registerQueryHandler(event, handler)
      },
      unregisterQueryHandler: (event: string) => {
        editor.extensionManager.unregisterQueryHandler(event)
      },
    })
  }

  // ==================== ViewDesc 管理 ====================

  private createViewDesc(node: NodeDesc): ViewDesc | null {
    const vd = _createViewDesc(node, this._nodeViewDescRegistry, this._ctx)
    if (!vd) console.warn(`[createViewDesc] no ViewDesc for type="${node.type}" id="${node.id}"`)
    return vd
  }

  private createDocView(): ViewDesc | null {
    const doc = this._state.doc
    if (!doc) { console.warn('[createDocView] no doc'); return null }

    // 创建根 ViewDesc
    const rootView = this.createViewDesc(doc)
    if (!rootView) { console.warn('[createDocView] rootView is null, doc.type=' + doc.type); return null }

    // 递归创建子 ViewDesc
    this.buildChildrenViews(rootView, doc)

    // 添加到 LeaferJS 根
    if (rootView.element && this.app.tree) {
      this.app.tree.add(rootView.element)
    }

    return rootView
  }

  /**
   * 挂载并渲染一棵新建的 ViewDesc 子树：
   * 触发 lazy element 创建 → update()（updateStyle/updateContent）→ 子元素补挂 contentGroup。
   * 初次渲染（initialRender）与增量 diff 新建节点共用同一条路径。
   */
  private mountNewSubtree(view: ViewDesc): void {
    // 触发 lazy element 创建（createElement 里创建 renderer）
    void view.element

    // 对当前节点调用 update（触发 updateStyle/updateContent）
    if (view instanceof NodeViewDesc) {
      try {
        view.update(view.node)
      } catch (e) {
        console.error(`[mountNewSubtree] error on ${view.node.type}#${view.node.id}:`, e)
      }
    }
    // 递归子节点
    for (const child of view.children) {
      this.mountNewSubtree(child)
      // 关键修复：element lazy 创建后挂载到父级 contentGroup
      // addChild() 时机太早（_contentGroup 和 _element 都是 null），此处补挂
      if (view.contentGroup && child.element) {
        view.contentGroup.add(child.element)
      }
    }
  }

  /** 初始渲染：从根递归挂载 */
  private initialRender(view: ViewDesc): void {
    this.mountNewSubtree(view)
  }

  private buildChildrenViews(parentView: ViewDesc, parentNode: NodeDesc): void {
    const children = parentNode.children
    if (!children) return

    // children 是 Record<string, NodeDesc[]>
    for (const [_slot, childNodes] of Object.entries(children)) {
      if (!Array.isArray(childNodes)) continue
      for (const childNode of childNodes) {
        const childView = this.createViewDesc(childNode)
        if (!childView) continue
        parentView.addChild(childView)
        this.buildChildrenViews(childView, childNode)
      }
    }
  }

  private updateDocView(newDoc: NodeDesc, tr?: Transaction): void {
    if (!this._docRootView) {
      this._docRootView = this.createDocView()
      return
    }

    // 分析 Transaction steps，推理标脏
    if (tr) {
      const analysis = analyzeSteps(tr.steps)
      if (analysis.globalDirty) {
        // 全局变化，标记所有节点
        this._docRootView.markAllDirty(analysis.globalFlag)
      } else {
        // 按节点标记
        for (const [nodeId, flag] of analysis.nodeFlags) {
          const view = this._docRootView.findById(nodeId)
          if (view) {
            view.markDirty(flag)
          }
        }
      }
    }

    // 先更新根节点自身（shape/text），再递归子节点
    // 否则根节点会停留在初始样式，主题变更后不生效。
    // update 返回 false=类型不兼容无法复用（如 set_doc 整本换 doc），
    // 必须整树重建——吞掉返回值会让旧 doc 根 subtree 孤儿挂在树上，
    // 旧命中名/旧渲染与新树并存（历史雷：topic-shape 残留旧 doc id）
    if (!this._docRootView.update(newDoc)) {
      const old = this._docRootView
      old.element?.remove()
      old.destroy()
      this._docRootView = this.createDocView()
      // 与 renderInitial 同款首渲路径：布局先 compute（renderer.render 要读），
      // 再 initialRender 走 element lazy 创建 + update 全树挂载
      this.layoutEngine.compute(this._state)
      if (this._docRootView) this.initialRender(this._docRootView)
      return
    }

    // 递归更新 ViewDesc 树
    this.updateChildrenViews(this._docRootView, newDoc)
  }

  private updateChildrenViews(parentView: ViewDesc, newParentNode: NodeDesc): void {
    const children = newParentNode.children
    if (!children) return

    // 收集所有新子节点（按 id 索引）
    const newChildren: NodeDesc[] = []
    const newChildMap = new Map<string, NodeDesc>()
    for (const [, childNodes] of Object.entries(children)) {
      if (Array.isArray(childNodes)) {
        for (const child of childNodes) {
          newChildren.push(child)
          newChildMap.set(child.id, child)
        }
      }
    }

    // 构建旧子节点 id → view 映射
    const oldViewMap = new Map<string, ViewDesc>()
    for (const oldView of parentView.children) {
      oldViewMap.set(oldView.node.id, oldView)
    }

    // 按新顺序重建子节点列表
    const newViewList: ViewDesc[] = []
    for (const newChild of newChildren) {
      const oldView = oldViewMap.get(newChild.id)

      if (oldView && oldView.node.type === newChild.type) {
        // 同类型同 id → 尝试更新
        if (oldView.update(newChild)) {
          this.updateChildrenViews(oldView, newChild)
          newViewList.push(oldView)
          continue
        }
      }

      // 需要重建
      if (oldView) {
        parentView.removeChild(oldView)
        oldView.destroy()
      }

      const newView = this.createViewDesc(newChild)
      if (newView) {
        this.buildChildrenViews(newView, newChild)
        // 先 addChild 建立 _parent（子节点 updateContent 要读 parent，如 boundary 找兄弟算 range），
        // 再走与初次渲染相同的挂载路径（element lazy 创建 + update + 子元素补挂）。
        // addChild 时 element 还没创建会跳过容器挂载，故挂载后手动补一次。
        parentView.addChild(newView)
        this.mountNewSubtree(newView)
        if (parentView.contentGroup && newView.element) {
          parentView.contentGroup.add(newView.element)
        }
        newViewList.push(newView)
      }
    }

    // 移除不再存在的旧子节点
    for (const [id, oldView] of oldViewMap) {
      if (!newChildMap.has(id)) {
        parentView.removeChild(oldView)
        oldView.destroy()
      }
    }

    // 按新顺序添加子节点
    for (const view of newViewList) {
      if (view.parent !== parentView) {
        parentView.addChild(view)
      }
    }

    // 调整顺序：如果子节点已存在但顺序不对
    const currentChildren = [...parentView.children]
    for (let i = 0; i < newViewList.length; i++) {
      const targetView = newViewList[i]
      const currentIndex = currentChildren.indexOf(targetView)
      if (currentIndex !== -1 && currentIndex !== i) {
        // 需要移动
        parentView.removeChild(targetView)
        parentView.addChild(targetView, i)
        // 更新 currentChildren
        currentChildren.splice(currentIndex, 1)
        currentChildren.splice(i, 0, targetView)
      }
    }
  }

  // ==================== Viewport 同步 ====================

  private setupViewportSync(): void {
    if (!this.app.tree) return

    // 监听 LeaferJS 的 viewport 变化事件
    this.app.tree.on_('viewport', (e: { x: number; y: number; zoom: number }) => {
      const viewport: Viewport = {
        x: e.x,
        y: e.y,
        zoom: e.zoom,
      }
      // 轻量同步：只换 state 引用（读取方拿到最新 viewport 即可）。
      // 绝不能走 updateState——那会在平移的每个 mousemove 上全树 layout +
      // 全 ViewDesc 树 updateStyle（实测 20 步拖拽 = 20 次全量管线，CPU 100% 事故），
      // 也不回写 applyViewportToLeaferJS——事件源头就是 Leafer，回写即成环。
      const tr = Transaction.empty(this._state.doc).setViewport(viewport)
      const newState = this._state.apply(tr)
      this._state = newState
      this._ctx.state = newState
      this.emit('viewportChange', viewport)
      // 扩展总线同步（toolbar zoom% 等 bus 侧消费者——只发 DOM emitter 它们收不到）
      this.emitAny('viewportChange', viewport)
    })
  }

  /**
   * 将 viewport 状态应用到 LeaferJS 画布
   * LeaferJS 的 tree 层是可视区域的根，移动它的 x/y 相当于平移画布
   */
  /** selection → 抓手显隐（BoundaryViewDesc/SummaryViewDesc 公开门控入口） */
  #syncRangeHandleVisibility(): void {
    if (!this._state || !this._docRootView) return
    const sel = new Set((this._state.selection?.elements ?? []).map((e: { id: string }) => e.id))
    const walk = (v: any): void => {
      if (typeof v?.updateHandlesVisibility === 'function') {
        // 部分宿主（workbook 总线接线等）selection 桥传的是 NodeViewDesc 实例数组——
        // 同时收 id 与实例 id，防实例混入 Set 后 has(string) 恒 false、抓手永不隐藏
        const nid = v.node?.id
        let on = sel.has(nid)
        if (!on) for (const e of (this._state.selection?.elements ?? [])) {
          if (typeof e === 'string' ? e === nid : (e as any)?.node?.id === nid || (e as any)?.id === nid) { on = true; break }
        }
        v._handlesSelected = on
        v.updateHandlesVisibility()
      }
      for (const c of v?.children ?? []) walk(c)
    }
    walk(this._docRootView)
  }

  private applyViewportToLeaferJS(viewport: Viewport): void {
    if (!this.app.tree) {
      console.warn('[applyViewport] no app.tree!')
      return
    }
    const tree = this.app.tree

    // 幂等短路：tree 与目标 viewport 一致时绝不写回——leafer 属性 setter
    // 写同值也会派发 viewport 事件，selection 等无关 metaOnly tr 的回写会
    // 引发 viewportChange 事件风暴（e2e 并发失败集漂移事故）+ 热路径日志洪水。
    // 注意：tree.scrollX 是滚动条插件属性，不是相机平移，不能用
    const EPS = 1e-6
    if (
      Math.abs((tree.x ?? 0) - viewport.x) > EPS ||
      Math.abs((tree.y ?? 0) - viewport.y) > EPS ||
      Math.abs((tree.scaleX ?? 1) - viewport.zoom) > EPS ||
      Math.abs((tree.scaleY ?? 1) - viewport.zoom) > EPS
    ) {
      // tree 是可视区域根节点：x/y 平移画布，scale 缩放
      tree.x = viewport.x
      tree.y = viewport.y
      tree.scaleX = viewport.zoom
      tree.scaleY = viewport.zoom
      // metaOnly 快速通道回归修复（2026-12-08 找茬实锤）：以前视口变更顺带走
      // 全量 updateDocView 蹭到 render tick；快速通道只写 transform，leafer
      // 不标脏 → fitMap/zoom 命令/autoMove 全部画而不现（白屏/半绘制鬼影，
      // 用户所见「图标一堆错位」即半绘制帧）。写 transform 必须手动踢一帧。
      this.app.requestRender?.()
    }
  }

  get viewport(): Viewport {
    return this._state.viewport
  }

  /**
   * 全局装饰层（zoomLayer 顶层）：跨节点装饰件（引导线/选区手柄/图例等）
   * 的统一挂载通道——消费方（功能扩展等）经此拿层，勿自行 dig
   * app.tree.zoomLayer 私有结构。坐标=世界坐标（随缩放平移）。
   */
  getDecorLayer(): unknown {
    return (this.app?.tree as unknown as { zoomLayer?: unknown } | null)?.zoomLayer ?? this.app?.tree ?? null
  }

  /**
   * 节点**渲染图盒**（世界坐标，zoomLayer 空间）：ViewDesc element 的
   * page bounds 折算。对拍 Vana 吸附消费的 topicFigure bounds=渲染真相；
   * layoutEngine 盒与渲染位存在已知错位（detached 归一化场景整体 y 偏移），
   * 与画面对齐的几何（辅助线/落位指示）一律以此为准，勿再拿 layout 盒换算。
   * 未渲染/未挂载返回 null。
   */
  getWorldBounds(nodeId: string): { x: number; y: number; width: number; height: number } | null {
    const vd = this._docRootView?.findById(nodeId)
    const el = vd?.element as any
    if (!el?.getBounds) return null
    // 节点根 Group 的 bounds 含子孙子树（有子主题时盒虚大、原点漂移，
    // 命中/吸附全歪）——取本节点 topic-shape 元素盒=主题自身真相盒
    const shape = ((): any => {
      let hit: any = null
      const walk = (n: any): boolean => {
        if (String(n.name ?? '') === `topic-shape:${nodeId}`) { hit = n; return true }
        for (const c of n.children ?? []) if (walk(c)) return true
        return false
      }
      walk(el)
      return hit ?? el
    })()
    const target = shape ?? el
    // leafer getBounds 各版本形态不一，逐模式降级
    let b: any = null
    for (const args of [['page', true], ['page'], ['box', true], ['box']] as const) {
      try {
        const r = target.getBounds(...args)
        if (r && Number.isFinite(r.x) && Number.isFinite(r.width) && r.width > 0) { b = r; break }
      } catch { /* next mode */ }
    }
    if (!b) return null
    // page→zoomLayer 世界：tree 上挂链含 zoomLayer 平移（state.viewport），
    // 直接用 zl 反推：world = page − zl.pageOrigin（leafer world 变换）
    const zl = this.app?.tree as unknown as { zoomLayer?: { getWorld?: () => any } } | null
    const zlWorld = zl?.zoomLayer?.getWorld?.()
    const ox = zlWorld?.x ?? this._state.viewport.x
    const oy = zlWorld?.y ?? this._state.viewport.y
    const s = zlWorld?.scale ?? this._state.viewport.zoom
    return { x: (b.x - ox) / s, y: (b.y - oy) / s, width: b.width / s, height: b.height / s }
  }

  setViewport(viewport: Viewport): void {
    const tr = Transaction.empty(this._state.doc).setViewport(viewport)
    this.dispatch(tr)
  }

  // ==================== 布局切换 ====================

  /**
   * 切换布局算法
   * 设置活跃布局 + 标记所有节点需要重新布局 + 触发重渲染
   */
  switchLayout(layoutName: string): void {
    // 设置活跃布局
    this.layoutEngine.setActiveLayout?.(layoutName)

    // 标记所有节点需要重新布局
    if (this._docRootView) {
      this._docRootView.markAllDirty(DirtyFlag.LAYOUT)
    }

    // 重新计算布局（使用新算法）
    this.layoutEngine.compute(this._state)

    // 触发重渲染：用当前 doc 再走一遍 updateDocView
    this.updateDocView(this._state.doc)
    this.emit('layoutChange', layoutName)
  }

  /**
   * 主题/样式变更后强制重绘
   * （主题常在 renderInitial 之后加载，否则元素停留在旧样式）
   */
  refreshStyles(): void {
    if (!this._docRootView) return
    this._docRootView.markAllDirty(DirtyFlag.STYLE | DirtyFlag.CONTENT | DirtyFlag.LAYOUT)
    this.layoutEngine.compute(this._state)
    this.updateDocView(this._state.doc)
  }

  // ==================== 选区管理 ====================

  get selection(): SelectionState {
    return this._state.selection
  }

  setSelection(selection: SelectionState): void {
    const tr = Transaction.empty(this._state.doc).setSelection(selection)
    this.dispatch(tr)
  }

  // ==================== 插件状态 ====================

  field<T>(key: PluginKey<T>): T {
    return this._state.field(key)
  }

  // ==================== 生命周期 ====================

  destroy(): void {
    // 销毁扩展
    // 单 manager 架构：嵌入态只销毁画布自有资源，绝不触碰宿主（workbook 层）管理器
    this._extensionManager?.destroy()

    this._docRootView?.destroy()
    this._docRootView = null
    this._eventForward = null
    this._emitter = new EventTarget()
    this._handlerMap.clear()
  }

  // ==================== Commands 代理 ====================

  /**
   * 创建 commands 代理
   *
   * 使用 Proxy 动态生成命令方法，支持：
   * - editor.commands.addNode(params)
   * - editor.commands.addClass(params)
   */
  private createCommandsProxy(): EditorCommands {
    const editor = this
    const handler: ProxyHandler<Record<string, unknown>> = {
      get(_target, prop: string) {
        // 返回一个函数，执行对应的命令
        return (params: unknown): CommandResult => {
          return editor._commandManager.execute(prop, params, editor._state, (tr) => editor.dispatch(tr))
        }
      },
    }
    return new Proxy({}, handler) as EditorCommands
  }

  /**
   * 创建链式调用上下文
   *
   * 支持：
   * - editor.chain().addNode(params).addClass(params).run()
   */
  chain(): CommandChain {
    return new CommandChain(this)
  }

  /** ViewDesc UI 交互事件 → 宿主总线（嵌入态 workbook extensionManager + sheetId 注入；standalone 走内部 emitter）
   * 注：edit:start 的重叠命中让位在事件层完成——leafer 是单路径同步冒泡（实测），
   * 标题 handler 的 e.stop() 即标准 stopPropagation 等价物，无需总线侧裁决 */
  private _routeUIToHost(event: string, payload: unknown): void {
    const wb = this._workbookEditor
    if (wb) {
      const routed = payload && typeof payload === 'object'
        ? { ...(payload as Record<string, unknown>), sheetId: this.sheetId }
        : payload
      wb.extensionManager.emit(event, routed)
    } else {
      this.emitAny(event, payload)
    }
  }

  /**
   * 执行命令（宿主路由：嵌入态走 workbook——workbook extensionManager 命令优先，
   * 本画布 _commandManager 兜底；standalone 时本画布即宿主）
   */
  executeCommand(name: string, params: unknown): CommandResult {
    if (this._workbookEditor) {
      return { success: this._workbookEditor.executeCommand(name, params) }
    }
    return this.executeCommandLocal(name, params)
  }

  /** 仅本画布 _commandManager 执行（workbook 兜底路径调用，避免宿主路由回环） */
  executeCommandLocal(name: string, params: unknown): CommandResult {
    return this._commandManager.execute(name, params, this._state, (tr) => this.dispatch(tr))
  }

  /**
   * 注册命令到 CommandManager
   */
  registerCommand(name: string, command: CommandFn, meta?: CommandMeta): void {
    this._commandManager.add({
      name,
      description: meta?.desc ?? `Extension command: ${name}`,
      inputSchema: { type: 'object' },
      execute: (params: unknown, state: SheetState, dispatch?: (tr: Transaction) => void) => {
        const wrappedDispatch = dispatch ? (tr: unknown) => dispatch(tr as Transaction) : null
        const success = command(state, wrappedDispatch, params)
        return { success }
      },
    })
  }

  /**
   * 从 CommandManager 注销命令
   */
  unregisterCommand(name: string): void {
    this._commandManager.remove(name)
  }

  /**
   * 注册 NodeViewDesc
   */
  registerNodeView(nodeType: string, viewDescClass: ViewDescConstructor): void {
    this._nodeViewDescRegistry.set(nodeType, viewDescClass as ViewDescClass)
  }

  /**
   * 注销 NodeViewDesc
   */
  unregisterNodeView(nodeType: string): void {
    this._nodeViewDescRegistry.delete(nodeType)
  }

  /**
   * 注册 PartViewDesc
   */
  registerPartView(partType: string, viewDescClass: ViewDescConstructor): void {
    this._partViewDescRegistry.set(partType, viewDescClass as ViewDescClass)
  }

  /**
   * 注销 PartViewDesc
   */
  unregisterPartView(partType: string): void {
    this._partViewDescRegistry.delete(partType)
  }
}

// ==================== EditorCommands ====================

/**
 * EditorCommands 接口
 *
 * 动态类型，所有命令都可以通过 editor.commands.xxx(params) 调用
 */
export interface EditorCommands {
  [commandName: string]: (params: unknown) => CommandResult
}

// ==================== CommandChain ====================

/**
 * 命令链式调用上下文
 *
 * 支持：
 * editor.chain()
 *   .addNode({ parentId: 'root', type: 'topic' })
 *   .addClass({ nodeId: 'n1', className: 'highlight' })
 *   .run()
 */
export class CommandChain {
  private _editor: SheetEditor
  private _commands: Array<{ name: string; params: unknown }> = []

  constructor(editor: SheetEditor) {
    this._editor = editor

    // 使用 Proxy 动态生成命令方法
    return new Proxy(this, {
      get(target, prop: string) {
        // 如果是已有的方法，返回它
        if (prop in target) {
          return target[prop as keyof CommandChain]
        }

        // 否则返回一个函数，将命令添加到链中
        return (params: unknown): CommandChain => {
          target._commands.push({ name: prop, params })
          return target
        }
      },
    }) as CommandChain
  }

  /**
   * 执行链中的所有命令
   */
  run(): CommandResult {
    let lastResult: CommandResult = { success: true }

    for (const { name, params } of this._commands) {
      lastResult = this._editor.executeCommand(name, params)
      if (!lastResult.success) {
        return lastResult
      }
    }

    return lastResult
  }
}
