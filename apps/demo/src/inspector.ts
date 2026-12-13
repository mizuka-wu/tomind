/**
 * InspectorUIExtension — demo 壳右侧样式栏（五区蓝图第二批：侧边栏区）
 *
 * 选中单个 topic 时给出样式控制：填充/边框色/边框宽/形状/字号/标题色。
 * 铁律：读只读 state 快照，写全部走 node.setStyle 命令（单 tr 单 undo）。
 * 多选/空选/非 topic → 控件禁用并提示。
 */

import { createExtension } from '@tomind/core'
import { injectUiStyles } from '@tomind/ui'
import type { ExtensionContext } from '@tomind/core'

const FILL_PRESETS: Array<[string, string]> = [
  ['#ffffff', '白'], ['#efefef', '浅灰'], ['#f9423a', '红'], ['#f5a623', '橙'],
  ['#f8e71c', '黄'], ['#4caf50', '绿'], ['#2196f3', '蓝'], ['#9c27b0', '紫'],
]
const BORDER_PRESETS: Array<[string, string]> = [
  ['#333333', '黑'], ['#999999', '灰'], ['#f9423a', '红'], ['#2196f3', '蓝'],
]
const SHAPE_OPTIONS: Array<[string, string]> = [
  ['', '默认'], ['rect', '矩形'], ['ellipse', '椭圆'], ['underline', '下划线'],
  ['diamond', '菱形'], ['noBorder', '无框'],
]

type StyleBag = Record<string, unknown>

function sameColor(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false
  return a.toLowerCase() === b.toLowerCase()
}

