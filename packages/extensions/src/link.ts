/**
 * LinkExtension — 主题超链接（Vana insertHyperlink，真值键 Cmd+K）
 *
 * - topic.setHyperlink：写/清 attrs.link = { href, title? }（link part 图标随 attrs.link 显隐）
 * - link.openDialog / link.closeDialog：URL 输入对话框（回车落库、空串清除、Esc 取消）
 * - 渲染：LinkPartViewDesc（右侧蓝色链接角标，attrs['link'] 供数）
 */

import { createExtension, parseArgs, Transaction } from '@tomind/core'
import type { ExtensionContext } from '@tomind/core'
import { LinkPartViewDesc } from '@tomind/view'

interface SetLinkArgs { nodeId?: string; href?: string; title?: string }

const findNode = (doc: any, id: string): any => {
  let hit: any = null
  const walk = (n: any) => {
    if (hit || !n) return
    if (n.id === id) { hit = n; return }
    for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
  }
  walk(doc)
  return hit
}

export const LinkExtension = createExtension({
  name: 'link',
  type: 'extension',
  addContextMenu: () => (c) => {
    if (c.mode !== 'edit' || !c.targetId) return []
    if (c.nodeType !== 'topic' && c.nodeType !== 'detached') return []
    const st = c.state as { _nodeMap?: Map<string, { attrs?: Record<string, unknown> }> } | null
    const href = (st?._nodeMap?.get(c.targetId)?.attrs?.link as { href?: string } | undefined)?.href
    const items: Array<{ id: string; label: string; icon: string; shortcut?: string; action: (a: { ctx: any; targetId: string | null }) => void }> = []
    if (href && /^https?:\/\//i.test(href)) {
      items.push({ id: 'link.open', label: '打开链接', icon: '🔗', action: () => { window.open(href, '_blank', 'noopener') } })
    }
    items.push({ id: 'link.edit', label: href ? '编辑链接' : '添加链接', icon: '🔗', shortcut: '⌘K', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('link.openDialog', { nodeId: targetId }) } })
    if (href) {
      items.push({ id: 'link.remove', label: '删除链接', icon: '✂', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.setHyperlink', { nodeId: targetId, href: '' }) } })
    }
    return items
  },
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    ctx.registerPartView('link', LinkPartViewDesc)

    // ==================== 命令 ====================
    ctx.registerCommand<any>('topic.setHyperlink', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { nodeId, href, title } = parseArgs<SetLinkArgs>(params ?? {})
      const doc = state?.doc
      if (!doc) return false
      const ids = nodeId ? [nodeId]
        : (state.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id)
      if (ids.length === 0 || href === undefined) return false
      let touched = false
      let tr = new Transaction(doc)
      for (const id of ids as string[]) {
        const target = findNode(doc, id)
        if (!target) continue
        const before = (target.attrs?.link ?? null) as { href?: string } | null
        const next = href ? { href, ...(title ? { title } : {}) } : null
        if ((before?.href ?? null) === (next?.href ?? null)) continue
        tr = tr.setAttrs(id, { link: next })
        touched = true
      }
      if (!touched) return false
      dispatch(tr)
      return true
    }, { desc: '给主题设置/清除超链接（空 href=清除）；缺省作用当前选中（可多选）', args: { nodeId: 'string? — 目标主题，缺省当前选中', href: 'string — URL；空串清除', title: 'string? — 链接标题' } })

    // ==================== 对话框 ====================
    let dlg: HTMLElement | null = null
    let input: HTMLInputElement | null = null
    let targetId: string | null = null

    const closeDialog = () => {
      dlg?.remove()
      dlg = null
      input = null
      targetId = null
    }

    const commit = () => {
      const href = (input?.value ?? '').trim()
      const id = targetId
      closeDialog()
      ctx.executeCommand('topic.setHyperlink', { nodeId: id ?? undefined, href })
    }

    const openDialog = (nodeId?: string) => {
      const state = ctx.getState<any>()
      const selIds = (state?.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id) as string[]
      const id = nodeId ?? selIds[0] ?? null
      if (!id) return false
      targetId = id
      const existing = findNode(state?.doc, id)?.attrs?.link as { href?: string } | undefined
      if (!dlg) {
        dlg = document.createElement('div')
        dlg.className = 'tomind-link-dialog'
        dlg.style.cssText =
          'position:fixed;left:50%;top:80px;transform:translateX(-50%);z-index:1002;display:flex;gap:6px;' +
          'padding:8px 10px;background:#fff;border:1px solid #ddd;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,.14);' +
          'font:12px/1.4 -apple-system,"PingFang SC",sans-serif;'
        dlg.addEventListener('pointerdown', e => e.stopPropagation())
        input = document.createElement('input')
        input.placeholder = '输入链接地址（http(s)://…，留空回车清除链接）'
        input.style.cssText = 'width:320px;padding:5px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;outline:none;'
        input.addEventListener('keydown', e => {
          e.stopPropagation()
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          else if (e.key === 'Escape') { e.preventDefault(); closeDialog() }
        })
        const ok = document.createElement('button')
        ok.textContent = '确定'
        ok.style.cssText = 'padding:4px 12px;border:1px solid #2196F3;background:#2196F3;color:#fff;border-radius:6px;cursor:pointer;'
        ok.addEventListener('click', commit)
        const cancel = document.createElement('button')
        cancel.textContent = '取消'
        cancel.style.cssText = 'padding:4px 10px;border:1px solid #ddd;background:#fafafa;border-radius:6px;cursor:pointer;'
        cancel.addEventListener('click', closeDialog)
        dlg.append(input, ok, cancel)
        document.body.appendChild(dlg)
      } else {
        dlg.style.display = 'flex'
      }
      input!.value = existing?.href ?? ''
      input!.focus()
      input!.select()
      return true
    }

    ctx.registerCommand('link.openDialog', (_state, dispatch, params?: unknown) => {
      if (!dispatch) return true // canary：有选中即可开
      return openDialog(parseArgs<{ nodeId?: string }>(params ?? {})?.nodeId)
    }, { desc: '打开超链接输入对话框（载入当前主题的现有链接；Cmd+K 键位）', args: { nodeId: 'string? — 缺省当前选中主题' } })

    ctx.registerCommand('link.closeDialog', (_state, dispatch) => {
      if (!dispatch) return true
      closeDialog()
      return true
    }, { desc: '关闭超链接对话框（不落库）', args: {} })

    // 图标点击开链接（view 层 part/information tap 桥统一走此事件，
    // href 门在此把关；打开行为归 link 扩展，view 层零业务）
    const handleInfoTap = (data: unknown) => {
      const { nodeId } = (data ?? {}) as { nodeId?: string }
      if (!nodeId) return
      const state = ctx.getState<{ doc?: unknown } | null>()
      const link = findNode(state?.doc, nodeId)?.attrs?.link as { href?: string } | undefined
      if (link?.href && /^https?:\/\//i.test(link.href)) {
        window.open(link.href, '_blank', 'noopener')
      }
    }
    ctx.on('information:tap', handleInfoTap)

    return () => {
      ctx.off('information:tap', handleInfoTap)
      ctx.unregisterPartView('link')
      ctx.unregisterCommand('topic.setHyperlink')
      ctx.unregisterCommand('link.openDialog')
      ctx.unregisterCommand('link.closeDialog')
      closeDialog()
    }
  },
})
