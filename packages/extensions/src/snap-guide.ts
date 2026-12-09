/**
 * snap-guide — 拖拽磁吸功能扩展（对拍 XMind Vana 2026-12 解剖）
 *
 * 架构定位（底层/扩展分界，2026-12-09 用户拍板）：
 * - 底层能力 = view/editor 内置，非扩展：
 *   · TopicNodeViewDesc 把 leafer drag 会话路由成 topic:drag* 宿主总线事件
 *     （e.x/e.y 即 zoomLayer 世界坐标，消费方免 DOM 换算；总线聚合各画布，
 *     动态新建画布零成本覆盖——此前扩展 tree.on capture 按树绑定的方案作废）
 *   · sheet.getDecorLayer()：跨节点装饰件的统一挂载通道
 *   · sheet.layoutEngine / viewport / state：布局、缩放、文档公开面
 * - 本扩展 = 调用底层能力的功能组合（策略全在这里，零 Transaction）：
 *   · 磁吸几何纯函数（computeSnap / snapGuideRects，单测直测）
 *   · 邻居策略：排除拖拽节点子树（Vana 语义子树跟拖不吸自身）
 *   · 命中在装饰层画红线；松手 emit 'snap:suggest' 供落库通道消费
 *     （现状 topic 拖拽无落库=dragHandler 未 bind，另案接）
 *
 * 阈值 10 / 外延 20 世界 px 对拍 Vana；调参走 createSnapGuideExtension。
 */
import { createExtension } from '@tomind/core'
import { Rect } from 'leafer-ui'

// ==================== 磁吸几何（纯函数） ====================

