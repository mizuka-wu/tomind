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
