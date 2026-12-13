/**
 * Boundary-aware outsidePadding computation
 *
 * Ported from snowbrush _setBoundaryPadding (structuresutil.ts)
 *
 * When a topic has boundary children, each attached child in the boundary's
 * range gets extra padding so the layout engine can reserve space for the
 * boundary outline.
 */
import type { NodeDesc } from '@tomind/schema'
import { DEFAULT_LAYOUT_OPTIONS as DEFAULT_LAYOUT_OPTIONS_REF, getCanvasContext as getCanvasContextRef } from './layout-engine'
import type { LayoutOptions } from './layout-engine'
import { measureRichTitle } from './rich-title-measure'
import type { TitleBase, TitleLine } from './rich-title-measure'
import type { TreeDirection } from './tree-layout'

export const BOUNDARYGAP = 10
/**
 * Boundary 标题占位高（活体实证 F20）：SB 边界标题 fontSize 14、行高 2 倍 →
 * 单行 getTitleSize().height = 28（titleView.figure.fs=14，height=28 现场读数）。
 * 旧值 floor(12*1.34)=16 的字体与倍率两头都不对。
 * ⚠️ SB 超长标题会按 calcBoundaryTitleMaxWidth 换行使高度 ×N——forge 弹药均单行，
 * 多行场景如日后出现需补换行估算。
 */
export const BOUNDARY_TITLE_HEIGHT = 28

/**
 * 动态 boundary 标题带高（SB calcBoundaryTitleMaxWidth + calcTitleSize 逐字）：
 * - UD 堆叠：boundaryWidth = max(覆盖子树全盒宽) + GAP×2
 * - master ：parent 主盒宽 + max(子树全盒宽) + GAP×2
 * - titleMaxWidth = boundaryWidth − borderWidth − 2×14(TO_BORDER) − 2×10(CONTENT_H)
 * - 高度 = 折行(lines × floor(fs×1.34)) + 2×5(CONTENT_V)
 * F21 活体实证：bd2 max53 → maxWidth 23 →「内框」一字一行 2 行 → 2×18+10=46。
 * coveredMaxBoundsWidth 必须传**子树全盒宽**（SB child.bounds = 含题框/摘要框的 bb）。
 */
export const BOUNDARY_TITLE_TO_BORDER_DISTANCE = 14
export const BOUNDARY_TITLE_CONTENT_PADDING_H = 10
export const BOUNDARY_TITLE_CONTENT_PADDING_V = 5

export function boundaryTitleText(title: unknown): string {
  if (typeof title === 'string') return title
  if (Array.isArray(title)) return title.map((t) => (t as { text?: string })?.text ?? '').join('')
  return ''
}

export interface BoundaryTitleBand {
  width: number
  /** 标题带总高 = 文字行高合计 + 2×CONTENT_V */
  height: number
  /** 换行结果（boundary-renderer 多行绘制直接消费，与测量同构） */
  lines: TitleLine[]
}

export function computeBoundaryTitleBand(
  title: unknown,
  coveredMaxBoundsWidth: number,
  opts: {
    isMaster?: boolean
    parentMainBoxWidth?: number
    borderWidth?: number
    fontSize?: number
    fontFamily?: string
    fontWeight?: string | number
    fontStyle?: string
    options?: LayoutOptions
  } = {},
): BoundaryTitleBand {
  const o = opts.options ?? DEFAULT_LAYOUT_OPTIONS_REF
  const fs = opts.fontSize ?? 14
  const base: TitleBase = {
    fontSize: fs,
    fontFamily: opts.fontFamily ?? o.fontFamily,
    fontWeight: opts.fontWeight ?? o.fontWeight ?? 'normal',
    fontStyle: opts.fontStyle ?? 'normal',
  }
  const text = boundaryTitleText(title)
  if (!text) return { width: 0, height: 0, lines: [] }
  const bound = opts.isMaster
    ? (opts.parentMainBoxWidth ?? 0) + coveredMaxBoundsWidth
    : coveredMaxBoundsWidth
  const maxWidth =
    bound +
    BOUNDARYGAP * 2 -
    (opts.borderWidth ?? 2) -
    BOUNDARY_TITLE_TO_BORDER_DISTANCE * 2 -
    BOUNDARY_TITLE_CONTENT_PADDING_H * 2
  const size = measureRichTitle(title, base, maxWidth, defaultTitleMeasure(o), o)
  return { width: size.width, height: size.height + BOUNDARY_TITLE_CONTENT_PADDING_V * 2, lines: size.lines }
}

/** measure 解析顺序与 measureTextSizeImpl 一致：options.measureText → canvas → charWidthFactor */
function defaultTitleMeasure(o: LayoutOptions): (text: string, font: string) => number {
  if (o.measureText) {
    const fn = o.measureText as unknown as (t: string, f: string) => number
    return (t, f) => fn(t, f)
  }
  const ctx = getCanvasContextRef()
  if (ctx) {
    return (t, f) => {
      ctx.font = f
      return ctx.measureText(t).width
    }
  }
  return (t, f) => {
    const m = /(\d+(?:\.\d+)?)px/.exec(f)
    const fs = m ? parseFloat(m[1]) : 14
    return t.length * fs * (o.charWidthFactor ?? 1)
  }
}

export interface OutsidePadding {
  top: number
  bottom: number
  left: number
  right: number
}

function createZeroPadding(): OutsidePadding {
  return { top: 0, bottom: 0, left: 0, right: 0 }
}

function isHorizontal(dir: TreeDirection): boolean {
  return dir === 'right' || dir === 'left'
}

/**
 * Compute boundary title height for a boundary node.
 * Returns 0 if the boundary has no title.
 */
