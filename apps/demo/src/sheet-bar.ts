/**
 * SheetBarUI — demo 层多画布编排（pane 容器工厂 + 底部标签栏）
 *
 * 为 SheetOpsExtension 提供 createSheetPane / showSheetPane / removeSheetPane query；
 * 标签栏：名字 + 关闭× + 新建按钮，随 sheet:change 刷新。
 * 画布 pane 与初始 #app 同屏互斥显隐（fixed inset0，demo 全屏布局）。
 */

import { createExtension } from '@tomind/core'
import { injectUiStyles } from '@tomind/ui'
import type { ExtensionContext } from '@tomind/core'

export const SheetBarUIExtension = createExtension({
  name: 'sheet-bar-ui',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    const wb = () => ctx.getWorkbook() as any
    const panes = new Map<string, HTMLElement>()
    const home = ctx.query<HTMLElement>('getContainer')
    if (home) {
      const firstId = wb()?.activeSheetId
      if (firstId) panes.set(firstId, home)
    }

    // ==================== pane 工厂（query 供 sheet-ops） ====================
    ctx.registerQueryHandler('createSheetPane', (id: unknown) => {
      const el = document.createElement('div')
      el.className = 'tomind-sheet-pane'
      el.dataset.sheetId = String(id)
      el.style.cssText = 'position:fixed;inset:0;background:#fff;'
      document.body.appendChild(el)
      panes.set(String(id), el)
      return el
    })
    ctx.registerQueryHandler('showSheetPane', (id: unknown) => {
      for (const [pid, el] of panes) el.style.display = pid === id ? 'block' : 'none'
      refresh()
    })
    ctx.registerQueryHandler('removeSheetPane', (id: unknown) => {
      const el = panes.get(String(id))
      el?.remove()
      panes.delete(String(id))
      refresh()
    })

    // ==================== 标签栏 ====================
    let bar: HTMLElement | null = null

    const refresh = () => {
      if (!bar) return
      const workbook = wb()
      const list: Array<{ id: string; name: string }> = workbook?.getSheetList?.() ?? []
      const active = workbook?.activeSheetId
      bar.innerHTML = ''
      for (const s of list) {
        const tab = document.createElement('div')
        const isActive = s.id === active
        tab.className = 'tomind-sheet-tab tm-tab'
        tab.setAttribute('aria-selected', String(isActive))
        tab.dataset.sheetId = s.id
        tab.textContent = s.name
        tab.style.cssText = 'border-width:1px;border-style:solid;border-bottom:none;border-radius:7px 7px 0 0;max-width:160px;overflow:hidden;'
        tab.addEventListener('pointerdown', e => e.stopPropagation())
        tab.addEventListener('click', () => {
          if (!isActive) ctx.executeCommand('sheet.setActive', { id: s.id })
        })
        const close = document.createElement('span')
        close.textContent = '×'
        close.title = '关闭画布'
        close.className = 'tm-tab-close'
        close.addEventListener('click', (e) => {
          e.stopPropagation()
          ctx.executeCommand('sheet.remove', { id: s.id })
        })
        tab.appendChild(close)
        bar.appendChild(tab)
      }
      const add = document.createElement('div')
      add.textContent = '＋'
      add.title = '新建画布（Cmd+Alt+N）'
      add.className = 'tomind-sheet-add tm-btn'
      add.style.cssText = 'margin-left:6px;font-size:14px;'
      add.addEventListener('pointerdown', e => e.stopPropagation())
      add.addEventListener('click', () => ctx.executeCommand('sheet.add'))
      bar.appendChild(add)
    }

    const buildBar = () => {
      injectUiStyles()
      bar = document.createElement('div')
      bar.id = 'tomind-sheet-bar'
      bar.className = 'tm-tabs'
      bar.style.cssText = 'position:fixed;left:12px;bottom:0;z-index:1001;display:flex;align-items:flex-end;'
      bar.addEventListener('pointerdown', e => e.stopPropagation())
      document.body.appendChild(bar)
      refresh()
    }
    buildBar()

    const onChange = () => refresh()
    wb()?.on?.('sheet:change', onChange)

    return () => {
      wb()?.off?.('sheet:change', onChange)
      ctx.unregisterQueryHandler('createSheetPane')
      ctx.unregisterQueryHandler('showSheetPane')
      ctx.unregisterQueryHandler('removeSheetPane')
      bar?.remove()
      bar = null
      panes.clear()
    }
  },
})
