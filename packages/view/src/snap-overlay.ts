/**
 * snap-overlay — 磁吸辅助线绘制层（leafer 场景图，zoom 反比线宽补偿）
 *
 * 分层：snap-engine 纯函数算几何（世界坐标参数），本类只负责把参数变成
 * zoomLayer 上的红色 Rect 并管理生命周期。未来对齐引导线 / 关系线吸附等
 * 可复用同一 overlay（不同 colors 配置传入即可）。
 */
import { Rect } from 'leafer-ui'
import { guidelineSegments } from './snap-engine'
import type { SnapBox, SnapHit } from './snap-engine'

export interface OverlayColors {
  stroke: string
  opacity: number
  /** 世界线宽基准（视觉恒该像素宽：绘制时按 zoom 反比补偿） */
  width: number
}

export const SNAP_GUIDE_COLORS: OverlayColors = {
  stroke: '#ff0000',
  opacity: 0.7,
  width: 2,
} as const

export class SnapGuideOverlay {
  private _lines: Rect[] = []

  /**
   * @param getLayer 目标图层惰性取值（画布树可能在扩展创建后才就绪）
   */
  constructor(private readonly getLayer: () => any) {}

  /** 重画：先清后绘。hits 为空 = 仅清除 */
  render(
    hits: SnapHit[],
    draggedBox: SnapBox,
    zoom: number,
    opts: { colors?: OverlayColors; pad?: number } = {},
  ): void {
    this.clear()
    if (hits.length === 0) return
    const layer = this.getLayer()
    if (!layer) return
    const colors = opts.colors ?? SNAP_GUIDE_COLORS
    const w = colors.width / Math.max(0.01, zoom)
    for (const seg of guidelineSegments(hits, draggedBox, opts.pad)) {
      const r = seg.axis === 'v'
        ? new Rect({ x: seg.pos - w / 2, y: seg.from, width: w, height: seg.to - seg.from })
        : new Rect({ x: seg.from, y: seg.pos - w / 2, width: seg.to - seg.from, height: w })
      r.fill = colors.stroke
      r.opacity = colors.opacity
      r.hittable = false
      layer.add(r)
      this._lines.push(r)
    }
  }

  clear(): void {
    for (const l of this._lines) { try { l.remove() } catch { /* gone */ } }
    this._lines.length = 0
  }

  destroy(): void {
    this.clear()
  }
}
