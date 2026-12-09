import { createExtension, SetViewportStep, Transaction, parseArgs } from '@tomind/core'
import type { SheetState, CommandFn, KeyboardShortcutHandler, ExtensionContext } from '@tomind/core'
import { getViewLike } from './shared-types'
/**
 * ViewportExtension — 视口操作扩展
 *
 * 功能：
 * 1. 注册视口命令
 * 2. 注册视口快捷键
 * 3. 鼠标滚轮控制视口
 * 4. 拖拽移动视口
 * 5. 自动移动（分支超出视口时）
 *
 * 命令：
 * - viewport.zoom: 缩放
 * - viewport.zoomIn: 放大
 * - viewport.zoomOut: 缩小
 * - viewport.move: 移动
 * - viewport.moveDelta: 移动增量
 * - viewport.fitMap: 适应地图
 * - viewport.zoomToFit: 缩放适应区域
 * - viewport.focusCenter: 聚焦中心
 * - viewport.reset: 重置视口
 *
 * 快捷键：
 * - Mod-=: 放大
 * - Mod--: 缩小
 * - Mod-0: 重置缩放
 * - Mod-9: 适应地图
 */


export interface ViewportEvents {
  'viewport:setAutoMove': boolean
  'viewport:showMouseInViewPort': { x: number; y: number }
}

// ==================== 类型定义 ====================

interface ViewportOptions {
  [key: string]: unknown
  enabled?: boolean
  defaultZoom?: number
  minZoom?: number
  maxZoom?: number
  zoomStep?: number
  /** 是否启用滚轮缩放 */
  enableWheelZoom?: boolean
  /** 是否启用拖拽移动 */
  enableDragMove?: boolean
  /** 是否启用自动移动 */
  enableAutoMove?: boolean
  /** 触发拖拽的最小移动距离 */
  minDragDistance?: number
  /** 边缘检测距离 */
  edgeThreshold?: number
}

/** 鼠标位置 */
interface Point {
  x: number
  y: number
}

/** 边界信息 */
interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

// ==================== ViewportExtension ====================

export const ViewportExtension = createExtension<ViewportOptions, Record<string, unknown>, ViewportEvents>({
  name: 'viewport',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    defaultZoom: 1.0,
    minZoom: 0.1,
    maxZoom: 5.0,
    zoomStep: 0.1,
    enableWheelZoom: true,
    enableDragMove: true,
    enableAutoMove: true,
    minDragDistance: 3,
    edgeThreshold: 20,
  },

  onCreate(ctx) {
    const opts: Required<ViewportOptions> = {
      enabled: true,
      defaultZoom: 1.0,
      minZoom: 0.1,
      maxZoom: 5.0,
      zoomStep: 0.1,
      enableWheelZoom: true,
      enableDragMove: true,
      enableAutoMove: true,
      minDragDistance: 3,
      edgeThreshold: 20,
    }

    // 注册命令
    const commands = createViewportCommands(opts, ctx)
    for (const [name, command] of Object.entries(commands)) {
      ctx.registerCommand(name, command)
    }

    // 初始化鼠标滚轮和拖拽
    const cleanupFns: (() => void)[] = []

    if (opts.enableWheelZoom || opts.enableDragMove) {
      const cleanup = setupViewportInteractions(ctx, opts)
      cleanupFns.push(cleanup)
    }

    // 返回清理函数
    return () => {
      for (const name of Object.keys(commands)) {
        ctx.unregisterCommand(name)
      }
      for (const cleanup of cleanupFns) {
        cleanup()
      }
    }
  },

  addKeyboardShortcuts() {
    return createViewportShortcuts()
  },
})

// ==================== 快捷键工厂 ====================

