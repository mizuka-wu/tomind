/**
 * EditBridgeExtension — 文字编辑桥（DOM 隐形编辑器版）
 *
 * 编辑器 = 画布容器内的 contenteditable div（R2 起 WYSIWYG 富文本；
 * 类名保持 .tomind-hidden-editor：armed 态隐形、编辑态浮层可见）：
 * - IME composition 在真实 DOM input 内进行，天然规避 canvas 内编辑的 composition 打断问题
 * - 编辑入口统一走它：双击/标题 dblclick（edit:start）、topic.edit（F2/Space）、
 *   以及 **armed 键入**：选中主题后静置 ~400ms → 隐形 input 拿焦点（armed 态）；
 *   此时打字母 → 全量替换式进入编辑；Tab/Enter/Delete/方向键/Mod 组合等
 *   "编辑键集"里的键跳过编辑，原样放行给全局 keymap（防止键入抢快捷键）。
 * - live 预览：input 变化直接写场景 Text.text（不进 history），
 *   Enter/blur 提交才发 Transaction 写 model（title + attributeTitle 同步）。
 * 取代旧 LeaferJS TextEditor 三级兜底（openEditText/editor/prompt 全删）。
 */

import { createExtension, parseArgs, Transaction, getAttributeTitle, getPlainTextFromAttributeTitle, createAttributeTitleFromPlainText, isRichAttributeTitle } from '@tomind/core'
import type { AttributeTitle, AttributeTitleUnit } from '@tomind/core'
import type { ExtensionContext, SheetState } from '@tomind/core'
import { type ViewLike, getViewLike } from './shared-types'
import { CANVAS_KEYBOARD_OWNER, setKeyboardOwnerReader, type KeyboardOwner } from '@tomind/view'

/** 选中后静置多久进入 armed（ms） */
const ARM_DELAY_MS = 400

/**
 * 编辑键集：armed 态下这些键不触发键入编辑（放行给 keymap / 原生行为）。
 * printable 字符（无修饰键的单字符键）不在集内 → 触发全量替换编辑。
 */
const EDIT_PASS_KEYS = new Set([
  'Tab', 'Enter', 'Space', 'F2', 'Delete', 'Backspace', 'Escape',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End',
])

interface EditBridgeStorage extends Record<string, unknown> {
  editingNodeId: string | null
  originalText: string
  isEditing: boolean
  /** armed 目标节点（静置计时已到、等待键入） */
  armedNodeId: string | null
  composing: boolean
  /** 当前编辑目标字段：title（默认）或 labels（F3 标签编辑） */
  editField: 'title' | 'labels'
}

/** attrs.labels 结构（渲染层 LabelsRenderer 消费） */
interface LabelItem { id: string; text: string; color?: string }

function parseLabelsAttr(attrs: Record<string, unknown> | undefined): LabelItem[] {
  const raw = attrs?.labels
  return Array.isArray(raw) ? (raw as LabelItem[]) : []
}

