/**
 * Part Node Size — 整合测量和布局，计算 part-aware 的节点尺寸
 *
 * 流程：
 * 1. measureNodeParts() 获取各 part 尺寸
 * 2. buildTopicCellTree() 构建 cell 树
 * 3. root.getPreferredSize(-1, -1) 计算总尺寸
 * 4. root.layout() 定位各 cell
 * 5. 遍历 cell 树提取 partBounds
 * 6. 返回结果
 */

import type { NodeDesc } from '@tomind/schema'
import type { StyleEngine } from '@tomind/style'
import type { SheetState } from '@tomind/state'
import type { LayoutOptions } from './layout-engine'
import { measureTextSize } from './layout-engine'
import { measureNodeTitle } from './rich-title-measure'
import { getFontSize } from './layout-utils'
import { getFontFamily, getFontWeight, getFontStyle } from './layout-utils'
import { measureNodeParts, measureLabels } from './part-measure'
import { buildTopicCellTree } from './part-cell-builder'
import type { CellLayout } from './cell-layout'

// ==================== 类型定义 ====================

export interface PartAwareNodeSize {
  /** SB topicView.bounds.width —— 布局用的主题盒宽 */
  width: number
  /** SB topicView.bounds.height —— 布局用的主题盒高（含 shape 下方的 labels） */
  height: number
  /**
   * SB topicView.shapeBounds.height —— shape（不含 labels）的高。
   *
   * 主题盒原点（SB 的 branch position / realPosition）是 **shape 中心**，不是主题盒中心：
   * `topicView.bounds = { x: shapeBounds.x, y: shapeBounds.y, ...topicCell.getSize() }`，
   * 即 bounds.y = -shapeHeight/2。没有 labels 时 shapeHeight === height，两者重合；
   * 有 labels 时主题盒向下多出 (height - shapeHeight)，布局里所有「盒顶 ↔ 原点」
   * 的换算都必须用 shapeHeight/2 而不是 height/2。
   */
  shapeHeight: number
  titleWidth: number
  titleHeight: number
  partBounds: Map<string, { x: number; y: number; width: number; height: number }>
}

// ==================== 工具函数 ====================
/**
 * 从 cell 树中提取 part bounds
 */
function extractPartBounds(cell: CellLayout, bounds: Map<string, { x: number; y: number; width: number; height: number }>, offsetX: number = 0, offsetY: number = 0): void {
  // 如果是 part cell，记录 bounds
  if (cell.id.startsWith('part-')) {
    const partType = cell.id.replace('part-', '')
    bounds.set(partType, {
      x: cell.position.x + offsetX,
      y: cell.position.y + offsetY,
      width: cell.computedSize.width,
      height: cell.computedSize.height,
    })
  }

  // 递归处理 children
  for (const child of cell.children) {
    extractPartBounds(child, bounds, offsetX + cell.position.x, offsetY + cell.position.y)
  }
}

// ==================== 主函数 ====================

/**
 * 测量 part-aware 的节点尺寸
 */