function createViewportShortcuts(): Record<string, KeyboardShortcutHandler> {
  return {
    // Mod-=: 放大
    'Mod-=': (ctx) => {
      return ctx.executeCommand('viewport.zoomIn')
    },

    // Mod--: 缩小
    'Mod--': (ctx) => {
      return ctx.executeCommand('viewport.zoomOut')
    },

    // Mod-0: 重置缩放
    'Mod-0': (ctx) => {
      return ctx.executeCommand('viewport.reset')
    },

    // Mod-9: 适应地图
    'Mod-9': (ctx) => {
      return ctx.executeCommand('viewport.fitMap')
    },
  }
}

// ==================== fit 计算辅助 ====================

/** 容器可视尺寸（fit 的目标框）；拿不到时回退 800x600 历史值 */
function containerSize(ctx: ExtensionContext<any, any>): { w: number; h: number } {
  try {
    const el = ctx.getContainer?.()
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      return { w: el.clientWidth, h: el.clientHeight }
    }
  } catch { /* fallthrough */ }
  return { w: 800, h: 600 }
}

/**
 * 地图全量 bounds → 居中 fit 变换。
 * bounds = layout 结果所有可见节点盒子的并集（layout 引擎只算展开节点，
 * 折叠子树天然不计入——与 snowbrush fitCanvas 口径一致）。
 */
function computeFitTransform(
  ctx: ExtensionContext<any, any>,
  minZoom: number,
  maxZoom: number
): { x: number; y: number; zoom: number } | null {
  const view = getViewLike(ctx)
  const nodes = view?.layoutEngine?.getLayoutResult()?.nodes
  if (!nodes || nodes.size === 0) return null
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const n of nodes.values()) {
    if (!n || !Number.isFinite(n.x) || !Number.isFinite(n.y)) continue
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x + (n.width || 0))
    maxY = Math.max(maxY, n.y + (n.height || 0))
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null
  const pad = 40
  const box = containerSize(ctx)
  const bw = maxX - minX, bh = maxY - minY
  const zoom = Math.max(minZoom, Math.min(
    maxZoom, 2, Math.min((box.w - pad * 2) / bw, (box.h - pad * 2) / bh)))
  return {
    x: (box.w - bw * zoom) / 2 - minX * zoom,
    y: (box.h - bh * zoom) / 2 - minY * zoom,
    zoom
  }
}

// ==================== 视口交互设置 ====================

function setupViewportInteractions(ctx: ExtensionContext<any, any>, opts: Required<ViewportOptions>): () => void {
  const cleanupFns: (() => void)[] = []

  // 通过 query 获取 DOM 容器
  const domContainer = ctx.query<HTMLElement>('getContainer') ?? null

  if (domContainer) {
    if (opts.enableWheelZoom) {
      cleanupFns.push(setupWheelZoom(domContainer, ctx, opts))
    }
    if (opts.enableDragMove) {
      cleanupFns.push(setupDragMove(domContainer, ctx, opts))
    }
    if (opts.enableAutoMove) {
      cleanupFns.push(setupAutoMove(domContainer, ctx, opts))
    }
  }

  return () => {
    for (const cleanup of cleanupFns) {
      cleanup()
    }
  }
}

// ==================== 鼠标滚轮处理 ====================

/**
 * 设置鼠标滚轮缩放
 */
export function setupWheelZoom(
  dom: HTMLElement,
  ctx: ExtensionContext<any, any>,
  opts: Required<ViewportOptions>
): () => void {
  const handleWheel = (e: WheelEvent) => {
    e.preventDefault()

    // 使用 Ctrl/Meta 键 + 滚轮进行缩放
    if (e.ctrlKey || e.metaKey) {
      // 缩放本体移交 sheet-editor #bindWheelZoom（leafer zoomLayer 直驱，
      // 事务管线每格滚轮全量渲染 = 不跟手事故）。此处只吃 preventDefault。
      return
    } else {
      // 普通滚轮移动视口（leafer draggable 拖拽中锁滚动：蓝把手/节点
      // 拖到画布边缘时不触发平移，对齐 Xmind 锁滚动行为）
      if ((window as any).__tomindLeaferDrag === true) return
      ctx.executeCommand('viewport.moveDelta', {
        deltaX: -e.deltaX,
        deltaY: -e.deltaY,
      })
    }
  }

  dom.addEventListener('wheel', handleWheel, { passive: false })

  return () => {
    dom.removeEventListener('wheel', handleWheel)
  }
}

