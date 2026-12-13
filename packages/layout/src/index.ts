export { DEFAULT_LAYOUT_OPTIONS, measureTextSize } from './layout-engine'
export type { ILayoutEngine, NodeLayout, LayoutResult, LayoutOptions, LayoutAlgorithm } from './layout-engine'

// 公共工具函数
export { getTitle, getFontSize, getAttr, isCollapsed, getAttachedChildren, findRootTopic, measureSimpleNode, measureSimpleSubtree, getEffectiveStructureClass, getStructurePreset, isElbowLineClass } from './layout-utils'
export type { SimpleNodeSize } from './layout-utils'

export { LayoutEngine } from './default-layout-engine'

// BaseLayout 抽象基类
export { BaseLayout } from './base-layout'
export type { BoundaryBounds } from './base-layout'

export { createTreeLayoutAlgorithm, layoutTreeSubtree } from './tree-layout'
export { layoutDelegatedSubtree, placeDelegatedSubtree } from './subtree-delegate'
export type { DelegatedSubtreeLayout, SubtreeNodeLayout } from './subtree-delegate'
export { resolveStructures, structurePresetOf } from './structure-resolve'
export type { StructureResolution } from './structure-resolve'
export type { TreeDirection, TreeSubtreeResult, TreeSubtreeBB, NodeLayoutOutput } from './tree-layout'

// 子分支生效结构解析（SB getViewStructure / getAvailableChildStructure）
export {
  SC,
  EXPOSED_STRUCTURE,
  ATTACHED_EXPOSED_STRUCTURE,
  LEFT_EXPOSED_STRUCTURE,
  RIGHT_EXPOSED_STRUCTURE,
  TOP_EXPOSED_STRUCTURE,
  DOWN_EXPOSED_STRUCTURE,
  TREE_LEFT_EXPOSED_STRUCTURE,
  TREE_RIGHT_EXPOSED_STRUCTURE,
  TREE_TABLE_EXPOSED_STRUCTURE,
  SIMILAR_STRUCTURE_MAP,
  getAvailableChildStructure,
  resolveChildStructure,
  delegationOf,
  getStartDirectionOf,
  isHorizontalStart,
} from './child-structure'
export type { DelegableStructure, StructureClass } from './child-structure'

export { matrixLayoutAlgorithm, matrixColumnLayoutAlgorithm, layoutMatrixSubtree } from './matrix-layout'
export { treeTableLayoutAlgorithm, treeTableTopTitleLayoutAlgorithm, layoutTreetableSubtree } from './treetable-layout'

export { Matrix, MatrixContainer, MatrixCell, ColumnMap, LEFT, MIDDLE, RIGHT } from './matrix'

// Map 布局
export { mapClockwiseLayoutAlgorithm, mapLayoutAlgorithm } from './map-layout'
export { mapAnticlockwiseLayoutAlgorithm, mapUnbalancedLayoutAlgorithm } from './map-layout'

// Logic 布局
export { logicRightLayoutAlgorithm, logicLeftLayoutAlgorithm, createLogicLikeAlgorithm, layoutLogicSubtree } from './logic-layout'
export { getChildLogicSide, delegateLogicSubtree } from './skeleton-delegate'
export { getDetachedChildren, detachedSide, placeDetachedChildren } from './detached-placement'
export type { DelegatedSubtree } from './skeleton-delegate'

// Brace 布局
export { braceRightLayoutAlgorithm, braceLeftLayoutAlgorithm } from './brace-layout'

// Org Chart 布局
export { orgChartDownLayoutAlgorithm, orgChartUpLayoutAlgorithm, orgRealignOffset, layoutOrgSubtree } from './org-chart-layout'

// Timeline 布局
export { timelineHorizontalLayoutAlgorithm, layoutTimelineSubtree } from './timeline-layout'
export { timelineVerticalLayoutAlgorithm, layoutTimelineVerticalSubtree } from './timeline-vertical-sided-layout'
export { timelineHorizontalUpLayoutAlgorithm } from './timeline-horizontal-up-layout'
export { timelineHorizontalDownLayoutAlgorithm } from './timeline-horizontal-down-layout'
export { timelineSidedHorizontalLayoutAlgorithm, layoutTimelineSidedSubtree } from './timeline-sided-horizontal-layout'
export { timelineThroughVerticalLayoutAlgorithm, layoutThroughVerticalSubtree } from './timeline-through-vertical-layout'

// Fishbone 布局
export { fishboneLeftHeadedLayoutAlgorithm, fishboneRightHeadedLayoutAlgorithm, layoutFishboneSubtree } from './fishbone-layout'

// Part-Aware Layout 系统
export { CellLayout, CellGridLayout } from './cell-layout'
export type { CellLayoutData, Size, Bounds, Margins, HorizontalAlignment, VerticalAlignment } from './cell-layout'

export { measureNodeParts, hasNonTitleParts, measureLabels } from './part-measure'
export type { PartMeasurement, PartType, PartPosition } from './part-measure'

export { buildTopicCellTree } from './part-cell-builder'
export type { TopicCellTree } from './part-cell-builder'

export { measurePartAwareNode, measureTitleOnlyNode } from './part-node-size'
export type { PartAwareNodeSize } from './part-node-size'

// Boundary-aware padding
export { computeOutsidePadding, computeMasterOutsidePadding, BOUNDARYGAP, BOUNDARY_TITLE_HEIGHT, computeBoundaryTitleBand, boundaryTitleText } from './boundary-padding'
export type { OutsidePadding, BoundaryTitleBand } from './boundary-padding'
export { measureRichTitle, toTitleRuns, isRichTitle, createTitleMeasure, measureNodeTitle } from './rich-title-measure'
export type { TitleRun, TitleBase, TitleLine, RichTitleSize } from './rich-title-measure'

// Summary layout
export { layoutSummaries, getSummaryChildren } from './summary-layout'
export { parseStyleValue, getNodeSpacing, getLayoutWidth, measureStyledSubtree, measureNodeOriginY, getLineEndSpacingPatchGap, hasLineEndArrow, LINE_SPACING, LINE_TIMELINE_THROUGH_SPACING, ARROW_SIZE_RATIO } from './spacing-utils'
