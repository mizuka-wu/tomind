import { Rect } from 'leafer-ui'
import { getViewLike } from './shared-types'
import { createExtension, Transaction, LayoutEngine, DEFAULT_LAYOUT_OPTIONS, parseArgs } from '@tomind/core'
import type { LayoutAlgorithm } from '@tomind/core'
import type { MouseBoxSelectEvents } from './mouse-box-select'
import type { LayoutResult, ExtensionContext, CommandFn, SheetState, SelectionElement, NodeDesc, CommandMeta } from '@tomind/core'
/**
 * SelectionExtension — 选择管理扩展
 *
 * 功能：
 * 1. 点击选择
 * 2. 框选（鼠标拖拽）— 连接 MouseBoxSelectExtension 的绘制结果
 * 3. 选择命令
 *
 * 命令：
 * - selection.selectAll: 全选
 * - selection.clear: 清除选择
 * - selection.deleteSelected: 删除选中节点
 * - selection.select: 选择指定节点
 * - selection.toggle: 切换选择
 * - selection.add: 添加到选择
 * - selection.remove: 从选择中移除
 * - selection.focus: 聚焦到指定节点
 * - selection.setMultiSelectMode: 设置多选模式
 * - selection.getSelections: 获取所有选中
 * - selection.getLastSelected: 获取最后选中的
 */



export interface SelectionEvents {
  'selection:hoverEnter': { nodeId: string }
  'selection:hoverLeave': { nodeId: string }
  'selection:select': { nodeId: string }
  'selection:toggle': { nodeId: string }
  'selection:notify': void
  'selection:setSilent': boolean
  'selection:boxSelectPreview': { nodeIds: string[]; bounds: unknown }
  'selection:boxSelectComplete': void
}

// ==================== 类型定义 ====================

interface SelectionOptions {
  [key: string]: unknown
  enabled?: boolean
  /** 启用多选（默认 true） */
  multiSelect?: boolean
  /** 启用框选（默认 true） */
  boxSelect?: boolean
}

interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

// ==================== SelectionExtension ====================

export const SelectionExtension = createExtension<SelectionOptions, Record<string, unknown>, SelectionEvents & MouseBoxSelectEvents>({
  name: 'selection',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    multiSelect: true,
    boxSelect: true,
  },

  onCreate(ctx) {
    const opts: SelectionOptions = {
      enabled: true,
      multiSelect: true,
      boxSelect: true,
    }

    // 注册命令（选择变更类命令成功后统一广播 selection:select，供 armed 等跨扩展逻辑订阅）
    const SELECTION_MUTATING = new Set([
      'selection.select', 'selection.toggle', 'selection.clear', 'selection.selectAll',
      'selection.add', 'selection.remove', 'selection.focus', 'selection.deleteSelected',
    ])
    const commands = createSelectionCommands()
    for (const [name, command] of Object.entries(commands)) {
      if (SELECTION_MUTATING.has(name)) {
        const base = command as unknown as (...a: unknown[]) => unknown
        ctx.registerCommand(name, (((...a: unknown[]) => {
          const r = base(...a)
          if (r) ctx.emit('selection:changed', { source: name })
          return r
        }) as unknown) as typeof command, SELECTION_DOCS[name])
      } else {
        ctx.registerCommand(name, command, SELECTION_DOCS[name])
      }
    }

    // 初始化事件处理
    const cleanupEvents = setupEventHandlers(ctx, opts)

    // 返回清理函数
    return () => {
      for (const name of Object.keys(commands)) {
        ctx.unregisterCommand(name)
      }
      cleanupEvents()
    }
  },
})

// ==================== 框选节点查找 ====================

/**
 * 两个矩形是否相交
 */
function rectsIntersect(a: Bounds, b: { x: number; y: number; width: number; height: number }): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}

/**
 * 获取 LayoutResult（每次重新计算，避免跨 Sheet 缓存污染）
 */