// ==================== 拖拽移动处理 ====================

/**
 * 设置拖拽移动视口
 */
export function setupDragMove(
  dom: HTMLElement,
  ctx: ExtensionContext<any, any>,
  opts: Required<ViewportOptions>
): () => void {
  let isDragging = false
  let startPoint: Point | null = null
  let lastPoint: Point | null = null
  // leafer 内部拖拽互斥标志（sheet-editor #bindLeaferDragProbe 维护）：
  // 把手/节点 draggable 拖拽期间禁用画布平移，否则双输——把手范围与 viewport
  // 同时位移（实测拖 120px：range 扩 3 格 + 画布偷偷平移 120px）
  const leaferBusy = () => (window as any).__tomindLeaferDrag === true

  const handleMouseDown = (e: MouseEvent) => {
    // 响应左键、中键、右键拖拽
    if (!leaferBusy() && (e.button === 0 || e.button === 1 || e.button === 2)) {
      isDragging = false
      startPoint = { x: e.clientX, y: e.clientY }
      lastPoint = { x: e.clientX, y: e.clientY }
    }
  }

  const handleMouseMove = (e: MouseEvent) => {
    if (!startPoint) return
    if (leaferBusy()) { startPoint = null; isDragging = false; return }

    const currentPoint = { x: e.clientX, y: e.clientY }
    const distance = getDistance(startPoint, currentPoint)

    if (distance >= opts.minDragDistance) {
      isDragging = true
    }

    if (isDragging && lastPoint) {
      const deltaX = currentPoint.x - lastPoint.x
      const deltaY = currentPoint.y - lastPoint.y

      ctx.executeCommand('viewport.moveDelta', { deltaX, deltaY })
    }

    lastPoint = currentPoint
  }

  const handleMouseUp = () => {
    isDragging = false
    startPoint = null
    lastPoint = null
  }

  dom.addEventListener('mousedown', handleMouseDown)
  document.addEventListener('mousemove', handleMouseMove)
  document.addEventListener('mouseup', handleMouseUp)

  return () => {
    dom.removeEventListener('mousedown', handleMouseDown)
    document.removeEventListener('mousemove', handleMouseMove)
    document.removeEventListener('mouseup', handleMouseUp)
  }
}

// ==================== 自动移动处理 ====================

/**
 * 拖拽边缘自动滚动（Xmind：拖主题贴画布边缘带，视口持续平移续程）
 *
 * 通道：leafer canvas 不吃原生 drop（SB 的 autoMove 寄生 DOM dragover，这里
 * 等效实现）——捕获 dragover 拿 client 坐标算边缘速度，16ms tick 走
 * viewport.moveDelta；dragend/drop 停。DOM dragstart（文件拖入）同通道兼容。
 */
