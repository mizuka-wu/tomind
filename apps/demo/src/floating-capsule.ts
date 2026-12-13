/**
 * FloatingCapsuleExtension — 悬浮胶囊（五区蓝图第三批：选区上方浮出）
 *
 * 两种形态：
 * - 选中单 topic → 复用 contextMenu 开放通道 items 的前 6 项 + ⋯ 溢出开完整右键菜单
 *   （一套 provider 两处消费，本文件零菜单逻辑）
 * - 标题编辑态 → 富文本组（B/I/红/大/清），编辑态走 editor.applyStyle 打选区
 *
 * 位置：选中节点盒上方 8px，视口 clamp（顶栏 36px 带避让）。
 * UI 态不进 Transaction；全部动作只调 item.action / executeCommand。
 */

import { createExtension } from '@tomind/core'
import { injectUiStyles } from '@tomind/ui'
import type { ExtensionContext } from '@tomind/core'

interface CapsuleItem {
  id: string
  label: string
  icon?: string
  disabled?: boolean
  separator?: boolean
  action?: (args: { ctx: ExtensionContext<any, any>; targetId: string | null }) => void
}

const MAX_INLINE = 6
const TOPBAR_H = 36

const RICH_DEFS: Array<{ text: string; title: string; css: string; style: Record<string, string> | null; clear?: boolean }> = [
  { text: 'B', title: '加粗', css: 'font-weight:700', style: { 'fo:font-weight': 'bold' } },
  { text: 'I', title: '斜体', css: 'font-style:italic;font-family:Georgia', style: { 'fo:font-style': 'italic' } },
  { text: 'A', title: '红字', css: 'color:#d94e5d', style: { 'fo:color': '#d94e5d' } },
  { text: '大', title: '大号', css: 'font-size:15px', style: { 'fo:font-size': '20' } },
  { text: '清', title: '清除文字样式', css: '', clear: true, style: null },
]

export const FloatingCapsuleExtension = createExtension({
  name: 'floating-capsule',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate() {
    return undefined
  },

  onDOMMount(ctx) {
    injectUiStyles()
    const el = document.createElement('div')
    el.id = 'tomind-capsule'
    el.className = 'tm-capsule tm-pop'
    el.style.display = 'none'
    el.addEventListener('mousedown', (e) => {
      // 不吃焦点：编辑态点胶囊保住 contenteditable 选区
      e.preventDefault()
    })
    el.addEventListener('pointerdown', (e) => e.stopPropagation())
    document.body.appendChild(el)

    let editingId: string | null = null

    const hide = () => { el.style.display = 'none' }

    const place = (nodeId: string) => {
      const layout = ctx.query<{ nodes: Map<string, { x: number; y: number; width: number; height: number }> }>('getLayout')
      const box = layout?.nodes.get(nodeId)
      // 渲染 pan/zoom 的唯一真相 = leafer zoomLayer（viewport state 不含内容居中偏移）
      const app = ctx.query<{ tree?: { zoomLayer?: { x: number; y: number; scaleX: number; scaleY: number } } }>('getLeaferApp')
      const zl = app?.tree?.zoomLayer
      const container = ctx.getContainer()
      if (!box || !zl || !container) { hide(); return }
      const rect = container.getBoundingClientRect()
      // 先挂内容再量宽高（display 切回 flex 后 measure）
      el.style.display = 'flex'
      const w = el.offsetWidth
      const h = el.offsetHeight
      const bx = rect.left + zl.x + box.x * zl.scaleX
      const by = rect.top + zl.y + box.y * zl.scaleY
      const bw = box.width * zl.scaleX
      const bh = box.height * zl.scaleY
      let left = bx + bw / 2 - w / 2
      left = Math.max(8, Math.min(window.innerWidth - w - 8, left))
      let top = by - h - 8
      if (top < TOPBAR_H + 4) top = by + bh + 8
      el.style.left = `${left}px`
      el.style.top = `${top}px`
    }

    const btn = (text: string, title: string, css: string, onclick: () => void) => {
      const b = document.createElement('button')
      b.className = 'tm-btn'
      b.textContent = text
      b.title = title
      if (css) b.style.cssText = css
      b.onclick = onclick
      return b
    }

    const renderRich = (nodeId: string) => {
      el.innerHTML = ''
      for (const def of RICH_DEFS) {
        el.appendChild(btn(def.text, def.title, def.css, () => {
          if (def.clear) { ctx.executeCommand('title.clearStyle', { nodeId }); return }
          const editing = document.querySelector('[data-tomind-rich-editing]')
          const cmd = editing ? 'editor.applyStyle' : 'title.applyStyle'
          ctx.executeCommand(cmd, { nodeId, style: def.style })
        }))
      }
      place(nodeId)
    }

    const renderSelect = (nodeId: string) => {
      const items = (ctx.query<CapsuleItem[]>('contextMenu:items', nodeId) ?? [])
        .filter(i => !i.separator && !i.disabled && i.action)
      if (items.length === 0) { hide(); return }
      el.innerHTML = ''
      const inline = items.slice(0, MAX_INLINE)
      for (const item of inline) {
        el.appendChild(btn(item.icon ? `${item.icon} ${item.label}` : item.label, item.label, '', () => {
          item.action!({ ctx, targetId: nodeId })
        }))
      }
      if (items.length > inline.length) {
        el.appendChild(btn('⋯', '更多', '', () => {
          const r = el.getBoundingClientRect()
          ctx.executeCommand('contextMenu.show', { x: r.left, y: r.bottom + 4, targetId: nodeId })
        }))
      }
      place(nodeId)
    }

    const refresh = () => {
      const mode = (ctx.query('toolbar:mode') as 'edit' | 'view') ?? 'edit'
      if (mode !== 'edit') { hide(); return }
      const state = ctx.getState() as { selection?: { elements?: readonly { id: string; type: string }[] } } | null
      const els = state?.selection?.elements ?? []
      const single = els.length === 1 && els[0].type === 'topic' ? els[0] : null
      if (!single) { hide(); return }
      if (editingId === single.id) renderRich(single.id)
      else renderSelect(single.id)
    }

    const onEditStart = (data?: { nodeId?: string }) => {
      if (!data?.nodeId) {
        // eslint-disable-next-line no-console
        console.warn('[capsule] edit:start without nodeId', data)
        return
      }
      editingId = data.nodeId
      // 编辑器载体出现有帧延迟，等一帧再判 rich 态渲染
      requestAnimationFrame(() => refresh())
    }
    const onEditEnd = () => {
      editingId = null
      refresh()
    }

    const onUpdate = () => refresh()
    ctx.on('stateUpdate', onUpdate)
    ctx.on('viewportChange', onUpdate)
    ctx.on('edit:start', onEditStart)
    ctx.on('edit:end', onEditEnd)
    ctx.on('toolbar:modeChanged', onUpdate)

    return () => {
      ctx.off('stateUpdate', onUpdate)
      ctx.off('viewportChange', onUpdate)
      ctx.off('edit:start', onEditStart)
      ctx.off('edit:end', onEditEnd)
      ctx.off('toolbar:modeChanged', onUpdate)
      el.remove()
    }
  },
})
