/**
 * FindReplaceExtension — 查找替换（Vana editor.find，真值键 Cmd/Ctrl+F）
 *
 * - topic.replaceText：单题标题内替换（plain 语义，富文本风格展平，desc 注明）
 * - topic.replaceAll：全图命中一批单事务，undo 一步
 * - 面板（左上）：输入即搜（300ms debounce）、"n/m" 计数、Enter/Shift+Enter 或 ↑↓ 循环跳转
 *   跳转 = 选中 + 平移居中；替换后进下一处
 * - Esc 关面板并还原焦点
 */

import { createExtension, parseArgs, Transaction, getAttributeTitle, getPlainTextFromAttributeTitle, createAttributeTitleFromPlainText } from '@tomind/core'
import type { ExtensionContext, SheetState } from '@tomind/core'
import type { NodeDesc } from '@tomind/schema'
import { getViewLike } from './shared-types'

/** 忽略大小写全量替换（regex 元字符转义） */
// RegExp 元字符全转义必须含 $（MDN 推荐集 /[.*+?^${}()|[\]\\]/）——漏 $ 时
// '$100' 变行尾锚点+捕获，字面匹配静默失败（2026-12-08 找茬实锤）。
// 替换串里的 $ 同样要转义（$$/$1 语义），query 侧转义不保护 replacement。
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const replaceInsensitive = (text: string, query: string, replacement: string): string =>
  text.replace(new RegExp(escapeRegExp(query), 'gi'), replacement.replace(/\$/g, '$$$$'))

const findInTree = (root: NodeDesc, id: string): NodeDesc | null => {
  if (root.id === id) return root
  for (const k of ['attached', 'detached', 'callout', 'summary'] as const) {
    for (const c of (root.children?.[k] ?? [])) {
      const hit = findInTree(c, id)
      if (hit) return hit
    }
  }
  return null
}

/** 前序遍历所有 topic（含 root），命中 query（忽略大小写）→ id 列表 */
const collectMatches = (doc: NodeDesc, query: string): string[] => {
  const q = query.toLowerCase()
  const out: string[] = []
  const walk = (n: NodeDesc) => {
    if (!n) return
    if (n.type === 'topic') {
      const plain = getPlainTextFromAttributeTitle(getAttributeTitle(n.attrs))
      if (plain && plain.toLowerCase().includes(q)) out.push(n.id)
    }
    for (const k of ['attached', 'detached', 'callout', 'summary'] as const) for (const c of (n.children?.[k] ?? [])) walk(c)
  }
  walk(doc)
  return out
}

