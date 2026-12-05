/**
 * ContextMenuExtension — 右键菜单扩展（统一收集制）
 *
 * 机制（PM-plugin-spec / tiptap addXxx 式，配合 ExtensionManager priority 排序）：
 *   右键发生 → 构建 ContextMenuHookContext{targetId,nodeType,mode,state}
 *   → 经 'extensions:list' query 收集所有声明 addContextMenu 的扩展贡献
 *     （priority 高者靠前，Tiptap 语义）+ 运行时 addProvider 通道（覆盖/叠加）
 *   → 跨组自动分隔线 + disabled 过滤 → DOM 菜单
 *
 * 各节点扩展在自己定义里声明菜单能力（topic.ts / copy-paste.ts / boundary.ts...），
 * 本扩展只负责"统一回调收集 + 排序计算 + 渲染"，不含业务菜单项。
 * 画布空白区贡献是本扩展自身职责（无宿主节点扩展），保留为内置兜底。
 *
 * 事件：'contextMenu:show'（装配完成时）、'contextMenu:action'（点击执行后）
 */

import { createExtension, parseArgs, Transaction } from '@tomind/core'
import type {
  ExtensionContext,
  CommandFn,
  NodeDesc,
  SheetState,
  ContextMenuItemSpec,
  ContextMenuHookContext,
  Extension,
} from '@tomind/core'

// ==================== 类型 ====================

/** 菜单项（= core 层声明规格） */
export type ContextMenuItem = ContextMenuItemSpec
/** 单次右键的上下文（provider 现算依据） */
export type ContextMenuContext = ContextMenuHookContext

/**
 * 运行时动态贡献者（addProvider 通道，用于第三方覆盖/叠加；
 * 主通道是扩展定义里的 addContextMenu 声明）
 */
export interface ContextMenuContribution {
  /** 提供者唯一 id（同 id 覆盖式替换，可覆盖内置与声明式贡献） */
  id: string
  /** 优先级（Tiptap 语义：高者靠前），默认 100 */
  priority?: number
  /** 现算该上下文下要出现的菜单项；不参与返回 [] */
  contribute: (c: ContextMenuContext) => ContextMenuItem[]
}

/** 菜单配置 */
export interface ContextMenuConfig {
  items: ContextMenuItem[]
  title?: string
}

// ==================== Storage ====================

interface ContextMenuStorage extends Record<string, unknown> {
  providers: ContextMenuContribution[]
  closeMenu: (() => void) | null
  domBound?: boolean
}

export interface ContextMenuEvents {
  /** ViewDesc（topic/boundary/relationship desc）righttap/longpress 统一转发 */
  'contextmenu:show': { nodeId?: string | null; x?: number; y?: number }
  'contextMenu:show': Record<string, unknown>
  'contextMenu:action': Record<string, unknown>
}

// ==================== 内置：画布空白区（本扩展自身职责） ====================

const PRIO_CANVAS = 200

const canvasContribution: ContextMenuContribution = {
  id: 'core:canvas',
  priority: PRIO_CANVAS,
  contribute: (c) => {
    if (c.targetId !== null) return []
    const items: ContextMenuItem[] = [
      { id: 'canvas.fit', label: '适应画布', icon: '▣', action: ({ ctx }) => { ctx.executeCommand('viewport.fitMap') } },
      { id: 'canvas.actual', label: '实际大小', icon: '1:1', action: ({ ctx }) => { ctx.executeCommand('viewport.reset') } },
    ]
    // 空白区粘贴落到当前选中/根（clipboard 扩展未声明空白区贡献，此处兜底）
    if (c.mode === 'edit') {
      items.push({ id: 'canvas.paste', label: '粘贴', icon: '📋', shortcut: '⌘V', action: ({ ctx }) => { ctx.executeCommand('clipboard.paste') } })
    }
    return items
  },
}

// ==================== 统一收集 + 计算 ====================

