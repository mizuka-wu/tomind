/**
 * KeymapExtension — 快捷键扩展
 *
 * 参考旧 KeyBind 模块，迁移为 Tiptap 风格 Extension
 *
 * 快捷键映射：
 * - Tab → 添加子主题
 * - Enter → 添加同级主题（Shift+Enter = 前面插入）
 * - Delete/Backspace → 删除选中
 * - Ctrl+Z → 撤销
 * - Ctrl+Shift+Z → 重做
 * - Ctrl+A → 全选
 * - 方向键 → 导航
 * - Space → 编辑选中主题
 */

import { createExtension } from '@tomind/core'
import { getKeyboardOwner } from '@tomind/view'
import type { ExtensionContext, SheetState } from '@tomind/core'

// ==================== 工具函数 ====================

/**
 * 规范化快捷键字符串
 *
 * 将事件转换为 Tiptap 风格的快捷键字符串
 * 如 'Mod-z', 'Mod-Shift-z', 'Tab', 'Enter'
 */
export function getShortcutFromEvent(event: KeyboardEvent): string | null {
  const parts: string[] = []

  // 修饰键
  if (event.metaKey || event.ctrlKey) {
    parts.push('Mod')
  }
  if (event.shiftKey) {
    parts.push('Shift')
  }
  if (event.altKey) {
    parts.push('Alt')
  }

  // 按键：字母键用 code（Mac 上 Alt+C 的 key 是 'ç'，code 恒为 KeyC）
  const letterMatch = /^Key([A-Z])$/.exec(event.code ?? '')
  const digitMatch = /^Digit([0-9])$/.exec(event.code ?? '')
  const key = letterMatch
    ? letterMatch[1].toLowerCase()
    : digitMatch && event.altKey // Mac 上 Alt+1 出 '¡'，数字带 Alt 也走 code
      ? digitMatch[1]
      : event.key
  if (key === ' ') {
    parts.push('Space')
  } else if (key === 'Tab') {
    parts.push('Tab')
  } else if (key === 'Enter') {
    parts.push('Enter')
  } else if (key === 'Escape') {
    parts.push('Escape')
  } else if (key === 'Backspace' || key === 'Delete') {
    parts.push('Delete')
  } else if (key === 'ArrowUp') {
    parts.push('Up')
  } else if (key === 'ArrowDown') {
    parts.push('Down')
  } else if (key === 'ArrowLeft') {
    parts.push('Left')
  } else if (key === 'ArrowRight') {
    parts.push('Right')
  } else if (key.length === 1) {
    // 单个字符
    // 字母统一小写：Shift 语义已由前缀表达（大写化曾致 Mod-Shift-B 绑定永不命中）
    parts.push(key.toLowerCase())
  } else if (/^F([1-9]|1[0-2])$/.test(key)) {
    // 功能键原样放行（F3 = 标签编辑）
    parts.push(key)
  } else {
    return null // 不支持的按键
  }

  return parts.join('-')
}

// ==================== 默认快捷键 ====================

/**
 * 创建默认快捷键映射
 */
/** 删除选中：relationship 优先分流（topic.delete 的 isTopicNode 闸门对
 *  关系线静默 no-op）；selection elements 双形态（实例/裸 id）兼容读 */
function deleteSelection(ctx: ExtensionContext<any, any>): boolean {
  const st = ctx.getState<any>()
  const els: readonly unknown[] = st?.selection?.elements ?? []
  const idOf = (e: unknown): string | null =>
    typeof e === 'string' ? e : ((e as { id?: string })?.id ?? null)
  const typeOf = (e: unknown): string | null =>
    (e as { type?: string; node?: { type?: string } })?.type
      ?? (e as { node?: { type?: string } })?.node?.type ?? null
  const doc = st?.doc
  let relId: string | null = null
  let hasTopic = false
  for (const e of els) {
    const id = idOf(e)
    if (!id) continue
    let t = typeOf(e)
    if (!t) {
      const find = (n: any): any => (n?.id === id ? n : (n?.children ? Object.values(n.children).flat().reduce<any>((a, c) => a ?? find(c), null) : null))
      t = find(doc)?.type ?? null
    }
    if (t === 'relationship') relId = id
    else hasTopic = true
  }
  if (relId && !hasTopic) return ctx.executeCommand('relationship.remove', { nodeId: relId })
  return ctx.executeCommand('topic.delete')
}

