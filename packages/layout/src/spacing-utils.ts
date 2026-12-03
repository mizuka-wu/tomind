/**
 * 共享的 spacing 读取工具 — 对齐 snowbrush getTopicMargins
 *
 * 所有布局算法统一使用此函数读取 spacingMajor/spacingMinor/margin，
 * 避免每个布局文件重复实现。
 */
import type { NodeDesc } from '@tomind/schema'
import type { StyleEngine, ResolvedStyle } from '@tomind/style'
import type { SheetState } from '@tomind/state'
import type { LayoutOptions } from './layout-engine'
import {
  getAttr,
  isCollapsed,
  getAttachedChildren,
} from './layout-utils'
import type { SimpleNodeSize } from './layout-utils'
import { hasNonTitleParts } from './part-measure'
import { measurePartAwareNode, measureTitleOnlyNode } from './part-node-size'

export function parseStyleValue(value: unknown, fallback: number): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const num = parseFloat(value)
    return isNaN(num) ? fallback : num
  }
  return fallback
}

export interface NodeSpacing {
  horizontalGap: number
  verticalGap: number
  padding: { top: number; right: number; bottom: number; left: number }
}

/**
 * 读取节点的间距配置：
 * - spacingMajor / spacingMinor 从 resolved style 读取
 * - padding 从 attrs.style.margin 统一回退 → 分侧 marginTop/... 回退
 *
 * @param majorAxis 'horizontal' | 'vertical' — spacingMajor 对应的轴
 */
export function getNodeSpacing(
  node: NodeDesc,
  options: LayoutOptions,
  styleEngine: StyleEngine | null,
  state: SheetState | null,
  majorAxis: 'horizontal' | 'vertical' = 'horizontal',
): NodeSpacing {
  let style: ResolvedStyle | undefined
  if (styleEngine && state) {
    style = styleEngine.computeStyle(state, node.id)
  }

  if (!style) {
    return {
      horizontalGap: options.horizontalGap,
      verticalGap: options.verticalGap,
      padding: options.nodePadding,
    }
  }

  const majorGap = parseStyleValue(style.spacingMajor, majorAxis === 'horizontal' ? options.horizontalGap : options.verticalGap)
  const minorGap = parseStyleValue(style.spacingMinor, majorAxis === 'horizontal' ? options.verticalGap : options.horizontalGap)

  const rawStyle = getAttr<Record<string, unknown>>(node, 'style')
  const rawMargin = rawStyle?.margin

  let top: number
  let bottom: number
  let left: number
  let right: number

  if (typeof rawMargin === 'number' && rawMargin > 0) {
    top = bottom = left = right = rawMargin
  } else if (typeof rawMargin === 'string') {
    const parsed = parseFloat(rawMargin)
    if (!isNaN(parsed) && parsed > 0) {
      top = bottom = left = right = parsed
    } else {
      top = parseStyleValue(style.marginTop, options.nodePadding.top)
      bottom = parseStyleValue(style.marginBottom, options.nodePadding.bottom)
      left = parseStyleValue(style.marginLeft, options.nodePadding.left)
      right = parseStyleValue(style.marginRight, options.nodePadding.right)
    }
  } else {
    top = parseStyleValue(style.marginTop, options.nodePadding.top)
    bottom = parseStyleValue(style.marginBottom, options.nodePadding.bottom)
    left = parseStyleValue(style.marginLeft, options.nodePadding.left)
    right = parseStyleValue(style.marginRight, options.nodePadding.right)
  }

  // SB abstracttopicshape.getTopicMargins（figures/renderengine/svg/topicshapes/
  // abstracttopicshape.ts:123）：padding = margin + figure.borderWidth 四方向。
  // F12 实测 matrix cell SB pad8(=6+2) h34 / TM pad6 h30——matrix/timeline 等走本
  // 函数的布局此前全漏 bw（map-layout.getNodePadding 自带同款逻辑，此处对齐）。
  const bw = parseStyleValue(style.borderWidth, 0)
  top += bw
  bottom += bw
  left += bw
  right += bw
  // SB underlinetopicshape.getTopicMargins（underlinetopicshape.ts:69）：
  // underline 形状非 onTop 时 **top margin 再减 bw**（下划线不占顶部空间）。
  // 实测 F15 注盒 32 = title18 + top(6+2−2) + bottom(6+2)；TM 未扣 → 34。
  if (String(style.shapeClass || '').includes('underline')) top -= bw

  return {
    horizontalGap: majorAxis === 'horizontal' ? majorGap : minorGap,
    verticalGap: majorAxis === 'horizontal' ? minorGap : majorGap,
    padding: { top, right, bottom, left },
  }
}

