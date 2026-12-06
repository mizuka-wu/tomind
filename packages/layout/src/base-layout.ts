/**
 * BaseLayout — 布局算法公共基类
 *
 * 提供跨布局复用的定位算法：
 * - 累积定位（子节点沿主轴方向依次排列）
 * - 子树尺寸递归计算
 * - 父节点居中
 * - posYoffsetToClosestChild（snowbrush 对齐）
 * - maxOffset 对齐（boundaryBounds 与 topicView 偏移）
 * - boundaryBounds 计算
 * - 子树平移
 */
import type { NodeDesc } from '@tomind/schema'
import type { SheetState } from '@tomind/state'
import type { StyleEngine } from '@tomind/style'
import type { LayoutAlgorithm, LayoutResult, LayoutOptions, NodeLayout } from './layout-engine'
import { isCollapsed, getAttachedChildren } from './layout-utils'
import { TABLE_LIKE_STRUCTURE_LIST } from './child-structure'

// ─── 公共类型 ───

export interface BoundaryBounds {
  x: number
  y: number
  width: number
  height: number
}

// ─── 抽象基类 ───

export abstract class BaseLayout implements LayoutAlgorithm {
  abstract readonly name: string

  abstract layout(
    doc: NodeDesc,
    options: LayoutOptions,
    styleEngine?: StyleEngine | null,
    state?: SheetState | null,
  ): LayoutResult

  // ── 累积定位 ──

  /**
   * 动态累积定位（对齐 snowbrush calSidePos 核心算法）。
   *
   * snowbrush 公式（每个子节点相对第一个子节点的 Y 偏移）：
   * yPos[i] = max(
   *   yPos[i-1] + pre.bb.y + pre.bb.h + spacingMinor - now.bb.y,      // boundary 候选
   *   yPos[i-1] + pre.tv.y + pre.tv.h + sumSpacing/(n-i) - now.tv.y   // topic 候选
   * )
   *
   * @param children 子节点列表
   * @param spacingMinor 兄弟间距
   * @param getTopicSize 节点自身高度
   * @param getBoundarySize 子树总高度（含 outsidePadding）
   * @param getBoundaryOffsetY boundaryBounds.y（=-outsidePad.top）
   * @param getTopicOffsetY topicView.bounds.y（节点在 branch 内的 Y 偏移，通常 0）
   * @param parentHeight 父节点高度（用于 minSumTopicSpacing）
   */
  protected calcCumulativePositions(
    children: readonly NodeDesc[],
    spacingMinor: number,
    getTopicSize: (child: NodeDesc, index: number) => number,
    getBoundarySize: (child: NodeDesc, index: number) => number,
    parentHeight: number,
    getBoundaryOffsetY?: (child: NodeDesc, index: number) => number,
    getTopicOffsetY?: (child: NodeDesc, index: number) => number,
  ): number[] {
    const n = children.length
    if (n === 0) return []

    const topicSizes: number[] = []
    const boundarySizes: number[] = []
    const bbOffsetY: number[] = []
    const tvOffsetY: number[] = []
    for (let i = 0; i < n; i++) {
      topicSizes.push(getTopicSize(children[i], i))
      boundarySizes.push(getBoundarySize(children[i], i))
      bbOffsetY.push(getBoundaryOffsetY ? getBoundaryOffsetY(children[i], i) : 0)
      tvOffsetY.push(getTopicOffsetY ? getTopicOffsetY(children[i], i) : 0)
    }

    // 计算 minSumTopicSpacing（对齐 snowbrush getMinSumTopicSpacing）
    const MIN_TOP_BOTTOM_SPACING = 80
    const MAX_TOP_BOTTOM_SPACING = 180
    const PARENT_TOPIC_THRESHOLD = 230
    let topBottomSpacing = MIN_TOP_BOTTOM_SPACING
    if (parentHeight > PARENT_TOPIC_THRESHOLD) {
      topBottomSpacing = Math.min(
        MAX_TOP_BOTTOM_SPACING,
        parentHeight - PARENT_TOPIC_THRESHOLD + topBottomSpacing,
      )
    }

    let minSumTopicSpacing: number
    if (n <= 2) {
      minSumTopicSpacing = topBottomSpacing
    } else {
      // snowbrush: for middle children, subtract boundaryBounds.height
      minSumTopicSpacing = topBottomSpacing
      for (let i = 1; i < n - 1; i++) {
        minSumTopicSpacing -= boundarySizes[i]
      }
    }

    // 动态计算 yPos（对齐 snowbrush calSidePos 核心循环）
    const yPos: number[] = [0]
    let sumTopicSpacing = minSumTopicSpacing
    for (let i = 1; i < n; i++) {
      // 候选1: boundary 间距
      // snowbrush: pre.bb.y + pre.bb.h + spacingMinor - now.bb.y
      const boundaryCandidate = yPos[i - 1] + bbOffsetY[i - 1] + boundarySizes[i - 1] + spacingMinor - bbOffsetY[i]

      // 候选2: topic 间距（动态递减）
      // snowbrush: pre.tv.y + pre.tv.h + sumSpacing/(n-i) - now.tv.y
      const topicCandidate = yPos[i - 1] + tvOffsetY[i - 1] + topicSizes[i - 1] + sumTopicSpacing / (n - i) - tvOffsetY[i]

      yPos[i] = Math.max(boundaryCandidate, topicCandidate)

      // 递减 sumTopicSpacing（对齐 snowbrush）
      sumTopicSpacing -= (yPos[i] + tvOffsetY[i]) - (yPos[i - 1] + tvOffsetY[i - 1] + topicSizes[i - 1])
    }

    return yPos
  }