function simpleId(): string {
  return `label-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export const EditBridgeExtension = createExtension<Record<string, unknown>, EditBridgeStorage>({
  name: 'edit-bridge',
  type: 'extension',

  addStorage(): EditBridgeStorage {
    return {
      editingNodeId: null,
      originalText: '',
      isEditing: false,
      armedNodeId: null,
      composing: false,
      editField: 'title',
    }
  },

  onCreate(ctx) {
    // 键盘归属单一真相 = storage（openEdit 同步置位=handler 即时拦截；
    // 归属广播 publishOwner 走 setTimeout——尾随本事件宏任务，同窗键余响
    // 仍归 editing 吞掉，下一键才换主。DOM 标记 passthrough 退役）
    // publishOwner 声明提前（openEdit/commit/abort 都引用）
    let ownerPub: KeyboardOwner = CANVAS_KEYBOARD_OWNER
    let pubTimer: ReturnType<typeof setTimeout> | null = null
    const publishOwner = (next: KeyboardOwner) => {
      if (pubTimer !== null) clearTimeout(pubTimer)
      // 微任务尾翻主：出本次事件链即生效，不跨到下一输入事件（同事件余响
      // 仍归旧归属吞掉；stale 一整个宏任务会把 commit→Escape 后的 Delete
      // 误吞成 editing，键盘族事故 2026-12-11）
      pubTimer = null
      void Promise.resolve().then(() => { ownerPub = next })
    }
    setKeyboardOwnerReader(() => ownerPub)

    /** 浏览模式闸门：一切编辑交互入口统一查 workbook.editable */
    const canEdit = () => ctx.getWorkbook()?.editable !== false

    // ==================== 隐形 input ====================
    let input: HTMLDivElement | null = null
    let armTimer: number | null = null
    let armTimeout: ReturnType<typeof setTimeout> | null = null
    /** live 预览的场景 Text 元素 */
    let liveEl: any = null
    let blurByCommit = false

    const HIDDEN_CSS =
      'position:absolute;opacity:0;width:1px;height:1px;border:0;padding:0;' +
      'left:0;top:0;z-index:-1;pointer-events:none;font-size:1px;white-space:pre;'
    const ensureInput = (): HTMLDivElement | null => {
      if (input && input.isConnected) return input
      const container = ctx.query<HTMLElement>('getContainer') ?? null
      if (!container) return null
      // contenteditable 载体：armed 隐形聚焦（类名沿用 hidden-editor 兼容既有测试），
      // 编辑态由 layoutRichEditor 升级为节点处可见 WYSIWYG 浮层
      input = document.createElement('div')
      input.className = 'tomind-hidden-editor'
      input.contentEditable = 'true'
      input.spellcheck = false
      input.setAttribute('aria-hidden', 'true')
      input.style.cssText = HIDDEN_CSS
      container.appendChild(input)
      wireInput(input)
      return input
    }

    /** 载体文本（纯文本视角）：遍历 childNodes，span 取 innerText */
    const carrierText = (el: HTMLElement): string => el.innerText ?? ''

    /** 收起编辑浮层：载体回隐形 */
    const resetOverlay = () => {
      if (input) {
        input.style.cssText = HIDDEN_CSS
        input.textContent = ''
        input.removeAttribute('data-tomind-rich-editing')
        input.setAttribute('aria-hidden', 'true')
      }
    }

    // ==================== R2 WYSIWYG 富文本浮层 ====================
    const FO_TO_CSS: Record<string, string> = {
      'fo:font-weight': 'fontWeight', 'fo:font-style': 'fontStyle', 'fo:color': 'color',
      'fo:font-size': 'fontSize', 'fo:background-color': 'backgroundColor',
      'fo:font-family': 'fontFamily', 'fo:text-decoration': 'textDecoration',
    }
    const CSS_TO_FO: Array<[string, string]> = [
      ['fontWeight', 'fo:font-weight'], ['fontStyle', 'fo:font-style'], ['color', 'fo:color'],
      ['fontSize', 'fo:font-size'], ['backgroundColor', 'fo:background-color'],
      ['textDecoration', 'fo:text-decoration'],
    ]

    /** 富文本 unit 动态键读口（spread 拷贝，无断言） */
    const unitStyle = (u: AttributeTitle[number]): Record<string, unknown> => ({ ...u })
    /** DOM style 标准 API 只认 kebab-case（原 style[camelKey] 索引两边都能吃） */
    const kebab = (k: string): string => k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())

    /** attributeTitle → contenteditable 内容（style 键映射 inline CSS） */
    const renderUnitsInto = (host: HTMLElement, units: AttributeTitle, plain: string) => {
      host.innerHTML = ''
      const list: AttributeTitle = units.length > 0 ? units : [{ text: plain }]
      for (const u of list) {
        const tn = document.createTextNode(u.text)
        const styled = Object.keys(FO_TO_CSS).filter(k => unitStyle(u)[k] !== undefined)
        if (styled.length > 0) {
          const span = document.createElement('span')
          for (const k of styled) span.style.setProperty(kebab(FO_TO_CSS[k]), String(unitStyle(u)[k]))
          span.appendChild(tn)
          host.appendChild(span)
        } else {
          host.appendChild(tn)
        }
      }
    }

    /** contenteditable DOM → attributeTitle units（继承式收集 + 相邻同风格合并） */
    const readUnitsFrom = (host: HTMLElement): AttributeTitle => {
      const raw: AttributeTitle = []
      const walk = (n: Node, inherited: Record<string, string | number>) => {
        if (n.nodeType === Node.TEXT_NODE) {
          const t = n.textContent ?? ''
          if (t.length > 0) raw.push({ ...inherited, text: t } as AttributeTitleUnit)
          return
        }
        if (n instanceof HTMLElement) {
          if (n.tagName === 'BR') { raw.push({ ...inherited, text: '\n' } as AttributeTitleUnit); return }
          const local: Record<string, string | number> = { ...inherited }
          for (const [cssKey, foKey] of CSS_TO_FO) {
            const v = n.style.getPropertyValue(kebab(cssKey))
            if (v && v !== 'normal' && v !== 'auto' && !/rgba?\(0, 0, 0, 0\)|transparent/.test(v)) local[foKey] = v
          }
          // execCommand 语义标签兜底（styleWithCSS 关闭/旧内核时）
          const tag = n.tagName
          if (tag === 'B' || tag === 'STRONG') local['fo:font-weight'] = 'bold'
          else if (tag === 'I' || tag === 'EM') local['fo:font-style'] = 'italic'
          else if (tag === 'U') local['fo:text-decoration'] = 'underline'
          else if (tag === 'FONT') {
            const c = n.getAttribute('color'); const z = n.getAttribute('size')
            if (c) local['fo:color'] = c
            if (z) local['fo:font-size'] = ({ '2': '10px', '3': '13px', '5': '20px', '6': '24px', '7': '32px' })[z] ?? `${z}`
          }
          for (const c of n.childNodes) walk(c, local)
        }
      }
      for (const c of host.childNodes) walk(c, {})
      const styleKey = (u: AttributeTitleUnit) =>
        JSON.stringify(Object.entries(u).filter(([k]) => k !== 'text').sort(([a], [b]) => a.localeCompare(b)))
      const merged: AttributeTitle = []
      for (const u of raw) {
        const prev = merged[merged.length - 1]
        if (prev && prev.text.length > 0 && u.text.length > 0 && styleKey(prev) === styleKey(u)) {
          merged[merged.length - 1] = { ...prev, text: prev.text + u.text }
        } else merged.push(u)
      }
      return merged
    }

    /** 编辑态浮层：定位到节点 layout box（container 相对），主题样式匹配 */
    const layoutRichOverlay = (el: HTMLElement, nodeId: string): boolean => {
      const view = getViewLike(ctx)
      const layout = view?.layoutEngine?.getLayoutResult?.() as
        { nodes?: Map<string, { x: number; y: number; width: number; height: number }> } | undefined
      const box = layout?.nodes?.get(nodeId)
      if (!box) return false
      const state = ctx.getState<SheetState>()
      const zoom = state?.viewport?.zoom ?? 1
      // pan = Σ 平移层（tree 链，同 free-topic 换算）
      const app = view?.app
      let panX = 0, panY = 0
      let n: any = app?.tree
      while (n) { panX += n.x ?? 0; panY += n.y ?? 0; n = n.parent }

      const wb = ctx.getWorkbook()
      const st = wb?.styleEngine?.getLeaferStyle?.(state, nodeId) ?? {}
      const fontColor = (st.fontColor ?? st.color ?? '#333') as string
      const fill = (st.fillColor ?? '#ffffff') as string
      const fontSize = typeof st.fontSize === 'number' ? st.fontSize : 14

      el.style.cssText =
        `position:absolute;z-index:50;opacity:1;pointer-events:auto;outline:none;` +
        `left:${panX + box.x * zoom}px;top:${panY + box.y * zoom}px;` +
        `min-width:${Math.max(40, box.width * zoom)}px;min-height:${box.height * zoom}px;` +
        `font:${Math.round(fontSize * zoom)}px/1.4 -apple-system,'PingFang SC',sans-serif;` +
        `color:${fontColor};background:${fill};padding:2px 6px;border-radius:8px;` +
        `box-shadow:0 0 0 2px #4d90fe;white-space:pre;overflow:hidden;caret-color:${fontColor};`
      el.removeAttribute('aria-hidden')
      el.setAttribute('data-tomind-rich-editing', '1')
      return true
    }

    const disarm = () => {
      if (armTimer !== null) { cancelAnimationFrame(armTimer); armTimer = null }
      if (armTimeout !== null) { clearTimeout(armTimeout); armTimeout = null }
      const wasArmed = ctx.storage.armedNodeId !== null
      ctx.storage.armedNodeId = null
      if (wasArmed && !ctx.storage.isEditing) publishOwner(CANVAS_KEYBOARD_OWNER)
      // 焦点是 state 的投影：state 已不武装/编辑，DOM 就不该把焦点留在载体上
      // （旧病：disarm 只撕标记不 blur——僵尸焦点无 passthrough，keymap 门禁
      // 把 Delete 等全吞，undo 链下实测复现 2026-12-11）
      if (input && document.activeElement === input && !ctx.storage.isEditing) input.blur()
    }

    const cancelEditUi = () => {
      // 恢复 live 预览前文字（未提交的编辑视觉回滚）
      if (liveEl) {
        liveEl.text = ctx.storage.originalText
      }
    }

    const commit = () => {
      const storage = ctx.storage
      if (!storage.isEditing || !storage.editingNodeId || !input) return
      const nodeId = storage.editingNodeId
      const finalText = carrierText(input)
      const field = storage.editField
      // 先置全部状态与 blurByCommit，再 blur —— input.blur() 同步派发 blur
      // 事件，若标志后设，blur 处理器会重入 commit（双提交：labels+title 串写）
      blurByCommit = true
      storage.isEditing = false
      storage.editingNodeId = null
      storage.originalText = ''
      storage.editField = 'title'
      publishOwner(CANVAS_KEYBOARD_OWNER)
      liveEl = null
      disarm()
      input.blur()
      const state = ctx.getState<SheetState>()
      const node = state?.getNode?.(nodeId)
      if (field === 'labels') {
        const beforeLabels = parseLabelsAttr(node?.attrs ?? {})
        const next: LabelItem[] = finalText.split(/[,，]/).map(s => s.trim()).filter(Boolean)
          .map(t => ({ id: simpleId(), text: t }))
        const beforeKey = beforeLabels.map(l => l.text).join(',')
        const nextKey = next.map(l => l.text).join(',')
        if (state && beforeKey !== nextKey) {
          ctx.dispatch(new Transaction(state.doc).setAttrs(nodeId, { labels: next }))
        }
        return
      }
      const before = node
        ? getPlainTextFromAttributeTitle(getAttributeTitle(node.attrs ?? {}))
        : ''
      const richMode = input.hasAttribute('data-tomind-rich-editing')
      let nextTitle = finalText
      let nextAttr: ReturnType<typeof createAttributeTitleFromPlainText> | AttributeTitle
      if (richMode) {
        const units = readUnitsFrom(input)
        nextTitle = units.map(u => u.text).join('')
        const oldUnits = node ? getAttributeTitle(node.attrs ?? {}) : []
        const unchanged = nextTitle === before &&
          JSON.stringify(units) === JSON.stringify(oldUnits)
        resetOverlay()
        if (liveEl) liveEl.alpha = 1
        if (unchanged || !state) return
        nextAttr = isRichAttributeTitle(units) ? units : createAttributeTitleFromPlainText(nextTitle)
      } else {
        if (finalText === before) {
          if (liveEl) liveEl.alpha = 1
          return
        }
        nextAttr = createAttributeTitleFromPlainText(finalText)
      }
      if (state) {
        // Transaction 不可变：setAttrs 返回新实例，必须接住再 dispatch
        const tr = new Transaction(state.doc).setAttrs(nodeId, {
          title: nextTitle,
          attributeTitle: nextAttr,
        })
        ctx.dispatch(tr)
      }
    }

    const abortEdit = () => {
      const storage = ctx.storage
      if (!storage.isEditing) return
      cancelEditUi()
      if (input?.hasAttribute('data-tomind-rich-editing')) resetOverlay()
      if (liveEl) liveEl.alpha = 1
      storage.isEditing = false
      storage.editingNodeId = null
      storage.originalText = ''
      publishOwner(CANVAS_KEYBOARD_OWNER)
      liveEl = null
      input?.blur()
      blurByCommit = true
    }

    /** 打开编辑：hidden input 聚焦载文。replaceMode=键入替换（清文后接首字符） */
    const openEdit = (nodeId: string, initialText: string, replaceWith?: string, field: 'title' | 'labels' = 'title') => {
      const el = ensureInput()
      if (!el) return
      const storage = ctx.storage
      storage.isEditing = true
      storage.editingNodeId = nodeId
      storage.originalText = initialText
      storage.editField = field
      publishOwner({ owner: 'editing', editingNodeId: nodeId })
      // storage 同步真相即写入（上方），广播走 publishOwner 尾随宏任务
      disarm()
      // labels 编辑不做标题 live 预览（避免把标签字样涂进标题）
      liveEl = field === 'title' ? findTextElement(ctx, nodeId) : null
      // R2 WYSIWYG：title 且能定位 layout box → 富文本浮层载 attributeTitle spans
      let richMode = false
      if (field === 'title') {
        const node = getArmedNode(nodeId)
        richMode = layoutRichOverlay(el, nodeId)
        if (richMode) {
          if (replaceWith !== undefined) el.textContent = replaceWith
          else renderUnitsInto(el, getAttributeTitle(node?.attrs ?? {}), initialText)
          // canvas 原文让位（浮层接管视觉）；commit/abort 还原
          if (liveEl) liveEl.alpha = 0
        }
      }
      if (!richMode) el.textContent = replaceWith !== undefined ? replaceWith : initialText
      if (replaceWith !== undefined && liveEl) liveEl.text = replaceWith
      // 编辑态：撤掉透传标记，全局快捷键（keymap/view keydown）一律豁免
      el.removeAttribute('data-tomind-passthrough')
      el.focus()
      placeCaretEnd(el)
    }

    const wireInput = (el: HTMLDivElement) => {
      el.addEventListener('compositionstart', () => { ctx.storage.composing = true })
      el.addEventListener('compositionend', () => {
        ctx.storage.composing = false
        if (ctx.storage.isEditing && liveEl) liveEl.text = carrierText(el)
      })
      el.addEventListener('input', () => {
        if (ctx.storage.isEditing && !ctx.storage.composing && liveEl) {
          liveEl.text = carrierText(el)
        }
      })
      // 粘贴一律纯文本（外部样式不进主题盒）
      el.addEventListener('paste', (e: ClipboardEvent) => {
        e.preventDefault()
        const t = e.clipboardData?.getData('text/plain') ?? ''
        document.execCommand('insertText', false, t)
      })
      el.addEventListener('keydown', (e: KeyboardEvent) => {
        const storage = ctx.storage
        if (storage.isEditing) {
          // 编辑内富文本快捷键：Mod+B/I 作用选区（execCommand 保选区与 IME 态）
          if ((e.metaKey || e.ctrlKey) && storage !== null && (e.key === 'b' || e.key === 'B')) {
            e.preventDefault()
            document.execCommand('styleWithCSS', false, 'true')
            document.execCommand('bold')
            return
          }
          if ((e.metaKey || e.ctrlKey) && (e.key === 'i' || e.key === 'I')) {
            e.preventDefault()
            document.execCommand('styleWithCSS', false, 'true')
            document.execCommand('italic')
            return
          }
          // Mod+U → 下划线（浏览器保留键 Cmd+U=查看源码，必须拦）
          if ((e.metaKey || e.ctrlKey) && (e.key === 'u' || e.key === 'U')) {
            e.preventDefault()
            document.execCommand('styleWithCSS', false, 'true')
            document.execCommand('underline')
            return
          }
          // Mod+Enter → 编辑内换行（Vana enterLineBreak 真值；commit 只归裸 Enter）
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            if (!document.execCommand('insertLineBreak')) {
              document.execCommand('insertHTML', false, '<br>')
            }
            return
          }
          if (e.key === 'Enter') { e.preventDefault(); commit() }
          else if (e.key === 'Escape') { e.preventDefault(); abortEdit() }
          // 编辑中其他键（含 Tab 光标移动？Tab 在 input 里是焦点键）：
          // 编辑态 Tab 也视为提交+放行由后续 keymap 处理——commit 后 keydown 已 target 在 input，
          // 不会二次进 keymap；折中：Tab = 提交编辑，随后的 Tab 由 keymap 补建子题语义暂不链式（P0 记录）
          else if (e.key === 'Tab') { e.preventDefault(); commit() }
          return
        }
        if (storage.armedNodeId && !e.metaKey && !e.ctrlKey && !e.altKey && !EDIT_PASS_KEYS.has(e.key)) {
          // armed 键入：全量替换进入编辑，首字符随键入进入
          if (e.key.length === 1 && !storage.composing) {
            e.preventDefault()
            const node = getArmedNode(storage.armedNodeId)
            const beforeText = node
              ? getPlainTextFromAttributeTitle(getAttributeTitle(node.attrs ?? {}))
              : ''
            openEdit(storage.armedNodeId, beforeText, e.key)
          }
          // 编辑键集的键：不 preventDefault，冒泡给全局 keymap
        }
      })
      el.addEventListener('blur', () => {
        if (blurByCommit) { blurByCommit = false; return }
        if (ctx.storage.isEditing) commit()
        // armed 态失焦（点了别处）：解除
        disarm()
      })
    }

    const getArmedNode = (nodeId: string) => {
      const state = ctx.getState<SheetState>()
      return state?.getNode?.(nodeId) ?? null
    }

    /** selection 变化 → 静置计时 armed */
    const onSelectionChanged = () => {
      if (!canEdit()) return
      disarm()
      const state = ctx.getState<SheetState>()
      const selectedId = state?.selection?.elements?.[0]?.id
      if (!selectedId) return
      // 正在编辑该节点则不重复 arm
      if (ctx.storage.isEditing && ctx.storage.editingNodeId === selectedId) return
      const deadline = performance.now() + ARM_DELAY_MS
      let done = false
      const doArm = () => {
        if (done) return
        done = true
        if (armTimer !== null) { cancelAnimationFrame(armTimer); armTimer = null }
        if (armTimeout !== null) { clearTimeout(armTimeout); armTimeout = null }
        if (!ctx.storage.isEditing && canEdit()) {
          ctx.storage.armedNodeId = selectedId
          ctx.storage.originalText = ''
          publishOwner({ owner: 'canvas', editingNodeId: null, armed: true })
          // 隐形 focus：不抢可见焦点体验（opacity 0），但 keydown 能进 input
          const el = ensureInput()
          if (el) el.setAttribute('data-tomind-passthrough', '1')
          el?.focus()
        }
      }
      const tick = () => { if (performance.now() >= deadline) doArm() }
      // setTimeout + RAF 双通道：任一被宿主冻结（Leafer player / RAF 饿死）另一路兜底
      const loop = () => { armTimer = null; tick(); if (!done) armTimer = requestAnimationFrame(loop) }
      armTimer = requestAnimationFrame(loop)
      armTimeout = setTimeout(doArm, ARM_DELAY_MS)
    }

    // selection:changed 由 selection 扩展在变更命令成功后广播（非 BaseEventMap 键），跨扩展监听走窄 cast
    ctx.on('selection:changed', onSelectionChanged)

    // edit:start（双击/标题编辑/F2、Space → topic.edit）→ 隐形编辑器
    ctx.on('edit:start', ({ nodeId, node }) => {
      if (!canEdit()) return
      const storage = ctx.storage
      if (storage.isEditing && storage.editingNodeId === nodeId) return
      if (storage.isEditing && storage.editingNodeId !== nodeId) abortEdit()
      const attributeTitle = getAttributeTitle(node?.attrs ?? {})
      const currentText = getPlainTextFromAttributeTitle(attributeTitle)
      openEdit(nodeId, currentText)
    })

    // 键盘归属查询命令（HTTP/测试面）：owner 真相直读 storage
    ctx.registerCommand<SheetState>('keyboard.isEditing', (
      _state: SheetState,
      _dispatch: ((tr: unknown) => void) | null,
      _args?: unknown,
    ): boolean => ctx.storage.isEditing)

    ctx.registerCommand<SheetState>('topic.edit', (
      state,
      _dispatch: ((tr: unknown) => void) | null,
      _args?: unknown,
    ): boolean => {
      if (!canEdit()) return false
      const selectedId = state?.selection?.elements?.[0]?.id
      if (!selectedId) return false
      const node = state?.getNode(selectedId)
      if (!node) return false
      const attributeTitle = getAttributeTitle(node.attrs ?? {})
      openEdit(selectedId, getPlainTextFromAttributeTitle(attributeTitle))
      return true
    })

    // editor.applyStyle — 编辑态选区富文本样式（面板/快捷键共用入口）
    ctx.registerCommand<SheetState>('editor.applyStyle', (
      _state,
      _dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      if (!ctx.storage.isEditing || !input) return false
      if (!input.hasAttribute('data-tomind-rich-editing')) return false
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || !input.contains(sel.anchorNode)) return false
      input.focus()
      document.execCommand('styleWithCSS', false, 'true')
      const p = parseArgs<{ style?: Record<string, string> }>(params)
      const style = p?.style
      if (!style || Object.keys(style).length !== 1) return false
      const [foKey, value] = Object.entries(style)[0]
      if (foKey === 'fo:font-weight') document.execCommand('bold')
      else if (foKey === 'fo:font-style') document.execCommand('italic')
      else if (foKey === 'fo:color') document.execCommand('foreColor', false, value)
      else if (foKey === 'fo:font-size') {
        const px = parseFloat(value)
        const level = px <= 10 ? '2' : px <= 13 ? '3' : px <= 18 ? '5' : '6'
        document.execCommand('fontSize', false, level)
      }
      else return false
      return true
    })

    // F3：编辑当前选中标签（隐形 input 载 labels 文本，逗号分隔；提交写 attrs.labels）
    ctx.registerCommand<SheetState>('topic.editLabels', (
      state,
      _dispatch: ((tr: unknown) => void) | null,
      _args?: unknown,
    ): boolean => {
      if (!canEdit()) return false
      const selectedId = state?.selection?.elements?.[0]?.id
      if (!selectedId) return false
      const node = state?.getNode(selectedId)
      if (!node) return false
      const cur = parseLabelsAttr(node.attrs ?? {})
      openEdit(selectedId, cur.map(l => l.text).join(','), undefined, 'labels')
      return true
    })

    return () => {
      abortEdit()
      disarm()
      input?.remove()
      input = null
      ctx.unregisterCommand('topic.edit')
    }
  },
})

// ==================== 场景元素定位（live 预览用） ====================

/** 在画布场景树里找节点的标题 Text 元素（渲染器命名规范：前缀+nodeId） */
function findTextElement(ctx: ExtensionContext<EditBridgeStorage>, nodeId: string): any {
  const view = getViewLike(ctx)
  const app: any = view?.app
  const root = app?.world || app?.root
  if (!root) return null
  const isTitleOf = (el: any): boolean => {
    const n = String(el?.name ?? '')
    return n.includes(nodeId) && String(el?.tag).toLowerCase() === 'text'
  }
  const walk = (group: any): any => {
    if (!group) return null
    const children = group.list?.length ? group.list : group.children || []
    for (const child of children) {
      if (isTitleOf(child)) return child
      const found = walk(child)
      if (found) return found
    }
    return null
  }
  return walk(root)
}

// ==================== contenteditable 工具（R2） ====================

/** 光标放载体文本末尾 */
function placeCaretEnd(el: HTMLElement): void {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}
