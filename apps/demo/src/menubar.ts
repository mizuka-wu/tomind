/**
 * MenuBarUIExtension — demo 壳顶栏（五区蓝图第二批：顶栏区）
 *
 * 文件 / 编辑 / 插入 / 视图 四个下拉，全部只调 executeCommand（铁律：UI 零 state 触碰）。
 * 下拉菜单复用右键菜单同款 tm-menu tm-pop 类，一套皮肤两处消费。
 * 开合是 UI 态放 storage，不进 Transaction。
 */

import { createExtension } from '@tomind/core'
import { injectUiStyles } from '@tomind/ui'
import type { ExtensionContext } from '@tomind/core'

interface MenuEntry {
  label: string
  shortcut?: string
  enabled?: () => boolean
  run?: (ctx: ExtensionContext<any, any>) => void
  separator?: boolean
}

interface TopMenu {
  title: string
  entries: MenuEntry[]
}

function buildMenus(ctx: ExtensionContext<any, any>): TopMenu[] {
  const exec = (cmd: string, args?: unknown) => () => { ctx.executeCommand(cmd, args) }
  const hasSel = () => {
    const state = ctx.getState() as { selection?: { elements?: readonly unknown[] } } | null
    return (state?.selection?.elements?.length ?? 0) > 0
  }
  const can = (cmd: string) => () => {
    try {
      const r = ctx.executeCommand(cmd) as boolean | { ok?: boolean; success?: boolean } | undefined
      return r === true || (typeof r === 'object' && r !== null && (r.ok === true || r.success === true))
    } catch { return false }
  }
  return [
    {
      title: '文件',
      entries: [
        { label: '新建画布', shortcut: '⌘⌥N', run: exec('sheet.add') },
        { label: '保存', shortcut: '⌘S', run: exec('file.save') },
      ],
    },
    {
      title: '编辑',
      entries: [
        { label: '撤销', shortcut: '⌘Z', enabled: can('history.canUndo'), run: exec('history.undo') },
        { label: '重做', shortcut: '⇧⌘Z', enabled: can('history.canRedo'), run: exec('history.redo') },
        { separator: true, label: '' },
        { label: '剪切', shortcut: '⌘X', enabled: hasSel, run: exec('clipboard.cut') },
        { label: '复制', shortcut: '⌘C', enabled: hasSel, run: exec('clipboard.copy') },
        { label: '粘贴', shortcut: '⌘V', run: exec('clipboard.paste') },
      ],
    },
    {
      title: '插入',
      entries: [
        { label: '子主题', shortcut: 'Tab', enabled: hasSel, run: exec('topic.addChild') },
        { label: '同级主题', shortcut: 'Enter', enabled: hasSel, run: exec('topic.addSibling') },
        { label: '复制主题', shortcut: '⌘D', enabled: hasSel, run: exec('topic.duplicate') },
        { separator: true, label: '' },
        { label: '备注面板', enabled: hasSel, run: exec('note.openPanel') },
        { label: '插入图片', enabled: hasSel, run: exec('image.openPicker') },
        { label: '插入链接', enabled: hasSel, run: exec('link.openDialog') },
        { separator: true, label: '' },
        { label: '删除主题', shortcut: 'Del', enabled: hasSel, run: exec('topic.delete') },
      ],
    },
    {
      title: '视图',
      entries: [
        { label: '放大', shortcut: '⌘+', run: exec('viewport.zoomIn') },
        { label: '缩小', shortcut: '⌘−', run: exec('viewport.zoomOut') },
        { label: '适应画布', shortcut: '⌘0', run: exec('viewport.fitMap') },
        { label: '实际大小', run: exec('viewport.reset') },
      ],
    },
  ]
}

export const MenuBarUIExtension = createExtension({
  name: 'menubar-ui',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate() {
    return undefined
  },

  onDOMMount(ctx) {
    injectUiStyles()
    const bar = document.createElement('div')
    bar.className = 'tm-menubar'
    bar.id = 'tomind-menubar'
    const title = document.createElement('span')
    title.className = 'tm-menubar-title'
    title.textContent = '拾贝图'
    bar.appendChild(title)

    let openBtn: HTMLButtonElement | null = null
    let dropdown: HTMLElement | null = null

    const closeDropdown = () => {
      dropdown?.remove()
      dropdown = null
      openBtn?.setAttribute('aria-expanded', 'false')
      openBtn = null
      window.removeEventListener('pointerdown', onDocDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
    function onDocDown(e: PointerEvent) {
      const t = e.target
      if ((t instanceof Node && dropdown?.contains(t)) || openBtn?.contains(e.target as Node)) return
      closeDropdown()
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closeDropdown()
    }

    const showDropdown = (menu: TopMenu, btn: HTMLButtonElement) => {
      closeDropdown()
      const el = document.createElement('div')
      el.className = 'tm-menu tm-pop tm-menu-dropdown'
      for (const entry of menu.entries) {
        if (entry.separator) {
          const hr = document.createElement('div')
          hr.className = 'tm-menu-sep'
          el.appendChild(hr)
          continue
        }
        const row = document.createElement('div')
        row.className = 'tm-menu-item'
        const enabled = entry.enabled ? entry.enabled() : true
        if (!enabled) row.dataset.disabled = 'true'
        const label = document.createElement('span')
        label.className = 'tm-menu-label'
        label.textContent = entry.label
        row.appendChild(label)
        if (entry.shortcut) {
          const sc = document.createElement('span')
          sc.className = 'tm-menu-shortcut'
          sc.textContent = entry.shortcut
          row.appendChild(sc)
        }
        if (enabled && entry.run) {
          const run = entry.run
          row.onclick = () => { closeDropdown(); run(ctx) }
        }
        el.appendChild(row)
      }
      document.body.appendChild(el)
      const rect = btn.getBoundingClientRect()
      el.style.left = `${rect.left}px`
      el.style.top = `${rect.bottom + 4}px`
      dropdown = el
    }

    for (const menu of buildMenus(ctx)) {
      const btn = document.createElement('button')
      btn.className = 'tm-menubar-btn'
      btn.textContent = menu.title
      btn.setAttribute('aria-expanded', 'false')
      btn.onclick = () => {
        if (openBtn === btn) { closeDropdown(); return }
        showDropdown(menu, btn)
        openBtn = btn
        btn.setAttribute('aria-expanded', 'true')
        // 本次 pointerdown 已过，一帧后挂全局监听避免自杀（同 contextMenu 纪律）
        requestAnimationFrame(() => {
          window.addEventListener('pointerdown', onDocDown, true)
          window.addEventListener('keydown', onKey, true)
        })
      }
      bar.appendChild(btn)
    }

    document.body.appendChild(bar)
    return () => {
      closeDropdown()
      bar.remove()
    }
  },
})