export function setupAutoMove(
  dom: HTMLElement,
  ctx: ExtensionContext<any, any>,
  opts: Required<ViewportOptions>
): () => void {
  const EDGE_ZONE = 36
  const SCROLL_MAX = 14
  let vel = { x: 0, y: 0 }
  let timer: ReturnType<typeof setInterval> | null = null
  let active = false

  const zone = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = dom.getBoundingClientRect()
    const { x, y } = { x: clientX, y: clientY }
    const ramp = (dist: number) =>
      dist >= EDGE_ZONE ? 0 : Math.sign(EDGE_ZONE - dist) * Math.min(SCROLL_MAX, Math.ceil(((EDGE_ZONE - dist) / EDGE_ZONE) * SCROLL_MAX))
    let vx = 0, vy = 0
    if (x < rect.left + EDGE_ZONE) vx = -ramp(x - rect.left)
    else if (x > rect.right - EDGE_ZONE) vx = ramp(rect.right - x)
    if (y < rect.top + EDGE_ZONE) vy = -ramp(y - rect.top)
    else if (y > rect.bottom - EDGE_ZONE) vy = ramp(rect.bottom - y)
    return { x: vx, y: vy }
  }

  const stop = () => {
    active = false
    vel = { x: 0, y: 0 }
    if (timer) { clearInterval(timer); timer = null }
  }

  const feed = (clientX: number, clientY: number) => {
    active = true
    vel = zone(clientX, clientY)
    if ((vel.x !== 0 || vel.y !== 0) && !timer) {
      timer = setInterval(() => {
        if (vel.x === 0 && vel.y === 0) return
        ctx.executeCommand('viewport.moveDelta', { deltaX: -vel.x, deltaY: -vel.y })
      }, 16)
    } else if (vel.x === 0 && vel.y === 0 && timer) {
      clearInterval(timer)
      timer = null
    }
  }

  const onDragOver = (e: DragEvent) => {
    if (e.clientX === 0 && e.clientY === 0) return // 无坐标合成事件忽略
    feed(e.clientX, e.clientY)
  }
  const onDragLeave = (e: DragEvent) => {
    if (!dom.contains(e.relatedTarget as Node | null)) stop()
  }
  const onDragEndish = () => stop()
  // leafer 内部拖拽（无原生 dragover 流）：mousemove 通道兜底——
  // __tomindLeaferDrag=true（互斥广播同款）期间才吃，普通移鼠标不滚
  const onMouseMove = (e: MouseEvent) => {
    if ((window as any).__tomindLeaferDrag === true) feed(e.clientX, e.clientY)
    else if (active) stop()
  }
  const onMouseUp = () => { if (active) stop() }

  dom.addEventListener('dragover', onDragOver)
  dom.addEventListener('dragleave', onDragLeave)
  dom.addEventListener('drop', onDragEndish)
  dom.addEventListener('dragend', onDragEndish)
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', onMouseUp)

  return () => {
    stop()
    dom.removeEventListener('dragover', onDragOver)
    dom.removeEventListener('dragleave', onDragLeave)
    dom.removeEventListener('drop', onDragEndish)
    dom.removeEventListener('dragend', onDragEndish)
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', onMouseUp)
  }
}

// ==================== 工具函数 ====================

function getDistance(p1: Point, p2: Point): number {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  return Math.sqrt(dx * dx + dy * dy)
}

function isPointInBounds(point: Point, bounds: Bounds): boolean {
  return (
    point.x >= bounds.x &&
    point.x <= bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y <= bounds.y + bounds.height
  )
}

// ==================== 命令工厂 ====================

