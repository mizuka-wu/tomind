import type { NodeDesc } from '@tomind/schema'
import type { SheetState } from '@tomind/state'
import type { StyleEngine } from '@tomind/style'

export interface ILayoutEngine {
  setStyleEngine(engine: StyleEngine | null): void
  compute(state: SheetState): LayoutResult
  getLayoutResult(): LayoutResult
  setActiveLayout?(name: string): void
  getActiveLayout?(): string
  register?(algorithm: LayoutAlgorithm): void
  unregister?(name: string): void
}

export interface NodeLayout {
  x: number
  y: number
  width: number
  height: number
  titleWidth: number
  titleHeight: number
  branchHeight: number
  parentId?: string
  partBounds?: Map<string, { x: number; y: number; width: number; height: number }>
}

export interface LayoutResult {
  nodes: Map<string, NodeLayout>
  totalWidth: number
  totalHeight: number
  /** 本次 compute 生效的布局选项（view 层折行测量复用，如 boundary 动态标题高） */
  options?: LayoutOptions
}

export interface LayoutOptions {
  horizontalGap: number
  /** Per-node spacing major (horizontal gap). Falls back to horizontalGap if not provided. */
  getSpacingMajor?: (node: NodeDesc) => number
  verticalGap: number
  nodePadding: { top: number; right: number; bottom: number; left: number }
  rootOffsetX: number
  lineHeight: number
  charWidthFactor: number
  maxTitleWidth: number
  canvasWidth: number
  canvasHeight: number
  fontFamily?: string
  fontWeight?: string | number
  /** Custom text measurement function. Falls back to canvas API, then charWidthFactor. */
  measureText?: (text: string, font: string) => number
}

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
  horizontalGap: 22,
  verticalGap: 0,
  nodePadding: { top: 5, right: 6, bottom: 5, left: 6 },
  rootOffsetX: 50,
  lineHeight: 1.34,
  charWidthFactor: 0.8,
  maxTitleWidth: 300,
  canvasWidth: 10000,
  canvasHeight: 10000,
}

export interface LayoutAlgorithm {
  name: string
  layout(
    node: NodeDesc,
    options: LayoutOptions,
    styleEngine: StyleEngine | null,
    state: SheetState | null,
  ): LayoutResult
}

let canvas: HTMLCanvasElement | null = null
let ctx: CanvasRenderingContext2D | null = null

const SNOWBRUSH_FONT_FAMILY = "'Montserrat','NeverMind','Microsoft YaHei','PingFang SC','Microsoft JhengHei','sans-serif',sans-serif"

const FONT_WEIGHT_STRING_TO_NUMBER: Record<string, number> = {
  normal: 400,
  regular: 400,
  bold: 700,
}

export function getCanvasContext(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null
  if (!canvas) {
    canvas = document.createElement('canvas')
    ctx = canvas.getContext('2d')
  }
  return ctx
}

function normalizeFontWeight(fontWeight: string | number): number | string {
  if (typeof fontWeight === 'number') return fontWeight
  
  const str = fontWeight.toString().toLowerCase()
  if (FONT_WEIGHT_STRING_TO_NUMBER[str] !== undefined) {
    return FONT_WEIGHT_STRING_TO_NUMBER[str]
  }
  
  if (/\dpt\b/.test(fontWeight.toString())) {
    const num = parseInt(fontWeight.toString())
    if (!isNaN(num)) return num
  }
  
  const num = parseInt(fontWeight.toString())
  if (!isNaN(num)) return num
  
  return fontWeight
}

/** CJK 闭合标点不可作行首 */
const NO_LINE_START = new Set('，。、；：？！）》」』】%…·?!,.:;)]}')

/** 对齐 snowbrush resolveString：按宽度换行，避免行首出现闭合标点 */
function wrapTextLines(
  text: string,
  maxWidth: number,
  measure: (t: string) => number,
): string[] {
  const out: string[] = []
  for (const rawLine of text.split('\n')) {
    if (rawLine.length === 0 || measure(rawLine) <= maxWidth) {
      out.push(rawLine)
      continue
    }
    let line = ''
    for (const ch of rawLine) {
      const test = line + ch
      if (measure(test) > maxWidth && line) {
        if (NO_LINE_START.has(ch)) {
          const last = line[line.length - 1]
          out.push(line.slice(0, -1))
          line = last + ch
        } else {
          out.push(line)
          line = ch
        }
      } else {
        line = test
      }
    }
    if (line) out.push(line)
  }
  return out
}