function getBoundaryTitleHeight(boundary: NodeDesc): number {
  const title = boundary.attrs.title
  if (typeof title === 'string' && title.length > 0) {
    return BOUNDARY_TITLE_HEIGHT
  }
  if (typeof title === 'object' && title !== null && Array.isArray(title)) {
    const hasText = title.some((t: { text?: string }) => (t.text ?? '').length > 0)
    return hasText ? BOUNDARY_TITLE_HEIGHT : 0
  }
  return 0
}

/**
 * Get boundary nodes attached to a parent.
 * Boundaries are stored in parent.children.boundary[].
 */
function getBoundaryChildren(parent: NodeDesc): readonly NodeDesc[] {
  return parent.children.boundary ?? []
}

/**
 * Read rangeStart/rangeEnd from a boundary's attrs.
 * Falls back to 0..0 if not set.
 */
function getBoundaryRange(boundary: NodeDesc, childCount: number): { rangeStart: number; rangeEnd: number } {
  const rawStart = boundary.attrs.rangeStart
  const rawEnd = boundary.attrs.rangeEnd
  const rangeStart = typeof rawStart === 'number' ? rawStart : 0
  const rangeEnd = typeof rawEnd === 'number' ? rawEnd : childCount - 1
  return {
    rangeStart: Math.max(0, Math.min(rangeStart, childCount - 1)),
    rangeEnd: Math.max(rangeStart, Math.min(rangeEnd, childCount - 1)),
  }
}

/**
 * Compute outsidePadding for a child at the given index within its parent's
 * attached children list, for the given layout direction.
 *
 * Mirrors snowbrush _setBoundaryPadding logic:
 * - UD (down/up) direction: children stack horizontally; boundary adds left/right caps + up/down title/end caps
 * - LR (right/left) direction: children stack vertically; boundary adds up/down caps + left/right title/end caps
 *
 * Returns accumulated padding from ALL boundaries whose range covers childIndex.
 */
export function computeOutsidePadding(
  parent: NodeDesc,
  childIndex: number,
  direction: TreeDirection,
): OutsidePadding {
  const padding = createZeroPadding()
  const boundaries = getBoundaryChildren(parent)
  if (boundaries.length === 0) return padding

  const children = parent.children.attached ?? []
  const childCount = children.length
  if (childCount === 0) return padding

  const stackVertical = isHorizontal(direction)

  for (const boundary of boundaries) {
    const titleHeight = getBoundaryTitleHeight(boundary)

    // Master range: wraps all children — handled at parent level
    const range = boundary.attrs.range
    if (range === 'master') continue

    const { rangeStart, rangeEnd } = getBoundaryRange(boundary, childCount)

    if (childIndex < rangeStart || childIndex > rangeEnd) continue

    // ⚠️ SB 分支键是 parent.getDirection() = **堆叠轴**（活体实证 logic.right 返 'UD'），
    // 不是子树生长方向。map/logic/tree（竖堆）走 SB UD 分支；org-chart/timeline 横排走 LR。
    // 此前 tomind 把两分支形状整体装反：竖堆宿主给每个 in-range 子题加了 top/bottom——
    // SB 实际只加 left/right 侧向 padding，标题只垫 rangeStart 一题（F20 活体：
    // s1 up=38=s10+title28 / s2 无 top/bottom / s3 down=10，堆叠 pitch 38 不含 padding）。
    if (stackVertical) {
      // SB UD：横向侧 padding（boundary 从 topic 列两侧各切出去）
      padding.left += BOUNDARYGAP
      padding.right += BOUNDARYGAP
    } else {
      // SB LR：竖向着色（title 常驻顶部 + 底 gap）
      padding.top += BOUNDARYGAP + titleHeight
      padding.bottom += BOUNDARYGAP
    }

    // 首题（rangeStart）：SB UD → up += GAP+title；SB LR → left += GAP（verbatim 固定左）
    if (childIndex === rangeStart) {
      if (stackVertical) {
        // SB _isReverseGrowthIndex（生长轴朝 UP 时首尾换向）只在 org 系出现，
        // map/logic 生长轴为 LEFT/RIGHT 恒 false，未移植
        padding.top += BOUNDARYGAP + titleHeight
      } else {
        padding.left += BOUNDARYGAP
      }
    }

    // 末题（rangeEnd）：SB UD → down += GAP；SB LR → right += GAP
    if (childIndex === rangeEnd) {
      if (stackVertical) {
        padding.bottom += BOUNDARYGAP
      } else {
        padding.right += BOUNDARYGAP
      }
    }
  }

  return padding
}

/**
 * Compute outsidePadding for the parent itself when it has a 'master' boundary.
 * A master boundary wraps ALL children and adds padding to the parent's own bounds.
 */
export function computeMasterOutsidePadding(
  parent: NodeDesc,
  _direction: TreeDirection,
): OutsidePadding {
  const padding = createZeroPadding()
  const boundaries = getBoundaryChildren(parent)

  for (const boundary of boundaries) {
    const range = boundary.attrs.range
    if (range !== 'master') continue

    const titleHeight = getBoundaryTitleHeight(boundary)
    padding.top += BOUNDARYGAP + titleHeight
    padding.bottom += BOUNDARYGAP
    padding.left += BOUNDARYGAP
    padding.right += BOUNDARYGAP
  }

  return padding
}

/**
 * Compute boundaryBounds = node size expanded by outsidePadding.
 */
export function computeBoundaryBounds(
  size: { width: number; height: number },
  outsidePadding: OutsidePadding,
): { x: number; y: number; width: number; height: number } {
  return {
    x: -outsidePadding.left,
    y: -outsidePadding.top,
    width: size.width + outsidePadding.left + outsidePadding.right,
    height: size.height + outsidePadding.top + outsidePadding.bottom,
  }
}