/** 收集全部贡献：扩展声明钩子（主通道）+ 运行时 provider（覆盖通道） */
function collectContributions(
  ctx: ExtensionContext<any, any>,
  st: ContextMenuStorage,
): ContextMenuContribution[] {
  const exts = (ctx.query<Extension<any, any>[]>('extensions:list') ?? []) as Extension<any, any>[]
  const declared: ContextMenuContribution[] = []
  for (const e of exts) {
    if (e.name === 'contextMenu') continue
    if (typeof e.addContextMenu !== 'function' || !e.isEnabled()) continue
    try {
      declared.push({ id: `ext:${e.name}`, priority: e.priority ?? 100, contribute: e.addContextMenu() })
    } catch (err) {
      console.error(`addContextMenu hook "${e.name}" failed:`, err)
    }
  }

  // 同 id 覆盖：runtime provider 顶掉声明式贡献（'ext:<name>' 可直接点名覆盖）
  const byId = new Map<string, ContextMenuContribution>()
  byId.set(canvasContribution.id, canvasContribution)
  for (const d of declared) byId.set(d.id, d)
  for (const p of st.providers) byId.set(p.id, p)
  return Array.from(byId.values())
}

function buildMenuConfig(
  contributions: readonly ContextMenuContribution[],
  menuCtx: ContextMenuContext,
): { items: ContextMenuItem[]; title?: string } {
  // priority 高者靠前（Tiptap 语义）
  const sorted = [...contributions].sort((a, b) => (b.priority ?? 100) - (a.priority ?? 100))
  const items: ContextMenuItem[] = []
  let lastPrio: number | null = null
  for (const p of sorted) {
    let contributed: ContextMenuItem[] = []
    try {
      contributed = p.contribute(menuCtx) ?? []
    } catch (e) {
      console.error(`contextMenu contributor "${p.id}" failed:`, e)
      continue
    }
    if (contributed.length === 0) continue
    const prio = p.priority ?? 100
    if (lastPrio !== null && prio !== lastPrio) {
      items.push({ id: `__sep-${items.length}`, label: '', separator: true })
    }
    lastPrio = prio
    items.push(...contributed)
  }

  // 标题：节点 title
  let title: string | undefined
  if (menuCtx.targetId) {
    const state = menuCtx.state as { _nodeMap?: Map<string, NodeDesc> } | null
    const t = state?._nodeMap?.get(menuCtx.targetId)?.attrs?.title
    title = typeof t === 'string' && t ? t : undefined
  }

  return { items: items.filter(i => i.separator || !i.disabled), title }
}

// ==================== DOM 渲染 ====================

function renderMenu(
  x: number,
  y: number,
  config: ContextMenuConfig,
  targetId: string | null,
  ctx: ExtensionContext<any, any>,
  onClose: () => void,
): HTMLElement {
  const menu = document.createElement('div')
  menu.className = 'tomind-context-menu'
  menu.style.cssText = [
    'position:fixed', `left:${x}px`, `top:${y}px`, 'min-width:190px', 'max-width:300px',
    'background:rgba(255,255,255,0.98)', 'border:1px solid rgba(0,0,0,0.1)',
    'border-radius:8px', 'box-shadow:0 4px 20px rgba(0,0,0,0.18)',
    'padding:4px', 'z-index:100', 'font:12px/1.5 -apple-system,"PingFang SC",sans-serif',
    'color:#333', 'user-select:none',
  ].join(';')

  if (config.title) {
    const head = document.createElement('div')
    head.textContent = config.title
    head.style.cssText = 'padding:4px 10px 6px;color:#999;border-bottom:1px solid rgba(0,0,0,0.06);margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap'
    menu.appendChild(head)
  }

  for (const item of config.items) {
    if (item.separator) {
      const hr = document.createElement('div')
      hr.style.cssText = 'height:1px;background:rgba(0,0,0,0.08);margin:4px 6px;'
      menu.appendChild(hr)
      continue
    }
    const row = document.createElement('div')
    row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:6px;cursor:pointer;'
    row.onmouseenter = () => { if (!item.disabled) row.style.background = 'rgba(0,120,255,0.08)' }
    row.onmouseleave = () => { row.style.background = 'transparent' }
    const icon = document.createElement('span')
    icon.textContent = item.icon ?? ''
    icon.style.cssText = 'width:14px;text-align:center;opacity:0.75'
    const label = document.createElement('span')
    label.textContent = item.label
    label.style.cssText = 'flex:1'
    row.appendChild(icon)
    row.appendChild(label)
    if (item.shortcut) {
      const sc = document.createElement('span')
      sc.textContent = item.shortcut
      sc.style.cssText = 'color:#aaa;font-size:11px'
      row.appendChild(sc)
    }
    if (item.disabled) {
      row.style.color = '#bbb'
      row.style.cursor = 'default'
    } else if (item.action) {
      row.onclick = () => {
        onClose()
        item.action!({ ctx, targetId })
        ctx.emit('contextMenu:action', { itemId: item.id, targetId })
      }
    }
    menu.appendChild(row)
  }

  document.body.appendChild(menu)

  // 视口 clamp
  const rect = menu.getBoundingClientRect()
  if (rect.right > window.innerWidth - 8) menu.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`
  if (rect.bottom > window.innerHeight - 8) menu.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`

  return menu
}