  // ── 子树尺寸递归 ──

  /**
   * 递归计算子树在主轴方向的总跨度。
   * @param node 根节点
   * @param sizeMap 节点尺寸映射
   * @param getAxisSize 获取单个节点在主轴方向的尺寸
   * @param spacing 兄弟间距
   */
  protected calcSubtreeAxisSize(
    node: NodeDesc,
    sizeMap: Map<string, { width: number; height: number }>,
    getAxisSize: (node: NodeDesc) => number,
    spacing: number,
  ): number {
    const selfSize = getAxisSize(node)
    if (isCollapsed(node)) return selfSize

    const children = getAttachedChildren(node)
    if (children.length === 0) return selfSize

    let total = 0
    for (let i = 0; i < children.length; i++) {
      total += this.calcSubtreeAxisSize(children[i], sizeMap, getAxisSize, spacing)
      if (i < children.length - 1) total += spacing
    }
    return Math.max(selfSize, total)
  }

  // ── 父节点居中 ──

  /**
   * 计算父节点在子节点总跨度中的居中偏移。
   * @returns 偏移量（加到父节点的主轴位置上）
   */
  protected calcParentCenterOffset(
    childrenTotalSize: number,
    parentSize: number,
  ): number {
    return (childrenTotalSize - parentSize) / 2
  }

  // ── maxOffset 对齐 ──

  /**
   * 对齐 snowbrush abstractstructure.getMapOfXOffSetByBranchIndexFromBranchList
   * + getOffsetForChildBranchView。
   *
   * SB 的 xOffset 是 branch 局部量：topicView.bounds 与 boundaryBounds 在同一坐标系
   * 相减，与绝对坐标无关：
   *   isRight : topicView.bounds.x - boundaryBounds.x
   *   isLeft  : boundaryBounds.x + boundaryBounds.width
   *             - topicView.bounds.x - topicView.bounds.width
   * TM 的 localBBMap 存的正是「相对子节点自身原点」的包围盒（子节点主题盒左上角 = 0,0），
   * 因此直接用 localBBMap 计算，不再依赖上一趟布局的绝对坐标。
   *
   * ⚠️ 之前用「pass1 绝对 boundaryBounds - pass2 当前 x」计算，自由定位分支
   * （topicPositioning=free）在 Step f 才整体平移，pass1/pass2 坐标不一致，
   * 每层递归都会叠加一份虚假偏移（实测每层 +635px，逐层累加）。
   *
   * SB getOffsetForChildBranchView：
   * - 特殊分支（`isSpecialOffSetBranchView` = matrix 主分支 / treetable 头分支，
   *   即生效结构 ∈ TABLE_LIKE_STRUCTURE_LIST）用**自身** xOffset，且不参与 max
   * - 普通分支统一用同侧所有普通分支的 max xOffset
   *
   * ⚠️ 2026-10-30 第六轮之前这里写着「map 布局下不存在这两类特殊分支」——那是 treetable
   * 还没有子树入口时的说法。有了 `layoutTreetableSubtree` 之后 map 下声明 treetable 的分支
   * 会被委派出去，它的 bb.x 比主题盒左边缘多出 extendW/2（格子 padding）⇒ xOffset 恒为正，
   * 一刀切算进整层 max 会把同层其它分支多推一份
   * （实测 probe-map.clockwise+treetable：avgΔX 277.7，全部 11 个非委派主分支同向偏）。
   *
   * @param children 子节点列表
   * @param localBBMap 相对子节点原点的 boundaryBounds（须已由 bottom-up 递归填好）
   * @param sizeMap 子节点尺寸（left 侧需要主题盒宽度）
   * @param side 'right' 或 'left'
   * @param effMap 子节点的**生效结构类**（缺省时全部按普通分支处理）
   * @returns 每个子节点应叠加的偏移量数组和同侧普通分支的最大值
   */
  protected calcSideXOffsets(
    children: readonly NodeDesc[],
    localBBMap: Map<string, BoundaryBounds>,
    sizeMap: Map<string, { width: number }>,
    side: 'right' | 'left',
    effMap?: ReadonlyMap<string, string>,
  ): { offsets: number[]; maxOffset: number } {
    const xOffset: number[] = children.map((child) => {
      const bb = localBBMap.get(child.id)
      if (!bb) return 0
      const raw = side === 'right'
        // 右侧：boundary 向左延伸的距离
        ? -bb.x
        // 左侧：boundary 向右延伸的距离
        : bb.x + bb.width - (sizeMap.get(child.id)?.width ?? 0)
      return Math.max(0, raw)
    })

    const isSpecial = (child: NodeDesc): boolean => {
      const eff = effMap?.get(child.id)
      return eff !== undefined && TABLE_LIKE_STRUCTURE_LIST.includes(eff)
    }

    let maxOffset = 0
    children.forEach((child, i) => {
      if (isSpecial(child)) return
      maxOffset = Math.max(maxOffset, xOffset[i])
    })

    return { offsets: xOffset.map((o, i) => (isSpecial(children[i]) ? o : maxOffset)), maxOffset }
  }

