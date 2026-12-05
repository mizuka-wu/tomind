/**
 * ToolbarExtension — 悬浮工具栏（往渲染层注入人类可用的控制区域）
 *
 * 布局（底部居中悬浮条，frosted 圆角）：
 *   [大纲面包屑: 根 › … › 当前节点]   [− 百分比 +  ▣适应  1:1]   [✏️/👁 模式]   [+子题 +同级 🗑]
 *
 * 状态语义：
 *   - edit（默认）：全量按钮
 *   - view：只留浏览控制（缩放/适应/1:1/面包屑），编辑组隐藏，
 *     并广播 'toolbar:modeChanged' 供其他扩展（keymap/双击编辑等）自行收手
 *   - mode 是 UI 状态，放 storage 不进 Transaction（不该进 undo 历史）
 *
 * 命令/查询：
 *   toolbar.setMode { mode: 'edit' | 'view' }
 *   toolbar.getMode（query）
 */

import { createExtension, parseArgs } from '@tomind/core'
import type { ExtensionContext, NodeDesc } from '@tomind/core'

export interface ToolbarEvents {
  'toolbar:modeChanged': { mode: ToolbarMode }
}

export type ToolbarMode = 'edit' | 'view'

interface ToolbarStorage extends Record<string, unknown> {
  mode: ToolbarMode
  el: HTMLElement | null
  refresh: (() => void) | null
}

// ==================== DOM 构建 ====================

function barStyle(): string {
  return [
    'position:absolute', 'left:50%', 'bottom:16px', 'transform:translateX(-50%)',
    'display:flex', 'align-items:center', 'gap:8px',
    'padding:6px 10px', 'border-radius:10px',
    'background:rgba(255,255,255,0.92)', 'border:1px solid rgba(0,0,0,0.08)',
    'box-shadow:0 2px 12px rgba(0,0,0,0.12)',
    'font:12px/1.4 -apple-system, "PingFang SC", sans-serif',
    'color:#333', 'z-index:20', 'user-select:none',
  ].join(';')
}

function btnStyle(): string {
  return [
    'border:none', 'background:transparent', 'cursor:pointer',
    'border-radius:6px', 'padding:5px 8px', 'font:inherit', 'color:#333',
  ].join(';')
}

function makeButton(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button')
  b.textContent = text
  b.title = title
  b.style.cssText = btnStyle()
  b.onmouseenter = () => { b.style.background = 'rgba(0,0,0,0.06)' }
  b.onmouseleave = () => { b.style.background = 'transparent' }
  b.onclick = (e) => { e.stopPropagation(); onClick() }
  return b
}

// ==================== 大纲面包屑 ====================

function nodeTitle(n: NodeDesc | null | undefined): string {
  const t = n?.attrs?.title
  return typeof t === 'string' && t ? t : (n?.type === 'root' ? '中心' : '?')
}

/** 选中节点 → 根 的 title 链（截断在 6 级，中间省略） */
function outlinePath(state: { doc?: NodeDesc; _parentMap?: ReadonlyMap<string, string>; _nodeMap?: ReadonlyMap<string, NodeDesc> }, selId: string | null): string[] {
  if (!state.doc || !selId) return []
  const parents = state._parentMap
  if (!parents) return []
  const chain: NodeDesc[] = []
  let cur: NodeDesc | undefined = state._nodeMap?.get?.(selId) ?? undefined
  let guard = 0
  while (cur && guard++ < 64) {
    chain.unshift(cur)
    const pid = parents.get(cur.id)
    if (!pid) break
    cur = state._nodeMap?.get?.(pid)
  }
  const titles = chain.map(nodeTitle)
  if (titles.length <= 6) return titles
  return [titles[0], '…', ...titles.slice(-4)]
}

// ==================== Extension ====================

