/**
 * snap-engine — 拖拽磁吸 + 辅助线（对拍 XMind Vana 2026-12 解剖）
 *
 * Vana 语义（8420.js IP/SP/xfe 函数考古结论）：
 * - 阈值 10px（thresholdDistanceForTopicSnapping，世界坐标）
 * - 源点集 = 拖动盒四角（单选追加中心点）；目标点集 = 邻居盒可用吸附点
 *   （默认四角+中心）
 * - 逐轴判定：|dx|<θ 产生纵向磁吸（snapOffset.x=dx），|dy|<θ 横向磁吸
 * - 偏移按 |len| 排序取最小；最终偏移 = 横向(x=0) 与纵向(y=0) 各取首个合成
 * - 辅助线：红色 #ff0000 b3，2px（世界宽随 zoom 反比补偿），两端 X 端点
 *   + 出界延长；一轴一条线，双轴各画
 *
 * 铁律：纯函数只产参数（偏移/辅助线），不碰 Transaction。
 */

export interface SnapBox {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface SnapTargetPoint {
  targetId: string
  x: number
  y: number
}

export interface SnapHit {
  targetId: string
  /** 磁吸偏移（世界坐标）：纵向磁吸 y=0 / 横向磁吸 x=0 */
  offset: { x: number; y: number }
  /** 对齐轴：'v' = 纵向线（x 对齐）；'h' = 横向线（y 对齐） */
  axis: 'v' | 'h'
  /** 对齐坐标（源点被吸到的世界坐标） */
  linePos: number
  /** 触发磁吸的源点（辅助线延伸定位参考） */
  sourcePoint: { x: number; y: number }
  targetBox: SnapBox
  distance: number
}

export interface SnapResult {
  /** 合成就绪偏移：横纵各取最短一条合成（Vana SP 语义） */
  offset: { x: number; y: number }
  /** 参与合成的磁吸（≤2 条，画辅助线用） */
  hits: SnapHit[]
}

const SNAP_THRESHOLD = 10

/** 源点集：盒四角；single=true 追加中心（Vana 单选含中心） */
export function snapSourcePoints(
  box: SnapBox,
  single: boolean,
): { x: number; y: number }[] {
  const pts = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x, y: box.y + box.height },
    { x: box.x + box.width, y: box.y + box.height },
  ]
  if (single) pts.push({ x: box.x + box.width / 2, y: box.y + box.height / 2 })
  return pts
}

/** 目标点集：邻居盒四角 + 中心 */
export function snapTargetPoints(box: SnapBox): SnapTargetPoint[] {
  return [
    { targetId: box.id, x: box.x, y: box.y },
    { targetId: box.id, x: box.x + box.width, y: box.y },
    { targetId: box.id, x: box.x, y: box.y + box.height },
    { targetId: box.id, x: box.x + box.width, y: box.y + box.height },
    { targetId: box.id, x: box.x + box.width / 2, y: box.y + box.height / 2 },
  ]
}

/**
 * 磁吸主计算（Vana IP+SP 语义）：
 * 输入 = 已按拖动位移平移过的源盒（拖后模型位置）+ 邻居盒集合。
 * 返回 = 合成就绪偏移 + ≤2 条辅助线磁吸。offset 全 0 = 未命中。
 */
export function computeSnap(
  draggedBox: SnapBox,
  neighbors: SnapBox[],
  threshold = SNAP_THRESHOLD,
): SnapResult {
  const sources = snapSourcePoints(draggedBox, true)
  const hits: SnapHit[] = []
  for (const nb of neighbors) {
    for (const tp of snapTargetPoints(nb)) {
      for (const sp of sources) {
        const dx = tp.x - sp.x
        const dy = tp.y - sp.y
        if (Math.abs(dx) < threshold) {
          hits.push({
            targetId: nb.id, axis: 'v', linePos: tp.x, sourcePoint: sp,
            targetBox: nb, offset: { x: dx, y: 0 }, distance: Math.abs(dx),
          })
        }
        if (Math.abs(dy) < threshold) {
          hits.push({
            targetId: nb.id, axis: 'h', linePos: tp.y, sourcePoint: sp,
            targetBox: nb, offset: { x: 0, y: dy }, distance: Math.abs(dy),
          })
        }
      }
    }
  }
  if (hits.length === 0) return { offset: { x: 0, y: 0 }, hits: [] }
  hits.sort((a, b) => a.distance - b.distance)
  // SP 合成：纵向取 offset.y===0&&x!==0 首条；横向取 offset.x===0&&y!==0 首条
  const v = hits.find((h) => h.axis === 'v' && h.offset.x !== 0)
  const h = hits.find((h) => h.axis === 'h' && h.offset.y !== 0)
  const picked: SnapHit[] = []
  const offset = { x: 0, y: 0 }
  if (v) { picked.push(v); offset.x = v.offset.x }
  if (h) { picked.push(h); offset.y = h.offset.y }
  return { offset, hits: picked }
}

/**
 * 辅助线几何（Vana xfe 简化对齐）：纵向磁吸 → 竖线 x=linePos；
 * 横向 → 横线 y=linePos；跨源盒与目标盒并集外延 pad（世界单位）。
 */
export function guidelineSegments(
  hits: SnapHit[],
  draggedBox: SnapBox,
  pad = 20,
): { axis: 'v' | 'h'; from: number; to: number; pos: number }[] {
  const out: { axis: 'v' | 'h'; from: number; to: number; pos: number }[] = []
  for (const hit of hits) {
    const tb = hit.targetBox
    if (hit.axis === 'v') {
      const from = Math.min(draggedBox.y, tb.y) - pad
      const to = Math.max(draggedBox.y + draggedBox.height, tb.y + tb.height) + pad
      out.push({ axis: 'v', pos: hit.linePos, from, to })
    } else {
      const from = Math.min(draggedBox.x, tb.x) - pad
      const to = Math.max(draggedBox.x + draggedBox.width, tb.x + tb.width) + pad
      out.push({ axis: 'h', pos: hit.linePos, from, to })
    }
  }
  return out
}

// 颜色/线宽属渲染关注点，见 snap-overlay.ts SNAP_GUIDE_COLORS（引擎保持纯几何）
