/**
 * RangeHandles — 外框/概要范围的拖拽把手（蓝边两端）
 *
 * 交互对齐 Xmind：范围两端各一根蓝色横条把手，上下拖动扩/缩覆盖的兄弟主题范围。
 * 本组件只产参数（view 铁律）：拖拽中回调 onPreview（宿主做临时预览），
 * 松手回调 onCommit（宿主 emit 事件 → 扩展层执行 boundary/summary.updateRange Transaction）。
 *
 * 命中语义（topdown 布局，attached 序即 y 序）：
 * 把手拖到世界坐标 gY → 取 centerY <= gY 的兄弟索引边界（含被越过者）。
 */

import { Group, Rect } from 'leafer-ui'

export interface HandleSibling {
  id: string
  /** attached 槽原始下标（range 存储系） */
  index: number
  centerY: number
}

export interface RangeHandlesCallbacks {
  /** 拖拽移动：side + 世界 Y（宿主换算新 range 并预览） */
  onPreview: (side: 'start' | 'end', worldY: number) => void
  /** 松手提交 */
  onCommit: (side: 'start' | 'end', worldY: number) => void
  /** 拖拽结束（无变化/取消时宿主恢复 bounds） */
  onDragEnd: () => void
}

const HANDLE_COLOR = '#2563eb'
const HANDLE_W = 36
const HANDLE_H = 7

export class RangeHandles {
  group: Group | null = null
  private startBar: Rect | null = null
  private endBar: Rect | null = null
  private box = { x: 0, y: 0, width: 0, height: 0 }
  private dragging = false

  create(parent: Group, cb: RangeHandlesCallbacks, ownerId?: string): void {
    if (this.group) return
    this.group = new Group()
    // 把手钉在框本地坐标（框 group 即父级），不参与布局命中穿透
    this.startBar = this.makeBar('start', cb, ownerId)
    this.endBar = this.makeBar('end', cb, ownerId)
    this.group.add(this.startBar)
    this.group.add(this.endBar)
    parent.add(this.group)
  }

  private makeBar(side: 'start' | 'end', cb: RangeHandlesCallbacks, ownerId?: string): Rect {
    const bar = new Rect()
    bar.width = HANDLE_W
    bar.height = HANDLE_H
    bar.fill = HANDLE_COLOR
    bar.cornerRadius = 3
    bar.opacity = 0.85
    bar.cursor = 'ns-resize'
    bar.draggable = true
    bar.name = ownerId ? `range-handle-${side}-${ownerId}` : `range-handle-${side}`
    bar.on_('drag.start', () => { this.dragging = true })
    bar.on_('drag', (e: any) => {
      if (!this.dragging) return
      const worldY = this.barWorldY(side)
      cb.onPreview(side, worldY)
      void e
    })
    bar.on_('drag.end', () => {
      if (!this.dragging) return
      this.dragging = false
      cb.onCommit(side, this.barWorldY(side))
      cb.onDragEnd()
      this.resetBars() // 元素本体回到框几何位置（模型驱动重画）
    })
    bar.on_('pointerenter', () => { bar.opacity = 1 })
    bar.on_('pointerleave', () => { bar.opacity = 0.85 })
    return bar
  }

  /** 把手中线的 tree 空间 Y（leafer getBounds 含 scale/pan，与 layout 坐标同空间） */
  private barWorldY(side: 'start' | 'end'): number {
    const bar = side === 'start' ? this.startBar : this.endBar
    if (!bar) return 0
    try {
      const b: any = (bar as any).getBounds?.('box', 'tree')
      if (b && typeof b.y === 'number') return b.y + (b.height ?? HANDLE_H) / 2
    } catch { /* fallthrough */ }
    let sy = 0
    let n: any = bar
    while (n) { sy += n.y ?? 0; n = n.parent }
    return sy + HANDLE_H / 2
  }

  /** 框几何更新（bounds = 框在父组内的位置，把手组跟随偏移） */
  setBox(box: { x: number; y: number; width: number; height: number }): void {
    this.box = box
    if (this.group) {
      this.group.x = box.x
      this.group.y = box.y
    }
    this.resetBars()
  }

  private resetBars(): void {
    if (!this.startBar || !this.endBar) return
    const w = Math.min(HANDLE_W, Math.max(16, this.box.width * 0.3))
    this.startBar.width = w
    this.endBar.width = w
    this.startBar.x = 0
    this.startBar.y = -HANDLE_H / 2
    this.endBar.x = 0
    this.endBar.y = this.box.height - HANDLE_H / 2
  }

  setVisible(v: boolean): void {
    if (this.group) this.group.visible = v
  }

  destroy(): void {
    this.startBar?.remove()
    this.endBar?.remove()
    this.group?.remove()
    this.group = null
    this.startBar = null
    this.endBar = null
  }
}

/**
 * 命中算法：把手树空间 Y → 新 range 索引（attached 存储系）
 * 平衡 map 布局里 attached 序 ≠ y 序 → 按 centerY 排序找"把手扫到的"兄弟，
 * 再回映射 attached 索引：
 * start = centerY >= 把手Y 的兄弟中最小 attached 下标（向上扩）
 * end   = centerY <= 把手Y 的兄弟中最大 attached 下标（向下扩）
 * 返回 null = 无变化
 */
export function hitRangeIndex(
  side: 'start' | 'end',
  worldY: number,
  siblings: HandleSibling[],
  current: { start: number; end: number },
): number | null {
  if (siblings.length === 0) return null
  let next: number | null = null
  if (side === 'end') {
    for (const s of siblings) {
      if (s.centerY <= worldY) next = next === null ? s.index : Math.max(next, s.index)
    }
    if (next === null) return null
    next = Math.max(next, current.start)
  } else {
    for (const s of siblings) {
      if (s.centerY >= worldY) next = next === null ? s.index : Math.min(next, s.index)
    }
    if (next === null) return null
    next = Math.min(next, current.end)
  }
  return next === (side === 'start' ? current.start : current.end) ? null : next
}