export const ToolbarExtension = createExtension<Record<string, unknown>, ToolbarStorage, ToolbarEvents>({
  name: 'toolbar',
  type: 'extension',
  defaultOptions: { enabled: true },

  addStorage(): ToolbarStorage {
    return { mode: 'edit', el: null, refresh: null }
  },

  onCreate(ctx) {
    // 模式命令：dispatch 无 Transaction（UI 状态，不进 undo）
    ctx.registerCommand('toolbar.setMode', (state, _dispatch, params) => {
      const { mode } = parseArgs<{ mode?: ToolbarMode }>(params)
      if (mode !== 'edit' && mode !== 'view') return false
      const st = ctx.storage as ToolbarStorage
      if (st.mode === mode) return true
      st.mode = mode
      st.refresh?.()
      ctx.emit('toolbar:modeChanged', { mode })
      return true
    })

    ctx.registerQueryHandler('toolbar:mode', () => (ctx.storage as ToolbarStorage).mode)
  },

  onDOMMount(ctx) {
    const st = ctx.storage as ToolbarStorage

    const bar = document.createElement('div')
    bar.className = 'tomind-toolbar'
    bar.style.cssText = barStyle()

    // ---- 面包屑（大纲当前位置） ----
    const crumb = document.createElement('div')
    crumb.style.cssText = 'max-width:340px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#666; padding:0 4px;'
    bar.appendChild(crumb)

    const sep = () => {
      const s = document.createElement('div')
      s.style.cssText = 'width:1px; height:18px; background:rgba(0,0,0,0.1);'
      return s
    }
    bar.appendChild(sep())

    // ---- 缩放组（浏览态也保留） ----
    const zoomLabel = document.createElement('span')
    zoomLabel.style.cssText = 'min-width:42px; text-align:center; color:#333; cursor:pointer'
    zoomLabel.title = '点击恢复 100%'
    zoomLabel.onclick = () => { ctx.executeCommand('viewport.reset'); refresh() }

    bar.appendChild(makeButton('−', '缩小', () => { ctx.executeCommand('viewport.zoomOut'); refresh() }))
    bar.appendChild(zoomLabel)
    bar.appendChild(makeButton('＋', '放大', () => { ctx.executeCommand('viewport.zoomIn'); refresh() }))
    bar.appendChild(makeButton('▣', '适应画布', () => { ctx.executeCommand('viewport.fitMap'); refresh() }))
    bar.appendChild(makeButton('1:1', '实际大小', () => { ctx.executeCommand('viewport.reset'); refresh() }))
    bar.appendChild(sep())

    // ---- 模式切换 ----
    const modeBtn = makeButton('✏️', '切换 编辑/浏览 模式', () => {
      ctx.executeCommand('toolbar.setMode', { mode: st.mode === 'edit' ? 'view' : 'edit' })
    })
    bar.appendChild(modeBtn)

    // ---- 编辑组（仅 edit 模式显示） ----
    const editGroup = document.createElement('div')
    editGroup.style.cssText = 'display:flex; align-items:center; gap:4px;'
    editGroup.appendChild(sep())
    const selId = (): string | null => {
      const s = ctx.getState() as { selection?: { elements?: readonly { id: string }[] } } | null
      return s?.selection?.elements?.[0]?.id ?? null
    }
    editGroup.appendChild(makeButton('＋子题', '添加子主题 (Tab)', () => {
      const id = selId(); if (id) ctx.executeCommand('topic.addChild', { nodeId: id })
    }))
    editGroup.appendChild(makeButton('＋同级', '添加同级主题 (Enter)', () => {
      const id = selId(); if (id) ctx.executeCommand('topic.addSibling', { nodeId: id })
    }))
    editGroup.appendChild(makeButton('🗑', '删除主题 (Delete)', () => {
      const id = selId(); if (id) ctx.executeCommand('topic.delete', { nodeId: id })
    }))
    bar.appendChild(editGroup)

    // ---- 刷新 ----
    function refresh() {
      const state = ctx.getState() as {
        doc?: NodeDesc
        viewport?: { zoom: number }
        _parentMap?: ReadonlyMap<string, string>
        _nodeMap?: Map<string, NodeDesc>
        selection?: { elements?: readonly { id: string }[] }
      } | null
      if (!state) return

      // 面包屑
      const path = outlinePath(state, state.selection?.elements?.[0]?.id ?? null)
      crumb.textContent = path.length ? path.join(' › ') : '未选中节点'

      // 缩放百分比
      const z = state.viewport?.zoom ?? 1
      zoomLabel.textContent = Math.round(z * 100) + '%'

      // 模式外观
      const editing = st.mode === 'edit'
      modeBtn.textContent = editing ? '✏️' : '👁'
      editGroup.style.display = editing ? 'flex' : 'none'
    }

    st.el = bar
    st.refresh = refresh

    const handleUpdate = () => refresh()
    ctx.on('stateUpdate', handleUpdate)
    ctx.on('toolbar:modeChanged', handleUpdate)
    refresh()

    const container = ctx.getContainer()
    container.appendChild(bar)

    return () => {
      ctx.off('stateUpdate', handleUpdate)
      ctx.off('toolbar:modeChanged', handleUpdate)
      bar.remove()
      st.el = null
      st.refresh = null
    }
  },
})