function getLayoutResult(state: SheetState): LayoutResult {
  const doc = state.doc
  if (!doc) {
    return { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
  }
  // 计算布局（不传 StyleEngine，使用默认参数 — 框选用足够精确）
  const engine = new LayoutEngine()
  engine.setStyleEngine(null)
  return engine.compute(state)
}

/**
 * 在 LayoutResult 中找到与选框相交的节点 ID 列表
 */
function findNodesInBounds(
  layoutResult: LayoutResult,
  bounds: Bounds,
  isSegmentMultiSelect: boolean,
  currentSelection: string[],
): string[] {
  const found: string[] = []
  const boundsNormalized: Bounds = {
    x: Math.min(bounds.x, bounds.x + bounds.width),
    y: Math.min(bounds.y, bounds.y + bounds.height),
    width: Math.abs(bounds.width),
    height: Math.abs(bounds.height),
  }

  for (const [nodeId, nodeLayout] of layoutResult.nodes) {
    const nodeBounds: Bounds = {
      x: nodeLayout.x,
      y: nodeLayout.y,
      width: nodeLayout.width,
      height: nodeLayout.height,
    }

    if (rectsIntersect(boundsNormalized, nodeBounds)) {
      found.push(nodeId)
    }
  }

  // 片段多选：在现有选择基础上累加
  if (isSegmentMultiSelect) {
    const set = new Set(currentSelection)
    for (const id of found) {
      set.add(id)
    }
    return Array.from(set)
  }

  return found
}

// ==================== 事件处理 ====================

function setupEventHandlers(
  ctx: ExtensionContext<any, any>,
  options: SelectionOptions,
): () => void {
  const boxSelect = options.boxSelect ?? true

  // 监听点击事件
  const handleClick = (event: unknown) => {
    if (typeof event !== 'object' || event === null) return
    const e = parseArgs<{ targetId?: string; ctrlKey?: boolean; metaKey?: boolean }>(event)
    if (!e.targetId) return

    const isMultiSelect = (e.ctrlKey || e.metaKey)

    if (isMultiSelect) {
      // 多选模式：切换选择
      ctx.executeCommand('selection.toggle', { nodeId: e.targetId })
    } else {
      // 单选模式：选择指定节点
      ctx.executeCommand('selection.select', { nodeId: e.targetId })
    }
  }

  // 监听键盘事件（Shift+Click 范围选择）
  const handleKeyDown = (event: unknown) => {
    if (typeof event !== 'object' || event === null) return
    const e = parseArgs<{ key?: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault?: () => void }>(event)
    if (e.key === 'a' && (e.ctrlKey || e.metaKey)) {
      // Ctrl+A 全选
      e.preventDefault?.()
      ctx.executeCommand('selection.selectAll')
    }
  }

  // ==================== Hover 预选框 ====================

  const getLeaferView = (): any => {
    return ctx.query<any>('getLeaferView')
  }

  // hover 预选框元素（全局复用一个）
  let hoverRect: any = null

  const ensureHoverRect = (): any => {
    if (hoverRect) return hoverRect
    const tree = ctx.query<any>('getLeaferTree')
    if (!tree) return null
    hoverRect = new Rect({
      name: 'hover-border',
      fill: 'rgba(46, 189, 255, 0.08)',
      stroke: '#2ebdff',
      // snowbrush 规格：TOPIC_SELECTBOX_STROKE_WIDTH=2 / mouseover stroke-opacity 0.5
      strokeWidth: 2,
      strokeOpacity: 0.5,
      cornerRadius: 4,
      visible: false,
      pointerEvents: 'none',
    })
    tree.add(hoverRect)
    return hoverRect
  }

  const handleHoverEnter = (...args: unknown[]) => {
    // 兼容双形状：{ nodeId } 对象（现行 emit 端）与裸 string（历史形状）
    const raw = args[0]
    const nodeId = typeof raw === 'string' ? raw : parseArgs<{ nodeId?: string }>(raw).nodeId
    if (!nodeId) return

    const state = ctx.getState<SheetState>()
    if (!state) return

    // 已选中的节点不显示 hover
    const isSelected = state.selection?.elements?.some(el => el.id === nodeId)
    if (isSelected) return

    const rect = ensureHoverRect()
    if (!rect) return

    // 从 layout 获取节点位置和尺寸（engine 缓存，禁止现场 compute——hover 是
    // mousemove 热路径，getLayoutResult 兜底版每次全量 compute）
    const layoutResult = getViewLike(ctx)?.layoutEngine?.getLayoutResult?.() ?? getLayoutResult(state)
    const nodeLayout = layoutResult.nodes.get(nodeId)
    if (!nodeLayout) return

    rect.set({
      x: nodeLayout.x - 2,
      y: nodeLayout.y - 2,
      width: nodeLayout.width + 4,
      height: nodeLayout.height + 4,
      visible: true,
    })
  }

  const handleHoverLeave = () => {
    if (hoverRect) {
      hoverRect.visible = false
    }
  }

  // ==================== 框选事件 ====================

  /**
   * MouseBoxSelectExtension 在框选过程中持续触发
   * bounds 是 LeaferJS 画布坐标（与 LayoutResult 同一坐标系）
   */
  const handleBoxSelecting = (...args: unknown[]) => {
    if (!boxSelect) return

    const [bounds, isSegmentMultiSelect] = parseArgs<[Bounds | undefined, boolean | undefined]>(args)
    if (!bounds) return

    const state = ctx.getState<SheetState>()
    if (!state) return

    // 获取布局结果并查找节点
    const layoutResult = getLayoutResult(state)
    const currentSelection = state.selection?.elements?.map(el => el.id) || []
    const nodeIds = findNodesInBounds(layoutResult, bounds, isSegmentMultiSelect || false, currentSelection)

    // 实时预览：发出预选事件（不直接修改 selection）
    ctx.emit('selection:boxSelectPreview', { nodeIds, bounds })
  }

  /**
   * MouseBoxSelectExtension 在框选结束时触发
   * 最终确定选中的节点并更新 selection
   */
  const handleBoxSelectEnd = (...args: unknown[]) => {
    if (!boxSelect) return

    const state = ctx.getState<SheetState>()
    if (!state) return

    // 找到最后一次 selecting 事件缓存的预选节点
    // 用 selection:boxSelectPreview 存储的预选结果来设置最终选择
    // 这里我们重新计算一次（开销很小，因为 layout 有缓存）
    // 实际的最终选择由 preview 事件的最后结果决定
    // 但由于 ended 事件没有 bounds 参数，我们依赖 preview 的最后一次结果

    // 通知框选结束
    ctx.emit('selection:boxSelectComplete')
  }

  /**
   * 处理框选完成后的最终选择设置
   * 由 boxSelectComplete 事件触发，接收最终的节点 ID 列表
   */
  const handleBoxSelectComplete = (...args: unknown[]) => {
    const [nodeIds, isShift] = parseArgs<[string[] | undefined, boolean | undefined]>(args)
    if (!nodeIds || nodeIds.length === 0) {
      // 空选框：清除选择（除非按住 Shift）
      if (!isShift) {
        ctx.executeCommand('selection.clear')
      }
      return
    }

    const elements: SelectionElement[] = nodeIds.map(id => ({
      id,
      type: 'topic' as const,
    }))

    // 设置选择（通过事务）
    const state = ctx.getState<SheetState>()
    if (state) {
      let tr = new Transaction(state.doc)
      tr = tr.setSelection({ elements })
      ctx.dispatch(tr)
    }
  }

  // 注册事件监听
  ctx.on('click', handleClick)
  ctx.on('keydown', handleKeyDown)
  // ViewDesc 的 UI 选择意图（tap 等 emit 裸 string id 或 {nodeId}）→ 落到 model selection 命令
  const handleViewSelect = (data: unknown) => {
    const nodeId = typeof data === 'string' ? data : (data as { nodeId?: string } | null)?.nodeId
    if (nodeId) ctx.executeCommand('selection.select', { nodeId })
  }
  ctx.on('selection:select', handleViewSelect)
  ctx.on('selection:hoverEnter', handleHoverEnter)
  ctx.on('selection:hoverLeave', handleHoverLeave)
  if (boxSelect) {
    ctx.on('mouseBoxSelect:selecting', handleBoxSelecting)
    ctx.on('mouseBoxSelect:ended', handleBoxSelectEnd)
    ctx.on('selection:boxSelectComplete', handleBoxSelectComplete)
  }

  // 返回清理函数
  return () => {
    ctx.off('click', handleClick)
    ctx.off('keydown', handleKeyDown)
    ctx.off('selection:hoverEnter', handleHoverEnter)
    ctx.off('selection:hoverLeave', handleHoverLeave)
    if (boxSelect) {
      ctx.off('mouseBoxSelect:selecting', handleBoxSelecting)
      ctx.off('mouseBoxSelect:ended', handleBoxSelectEnd)
      ctx.off('selection:boxSelectComplete', handleBoxSelectComplete)
    }
    // 清理 hover 元素
    if (hoverRect) {
      hoverRect.destroy()
      hoverRect = null
    }
  }
}

// ==================== 命令工厂 ====================


const SELECTION_DOCS: Record<string, CommandMeta> = {
  'selection.select': { desc: '单选目标主题（addToSelection 可追加）', args: { nodeId: 'string', addToSelection: 'boolean?' } },
  'selection.toggle': { desc: '翻转目标主题选中态', args: { nodeId: 'string' } },
  'selection.add': { desc: '追加主题进选区（已在选中则跳过）', args: { nodeId: 'string' } },
  'selection.remove': { desc: '从选区移除主题', args: { nodeId: 'string' } },
  'selection.focus': { desc: '单选聚焦主题（清其余）', args: { nodeId: 'string' } },
  'selection.clear': { desc: '清除全部选择' },
  'selection.selectAll': { desc: '全选画布可见主题' },
  'selection.deleteSelected': { desc: '删除选区中的主题', args: { nodeId: 'string?' } },
  'selection.getLastSelected': { desc: '查询：最后选中的元素（只读）' },
  'selection.getSelections': { desc: '查询：当前选区元素（只读）' },
  'selection.setMultiSelectMode': { desc: '开关多选模式', args: { enabled: 'boolean' } },
  'selection.selectAllDescendantTopics': { desc: '全选：选中主题的全部后代' },
  'selection.selectAllSiblingTopics': { desc: '全选：选中主题的全部兄弟（同父 attached 全集）' },
  'selection.selectAllSameLevelTopics': { desc: '全选：与选中主题同深度的全树主题' },
  'selection.selectAllFloatingTopics': { desc: '全选：全部浮动主题（detached 根及其子树）' },
  'selection.selectAllRelationships': { desc: '全选：全树联系线' },
  'selection.selectAllSummaryTopics': { desc: '全选：全树概要' },
  'selection.selectAllBoundaries': { desc: '全选：全树外框' },
  'selection.selectAllImages': { desc: '全选：全部含图主题（attrs.image 非空）' },
  'selection.selectAllCalloutTopics': { desc: '全选：全树 callout 主题' },
}

// ---- 按类型全选族 helpers ----

function applySelection(
  sheetState: SheetState,
  dispatch: ((tr: unknown) => void) | null,
  elements: SelectionElement[],
): boolean {
  if (dispatch) {
    let tr = new Transaction(sheetState.doc)
    tr = tr.setSelection({ elements })
    dispatch(tr)
  }
  return true
}

/** 按 id 在全树找节点（含 detached，不含 slot 节点） */
/** 选区元素类型从 doc 真身解析（历史硬钉 'topic'：relationship/
 *  boundary 被伪装成 topic，Delete 分流/类型全选全被带偏，2026-12-10 修） */
function resolveSelType(doc: NodeDesc, id: string): SelectionElement['type'] {
  if (id === doc.id) return 'topic'
  const find = (n: NodeDesc): NodeDesc | null => {
    for (const slot of Object.values(n.children ?? {})) {
      for (const c of Array.isArray(slot) ? slot as readonly NodeDesc[] : []) {
        if (c.id === id) return c
        const r = find(c)
        if (r) return r
      }
    }
    return null
  }
  const t = find(doc)?.type
  return t === 'relationship' || t === 'boundary' || t === 'summary' ? t : 'topic'
}

function findDescendant(doc: NodeDesc, id: string): NodeDesc | null {
  if (doc.id === id) return doc
  for (const key of ['attached', 'detached'] as const) {
    for (const c of (doc.children?.[key] ?? [])) {
      const r = findDescendant(c, id)
      if (r) return r
    }
  }
  return null
}

/** 全树收集 children.<slot> 槽节点 id（boundary/summary/relationship） */
function collectSlotNodes(doc: NodeDesc, slot: string): string[] {
  const out: string[] = []
  const walk = (n: NodeDesc) => {
    for (const c of (n.children?.[slot] ?? [])) out.push(c.id)
    for (const key of ['attached', 'detached'] as const) {
      for (const c of (n.children?.[key] ?? [])) walk(c)
    }
  }
  walk(doc)
  return out
}


/** 找直接父节点 */
function findParentOf(doc: NodeDesc, id: string): NodeDesc | null {
  for (const key of ['attached', 'detached'] as const) {
    for (const c of (doc.children?.[key] ?? [])) {
      if (c.id === id) return doc
      const r = findParentOf(c, id)
      if (r) return r
    }
  }
  return null
}

function createSelectionCommands(): Record<string, CommandFn<SheetState>> {
  return {
    /**
     * 全选
     */
    'selection.selectAll': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false

      // 获取所有可见节点
      const allNodes = getAllVisibleNodes(sheetState)
      if (allNodes.length === 0) return false

      const elements: SelectionElement[] = allNodes.map(id => ({
        id,
        type: 'topic' as const,
      }))

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)
        tr = tr.setSelection({ elements })
        dispatch(tr)
      }

      return true
    },

    // ==================== 按类型全选族（Vana keyassist "Select & Move"，菜单/命令面用，无默认键） ====================
    // Vana 无 equations 对应物跳过；boundary/summary 走元素原生 type，图像/callout 归 topic 型

    /** 选中主题的全部后代 */
    'selection.selectAllDescendantTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const sel = sheetState.selection.elements.filter(e => e.type === 'topic').map(e => e.id)
      if (sel.length === 0) return false
      const out: string[] = []
      const walk = (n: NodeDesc) => {
        for (const c of (n.children?.attached ?? [])) { out.push(c.id); walk(c) }
      }
      for (const id of sel) {
        const node = (id === sheetState.doc.id ? sheetState.doc : findDescendant(sheetState.doc, id))
        if (node) walk(node)
      }
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'topic' as const })))
    },

    /** 选中主题的全部兄弟（含未选中的，同父 attached 全集） */
    'selection.selectAllSiblingTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const sel = sheetState.selection.elements.filter(e => e.type === 'topic').map(e => e.id)
      if (sel.length === 0) return false
      const ids = new Set<string>()
      for (const id of sel) {
        if (id === sheetState.doc.id) { ids.add(id); continue }
        const parent = findParentOf(sheetState.doc, id)
        if (!parent) continue
        for (const c of (parent.children?.attached ?? [])) ids.add(c.id)
      }
      if (ids.size === 0) return false
      return applySelection(sheetState, dispatch, [...ids].map(id => ({ id, type: 'topic' as const })))
    },

    /** 与选中主题同深度（同层）的全树主题 */
    'selection.selectAllSameLevelTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const sel = sheetState.selection.elements.filter(e => e.type === 'topic').map(e => e.id)
      if (sel.length === 0) return false
      const depths = new Map<string, number>()
      const walk = (n: NodeDesc, d: number) => {
        depths.set(n.id, d)
        for (const c of (n.children?.attached ?? [])) walk(c, d + 1)
      }
      walk(sheetState.doc, 1)
      const want = new Set(sel.map(id => depths.get(id)).filter((d): d is number => d !== undefined))
      if (want.size === 0) return false
      const out = [...depths.entries()].filter(([, d]) => want.has(d)).map(([id]) => ({ id, type: 'topic' as const }))
      return applySelection(sheetState, dispatch, out)
    },

    /** 全部浮动主题（detached 根们及其后代——Vana "floating topics" 指自由主题体系） */
    'selection.selectAllFloatingTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const roots = (sheetState.doc.children?.detached ?? [])
      if (roots.length === 0) return false
      const out: string[] = []
      const walk = (n: NodeDesc) => { out.push(n.id); for (const c of (n.children?.attached ?? [])) walk(c) }
      for (const r of roots) walk(r)
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'topic' as const })))
    },

    /** 全树联系线 */
    'selection.selectAllRelationships': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const out = collectSlotNodes(sheetState.doc, 'relationship')
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'relationship' as const })))
    },

    /** 全树概要 */
    'selection.selectAllSummaryTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const out = collectSlotNodes(sheetState.doc, 'summary')
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'summary' as const })))
    },

    /** 全树外框 */
    'selection.selectAllBoundaries': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const out = collectSlotNodes(sheetState.doc, 'boundary')
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'boundary' as const })))
    },

    /** 全树含图主题（attrs.image 非空） */
    'selection.selectAllImages': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const out: string[] = []
      const walk = (n: NodeDesc) => {
        if (n.attrs?.image) out.push(n.id)
        for (const c of (n.children?.attached ?? [])) walk(c)
        for (const c of (n.children?.detached ?? [])) walk(c)
      }
      walk(sheetState.doc)
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'topic' as const })))
    },

    /** 全树 callout 主题 */
    'selection.selectAllCalloutTopics': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false
      const out: string[] = []
      const walk = (n: NodeDesc) => {
        if (n.type === 'callout') out.push(n.id)
        for (const c of (n.children?.attached ?? [])) walk(c)
        for (const c of (n.children?.detached ?? [])) walk(c)
      }
      walk(sheetState.doc)
      if (out.length === 0) return false
      return applySelection(sheetState, dispatch, out.map(id => ({ id, type: 'topic' as const })))
    },

    /**
     * 清除选择
     */
    'selection.clear': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc) return false

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)
        tr = tr.setSelection({ elements: [] })
        dispatch(tr)
      }

      return true
    },

    /**
     * 删除选中节点
     */
    'selection.deleteSelected': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.doc || !sheetState.selection) return false

      const { elements } = sheetState.selection
      if (elements.length === 0) return false

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)

        // 删除所有选中的节点
        for (const element of elements) {
          tr.deleteNode(element.id)
        }

        // 清除选择
        tr = tr.setSelection({ elements: [] })

        dispatch(tr)
      }

      return true
    },

    /**
     * 选择指定节点
     */
    'selection.select': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ nodeId: string; addToSelection?: boolean }>(args)
      if (!params) return false

      const sheetState = state
      if (!sheetState?.doc) return false

      const newElement: SelectionElement = {
        id: params.nodeId,
        type: resolveSelType(sheetState.doc, params.nodeId),
      }

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)

        if (params.addToSelection) {
          // 添加到现有选择
          const current = sheetState.selection?.elements || []
          const exists = current.some(el => el.id === params.nodeId)
          if (!exists) {
            tr = tr.setSelection({
              elements: [...current, newElement],
            })
          }
        } else {
          // 替换选择
          tr = tr.setSelection({ elements: [newElement] })
        }

        dispatch(tr)
      }

      return true
    },

    /**
     * 切换选择
     */
    'selection.toggle': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ nodeId: string }>(args)
      if (!params) return false

      const sheetState = state
      if (!sheetState?.doc) return false

      const current = sheetState.selection?.elements || []
      const index = current.findIndex(el => el.id === params.nodeId)

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)

        if (index >= 0) {
          // 已选中，移除
          tr = tr.setSelection({
            elements: current.filter(el => el.id !== params.nodeId),
          })
        } else {
          // 未选中，添加
          tr = tr.setSelection({
            elements: [...current, { id: params.nodeId, type: resolveSelType(sheetState.doc, params.nodeId) }],
          })
        }

        dispatch(tr)
      }

      return true
    },

    /**
     * 添加到选择
     */
    'selection.add': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ nodeId: string }>(args)
      if (!params) return false

      const sheetState = state
      if (!sheetState?.doc) return false

      const current = sheetState.selection?.elements || []
      const exists = current.some(el => el.id === params.nodeId)
      if (exists) return false

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)
        tr = tr.setSelection({
          elements: [...current, { id: params.nodeId, type: resolveSelType(sheetState.doc, params.nodeId) }],
        })
        dispatch(tr)
      }

      return true
    },

    /**
     * 从选择中移除
     */
    'selection.remove': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ nodeId: string }>(args)
      if (!params) return false

      const sheetState = state
      if (!sheetState?.doc || !sheetState.selection) return false

      const { elements } = sheetState.selection
      const index = elements.findIndex(el => el.id === params.nodeId)
      if (index < 0) return false

      if (dispatch) {
        let tr = new Transaction(sheetState.doc)
        tr = tr.setSelection({
          elements: elements.filter(el => el.id !== params.nodeId),
        })
        dispatch(tr)
      }

      return true
    },

    /**
     * 聚焦到指定节点
     */
    'selection.focus': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ nodeId: string }>(args)
      if (!params) return false

      const sheetState = state
      if (!sheetState?.doc) return false

      // 聚焦节点同时选中它
      if (dispatch) {
        let tr = new Transaction(sheetState.doc)
        tr = tr.setSelection({
          elements: [{ id: params.nodeId, type: 'topic' }],
        })
        dispatch(tr)
      }

      return true
    },

    /**
     * 设置多选模式
     */
    'selection.setMultiSelectMode': (
      state,
      dispatch: ((tr: unknown) => void) | null,
      args?: unknown
    ): boolean => {
      const params = parseArgs<{ enabled: boolean }>(args)
      if (!params) return false

      // 多选模式是 UI 状态，通过事件通知
      // 不存储在 State 中
      return true
    },

    /**
     * 获取所有选中节点
     */
    'selection.getSelections': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.selection) return false

      // 返回当前选择（通过返回值）
      return sheetState.selection.elements.length > 0
    },

    /**
     * 获取最后选中的节点
     */
    'selection.getLastSelected': (
      state,
      dispatch: ((tr: unknown) => void) | null
    ): boolean => {
      const sheetState = state
      if (!sheetState?.selection) return false

      const { elements } = sheetState.selection
      return elements.length > 0
    },
  }
}

// ==================== 工具函数 ====================

/**
 * 获取所有可见节点 ID
 */
function getAllVisibleNodes(sheetState: SheetState): string[] {
  const ids: string[] = []
  const doc = sheetState.doc

  if (!doc) return ids

  // 遍历所有节点
  const walk = (nodeId: string) => {
    const node = sheetState.getNode(nodeId)
    if (!node) return

    // 检查是否折叠
    if (node.attrs?.collapsed) {
      // 折叠的节点只添加自身，不添加子节点
      ids.push(nodeId)
      return
    }

    ids.push(nodeId)

    // 遍历子节点
    if (node.children) {
      for (const children of Object.values(node.children)) {
        if (Array.isArray(children)) {
          for (const child of children) {
            walk(child.id)
          }
        }
      }
    }
  }

  // 从根节点开始遍历
  if (doc?.id) {
    walk(doc.id)
  }

  return ids
}