function createViewportCommands(
  options: ViewportOptions,
  ctx: ExtensionContext<any, any>
): Record<string, CommandFn<SheetState>> {
  const defaultZoom = options.defaultZoom ?? 1.0
  const minZoom = options.minZoom ?? 0.1
  const maxZoom = options.maxZoom ?? 5.0
  const zoomStep = options.zoomStep ?? 0.1

  /**
   * 缩放锚定（2026-12-09 对拍 Vana）：命令式缩放（+/- 键、toolbar ±）
   * 保持视口中心世界点不动——旧行为只换 zoom 钉死 x/y，放大时内容
   * 朝左上原点跑偏。锚定系：vp' = c − w·z'，w = (c − vp)/z。
   */
  const zoomAnchored = (
    vp: { x: number; y: number; zoom: number },
    newZoom: number,
  ): { x: number; y: number; zoom: number } => {
    const { w, h } = containerSize(ctx)
    const cx = w / 2
    const cy = h / 2
    const z = vp.zoom || 1
    const wx = (cx - vp.x) / z
    const wy = (cy - vp.y) / z
    return { x: cx - wx * newZoom, y: cy - wy * newZoom, zoom: newZoom }
  }

  return {
    /**
     * 缩放到指定比例
     */
    'viewport.zoom': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ scale: number; anchorX?: number; anchorY?: number }>(args)
      if (!params) return false
      const sheetState = state
      const scale = Math.max(minZoom, Math.min(maxZoom, params.scale))

      if (!dispatch) return true

      let next = zoomAnchored(sheetState.viewport, scale)
      if (typeof params.anchorX === 'number' && typeof params.anchorY === 'number') {
        // 指定锚点（视口像素系，如鼠标位）优先于视口中心
        const vp = sheetState.viewport
        const z = vp.zoom || 1
        const wx = (params.anchorX - vp.x) / z
        const wy = (params.anchorY - vp.y) / z
        next = { x: params.anchorX - wx * scale, y: params.anchorY - wy * scale, zoom: scale }
      }

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(next, sheetState.viewport))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 放大
     */
    'viewport.zoomIn': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ step?: number }>(args)
      const step = params?.step ?? zoomStep
      const sheetState = state
      const newZoom = Math.min(maxZoom, sheetState.viewport.zoom + step)

      if (!dispatch) return true

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        zoomAnchored(sheetState.viewport, newZoom),
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 缩小
     */
    'viewport.zoomOut': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ step?: number }>(args)
      const step = params?.step ?? zoomStep
      const sheetState = state
      const newZoom = Math.max(minZoom, sheetState.viewport.zoom - step)

      if (!dispatch) return true

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        zoomAnchored(sheetState.viewport, newZoom),
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 移动到指定位置
     */
    'viewport.move': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ x: number; y: number }>(args)
      if (!params) return false
      const sheetState = state

      if (!dispatch) return true

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        { x: params.x, y: params.y, zoom: sheetState.viewport.zoom },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 移动增量
     */
    'viewport.moveDelta': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ deltaX: number; deltaY: number }>(args)
      if (!params) return false
      // 缺参/错参名防御：undefined 混进 viewport 会全树 NaN 坐标（点击全灭）
      const dx = Number(params.deltaX) || 0
      const dy = Number(params.deltaY) || 0
      const sheetState = state

      if (!dispatch) return true

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        {
          x: sheetState.viewport.x + dx,
          y: sheetState.viewport.y + dy,
          zoom: sheetState.viewport.zoom
        },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 适应整个地图——真 fit：layout 节点全量 bounds 居中缩放进容器。
     * （历史 bug：此命令曾等同 reset{x:0,y:0,zoom:1}，永远框不下大地图，
     * 且返回 success:true 掩盖——2026-12-08 找茬实锤）
     */
    'viewport.fitMap': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      if (!dispatch) return true

      const sheetState = state
      const fit = computeFitTransform(ctx, minZoom, maxZoom)
      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        fit ?? { x: 0, y: 0, zoom: defaultZoom },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 缩放适应指定区域
     */
    'viewport.zoomToFit': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ bounds: { x: number; y: number; width: number; height: number } }>(args)
      if (!params) return false
      const sheetState = state

      if (!dispatch) return true

      // 800/600 魔法数曾用真实视口缺席（同 fitMap 病根）：改读容器实尺寸 + padding 居中
      const pad = 40
      const box = containerSize(ctx)
      const zoom = Math.max(minZoom, Math.min(
        maxZoom, 2,
        Math.min((box.w - pad * 2) / Math.max(1, params.bounds.width),
                 (box.h - pad * 2) / Math.max(1, params.bounds.height))))
      const offset = {
        x: (box.w - params.bounds.width * zoom) / 2 - params.bounds.x * zoom,
        y: (box.h - params.bounds.height * zoom) / 2 - params.bounds.y * zoom
      }

      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        { ...offset, zoom },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 聚焦到中心
     */
    'viewport.focusCenter': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      if (!dispatch) return true

      const sheetState = state
      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        { x: 0, y: 0, zoom: sheetState.viewport.zoom },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },

    /**
     * 重置视口
     */
    'viewport.reset': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      if (!dispatch) return true

      const sheetState = state
      let tr = new Transaction(sheetState.doc)
      tr = tr
        .append(new SetViewportStep(
        { x: 0, y: 0, zoom: defaultZoom },
        sheetState.viewport
      ))
        .setMeta('history', false)
      dispatch(tr)
      return true
    },
  }
}