/** 递归测量整棵子树，使用 getNodeSpacing 的样式感知 padding */
export function measureStyledSubtree(
  node: NodeDesc,
  options: LayoutOptions,
  sizeMap: Map<string, SimpleNodeSize>,
  majorAxis: 'horizontal' | 'vertical',
  styleEngine?: StyleEngine | null,
  state?: SheetState | null,
): void {
  const spacing = getNodeSpacing(node, options, styleEngine ?? null, state ?? null, majorAxis)
  // part-aware：labels / markers / image / 编号都计入主题盒，且透出 originY(=shapeHeight/2)
  // 与 partBounds。旧实现只测 title + padding（SimpleNodeSize），而 timeline 委派出去的
  // logic 子树是 part-aware 的 → 同一棵树两套「主题盒 ↔ 原点」口径混帧
  // （实测 labels 挂在 timeline 轴分支上时 100/235 个节点 dy = -24、12 个节点 ΔH = -24）。
  const r = hasNonTitleParts(node)
    ? measurePartAwareNode(node, options, styleEngine, state, spacing.padding)
    : measureTitleOnlyNode(node, spacing.padding, options, styleEngine, state)
  sizeMap.set(node.id, {
    width: r.width,
    height: r.height,
    originY: r.shapeHeight / 2,
    titleWidth: r.titleWidth,
    titleHeight: r.titleHeight,
    partBounds: r.partBounds,
  })
  if (!isCollapsed(node)) {
    for (const child of getAttachedChildren(node)) {
      measureStyledSubtree(child, options, sizeMap, majorAxis, styleEngine, state)
    }
  }
}

/**
 * 单个节点的「主题盒原点（shape 中心）→ 盒顶」距离 = shapeHeight/2。
 *
 * measureStyledSubtree 会把它填进 SimpleNodeSize.originY，但宿主布局（例如
 * LayoutEngine 的后置遍历）手上只有 LayoutResult 时拿不到 sizeMap —— 这时用这个函数
 * 现算一次，口径与 measureStyledSubtree 完全一致（part-aware）。
 */
export function measureNodeOriginY(
  node: NodeDesc,
  options: LayoutOptions,
  styleEngine?: StyleEngine | null,
  state?: SheetState | null,
): number {
  const spacing = getNodeSpacing(node, options, styleEngine ?? null, state ?? null, 'horizontal')
  const r = hasNonTitleParts(node)
    ? measurePartAwareNode(node, options, styleEngine, state, spacing.padding)
    : measureTitleOnlyNode(node, spacing.padding, options, styleEngine, state)
  return r.shapeHeight / 2
}

/**
 * 计算子节点总高度（累加子树高度 + 间距）
 * @param children 子节点列表
 * @param getHeight 获取单个子节点高度的函数
 * @param getSpacing 获取相邻子节点间距的函数
 * @param options.parentGap 父子层间间距（tree=40, map=0）
 */
export function computeChildrenTotalHeight(
  children: readonly NodeDesc[],
  getHeight: (child: NodeDesc) => number,
  getSpacing: (index: number) => number,
  options?: { parentGap?: number },
): number {
  const parentGap = options?.parentGap ?? 0
  let total = 0
  for (let i = 0; i < children.length; i++) {
    total += getHeight(children[i]) + parentGap
    if (i < children.length - 1) {
      total += getSpacing(i)
    }
  }
  return total
}

/**
 * SB对齐的布局宽度 = nodeWidth + innerSpacing(20) + 2 × borderWidth
 * SB的topicBounds.width包含grid水平间距(horizontalSpacing=10 × 2 gaps)和borderWidth
 * TM的measureNodeSize不含这两项，需要在布局定位时补上
 */
export function getLayoutWidth(
  node: NodeDesc,
  nodeWidth: number,
  styleEngine: StyleEngine | null,
  state: SheetState | null,
): number {
  // nodeWidth 已含 measureTitleOnlyNode 的 +20 innerSpacing，这里只补 border
  let style: Record<string, unknown> | null = null
  if (styleEngine && state) {
    style = styleEngine.computeStyle(state, node.id)
  }
  const borderWidth = parseStyleValue(style?.borderWidth, 0)
  return nodeWidth + 2 * borderWidth
}

