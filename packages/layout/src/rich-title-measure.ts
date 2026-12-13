/**
 * 富文本标题统一测量（标题计算同构性的落点）
 *
 * 设计：
 * - run 化：string 或 AttributeTitle（富文本 unit 数组，per-unit fo:font-* 覆盖）
 *   统一摊平成 TitleRun[]；
 * - 换行：与 layout-engine.wrapTextLines 完全同规则（逐字贪心 + CJK 闭合标点
 *   禁行首 + \n 硬换行），只是测量按 run 分段、字号取该 run 生效值；
 * - 行高：floor(行内最大字号 × lineHeight 因子)——纯单字号时与
 *   measureTextSize 的 lines × floor(fs × 1.34) 一字不差（同构零漂移）；
 * - 消费方：boundary 动态标题高（padding 引擎 / view 画框 / dump adapter
 *   三处共用本函数保证口径一致）、boundary-renderer 多行绘制（lines 直接给出）。
 *
 * 不走 snowbrush calcTitleSize 的按行 fontInfo 模型，用 run 模型——tomind
 * 渲染器（topic-renderer 富文本 tspan）即按 run 绘制，测量-渲染同构。
 */
import type { AttributeTitle } from '@tomind/schema'
import type { LayoutOptions } from './layout-engine'
import { DEFAULT_LAYOUT_OPTIONS } from './layout-engine'

export interface TitleRun {
  text: string
  fontSize: number
  fontFamily: string
  fontWeight: string | number
  fontStyle: string
}

export interface TitleBase {
  fontSize: number
  fontFamily?: string
  fontWeight?: string | number
  fontStyle?: string
}

export interface TitleLine {
  /** 该行各 run 的文本切片（渲染器直接铺 tspan） */
  runs: TitleRun[]
  width: number
  height: number
}

export interface RichTitleSize {
  width: number
  height: number
  lines: TitleLine[]
}

/** string | AttributeTitle → TitleRun[]（无样式 unit 继承 base） */
export function toTitleRuns(title: string | AttributeTitle | unknown, base: TitleBase): TitleRun[] {
  const inherit: TitleRun = {
    text: '',
    fontSize: base.fontSize,
    fontFamily: base.fontFamily ?? DEFAULT_LAYOUT_OPTIONS.fontFamily ?? 'sans-serif',
    fontWeight: base.fontWeight ?? 'normal',
    fontStyle: base.fontStyle ?? 'normal',
  }
  if (typeof title === 'string') return title ? [{ ...inherit, text: title }] : []
  if (Array.isArray(title)) {
    const runs: TitleRun[] = []
    for (const unit of title as AttributeTitle) {
      const text = (unit as { text?: string })?.text ?? ''
      if (!text) continue
      const fsRaw = (unit as unknown as Record<string, unknown>)['fo:font-size']
      const fs = fsRaw == null ? inherit.fontSize : parseFloat(String(fsRaw)) || inherit.fontSize
      runs.push({
        text,
        fontSize: fs,
        fontFamily: (unit as unknown as Record<string, unknown>)['fo:font-family'] != null
          ? String((unit as unknown as Record<string, unknown>)['fo:font-family'])
          : inherit.fontFamily,
        fontWeight: (unit as unknown as Record<string, unknown>)['fo:font-weight'] != null
          ? String((unit as unknown as Record<string, unknown>)['fo:font-weight'])
          : inherit.fontWeight,
        fontStyle: (unit as unknown as Record<string, unknown>)['fo:font-style'] != null
          ? String((unit as unknown as Record<string, unknown>)['fo:font-style'])
          : inherit.fontStyle,
      })
    }
    return runs
  }
  return []
}

export function isRichTitle(title: unknown): boolean {
  return (
    Array.isArray(title) &&
    (title as AttributeTitle).some((u) => Object.keys(u).some((k) => k !== 'text'))
  )
}