export function measurePartAwareNode(
  node: NodeDesc,
  options: LayoutOptions,
  styleEngine?: StyleEngine | null,
  state?: SheetState | null,
  padding?: { top: number; right: number; bottom: number; left: number },
): PartAwareNodeSize {
  // 第一轮：测量非 labels 的 parts，用于计算 contentWidth
  const parts = measureNodeParts(node, options, styleEngine, state)

  // 主题盒 padding 跟随样式（SB getTopicMargins = margin + borderWidth）
  const shapePadding = padding ?? { top: 5, right: 6, bottom: 5, left: 6 }

  // 从非 labels parts 计算 contentWidth（对齐 snowbrush parentWidth）
  const nonLabelsParts = parts.filter(p => p.partType !== 'labels')
  let contentWidth = 0
  for (const part of nonLabelsParts) {
    contentWidth = Math.max(contentWidth, part.size.width)
  }
  contentWidth = contentWidth + shapePadding.left + shapePadding.right

  // 第二轮：用 contentWidth 重新测量 labels（流式布局需要 parentWidth）
  const labelsSize = measureLabels(node, options, contentWidth)
  const labelsPartIndex = parts.findIndex(p => p.partType === 'labels')
  if (labelsPartIndex >= 0 && (labelsSize.width > 0 || labelsSize.height > 0)) {
    parts[labelsPartIndex] = { ...parts[labelsPartIndex], size: labelsSize }
  } else if (labelsPartIndex >= 0) {
    parts.splice(labelsPartIndex, 1)
  }

  // 构建 cell 树
  const cellTree = buildTopicCellTree(parts, shapePadding)

  // 主题盒 = topicCell（= shapePaddingCell + verticalSpacing(4) + labelsCell）
  // SB topicLayoutWorker：topicView.bounds = { x/y: shapeBounds.x/y, ...topicCell.getSize() }
  // —— labels 在 shape 下方但**计入主题盒高度**（探针实测带 1 个 label 的子主题：
  //    shapeBounds 97.79×30、bounds 97.79×54 = 30 + 4 + labels 20，bounds.y 仍是 -15 = -shapeH/2）。
  // 旧实现取 shapePaddingCell，主题盒少 24px，子树高度/层间距随之全错。
  const topicBox = cellTree.topicCell.getPreferredSize(-1, -1)
  const preferredSize = { width: topicBox.width, height: topicBox.height }
  const shapeBox = cellTree.shapePaddingCell.getPreferredSize(-1, -1)

  cellTree.topicCell.layoutChildren({
    x: 0,
    y: 0,
    width: preferredSize.width,
    height: preferredSize.height,
  })

  // 提取 partBounds
  const partBounds = new Map<string, { x: number; y: number; width: number; height: number }>()
  extractPartBounds(cellTree.topicCell, partBounds)

  // 获取 title 尺寸
  const titlePart = parts.find(p => p.partType === 'title')
  const titleWidth = titlePart?.size.width ?? 0
  const titleHeight = titlePart?.size.height ?? 0

  return {
    width: preferredSize.width,
    height: preferredSize.height,
    shapeHeight: shapeBox.height,
    titleWidth,
    titleHeight,
    partBounds,
  }
}

/**
 * 快速路径：只测量 title + padding
 */
export function measureTitleOnlyNode(
  node: NodeDesc,
  padding: { top: number; right: number; bottom: number; left: number },
  options: LayoutOptions,
  styleEngine?: StyleEngine | null,
  state?: SheetState | null,
): PartAwareNodeSize {
  const fontSize = getFontSize(node, styleEngine, state)
  const fontFamily = getFontFamily(node, styleEngine, state)
  const fontWeight = getFontWeight(node, styleEngine, state)
  const fontStyle = getFontStyle(node, styleEngine, state)

  // 富文本同构枢纽：unit 数组走 measureRichTitle 逐 run，string 走原路
  const { width: titleWidth, height: titleHeight } = measureNodeTitle(node, options, styleEngine, state)

  // 编号显示在子节点（配置在父节点），测量时补上文本宽
  let extraW = 0
  if (styleEngine && state) {
    try {
      const ls = styleEngine.getLeaferStyle(state, node.id) as { numberingText?: string }
      if (ls?.numberingText) {
        // 对齐 SB：topicBounds.width = ceil(titleWidth) + numberingView.bounds.width
        //   + innerGroup horizontalSpacing(10) + marginLeft + marginRight
        // 其中 numberingView.bounds.width 是小数（探针实测 "10.1.1.1" = 51.16015625），
        // 取整会让每个带编号的主题宽 1px，在左向分支上逐层放大成 2px 位移。
        extraW = measureTextSize(ls.numberingText, fontSize, options, fontFamily, fontWeight, fontStyle, false).width + 10
      }
    } catch {
      // plugin 未注册时忽略
    }
  }

  const height = titleHeight + padding.top + padding.bottom
  return {
    // 对齐 snowbrush topicView.bounds: titleWidth + 2*margin(+borderWidth)，无额外 innerSpacing
    width: titleWidth + padding.left + padding.right + extraW,
    height,
    // 无 labels → shape 就是整个主题盒
    shapeHeight: height,
    titleWidth,
    titleHeight,
    partBounds: new Map(),
  }
}

export default { measurePartAwareNode, measureTitleOnlyNode }