const BOUNDARYGAP = 10

/**
 * SB对齐的boundaryBounds.width = topicBounds.width + outsidePadding
 * outsidePadding由SB的_setBoundaryPadding计算：
 * - 中间子节点: left=BOUNDARYGAP, right=BOUNDARYGAP
 * - 首子节点: left=BOUNDARYGAP*2, right=BOUNDARYGAP
 * - 末子节点: left=BOUNDARYGAP, right=BOUNDARYGAP*2
 * - 独子: left=BOUNDARYGAP*2, right=BOUNDARYGAP*2
 */
export function getBoundaryWidth(
  node: NodeDesc,
  nodeWidth: number,
  styleEngine: StyleEngine | null,
  state: SheetState | null,
  isFirstChild: boolean,
  isLastChild: boolean,
): number {
  const topicBoundsWidth = getLayoutWidth(node, nodeWidth, styleEngine, state)
  const leftPad = isFirstChild ? BOUNDARYGAP * 2 : BOUNDARYGAP
  const rightPad = isLastChild ? BOUNDARYGAP * 2 : BOUNDARYGAP
  return topicBoundsWidth + leftPad + rightPad
}

// ─── 线尾回缩 / 层间距补丁（SB utils/line.ts）───

/** SB layoutConstant.LINE.LINE_SPACING */
export const LINE_SPACING = 16
/** SB layoutConstant.LINE.LINE_TIMELINE_THROUGH_SPACING */
export const LINE_TIMELINE_THROUGH_SPACING = 4
/** SB utils/linearrow.BaseArrow.arrowSizeRatio（全库只定义这一次，没有任何箭头覆盖它） */
export const ARROW_SIZE_RATIO = 4

/**
 * SB `utils/line.getLineEndSpacingPatchGap(startBranchView)`
 * = `shouldPatchLineSpacing(v) ? getLineEndSpacing(v) : 0`，展开后：
 *
 *   hasArrow = endArrowClass && endArrowClass !== ARROW_CLASS.NONE
 *   shouldPatch = isBraceStructure(v) || hasArrow
 *   getLineEndSpacing:
 *     isBrace && !hasArrow        → LINE_SPACING(16)
 *     !hasArrow                   → 0
 *     否则 → lineWidth * arrowSizeRatio(4)
 *            + (isTimelineThroughStructure(v) ? LINE_TIMELINE_THROUGH_SPACING(4) : LINE_SPACING(16))
 *
 * `isTimelineThroughStructure(v)` = v.getStructureClass() === TIMELINEHORIZONTAL
 *                                || === TIMELINETHROUGHVERTICAL
 * —— **按分支自己的结构类判**，所以 timeline.horizontal 的轴节点是 4，
 * 而它的 up/down 子分支（timeline.horizontal.up/down）是 16。
 * 旧实现 timeline-layout 两处都写死 `lw*4+16` → 轴间距每层多 12px
 * （实测 test-arrow-timeline avgΔX 82.5）。
 */
export function getLineEndSpacingPatchGap(input: {
  isBrace?: boolean
  isTimelineThrough?: boolean
  hasArrow?: boolean
  lineWidth?: number
}): number {
  const isBrace = input.isBrace === true
  const hasArrow = input.hasArrow === true
  if (!isBrace && !hasArrow) return 0
  if (!hasArrow) return LINE_SPACING
  const lineWidth = typeof input.lineWidth === 'number' ? input.lineWidth : 0
  const lineSpacing = input.isTimelineThrough === true ? LINE_TIMELINE_THROUGH_SPACING : LINE_SPACING
  return lineWidth * ARROW_SIZE_RATIO + lineSpacing
}

/** arrow-end-class 是否算「有箭头」（SB ARROW_CLASS.NONE = 'org.xmind.arrowShape.none'） */
export function hasLineEndArrow(arrowEndClass: unknown): boolean {
  if (typeof arrowEndClass !== 'string' || !arrowEndClass) return false
  const short = arrowEndClass.replace(/^org\.xmind\.arrowShape\./, '')
  return short !== 'none' && short !== ''
}