export function createDefaultKeymap(): Record<string, (ctx: ExtensionContext<any, any>) => boolean> {
  // map 系分侧保护：balanced 权重分侧的 rightNumber 只在 layout 层，
  // 模型命令算不出——键位层从 layout 读"头段右倾连续数"注入
  // sideBoundary（Vana moveTopicUp 列内移动对拍；无保护时左列首题
  // Alt-Up 会跨界翻去右列=视觉横跳）。两侧均上→下（SB map isUpToDown）
  // 故方向语义左右列一致，仅需边界。
  const mapSideBoundary = (ctx: ExtensionContext<any, any>): number | undefined => {
    const sh = ctx.getWorkbook().getActiveSheet() as ({
      state?: { doc?: { id?: unknown, attrs?: Record<string, unknown>, children?: { attached?: readonly { id: unknown }[] } } }
      layoutEngine?: { getLayoutResult(): { nodes: Map<unknown, { x: number; width: number }> } }
    }) | null
    const doc = sh?.state?.doc
    const cls = String(doc?.attrs?.structureClass ?? 'org.xmind.ui.map') // 缺省结构=map
    if (!doc || doc.id === undefined || !cls.startsWith('org.xmind.ui.map')) return undefined
    if (cls.endsWith('.unbalanced')) return undefined // 命令层已有 numRight 保护
    const kids = doc.children?.attached ?? []
    if (kids.length < 2) return undefined
    const nodes = sh?.layoutEngine?.getLayoutResult?.().nodes
    if (!nodes) return undefined
    const rc = nodes.get(doc.id)
    if (!rc) return undefined
    // 几何双验：中心显著偏侧（>半父宽+10 间隙）才算分列——org-chart 等
    // 居中排子的结构 dx≈0 不误伤
    const pcx = rc.x + rc.width / 2
    const off = rc.width / 2 + 10
    const sideOf = (k: { id: unknown }): 'r' | 'l' | 'c' => {
      const b = nodes.get(k.id)
      if (!b) return 'c'
      const cx = b.x + b.width / 2
      return cx >= pcx + off ? 'r' : cx <= pcx - off ? 'l' : 'c'
    }
    const sides = kids.map(sideOf)
    if (!sides.includes('r') || !sides.includes('l')) return undefined
    const n = sides.indexOf('l') // 分侧 map=头段右倾连续（calcNumRight 制）
    return n > 0 ? n : undefined
  }

  return {
    // ==================== 编辑操作 ====================

    // Tab → 添加子主题（Esc 清空后空选区：先回选根，对齐方向键兜底，
    // 否则焦点掉 body 后键盘编辑链全灭——2026-12-09 实测事故）
    'Tab': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      // 双保险：Tab 被隐形编辑载体 focus 捕获直进编辑，不经 keymap——
      // 载体上的 Tab 也走同一兜底链（Esc 失联事故）
      const ae = document.activeElement as HTMLElement | null
      if (ae?.classList?.contains('tomind-hidden-editor') && getKeyboardOwner().owner === 'canvas') {
        const st = ctx.getState<SheetState>()
        if ((st?.selection?.elements ?? []).length === 0) {
          const rootId = st?.doc?.id
          if (rootId) ctx.executeCommand('selection.select', { nodeId: rootId })
        }
        ctx.executeCommand('topic.addChild')
        return true
      }
      const st = ctx.getState<SheetState>()
      const els = st?.selection?.elements ?? []
      if (els.length === 0) {
        // 空选区：先锚根再继续原命令（Esc 失联事故兜底，一步即达不跳级）
        const rootId = st?.doc?.id
        if (!rootId) return false
        if (!ctx.executeCommand('selection.select', { nodeId: rootId })) return false
      }
      return ctx.executeCommand('topic.addChild')
    },

    // Enter → 添加同级主题（后面）
    'Enter': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      const st = ctx.getState<SheetState>()
      const els = st?.selection?.elements ?? []
      if (els.length === 0) {
        const rootId = st?.doc?.id
        if (!rootId) return false
        if (!ctx.executeCommand('selection.select', { nodeId: rootId })) return false
      }
      return ctx.executeCommand('topic.addSibling')
    },

    // Shift+Enter → 添加同级主题（前面）
    'Shift-Enter': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      const st = ctx.getState<SheetState>()
      const els = st?.selection?.elements ?? []
      if (els.length === 0) {
        const rootId = st?.doc?.id
        if (!rootId) return false
        if (!ctx.executeCommand('selection.select', { nodeId: rootId })) return false
      }
      return ctx.executeCommand('topic.addSiblingBefore')
    },

    // Delete → 删除选中（relationship 分流：topic.delete 的 isTopicNode
    // 闸门把关系线弹成静默 no-op——选中关系线 Delete 须走 relationship.remove）
    'Delete': (ctx) => deleteSelection(ctx),

    // Backspace → 删除选中（同 Delete）
    'Backspace': (ctx) => deleteSelection(ctx),

    // ==================== Xmind 快捷键族 ====================

    // Mod+Enter → 给选中主题加父题（Xmind Ctrl/Cmd+Enter）
    'Mod-Enter': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.addParent')
    },

    // Mod+Delete/Backspace → 只删本题、子题上移一级（Xmind Cmd+Delete 语义）
    'Mod-Delete': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.delete', { promoteChildren: true })
    },

    // Mod+Alt+C / Mod+Alt+V → 拷贝/粘贴样式（S8）
    'Mod-Alt-c': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('style.copy')
    },
    'Mod-Alt-v': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('style.paste')
    },

    // Mod+B/I/U → 选中主题整标题直打样式（Vana "Edit Text & Style" 语境分层：
    // 编辑态由 edit-bridge 就近拦成富文本区间样式，此处只管选中态）
    'Mod-b': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyTextStyle', { mark: 'bold' })
    },
    'Mod-i': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyTextStyle', { mark: 'italic' })
    },
    'Mod-u': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyTextStyle', { mark: 'underline' })
    },

    // Mod+Shift+I → 插入本地图片（Vana insertImage 真值键；注意 Cmd+Shift+I 亦是 DevTools 键）
    'Mod-Shift-i': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('image.openPicker')
    },

    // Mod+K → 超链接对话框（Vana insertHyperlink 真值键）
    'Mod-k': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('link.openDialog')
    },

    // Mod+Shift+P → 导出当前画布 PNG（Vana 快照键）
    'Mod-Shift-p': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('export.image', { format: 'png', scale: 2 })
    },

    // Mod+Alt+N → 新建画布；Shift+Mod+[ / ] → 上/下一画布（Vana addSheet/previousSheet/nextSheet）
    'Mod-Alt-n': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('sheet.add')
    },
    'Mod-Shift-[': (ctx) => ctx.executeCommand('sheet.prev'),
    'Mod-Shift-{': (ctx) => ctx.executeCommand('sheet.prev'),
    'Mod-Shift-]': (ctx) => ctx.executeCommand('sheet.next'),
    'Mod-Shift-}': (ctx) => ctx.executeCommand('sheet.next'),

    // Mod+F → 查找替换面板（Vana editor.find 真值键）
    'Mod-f': (ctx) => {
      return ctx.executeCommand('find.open')
    },

    // Mod+Shift+N → 备注面板（Vana showNotesEditor 真值键）
    'Mod-Shift-n': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('note.openPanel')
    },

    // Mod+Shift+B → 加外框（Vana addBoundary 真值键；原 Mod-B 让位 Bold，多选同父并框语义不变）
    'Mod-Shift-b': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      const els = ctx.getState<SheetState>()?.selection?.elements ?? []
      const topicIds = els.filter(e => e.type === 'topic').map(e => e.id)
      if (topicIds.length >= 2) return ctx.executeCommand('boundary.add', { nodeIds: topicIds })
      return ctx.executeCommand('boundary.add', topicIds.length === 1 ? { nodeId: topicIds[0] } : undefined)
    },

    // Shift+Alt+1/2/3 → 预设样式（Vana setStyleAsVeryImportant/Important/CrossOut）
    'Shift-Alt-1': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyPresetStyle', { preset: 'veryImportant' })
    },
    'Shift-Alt-2': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyPresetStyle', { preset: 'important' })
    },
    'Shift-Alt-3': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.applyPresetStyle', { preset: 'crossOut' })
    },

    // Mod+Shift+. / ,（实际 event.key 为 > <）→ 字号步进（Vana Shift+Cmd+./,）
    'Mod-Shift-.': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.changeFontSize', { delta: 2 })
    },
    'Mod-Shift->': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.changeFontSize', { delta: 2 })
    },
    'Mod-Shift-,': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.changeFontSize', { delta: -2 })
    },
    'Mod-Shift-<': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.changeFontSize', { delta: -2 })
    },

    // Mod+L → 多选两个主题时连联系线（源→目标按选中序）
    'Mod-l': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      const els = ctx.getState<SheetState>()?.selection?.elements ?? []
      const src = els.find((e: any) => e.type === 'topic')
      const tgt = els.filter((e: any) => e.type === 'topic')[1]
      if (!src || !tgt) return false
      return ctx.executeCommand('relationship.add', { sourceId: src.id, targetId: tgt.id })
    },

    // F3 → 编辑选中主题的标签（隐形编辑器 labels 态，逗号分隔）
    'F3': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.editLabels')
    },

    // ==================== Vana A 批：折叠族 / 副本 / 排序 / Marker ====================
    // 对表 XMind Vana main.js 加速器表（CmdOrCtrl → Mod）

    // Mod+/ → 折叠/展开选中支（Vana toggleBranch）
    'Mod-/': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('collapse.toggle')
    },

    // Mod+Alt+/ → 全折叠（Vana toggleAllBranch "Fold All Sub-Branches"）
    'Mod-Alt-/': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('collapse.collapseAll')
    },

    // Mod+Shift+/ → 全展开（tomind 补位：collapseAll 的反操作要有键）
    'Mod-Shift-/': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('collapse.expandAll')
    },

    // Mod+; → 仅显示本支（Vana toggleBranchOnly：收起其他所有支）
    'Mod-;': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('collapse.branchOnly')
    },

    // Mod+D → 副本（Vana duplicate：同层紧跟其后）
    'Mod-d': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.duplicate')
    },

    // Mod+1~7 → 优先级标记（Vana addMarkerOne..Seven）
    ...Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7].map(n => [
        `Mod-${n}`,
        (ctx: ExtensionContext<any, any>) => {
          const workbook = ctx.getWorkbook()
          if (!workbook.editable) return false
          return ctx.executeCommand('marker.addPriority', { index: n })
        },
      ]),
    ),

    // Alt+Mod+1~9 → 折叠到第 N 层（Vana toggleBranchLevelOne..Nine）
    ...Object.fromEntries(
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => [
        `Mod-Alt-${n}`,
        (ctx: ExtensionContext<any, any>) => {
          const workbook = ctx.getWorkbook()
          if (!workbook.editable) return false
          return ctx.executeCommand('collapse.toLevel', { level: n })
        },
      ]),
    ),

    // Alt+Mod+↑/↓ → 移到本层首位/末位（Vana moveTopicToTop/Bottom）
    'Mod-Alt-Up': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.moveToPosition', { position: 'first' })
    },
    'Mod-Alt-Down': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.moveToPosition', { position: 'last' })
    },

    // Shift+方向 → 扩展选区（Vana selectionNavigate*WithShift；旧 Mod-Up/Down 保留兼容）
    'Shift-Up': (ctx) => ctx.executeCommand('selection.extendUp'),
    'Shift-Down': (ctx) => ctx.executeCommand('selection.extendDown'),
    'Shift-Left': (ctx) => ctx.executeCommand('selection.extendLeft'),
    'Shift-Right': (ctx) => ctx.executeCommand('selection.extendRight'),

    // ==================== 同级换位（SB Alt+方向） ====================
    // SB 实证：LEFT/UP=向组首，RIGHT/DOWN=向组尾（exchange-sibling-topic.ts）

    'Alt-Up': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.exchangeSibling', { direction: 'up', sideBoundary: mapSideBoundary(ctx) })
    },

    'Alt-Left': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.exchangeSibling', { direction: 'up', sideBoundary: mapSideBoundary(ctx) })
    },

    'Alt-Down': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.exchangeSibling', { direction: 'down', sideBoundary: mapSideBoundary(ctx) })
    },

    'Alt-Right': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.exchangeSibling', { direction: 'down', sideBoundary: mapSideBoundary(ctx) })
    },

    // ==================== 历史操作 ====================

    // Mod-z → 撤销
    'Mod-z': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('history.undo')
    },

    // Mod-Shift-z → 重做
    'Mod-Shift-z': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('history.redo')
    },

    // ==================== 选择操作 ====================

    // Mod-a → 全选
    'Mod-a': (ctx) => {
      return ctx.executeCommand('selection.selectAll')
    },

    // ==================== 导航操作（只读模式也允许） ====================

    // 上 → 选择上方主题
    'Up': (ctx) => {
      return ctx.executeCommand('navigation.up')
    },

    // 下 → 选择下方主题
    'Down': (ctx) => {
      return ctx.executeCommand('navigation.down')
    },

    // 左 → 选择左侧主题/折叠
    'Left': (ctx) => {
      return ctx.executeCommand('navigation.left')
    },

    // 右 → 选择右侧主题/展开
    'Right': (ctx) => {
      return ctx.executeCommand('navigation.right')
    },

    // Mod+上 → 扩展选择上方
    'Mod-Up': (ctx) => {
      return ctx.executeCommand('selection.extendUp')
    },

    // Mod+下 → 扩展选择下方
    'Mod-Down': (ctx) => {
      return ctx.executeCommand('selection.extendDown')
    },

    // ==================== 其他操作 ====================

    // Space → 编辑选中主题（进入文本编辑模式）
    'Space': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.edit')
    },

    // Escape → 取消选择/退出编辑（Xmind：选区清空但键盘驻留画布——
    // 把焦点按回编辑载体（armed 隐形 input 复用为焦点锚），
    // 否则焦点掉 body，方向键/Tab 全失联）
    'Escape': (ctx) => {
      const ok = ctx.executeCommand('selection.clear')
      const el = document.querySelector<HTMLElement>('.tomind-hidden-editor')
      if (el) {
        // 锚回无条件调用 focus()（同元素 focus() 是 no-op，幂等安全）；
        // 键盘坞驻留态由 keyboard owner 契约识读，DOM 标记退役
        el.focus({ preventScroll: true })
      }
      return ok
    },

    // F2 → 编辑选中主题
    'F2': (ctx) => {
      const workbook = ctx.getWorkbook()
      if (!workbook.editable) return false
      return ctx.executeCommand('topic.edit')
    },

    // Mod-Shift-s → 保存
    'Mod-Shift-s': (ctx) => {
      return ctx.executeCommand('file.save')
    },
  }
}

