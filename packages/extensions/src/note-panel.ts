/**
 * NotePanelExtension — 富文本备注面板（Vana showNotesEditor，真值键 Shift+Cmd+N）
 *
 * - note.set：批量写 attrs.note（plain）+ attrs.noteHtml（内容 HTML），空则撤
 * - note.openPanel / note.closePanel：面板开关（keymap 走 executeCommand）
 * - 面板 contenteditable + B/I/U/列表工具条，输入 debounce 落库（undo 不碎）
 * - 开着面板换选中 → 跟随切题（stateUpdate 钩子，回写抑制防串写）
 */

import { createExtension, parseArgs, Transaction } from '@tomind/core'
import type { ExtensionContext, SheetState } from '@tomind/core'

interface OpenPanelArgs { nodeId?: string }

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const NotePanelExtension = createExtension({
  name: 'note-panel',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    let panel: HTMLElement | null = null
    let body: HTMLElement | null = null
    let currentId: string | null = null
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    let suppressInput = false

    const selectedTopicId = (): string | null => {
      const els = ctx.getState<SheetState>()?.selection?.elements ?? []
      const topics = els.filter(e => e.type === 'topic')
      return topics.length > 0 ? topics[0].id : null
    }

    // ==================== note.set 命令 ====================
    ctx.registerCommand<any>('note.set', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { nodeId, note, noteHtml } = parseArgs<{ nodeId?: string; note?: string; noteHtml?: string }>(params ?? {})
      const doc = state?.doc
      if (!doc) return false
      const ids = nodeId ? [nodeId]
        : (state.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id)
      if (ids.length === 0) return false
      let touched = false
      let tr = new Transaction(doc)
      for (const id of ids as string[]) {
        let target: any = null
        const walk = (n: any) => {
          if (target || !n) return
          if (n.id === id) { target = n; return }
          for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
        }
        walk(doc)
        if (!target) continue
        const before = (target.attrs ?? {}) as Record<string, unknown>
        const nextNote = note !== undefined ? (note || null) : (before.note ?? null)
        const nextHtml = noteHtml !== undefined ? (noteHtml || null) : (before.noteHtml ?? null)
        if ((before.note ?? null) === nextNote && (before.noteHtml ?? null) === nextHtml) continue
        tr = tr.setAttrs(id, { note: nextNote, noteHtml: nextHtml })
        touched = true
      }
      if (!touched) return false
      dispatch(tr)
      return true
    }, { desc: '写备注：plain + 富文本 HTML 双通道（空字符串=删除备注）；缺省作用当前选中（可多选）', args: { nodeId: 'string? — 目标主题，缺省当前选中', note: 'string? — 纯文本正文', noteHtml: 'string? — 富文本 HTML 正文' } })

    // ==================== 面板 UI ====================
    const TOOL_BTNS: Array<[string, string, string]> = [
      ['B', 'bold', '加粗'], ['I', 'italic', '斜体'], ['U', 'underline', '下划线'],
    ]

    const buildPanel = (): HTMLElement => {
      const container = ctx.query<HTMLElement>('getContainer') ?? document.body
      const el = document.createElement('div')
      el.className = 'tomind-note-panel'
      el.style.cssText =
        'position:absolute;top:140px;right:264px;width:300px;max-height:calc(100% - 152px);' +
        'display:flex;flex-direction:column;z-index:60;background:#fff;border:1px solid #e0e0e0;' +
        'border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.14);font:13px/1.5 -apple-system,"PingFang SC",sans-serif;'
      el.addEventListener('pointerdown', e => e.stopPropagation())
      el.addEventListener('keydown', e => {
        if ((e.metaKey || e.ctrlKey) && /^(z|y)$/i.test(e.key)) return // 撤销/重做放行全局
        e.stopPropagation() // 其余键面板内豁免
        if (e.key === 'Escape') { e.preventDefault(); closePanel() }
      })

      const header = document.createElement('div')
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-bottom:1px solid #f0f0f0;font-weight:600;'
      header.textContent = '备注'
      const close = document.createElement('button')
      close.textContent = '×'
      close.style.cssText = 'border:none;background:none;font-size:16px;cursor:pointer;color:#888;padding:0 4px;'
      close.addEventListener('click', () => closePanel())
      header.appendChild(close)

      const bar = document.createElement('div')
      bar.style.cssText = 'display:flex;gap:6px;padding:6px 12px;border-bottom:1px solid #f5f5f5;'
      for (const [label, cmd, title] of TOOL_BTNS) {
        const b = document.createElement('button')
        b.textContent = label
        b.title = title
        b.style.cssText = `border:1px solid #ddd;background:#fafafa;border-radius:4px;width:24px;height:22px;cursor:pointer;font-style:${label === 'I' ? 'italic' : 'normal'};text-decoration:${label === 'U' ? 'underline' : 'none'};font-weight:${label === 'B' ? '700' : '400'};`
        b.addEventListener('mousedown', e => e.preventDefault()) // 保选区
        b.addEventListener('click', () => { body?.focus(); document.execCommand(cmd) })
        bar.appendChild(b)
      }
      const listBtn = document.createElement('button')
      listBtn.textContent = '•≡'
      listBtn.title = '项目符号'
      listBtn.style.cssText = 'border:1px solid #ddd;background:#fafafa;border-radius:4px;height:22px;padding:0 6px;cursor:pointer;'
      listBtn.addEventListener('mousedown', e => e.preventDefault())
      listBtn.addEventListener('click', () => { body?.focus(); document.execCommand('insertUnorderedList') })
      bar.appendChild(listBtn)

      body = document.createElement('div')
      body.contentEditable = 'true'
      body.spellcheck = false
      body.style.cssText = 'flex:1;overflow:auto;padding:10px 12px;outline:none;min-height:120px;'
      body.addEventListener('input', schedulePersist)

      el.append(header, bar, body)
      container.appendChild(el)
      panel = el
      return el
    }

    const persist = () => {
      if (!body || !currentId) return
      const html = body.innerHTML
      const text = body.innerText.replace(/\u00a0/g, ' ').trim()
      const empty = text.length === 0
      ctx.executeCommand('note.set', {
        nodeId: currentId,
        note: empty ? '' : text,
        noteHtml: empty ? '' : (html.includes('<') ? html : ''),
      })
    }
    const schedulePersist = () => {
      if (suppressInput) return
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => { debounceTimer = null; persist() }, 500)
    }
    const flushPersist = () => {
      if (debounceTimer !== null) { clearTimeout(debounceTimer); debounceTimer = null }
      persist()
    }

    const loadNodeInto = (nodeId: string) => {
      if (!body) return
      suppressInput = true
      const node = ctx.getState<SheetState>()?.getNode?.(nodeId)
      const html = node?.attrs?.noteHtml as string | undefined
      const plain = node?.attrs?.note as string | undefined
      if (html) body.innerHTML = html
      else body.textContent = plain ?? ''
      suppressInput = false
      currentId = nodeId
    }

    const openPanel = (nodeId?: string) => {
      const id = nodeId ?? selectedTopicId()
      if (!id) return false
      if (!panel) buildPanel()
      else panel.style.display = 'flex'
      loadNodeInto(id)
      body?.focus()
      return true
    }
    const closePanel = () => {
      flushPersist()
      if (panel) panel.style.display = 'none'
      currentId = null
    }

    // 选区跟随：面板开着时切换选中 → 先落库旧题再切新题
    const followSelection = () => {
      if (!panel || panel.style.display === 'none' || currentId === null) return
      const sel = selectedTopicId()
      if (sel && sel !== currentId) {
        flushPersist()
        loadNodeInto(sel)
      }
    }
    ctx.on('stateUpdate', followSelection)

    // 画布笔记图标点击 → 开面板（syncParts 的 part tap 桥，按 part 分流；
    // 图标 tap 冒泡已选中该题，openPanel 缺省吃当前选中）
    const handleInfoTap = (data: unknown) => {
      const d = (data ?? {}) as { nodeId?: string; part?: string }
      if (d.part !== 'note' || !d.nodeId) return
      openPanel(d.nodeId)
    }
    ctx.on('information:tap', handleInfoTap)

    ctx.registerCommand('note.openPanel', (_state, dispatch, params?: unknown) => {
      if (!dispatch) return true // canary：可开
      return openPanel(parseArgs<OpenPanelArgs>(params ?? {})?.nodeId)
    }, { desc: '打开富文本备注面板并载入当前（或指定）主题备注，面板随选区切题', args: { nodeId: 'string? — 缺省当前选中主题' } })
    ctx.registerCommand('note.closePanel', (_state, dispatch) => {
      if (!dispatch) return true
      closePanel()
      return true
    }, { desc: '关闭备注面板（先落库未保存内容）', args: {} })

    return () => {
      ctx.off('stateUpdate', followSelection)
      ctx.off('information:tap', handleInfoTap)
      ctx.unregisterCommand('note.openPanel')
      ctx.unregisterCommand('note.closePanel')
      ctx.unregisterCommand('note.set')
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      panel?.remove()
      panel = null; body = null; currentId = null
    }
  },
})