// ==================== Extension ====================

export const ContextMenuExtension = createExtension<Record<string, unknown>, ContextMenuStorage, ContextMenuEvents>({
  name: 'contextMenu',
  type: 'extension',
  // 低于各节点扩展：它们先就位，右键收集时贡献已可发现
  priority: 50,
  defaultOptions: { enabled: true },

  addStorage(): ContextMenuStorage {
    return { providers: [], closeMenu: null }
  },

  onCreate(ctx) {
    const st = ctx.storage as unknown as ContextMenuStorage

    const addProvider: CommandFn = (_state, _dispatch, args) => {
      const p = parseArgs<{ id?: string; priority?: number; contribute?: ContextMenuContribution['contribute'] }>(args)
      if (!p?.id || typeof p.contribute !== 'function') return false
      st.providers = st.providers.filter(x => x.id !== p.id)
      st.providers.push({ id: p.id, priority: p.priority, contribute: p.contribute })
      return true
    }
    const removeProvider: CommandFn = (_state, _dispatch, args) => {
      const p = parseArgs<{ id?: string }>(args)
      if (!p?.id) return false
      st.providers = st.providers.filter(x => x.id !== p.id)
      return true
    }
    const triggerAction: CommandFn = (_state, _dispatch, args) => {
      const p = parseArgs<{ itemId?: string; targetId?: string | null }>(args)
      if (!p?.itemId) return false
      const state = ctx.getState<SheetState>()
      const targetId = p.targetId ?? null
      const nodeType = targetId ? state?._nodeMap?.get(targetId)?.type ?? null : null
      const menuCtx: ContextMenuContext = { targetId, nodeType, mode: 'edit', state }
      const { items } = buildMenuConfig(collectContributions(ctx, st), menuCtx)
      const item = items.find(i => i.id === p.itemId)
      item?.action?.({ ctx, targetId })
      ctx.emit('contextMenu:action', { itemId: p.itemId, targetId })
      return true
    }
    const requestShow: CommandFn = (_state, _dispatch, args) => {
      const p = parseArgs<{ x?: number; y?: number; targetId?: string | null }>(args)
      if (!p) return false
      st.closeMenu?.()
      st.closeMenu = null
      showMenu(p.x ?? 0, p.y ?? 0, p.targetId ?? null, ctx, st)
      return true
    }

    ctx.registerCommand('contextMenu.addProvider', addProvider)
    ctx.registerCommand('contextMenu.removeProvider', removeProvider)
    ctx.registerCommand('contextMenu.triggerAction', triggerAction)
    ctx.registerCommand('contextMenu.show', requestShow)

    // ViewDesc（topic/boundary/relationship 的 righttap/longpress）统一发 contextmenu:show
    const handler = (data: { nodeId?: string | null; x?: number; y?: number }) => {
      st.closeMenu?.()
      st.closeMenu = null
      showMenu(data.x ?? 0, data.y ?? 0, data.nodeId ?? null, ctx, st)
    }
    ctx.on('contextmenu:show', handler)

    return () => {
      ctx.off('contextmenu:show', handler)
      ctx.unregisterCommand('contextMenu.addProvider')
      ctx.unregisterCommand('contextMenu.removeProvider')
      ctx.unregisterCommand('contextMenu.triggerAction')
      ctx.unregisterCommand('contextMenu.show')
      st.closeMenu?.()
      st.closeMenu = null
      st.providers = []
    }
  },

  onDOMMount(ctx) {
    const st = ctx.storage as unknown as ContextMenuStorage
    // 幂等：容器转发 + manager 直挂可能双入口，同一 storage 只绑一次
    if (st.domBound) return
    st.domBound = true

    // 画布/容器级 contextmenu：ViewDesc 命中节点时会先经 contextmenu:show 消费（consumed），
    // 未被消费的右键 = 空白区 → canvas 组菜单。30ms 观察窗区分两种来源。
    let observed = false
    let peekTimer: ReturnType<typeof setTimeout> | null = null
    const markObserved = () => { observed = true }
    const nodeShow = () => { observed = true }
    ctx.on('contextmenu:show', nodeShow)

    const onDomContext = (e: MouseEvent) => {
      const target = ctx.getContainer()
      if (!target.contains(e.target as Node)) return
      e.preventDefault()
      observed = false
      const x = e.clientX
      const y = e.clientY
      if (peekTimer) clearTimeout(peekTimer)
      peekTimer = setTimeout(() => {
        peekTimer = null
        if (observed) return
        st.closeMenu?.()
        st.closeMenu = null
        showMenu(x, y, null, ctx, st)
      }, 30)
    }
    // capture：leafer canvas 原生 contextmenu 也能兜住
    window.addEventListener('contextmenu', onDomContext, true)
    // ViewDesc 消费标记（onCreate 里那份 handler 之后跑，这里再兜一层）
    const setConsumed = () => markObserved()
    ctx.on('contextmenu:show', setConsumed)

    return () => {
      window.removeEventListener('contextmenu', onDomContext, true)
      ctx.off('contextmenu:show', nodeShow)
      ctx.off('contextmenu:show', setConsumed)
      if (peekTimer) clearTimeout(peekTimer)
    }
  },
})