export const InspectorUIExtension = createExtension({
  name: 'inspector-ui',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate() {
    return undefined
  },

  onDOMMount(ctx) {
    injectUiStyles()
    const root = document.createElement('div')
    root.className = 'tm-inspector'
    root.id = 'tomind-inspector'

    const setStyle = (patch: StyleBag) => {
      const state = ctx.getState() as { selection?: { elements?: readonly { id: string; type: string }[] } } | null
      const el = state?.selection?.elements?.[0]
      if (!el) return
      ctx.executeCommand('node.setStyle', { nodeId: el.id, style: patch })
    }

    const makeSwatchRow = (
      label: string, presets: Array<[string, string]>, styleKey: string, withCustom: boolean,
    ): { field: HTMLElement; sync: (style: StyleBag | null) => void } => {
      const field = document.createElement('div')
      field.className = 'tm-field'
      const lab = document.createElement('div')
      lab.className = 'tm-field-label'
      lab.textContent = label
      field.appendChild(lab)
      const row = document.createElement('div')
      row.className = 'tm-swatches'
      const swatches: Array<{ el: HTMLElement; color: string }> = []
      for (const [color, name] of presets) {
        const sw = document.createElement('div')
        sw.className = 'tm-swatch'
        sw.title = name
        sw.style.background = color
        sw.dataset.styleKey = styleKey
        sw.onclick = () => setStyle({ [styleKey]: color })
        row.appendChild(sw)
        swatches.push({ el: sw, color })
      }
      if (withCustom) {
        const picker = document.createElement('input')
        picker.type = 'color'
        picker.className = 'tm-swatch-custom'
        picker.title = '自定义颜色'
        picker.dataset.styleKey = styleKey
        picker.oninput = () => setStyle({ [styleKey]: picker.value })
        row.appendChild(picker)
        swatches.push({ el: picker, color: '__custom__' })
      }
      field.appendChild(row)
      return {
        field,
        sync: (style) => {
          for (const s of swatches) {
            if (s.color === '__custom__') continue
            if (style && sameColor(style[styleKey], s.color)) s.el.setAttribute('aria-pressed', 'true')
            else s.el.removeAttribute('aria-pressed')
          }
        },
      }
    }

    const makeStepper = (
      label: string, styleKey: string, min: number, max: number, step: number,
    ): { field: HTMLElement; sync: (style: StyleBag | null, enabled: boolean) => void } => {
      const field = document.createElement('div')
      field.className = 'tm-field'
      const lab = document.createElement('div')
      lab.className = 'tm-field-label'
      lab.textContent = label
      field.appendChild(lab)
      const row = document.createElement('div')
      row.className = 'tm-stepper'
      const dec = document.createElement('button')
      dec.className = 'tm-btn'
      dec.textContent = '−'
      const val = document.createElement('span')
      val.className = 'tm-stepper-value'
      const inc = document.createElement('button')
      inc.className = 'tm-btn'
      inc.textContent = '＋'
      const bump = (dir: number) => {
        const cur = parseFloat(val.textContent ?? '') || min
        const next = Math.min(max, Math.max(min, cur + dir * step))
        if (next !== cur) setStyle({ [styleKey]: next })
      }
      dec.onclick = () => bump(-1)
      inc.onclick = () => bump(1)
      row.appendChild(dec)
      row.appendChild(val)
      row.appendChild(inc)
      field.appendChild(row)
      return {
        field,
        sync: (style, enabled) => {
          const v = style?.[styleKey]
          val.textContent = typeof v === 'number' ? String(v) : '—'
          dec.disabled = !enabled
          inc.disabled = !enabled
        },
      }
    }

    const title = document.createElement('div')
    title.className = 'tm-inspector-title'
    title.textContent = '样式'
    root.appendChild(title)
    const hint = document.createElement('div')
    hint.className = 'tm-field-label'
    root.appendChild(hint)

    const fill = makeSwatchRow('填充色', FILL_PRESETS, 'fillColor', true)
    const border = makeSwatchRow('边框色', BORDER_PRESETS, 'borderColor', true)
    const borderW = makeStepper('边框宽度', 'borderWidth', 0, 8, 1)
    const fontSize = makeStepper('字号', 'fontSize', 10, 72, 2)

    // 形状 select
    const shapeField = document.createElement('div')
    shapeField.className = 'tm-field'
    const shapeLab = document.createElement('div')
    shapeLab.className = 'tm-field-label'
    shapeLab.textContent = '形状'
    shapeField.appendChild(shapeLab)
    const shapeSel = document.createElement('select')
    shapeSel.className = 'tm-select'
    for (const [value, name] of SHAPE_OPTIONS) {
      const opt = document.createElement('option')
      opt.value = value
      opt.textContent = name
      shapeSel.appendChild(opt)
    }
    shapeSel.onchange = () => setStyle({ shapeClass: shapeSel.value || null })
    shapeField.appendChild(shapeSel)

    const fore = makeSwatchRow('标题色', [['#333333', '黑'], ['#ffffff', '白'], ['#f9423a', '红'], ['#2196f3', '蓝']], 'foreColor', true)

    // 线型组（borderPattern 文本按钮行）
    const patField = document.createElement('div')
    patField.className = 'tm-field'
    const patLab = document.createElement('div')
    patLab.className = 'tm-field-label'
    patLab.textContent = '线型'
    patField.appendChild(patLab)
    const patRow = document.createElement('div')
    patRow.className = 'tm-swatches'
    const patBtns: Array<[HTMLButtonElement, string]> = []
    for (const [val, name] of [['solid', '实'], ['dash', '虚']] as Array<[string, string]>) {
      const b = document.createElement('button')
      b.className = 'tm-btn'
      b.textContent = name
      b.style.cssText = 'min-width:32px;'
      b.onclick = () => setStyle({ borderPattern: val })
      patRow.appendChild(b)
      patBtns.push([b, val])
    }
    patField.appendChild(patRow)

    // 富文本组（老 style-panel 同款路由：编辑态打选区，非编辑态整题）
    const richField = document.createElement('div')
    richField.className = 'tm-field'
    const richLab = document.createElement('div')
    richLab.className = 'tm-field-label'
    richLab.textContent = '文本'
    richField.appendChild(richLab)
    const richRow = document.createElement('div')
    richRow.className = 'tm-swatches'
    const applyRich = (style: StyleBag | null, clear = false) => {
      const state = ctx.getState() as { selection?: { elements?: readonly { id: string }[] } } | null
      const nodeId = state?.selection?.elements?.[0]?.id
      if (!nodeId) return
      if (clear) { ctx.executeCommand('title.clearStyle', { nodeId }); return }
      const editing = document.querySelector('[data-tomind-rich-editing]')
      const cmd = editing ? 'editor.applyStyle' : 'title.applyStyle'
      ctx.executeCommand(cmd, { nodeId, style })
    }
    const richDefs: Array<[string, string, string, StyleBag | null]> = [
      ['B', '加粗', 'font-weight:700', { 'fo:font-weight': 'bold' }],
      ['I', '斜体', 'font-style:italic;font-family:Georgia', { 'fo:font-style': 'italic' }],
      ['A', '红字', 'color:#d94e5d', { 'fo:color': '#d94e5d' }],
      ['大', '大号', 'font-size:15px', { 'fo:font-size': '20' }],
    ]
    for (const [text, title, css, style] of richDefs) {
      const b = document.createElement('button')
      b.className = 'tm-btn'
      b.textContent = text
      b.title = title
      b.dataset.rich = style ? Object.keys(style)[0] : ''
      b.style.cssText = `min-width:32px;${css}`
      b.onclick = () => applyRich(style)
      richRow.appendChild(b)
    }
    const clearBtn = document.createElement('button')
    clearBtn.className = 'tm-btn'
    clearBtn.textContent = '清'
    clearBtn.title = '清除文字样式'
    clearBtn.style.cssText = 'min-width:32px;'
    clearBtn.dataset.richClear = '1'
    clearBtn.onclick = () => applyRich(null, true)
    richRow.appendChild(clearBtn)
    richField.appendChild(richRow)

    root.appendChild(fill.field)
    root.appendChild(border.field)
    root.appendChild(borderW.field)
    root.appendChild(patField)
    root.appendChild(shapeField)
    root.appendChild(fontSize.field)
    root.appendChild(fore.field)
    root.appendChild(richField)

    // 按钮/色块按下不吃焦点：编辑态点 inspector 保住 contenteditable 选区
    // （select/color input 例外——它们的展开就是默认行为，不能拦）
    root.addEventListener('mousedown', (e) => {
      const t = e.target as HTMLElement
      if (t.closest('button, .tm-swatch')) e.preventDefault()
    })

    const sync = () => {
      const state = ctx.getState() as {
        selection?: { elements?: readonly { id: string; type: string }[] }
        _nodeMap?: ReadonlyMap<string, { attrs?: Record<string, unknown> }>
      } | null
      const els = state?.selection?.elements ?? []
      const TYPES = new Set(['topic', 'summary', 'boundary'])
      const single = els.length === 1 && TYPES.has(els[0].type) ? els[0] : null
      const style = single ? (state?._nodeMap?.get(single.id)?.attrs?.style as StyleBag | undefined) ?? null : null
      const enabled = single !== null
      hint.textContent = enabled ? '' : (els.length === 0 ? '未选中主题' : '多选或联系线：暂不支持批量样式')
      root.dataset.disabled = enabled ? 'false' : 'true'
      root.style.pointerEvents = enabled ? 'auto' : 'none'
      fill.sync(style)
      border.sync(style)
      borderW.sync(style, enabled)
      fontSize.sync(style, enabled)
      fore.sync(style)
      for (const [b, val] of patBtns) {
        const cur = style?.borderPattern
        if (cur === val || (val === 'solid' && cur === undefined)) b.setAttribute('aria-pressed', 'true')
        else b.removeAttribute('aria-pressed')
      }
      const shape = typeof style?.shapeClass === 'string' ? style.shapeClass : ''
      shapeSel.value = SHAPE_OPTIONS.some(([v]) => v === shape) ? shape : ''
      shapeSel.disabled = !enabled
    }

    document.body.appendChild(root)
    const onUpdate = () => sync()
    ctx.on('stateUpdate', onUpdate)
    sync()

    return () => {
      ctx.off('stateUpdate', onUpdate)
      root.remove()
    }
  },
})