export interface SnapBox {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface SnapHit {
  /** 对齐边方位（供未来样式区分主/次轴） */
  side: 'left' | 'right' | 'top' | 'bottom'
  /** 被吸附到的邻居 id */
  with: string
  /** 线轴：x=竖线（x=pos），y=横线（y=pos） */
  axis: 'x' | 'y'
  pos: number
  /** 正交轴跨度（拖拽盒与邻居盒并集，画线范围） */
  spanFrom: number
  spanTo: number
}

export interface SnapResult {
  offset: { x: number; y: number }
  hits: SnapHit[]
}

const EDGE_X = ['left', 'center', 'right'] as const
const EDGE_Y = ['top', 'center', 'bottom'] as const

function edgesX(b: SnapBox): Record<(typeof EDGE_X)[number], number> {
  return { left: b.x, center: b.x + b.width / 2, right: b.x + b.width }
}
function edgesY(b: SnapBox): Record<(typeof EDGE_Y)[number], number> {
  return { top: b.y, center: b.y + b.height / 2, bottom: b.y + b.height }
}

/**
 * 对拖拽盒（已含当前位移）与邻居集求磁吸：两轴各自取最短吸附
 * （双轴合成，对拍 Vana），无命中该轴偏移 0。阈值=世界 px。
 */
export function computeSnap(
  dragBox: SnapBox,
  neighbors: SnapBox[],
  threshold = 10,
): SnapResult {
  let bestX: { dist: number; hit: SnapHit } | null = null
  let bestY: { dist: number; hit: SnapHit } | null = null

  const de = edgesX(dragBox)
  const dEy = edgesY(dragBox)

  for (const n of neighbors) {
    const ne = edgesX(n)
    for (const dk of EDGE_X) {
      for (const nk of EDGE_X) {
        const diff = ne[nk] - de[dk]
        if (Math.abs(diff) <= threshold && (!bestX || Math.abs(diff) < Math.abs(bestX.dist))) {
          bestX = {
            dist: diff,
            hit: {
              side: dk === 'center' ? (diff >= 0 ? 'left' : 'right') : dk,
              with: n.id, axis: 'x', pos: ne[nk],
              spanFrom: Math.min(dragBox.y, n.y),
              spanTo: Math.max(dragBox.y + dragBox.height, n.y + n.height),
            },
          }
        }
      }
    }
    const ney = edgesY(n)
    for (const dk of EDGE_Y) {
      for (const nk of EDGE_Y) {
        const diff = ney[nk] - dEy[dk]
        if (Math.abs(diff) <= threshold && (!bestY || Math.abs(diff) < Math.abs(bestY.dist))) {
          bestY = {
            dist: diff,
            hit: {
              side: dk === 'center' ? (diff >= 0 ? 'top' : 'bottom') : dk,
              with: n.id, axis: 'y', pos: ney[nk],
              spanFrom: Math.min(dragBox.x, n.x),
              spanTo: Math.max(dragBox.x + dragBox.width, n.x + n.width),
            },
          }
        }
      }
    }
  }

  return {
    offset: { x: bestX ? bestX.dist : 0, y: bestY ? bestY.dist : 0 },
    hits: [...(bestX ? [bestX.hit] : []), ...(bestY ? [bestY.hit] : [])],
  }
}

/** 辅助线绘制参数（世界坐标）：跨度 + pad 外延，1px 细条 */
export function snapGuideRects(
  hits: SnapHit[],
  pad = 20,
): Array<{ x: number; y: number; width: number; height: number }> {
  return hits.map((h) =>
    h.axis === 'x'
      ? { x: h.pos - 0.5, y: h.spanFrom - pad, width: 1, height: h.spanTo - h.spanFrom + pad * 2 }
      : { x: h.spanFrom - pad, y: h.pos - 0.5, width: h.spanTo - h.spanFrom + pad * 2, height: 1 },
  )
}

/** doc 中 nodeId 子树 id 集（邻居排除：子树跟拖走，不吸自身） */
export function collectSubtreeIds(doc: any, nodeId: string): Set<string> {
  const out = new Set<string>([nodeId])
  const collect = (n: any): void => {
    out.add(n.id)
    for (const slot of Object.values(n.children ?? {})) {
      for (const c of slot as any[]) collect(c)
    }
  }
  const find = (n: any): boolean => {
    if (n.id === nodeId) { collect(n); return true }
    for (const slot of Object.values(n.children ?? {})) {
      for (const c of slot as any[]) if (find(c)) return true
    }
    return false
  }
  if (doc) find(doc)
  return out
}

// ==================== 扩展 ====================

export interface SnapGuideOptions {
  /** 吸附阈值（世界 px，默认 10 对拍 Vana） */
  threshold?: number
  /** 辅助线出盒外延（世界 px，默认 20） */
  guidePad?: number
  /** 辅助线颜色 */
  color?: string
  [key: string]: unknown
}

export interface SnapGuideEvents {
  /** 松手且磁吸生效：建议落位（世界坐标）。消费方=拖拽落库通道（另案） */
  'snap:suggest': {
    id: string
    position: { x: number; y: number }
    offset: { x: number; y: number }
  }
  /** 底层 drag 会话总线事件（TopicNodeViewDesc → 宿主总线，嵌入态带 sheetId） */
  'topic:dragStart': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:drag': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragEnd': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragCancel': { nodeId: string; x: number; y: number; sheetId?: string }
}

/** 画布运行时窄接口（ActiveSheet 对象的结构切片） */
interface SnapSheet {
  layoutEngine?: { getLayoutResult(): { nodes: Map<string, { x: number; y: number; width: number; height: number }> } }
  viewport?: { x: number; y: number; zoom: number }
  getDecorLayer?: () => any
  state?: { doc?: any }
}

interface DragProbe {
  nodeId: string
  start: { x: number; y: number }
  base: SnapBox
  skipIds: Set<string>
  lastOffset: { x: number; y: number }
  session: object
}

function buildSnapGuide(inject: SnapGuideOptions = {}) {
  const opts = { threshold: 10, guidePad: 20, color: '#ff0000', ...inject }

  return createExtension<SnapGuideOptions, Record<string, unknown>, SnapGuideEvents>({
    name: 'snap-guide',
    type: 'extension',
    defaultOptions: { ...opts },

    onCreate(ctx) {
      const sheet = (): SnapSheet | null => {
        const s = ctx.getWorkbook().getActiveSheet()
        return (s && typeof s === 'object') ? s as unknown as SnapSheet : null
      }

      let probe: DragProbe | null = null
      let lines: any[] = []

      const clearLines = (): void => {
        for (const r of lines) r.remove?.()
        lines = []
      }

      const renderLines = (hits: SnapHit[]): void => {
        for (const r of lines) r.remove?.()
        lines = []
        const sh = sheet()
        const layer = sh?.getDecorLayer?.()
        if (!layer || !hits.length) return
        const zoom = sh?.viewport?.zoom ?? 1
        for (const g of snapGuideRects(hits, opts.guidePad)) {
          const el = new Rect({
            x: g.x, y: g.y, width: g.width, height: g.height,
            fill: opts.color,
            // 世界线宽随 zoom 反比 → 屏幕恒 ~1px
            scaleX: 1 / zoom, scaleY: 1 / zoom,
          })
          layer.add?.(el)
          lines.push(el)
        }
      }

      // 单次 leafer 拖拽会话会在事件链上的多个 topic 组各发一次 dragStart
      // （2026-12 e2e 实测：子题按下连 root 组共 2 次，start target=按下
      // 节点在前）。主=会话首个（按下节点），后到的祖先事件不得覆盖。
      let session: object | null = null
      const onStart = (e: SnapGuideEvents['topic:dragStart']): void => {
        const sh = sheet()
        if (!sh || !e?.nodeId) return
        const b = sh.layoutEngine?.getLayoutResult?.().nodes.get(e.nodeId)
        if (!b || !Number.isFinite(b.x)) return
        if (probe && probe.session === session) return // 会话内首见锁定
        // （2026-12 e2e 实测：leafer drag 会话 start target 恒为按下节点，
        // 组祖先经冒泡只补发事件，主=按下节点，子树跟拖由 skipIds 保证）
        const subtree = collectSubtreeIds(sh.state?.doc, e.nodeId)
        session = session ?? {}
        probe = {
          nodeId: e.nodeId,
          start: { x: e.x, y: e.y },
          base: { id: e.nodeId, x: b.x, y: b.y, width: b.width, height: b.height },
          skipIds: subtree,
          lastOffset: { x: 0, y: 0 },
          session,
        }
      }

      const onDrag = (e: SnapGuideEvents['topic:drag']): void => {
        const p = probe
        const sh = sheet()
        if (!p || !sh || !e) return
        p.lastOffset = { x: 0, y: 0 }
        const dragBox: SnapBox = {
          ...p.base,
          x: p.base.x + (e.x - p.start.x),
          y: p.base.y + (e.y - p.start.y),
        }
        const neighbors: SnapBox[] = []
        sh.layoutEngine?.getLayoutResult?.().nodes.forEach((b, id) => {
          if (!p.skipIds.has(id) && Number.isFinite(b.x) && Number.isFinite(b.y)) {
            neighbors.push({ id, x: b.x, y: b.y, width: b.width, height: b.height })
          }
        })
        const snap = computeSnap(dragBox, neighbors, opts.threshold)
        p.lastOffset = snap.offset
        renderLines(snap.hits)
      }

      const onEnd = (): void => {
        const p = probe
        probe = null
        session = null
        clearLines()
        if (!p) return
        if (p.lastOffset.x === 0 && p.lastOffset.y === 0) return
        const b = sheet()?.layoutEngine?.getLayoutResult?.().nodes.get(p.nodeId)
        if (!b) return
        // 建议落位 = 当前布局位 + 磁吸偏移（世界坐标），供落库通道消费
        ctx.emit('snap:suggest', {
          id: p.nodeId,
          position: { x: b.x + p.lastOffset.x, y: b.y + p.lastOffset.y },
          offset: p.lastOffset,
        })
      }

      // 订阅底层 drag 总线（selection 扩展同款消费面）：各画布 NodeViewDesc
      // 各自 emit、宿主总线聚合，动态画布天然覆盖，无需按树绑定
      ctx.on('topic:dragStart', onStart)
      ctx.on('topic:drag', onDrag)
      ctx.on('topic:dragEnd', onEnd)
      ctx.on('topic:dragCancel', onEnd)

      return () => {
        ctx.off?.('topic:dragStart', onStart)
        ctx.off?.('topic:drag', onDrag)
        ctx.off?.('topic:dragEnd', onEnd)
        ctx.off?.('topic:dragCancel', onEnd)
        clearLines()
        probe = null
      }
    },
  })
}

/** 默认实例（阈值 10 / 外延 20，对拍 Vana） */
export const SnapGuideExtension = buildSnapGuide()

/** 调参工厂：阈值/外延/颜色按宿主注入（createExtension 闭包不回读
 *  defaultOptions 是框架现状，参数构建期冻结进闭包） */
export function createSnapGuideExtension(options: SnapGuideOptions = {}) {
  return buildSnapGuide(options)
}