// ==================== KeymapExtension ====================

/**
 * 快捷键扩展
 *
 * @example
 * ```typescript
 * // 使用默认快捷键
 * workbook.installExtension(KeymapExtension)
 *
 * // 自定义快捷键
 * const CustomKeymap = KeymapExtension.configure({
 *   keymap: {
 *     'Mod-z': (ctx) => { ... },
 *   },
 * })
 * workbook.installExtension(CustomKeymap)
 * ```
 */
export const KeymapExtension = createExtension({
  name: 'keymap',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    /** 自定义快捷键映射（会与默认映射合并） */
    keymap: {} as Record<string, (ctx: ExtensionContext<Record<string, unknown>, Record<string, unknown>>) => boolean>,
  },

  addKeyboardShortcuts() {
    // 合并默认快捷键和自定义快捷键
    const defaultKeymap = createDefaultKeymap()
    const opts = (this as unknown as { defaultOptions?: Record<string, unknown> })?.defaultOptions
    const rawKeymap = opts?.keymap
    const customKeymap = (rawKeymap && typeof rawKeymap === 'object')
      ? rawKeymap as Record<string, (ctx: ExtensionContext<Record<string, unknown>, Record<string, unknown>>) => boolean>
      : {}

    return {
      ...defaultKeymap,
      ...customKeymap,
    }
  },

  onCreate(ctx) {
    // 监听键盘事件
    // 载体归属闩：capture 相位先锁 owner（本次 keydown 全程同批消费，
    // bridge commit 在中间翻 storage/owner 不可信——blur 同步半程里 owner
    // 已见 canvas，同批 Enter 漏闸补发建兄弟，F3 labels 双 tr 事故）
    let dockOwnLatch: 'canvas' | 'editing' = 'canvas'
    const latchDockOwner = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      dockOwnLatch = t?.classList?.contains('tomind-hidden-editor')
        ? getKeyboardOwner().owner
        : 'canvas'
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      // 忽略输入框内的按键。隐形编辑载体（键盘坞）按 keyboard owner 裁决：
      // editing 归编辑链（bridge input 链独占）；canvas（armed 键入换台/
      // Escape 驻留）放行快捷键链——旧 data-tomind-passthrough DOM 标记
      // 的等价语义（commit 换主微任务尾翻，同批 Enter 余响仍归 editing 吞）
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return
      // 载体识别以 class 为准（isContentEditable 属性随 focus/blur 翻脸，
      // commit 同批 Enter 的 target=载体 blur 后属性已 false——从属性闸缝里
      // 漏进 Enter=建兄弟链，F3 labels 双 tr 事故实锤）
      const isDock = target.classList.contains('tomind-hidden-editor')
      if (isDock || target.isContentEditable) {
        if (isDock) {
          // 键盘坞 editing=编辑链独占（读事件开头闩值，commit 半程翻脸
          // 不可信）；canvas（驻留/armed）放行快捷键链——blur 后 ae 驻留
          // 期的 Mod+z undo 恰要靠放行链送达
          if (dockOwnLatch === 'editing') return
        } else {
          // 其他 contenteditable UI（note-panel 类）静默豁免不断链
          return
        }
      }

      const shortcut = getShortcutFromEvent(event)
      if (!shortcut) return

      // 获取 workbook 并处理快捷键
      const workbook = ctx.getWorkbook()
      const handled = workbook.handleKeyboardShortcut?.(shortcut) ?? false

      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    // 绑定到 document：capture 闩先于一切 bubble 监听
    document.addEventListener('keydown', latchDockOwner, true)
    document.addEventListener('keydown', handleKeyDown)

    // 返回清理函数
    return () => {
      document.removeEventListener('keydown', latchDockOwner, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  },
})