function fontSpec(run: TitleRun): string {
  const weight = run.fontWeight
  const weightStr = typeof weight === 'number' ? String(weight) : String(weight).toLowerCase()
  return [run.fontStyle !== 'normal' ? run.fontStyle : '', weightStr !== 'normal' ? weightStr : '', `${run.fontSize}px`, run.fontFamily]
    .filter(Boolean)
    .join(' ')
}

/** CJK 闭合标点不可作行首（与 layout-engine NO_LINE_START 同源） */
const NO_LINE_START = new Set('，。、；：？！）》」』】%…·?!,.:;)]}')

interface PlacedChar {
  ch: string
  run: TitleRun
}

/**
 * 富文本标题测量。measure(t, fontSpec) 由调用方注入（canvas / 自定义均可），
 * 与渲染用同一测量上下文即保证测量-绘制同构。
 * maxWidth 为标题可用宽（含换行）；options.lineHeight 缺省 1.34。
 */
export function measureRichTitle(
  title: string | AttributeTitle | unknown,
  base: TitleBase,
  maxWidth: number,
  measure: (text: string, fontSpec: string) => number,
  options?: Pick<LayoutOptions, 'lineHeight'>,
): RichTitleSize {
  const runs = toTitleRuns(title, base)
  const lineHeightFactor = options?.lineHeight ?? 1.34
  const cap = Math.max(maxWidth, 1)

  const flatten = (line: TitleLine['runs']): number =>
    line.reduce((sum, r) => sum + measure(r.text, fontSpec(r)), 0)
  const flattenAll = (chars: PlacedChar[]): TitleLine['runs'] => {
    const out: TitleRun[] = []
    for (const c of chars) {
      const last = out[out.length - 1]
      if (last && last.fontSize === c.run.fontSize && last.fontFamily === c.run.fontFamily && last.fontWeight === c.run.fontWeight && last.fontStyle === c.run.fontStyle) {
        last.text += c.ch
      } else out.push({ ...c.run })
    }
    return out
  }
  const lineH = (line: TitleLine['runs']): number =>
    Math.floor(Math.max(...line.map((r) => r.fontSize)) * lineHeightFactor)

  const lines: TitleLine[] = []
  let chars: PlacedChar[] = []
  const flush = () => {
    if (!chars.length) return
    const lineRuns = flattenAll(chars)
    const w = flatten(lineRuns)
    lines.push({ runs: lineRuns, width: w, height: lineH(lineRuns) })
    chars = []
  }
  // 贪心加字：当前行 + 新字 超宽则断行；闭合标点禁行首（把上一字拖到新行）
  const tryPush = (c: PlacedChar) => {
    if (!chars.length) {
      chars.push(c)
      return
    }
    const probe = flattenAll(chars)
    const testRuns = probe.map((r) => ({ ...r }))
    const last = testRuns[testRuns.length - 1]
    if (last.fontSize === c.run.fontSize && last.fontFamily === c.run.fontFamily && last.fontWeight === c.run.fontWeight && last.fontStyle === c.run.fontStyle) {
      last.text += c.ch
    } else testRuns.push({ ...c.run })
    if (flatten(testRuns) <= cap) {
      chars.push(c)
      return
    }
    if (NO_LINE_START.has(c.ch) && chars.length > 1) {
      const carry = chars.pop() as PlacedChar
      flush()
      if (carry) chars.push(carry)
      chars.push(c)
      return
    }
    flush()
    chars.push(c)
  }

  for (const run of runs) {
    for (const ch of run.text) {
      if (ch === '\n') {
        flush()
        lines.push({ runs: [{ ...run, text: '' }], width: 0, height: lineH([{ ...run, text: '' }]) })
        continue
      }
      tryPush({ ch, run: { ...run, text: ch } })
    }
  }
  flush()

  if (!lines.length) return { width: 0, height: 0, lines: [] }
  const ratio = base.fontSize < 12 ? base.fontSize / 12 : 1
  const width = Math.ceil(Math.max(...lines.map((l) => l.width)) * ratio)
  const height = lines.reduce((s, l) => s + l.height, 0)
  return { width, height, lines }
}