export const FindReplaceExtension = createExtension({
  name: 'find-replace',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    let panel: HTMLElement | null = null
    let searchInput: HTMLInputElement | null = null
    let replaceInput: HTMLInputElement | null = null
    let countLabel: HTMLElement | null = null
    let matches: string[] = []
    let idx = -1
    let debounceTimer: ReturnType<typeof setTimeout> | null = null

    // ==================== 命令层 ====================
    ctx.registerCommand<any>('topic.replaceText', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { nodeId, query, replacement = '' } = parseArgs<{ nodeId?: string; query?: string; replacement?: string }>(params ?? {})
      const doc = state?.doc
      if (!doc || !query) return false
      const id = nodeId ?? (state.selection?.elements ?? []).filter((e: any) => e.type === 'topic').map((e: any) => e.id)[0]
      if (!id) return false
      const target = findInTree(doc, id)
      if (!target) return false
      const plain = getPlainTextFromAttributeTitle(getAttributeTitle(target.attrs))
      if (!plain) return false
      const nextPlain = replaceInsensitive(plain, query, replacement)
      if (nextPlain === plain) return false
      const next = createAttributeTitleFromPlainText(nextPlain)
      dispatch(new Transaction(doc).setAttrs(id, {
        attributeTitle: next, title: nextPlain,
      }))
      return true
    }, { desc: '单主题标题内查找替换（忽略大小写；富文本风格将被展平为纯文本）', args: { nodeId: 'string? — 缺省当前选中', query: 'string — 查找原文', replacement: 'string? — 替换文，缺省空（=删除）' } })

    ctx.registerCommand<any>('topic.replaceAll', (state, dispatch, params?: unknown) => {
      if (!dispatch) return true
      const { query, replacement = '' } = parseArgs<{ query?: string; replacement?: string }>(params ?? {})
      const doc = state?.doc
      if (!doc || !query) return false
      let touched = false
      let tr = new Transaction(doc)
      const walk = (n: NodeDesc) => {
        if (!n) return
        if (n.type === 'topic') {
          const plain = getPlainTextFromAttributeTitle(getAttributeTitle(n.attrs))
          if (plain) {
            const nextPlain = replaceInsensitive(plain, query, replacement)
            if (nextPlain !== plain) {
              tr = tr.setAttrs(n.id, { attributeTitle: createAttributeTitleFromPlainText(nextPlain), title: nextPlain })
              touched = true
            }
          }
        }
        for (const k of ['attached', 'detached', 'callout', 'summary'] as const) for (const c of (n.children?.[k] ?? [])) walk(c)
      }
      walk(doc)
      if (!touched) return false
      dispatch(tr)
      return true
    }, { desc: '全图标题查找替换，一批单事务 undo 一步（忽略大小写；富文本风格将被展平）', args: { query: 'string — 查找原文', replacement: 'string? — 替换文，缺省空' } })

    // ==================== 导航 ====================
    const centerNode = (nodeId: string) => {
      const view = getViewLike(ctx)
      const app = view?.app
      if (!app?.tree) return
      const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
      let hit: any = null
      const walk = (n: any, d = 0) => {
        if (hit || d > 40) return
        if (String(n?.name ?? '') === 'topic-title:' + nodeId) { hit = n; return }
        for (const c of kids(n)) walk(c, d + 1)
      }
      walk(app.tree)
      if (!hit) return
      let sx = 0, sy = 0
      let n = hit
      while (n) { sx += n.x ?? 0; sy += n.y ?? 0; n = n.parent }
      const vw = app.config?.width ?? 1280, vh = app.config?.height ?? 720
      const t = ((): any => { let m = hit; while (m?.parent) m = m.parent; return m ?? app.tree })()
      t.x += vw / 2 - sx
      t.y += vh / 2 - sy
      app.tree.__updateRenderBounds?.()
    }

    const goTo = (i: number) => {
      if (matches.length === 0) { idx = -1; updateCount(); return }
      idx = ((i % matches.length) + matches.length) % matches.length
      const id = matches[idx]!
      ctx.executeCommand('selection.select', { nodeId: id })
      centerNode(id)
      updateCount()
    }
    const updateCount = () => {
      if (countLabel) countLabel.textContent = matches.length > 0 ? `${idx + 1}/${matches.length}` : (searchInput?.value ? '0/0' : '')
    }

    const refresh = (jumpToFirst: boolean) => {
      const q = searchInput?.value ?? ''
      const doc = ctx.getState<any>()?.doc
      matches = q && doc ? collectMatches(doc, q) : []
      if (matches.length === 0) { idx = -1; updateCount(); return }
      if (jumpToFirst) goTo(0)
      else if (idx >= matches.length) idx = matches.length - 1
      updateCount()
    }

    // ==================== 面板 UI ====================
    const buildPanel = () => {
      const container = ctx.query<HTMLElement>('getContainer') ?? document.body
      const el = document.createElement('div')
      el.className = 'tomind-find-panel'
      el.style.cssText =
        'position:absolute;top:12px;left:12px;z-index:60;width:280px;background:#fff;border:1px solid #e0e0e0;' +
        'border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.14);padding:10px 12px;font:13px/1.5 -apple-system,"PingFang SC",sans-serif;'
      el.addEventListener('pointerdown', e => e.stopPropagation())
      el.addEventListener('keydown', e => {
        if ((e.metaKey || e.ctrlKey) && /^(z|y)$/i.test(e.key)) return // 撤销/重做放行全局
        e.stopPropagation()
        if (e.key === 'Escape') { e.preventDefault(); closePanel() }
        else if (e.key === 'Enter') { e.preventDefault(); goTo(idx + (e.shiftKey ? -1 : 1)) }
      })

      const row1 = document.createElement('div')
      row1.style.cssText = 'display:flex;gap:6px;align-items:center;'
      searchInput = document.createElement('input')
      searchInput.placeholder = '查找'
      searchInput.style.cssText = 'flex:1;min-width:0;border:1px solid #ccc;border-radius:6px;padding:4px 8px;outline:none;'
      searchInput.addEventListener('input', () => {
        if (debounceTimer !== null) clearTimeout(debounceTimer)
        debounceTimer = setTimeout(() => { debounceTimer = null; refresh(true) }, 300)
      })
      countLabel = document.createElement('span')
      countLabel.style.cssText = 'min-width:36px;text-align:right;color:#888;font-size:12px;'
      const navPrev = mkBtn('↑', '上一处', () => goTo(idx - 1))
      const navNext = mkBtn('↓', '下一处', () => goTo(idx + 1))
      const closeBtn = mkBtn('×', '关闭', () => closePanel())
      row1.append(searchInput, countLabel, navPrev, navNext, closeBtn)

      const row2 = document.createElement('div')
      row2.style.cssText = 'display:flex;gap:6px;align-items:center;margin-top:8px;'
      replaceInput = document.createElement('input')
      replaceInput.placeholder = '替换为'
      replaceInput.style.cssText = 'flex:1;min-width:0;border:1px solid #ccc;border-radius:6px;padding:4px 8px;outline:none;'
      const replaceOne = mkBtn('替换', '替换当前', () => {
        const q = searchInput?.value ?? ''
        if (!q || idx < 0) return
        ctx.executeCommand('topic.replaceText', { nodeId: matches[idx], query: q, replacement: replaceInput?.value ?? '' })
        refresh(false)
        // 该题若已不命中，matches 收缩后 idx 自动落在下一处
        if (matches.length > 0) { if (idx >= matches.length) idx = 0; goTo(idx) }
      })
      const replaceAll = mkBtn('全部', '全部替换', () => {
        const q = searchInput?.value ?? ''
        if (!q) return
        ctx.executeCommand('topic.replaceAll', { query: q, replacement: replaceInput?.value ?? '' })
        refresh(true)
      })
      row2.append(replaceInput, replaceOne, replaceAll)

      el.append(row1, row2)
      container.appendChild(el)
      panel = el
    }
    const mkBtn = (label: string, title: string, fn: () => void) => {
      const b = document.createElement('button')
      b.textContent = label
      b.title = title
      b.style.cssText = 'border:1px solid #ddd;background:#fafafa;border-radius:5px;height:24px;padding:0 7px;cursor:pointer;font-size:12px;flex-shrink:0;'
      b.addEventListener('mousedown', e => e.preventDefault())
      b.addEventListener('click', fn)
      return b
    }

    const openPanel = () => {
      if (!panel) buildPanel()
      else panel.style.display = 'block'
      searchInput?.focus()
      searchInput?.select()
      if (searchInput?.value) refresh(true)
      return true
    }
    const closePanel = () => {
      if (panel) panel.style.display = 'none'
      matches = []; idx = -1
      getViewLike(ctx)?.app?.stageEl?.focus?.()
    }

    ctx.registerCommand('find.open', (_state, dispatch) => {
      if (!dispatch) return true
      return openPanel()
    }, { desc: '打开查找替换面板（输入即搜，Enter 循环跳转并平移居中）', args: {} })
    ctx.registerCommand('find.close', (_state, dispatch) => {
      if (!dispatch) return true
      closePanel()
      return true
    }, { desc: '关闭查找替换面板', args: {} })

    return () => {
      ctx.unregisterCommand('topic.replaceText')
      ctx.unregisterCommand('topic.replaceAll')
      ctx.unregisterCommand('find.open')
      ctx.unregisterCommand('find.close')
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      panel?.remove()
      panel = null; searchInput = null; replaceInput = null; countLabel = null; matches = []; idx = -1
    }
  },
})