  // ── boundaryBounds 计算 ──

  /**
   * 递归计算节点的 boundaryBounds（包含所有后代节点的包围盒）。
   */
  protected computeBoundaryBounds(
    node: NodeDesc,
    nodes: Map<string, NodeLayout>,
    boundaryBoundsMap: Map<string, BoundaryBounds>,
  ): BoundaryBounds {
    const nl = nodes.get(node.id)
    if (!nl) return { x: 0, y: 0, width: 0, height: 0 }

    let minX = nl.x
    let minY = nl.y
    let maxX = nl.x + nl.width
    let maxY = nl.y + nl.height

    if (!isCollapsed(node)) {
      for (const child of getAttachedChildren(node)) {
        const childBounds = this.computeBoundaryBounds(child, nodes, boundaryBoundsMap)
        minX = Math.min(minX, childBounds.x)
        minY = Math.min(minY, childBounds.y)
        maxX = Math.max(maxX, childBounds.x + childBounds.width)
        maxY = Math.max(maxY, childBounds.y + childBounds.height)
      }
    }

    const bounds: BoundaryBounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    boundaryBoundsMap.set(node.id, bounds)
    return bounds
  }

  // ── 子树平移 ──

  /**
   * 平移整棵子树的所有节点。
   */
  protected shiftSubtree(
    node: NodeDesc,
    dx: number,
    dy: number,
    nodes: Map<string, NodeLayout>,
  ): void {
    const nl = nodes.get(node.id)
    if (!nl) return
    nl.x += dx
    nl.y += dy
    // 挂本节点的 summary 括号条目随迁：旧版只走 attached，summary 留在临时帧
    //（实测括号/把手 dy 偏一整棵子树 1300+px；callout 当年同款坑见 placeAllCallouts 注释）
    for (const sum of node.children.summary ?? []) {
      const snl = nodes.get(sum.id)
      if (snl) { snl.x += dx; snl.y += dy }
    }
    if (!isCollapsed(node)) {
      for (const child of getAttachedChildren(node)) {
        this.shiftSubtree(child, dx, dy, nodes)
      }
    }
  }

  // ── 辅助：平移到正数区 ──

  protected normalizePositions(nodes: Map<string, NodeLayout>): { totalWidth: number; totalHeight: number } {
    let minX = Infinity, minY = Infinity
    for (const l of nodes.values()) {
      minX = Math.min(minX, l.x)
      minY = Math.min(minY, l.y)
    }
    for (const l of nodes.values()) {
      l.x -= minX
      l.y -= minY
    }
    let maxX = 0, maxY = 0
    for (const l of nodes.values()) {
      maxX = Math.max(maxX, l.x + l.width)
      maxY = Math.max(maxY, l.y + l.height)
    }
    return { totalWidth: maxX, totalHeight: maxY }
  }
}