/**
 * 测量文本尺寸。
 *
 * @param ceilWidth 是否对宽度向上取整（默认 true）。
 *   SB 的 titleView 文本宽是取整的（如 124.567 → topicBounds 用 125），
 *   但 numberingView.bounds.width 保留小数（如 "10.1.1.1" → 51.16015625），
 *   topicBounds.width = ceil(titleWidth) + numberingWidth + spacing + margin，
 *   所以编号宽度必须以 ceilWidth=false 测量。
 *
 * 性能：纯函数，全局 memo（对齐 SB textWidthCache）。canvas measureText
 * 在 CJK wrapTextLines 下每节点十几次调用，全文重排零缓存实测 420ms/命令
 * （2026-12-08 实测），缓存后 <10ms。
 */
const _measureMemo = new Map<string, { width: number; height: number }>()
const _customMeasureIds = new WeakMap<(...args: never[]) => number, number>()
let _customMeasureSeq = 0
const MEMO_MAX = 5000

export function measureTextSize(
  text: string,
  fontSize: number,
  options: LayoutOptions,
  fontFamily: string = options.fontFamily ?? SNOWBRUSH_FONT_FAMILY,
  fontWeight: string | number = options.fontWeight ?? 'normal',
  fontStyle: string = 'normal',
  ceilWidth: boolean = true,
): { width: number; height: number } {
  if (!text) return { width: 0, height: 0 }
  let customId = 0
  if (options.measureText) {
    const fn = options.measureText as unknown as (...args: never[]) => number
    customId = _customMeasureIds.get(fn) ?? (_customMeasureIds.set(fn, ++_customMeasureSeq), _customMeasureSeq)
  }
  const key = `${text}\u0001${fontSize}\u0001${fontStyle}\u0001${fontWeight}\u0001${fontFamily}\u0001${options.maxTitleWidth ?? 300}\u0001${options.lineHeight ?? 1.34}\u0001${options.charWidthFactor ?? ''}\u0001${ceilWidth ? 1 : 0}\u0001${customId}`
  const hit = _measureMemo.get(key)
  if (hit) return hit
  const result = measureTextSizeImpl(text, fontSize, options, fontFamily, fontWeight, fontStyle, ceilWidth)
  if (_measureMemo.size >= MEMO_MAX) _measureMemo.clear()
  _measureMemo.set(key, result)
  return result
}

function measureTextSizeImpl(
  text: string,
  fontSize: number,
  options: LayoutOptions,
  fontFamily: string,
  fontWeight: string | number,
  fontStyle: string,
  ceilWidth: boolean,
): { width: number; height: number } {
  const roundW = (w: number) => (ceilWidth ? Math.ceil(w) : w)
  if (!text) return { width: 0, height: 0 }

  const preFontSize = fontSize
  let ratio = 1
  if (fontSize < 12) {
    ratio = fontSize / 12
    fontSize = 12
  }

  const maxWidth = options.maxTitleWidth || 300

  if (options.measureText) {
    const customMeasure = options.measureText
    const normalizedWeight = normalizeFontWeight(fontWeight)
    const fontWeightStr = typeof normalizedWeight === 'number' ? normalizedWeight.toString() : normalizedWeight
    const fontSizePx = `${fontSize}px`
    const fontArr = [fontStyle, fontWeightStr, fontSizePx, fontFamily]
    const font = fontArr.filter(Boolean).join(' ')

    const measureFn = (t: string) => customMeasure(t, font)
    const wrappedLines = wrapTextLines(text, maxWidth, measureFn)

    const widthArr = wrappedLines.map(line => measureFn(line))
    const width = Math.max(...widthArr) * ratio
    const height = wrappedLines.length * Math.floor(preFontSize * (options.lineHeight || 1.34))

    return { width: roundW(width), height: Math.ceil(height) }
  }

  const ctx = getCanvasContext()
  if (ctx) {
    const normalizedWeight = normalizeFontWeight(fontWeight)
    const fontWeightStr = typeof normalizedWeight === 'number' ? normalizedWeight.toString() : normalizedWeight
    const fontSizePx = `${fontSize}px`
    const fontArr = [fontStyle, fontWeightStr, fontSizePx, fontFamily]
    ctx.font = fontArr.filter(Boolean).join(' ')

    const measureFn = (t: string) => ctx.measureText(t).width
    const wrappedLines = wrapTextLines(text, maxWidth, measureFn)

    const widthArr = wrappedLines.map(line => measureFn(line))
    const width = Math.max(...widthArr) * ratio
    const height = wrappedLines.length * Math.floor(preFontSize * (options.lineHeight || 1.34))

    return { width: roundW(width), height: Math.ceil(height) }
  }

  const charWidth = preFontSize * options.charWidthFactor
  const measureFn = (t: string) => t.length * charWidth
  const wrappedLines = wrapTextLines(text, maxWidth, measureFn)

  const lineWidths = wrappedLines.map(line => measureFn(line))
  const width = Math.max(...lineWidths)
  const height = wrappedLines.length * Math.floor(preFontSize * (options.lineHeight || 1.34))

  return { width: roundW(width), height: Math.ceil(height) }
}