/** 统一入口：（选中同步 →）收集 → 计算 → 渲染 */
function showMenu(
  x: number,
  y: number,
  targetId: string | null,
  ctx: ExtensionContext<any, any>,
  st: ContextMenuStorage,
): void {
  const state = ctx.getState<SheetState>()
  const nodeType = targetId ? state?._nodeMap?.get(targetId)?.type ?? null : null
  const mode = (ctx.query('toolbar:mode') as 'edit' | 'view') ?? 'edit'

  // 右键未选中的节点 → 先经模型层 Selection Step 选中它
  //（clipboard.copy/cut/paste 等全部以 selection 为作用对象，保证菜单操作命中右键目标）
  if (targetId && nodeType && mode === 'edit' && state?.doc) {
    const already = state.selection?.elements.some(e => e.id === targetId)
    if (!already) {
      const selType = (['topic', 'summary', 'relationship', 'boundary'] as const).includes(nodeType as 'topic')
        ? (nodeType as 'topic' | 'summary' | 'relationship' | 'boundary')
        : 'topic'
      ctx.dispatch(new Transaction(state.doc).setSelection({ elements: [{ id: targetId, type: selType }] }))
    }
  }

  const menuCtx: ContextMenuContext = { targetId, nodeType, mode, state }
  const config = buildMenuConfig(collectContributions(ctx, st), menuCtx)
  if (config.items.length === 0) return

  ctx.emit('contextMenu:show', { targetId, config })

  let menu: HTMLElement
  const close = () => {
    menu.remove()
    window.removeEventListener('pointerdown', onDocDown, true)
    window.removeEventListener('keydown', onKey, true)
    st.closeMenu = null
  }
  menu = renderMenu(x, y, config, targetId, ctx, close)
  st.closeMenu = close

  // 菜单外点击 / ESC 关闭（capture 阶段防 leafer 吞事件）
  const onDocDown = (e: PointerEvent) => {
    if (!menu.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close()
  }
  // 本次右键的 pointerdown 已过，下一帧再挂全局监听避免自杀
  requestAnimationFrame(() => {
    window.addEventListener('pointerdown', onDocDown, true)
    window.addEventListener('keydown', onKey, true)
  })
}
