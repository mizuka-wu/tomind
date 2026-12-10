/**
 * snap-guide — 拖拽磁吸功能扩展（对拍 XMind Vana 2026-12 解剖）
 *
 * 架构定位（底层/扩展分界，2026-12-09 用户拍板）：
 * - 底层能力 = view/editor 内置，非扩展：
 *   · TopicNodeViewDesc 把 leafer drag 会话路由成 topic:drag* 宿主总线事件
 *     （e.x/e.y 即 zoomLayer 世界坐标；总线聚合各画布，动态画布零成本覆盖）
 *   · sheet.getDecorLayer()：跨节点装饰件的统一挂载通道
 *   · sheet.layoutEngine / viewport / state：布局、缩放、文档公开面
 * - 本扩展 = 调用底层能力的功能组合（策略全在这里，零 Transaction）
 *
 * Vana 对拍账（renderer 8420 IP/SP/xfe 段逐行核，2026-12-09）：
 * · 阈值 ZL=10 严格 <；可配 thresholdDistanceForTopicSnapping
 * · 源点 IP=盒 4 角（多选不含中心）+单选中心；目标点=盒轮廓与
 *   "目标中心↔源点"连线交点取最近（无交点退中心）——矩形模型下
 *   实现为射线出盒点 exitToward
 * · 合成 SP=两轴各取最短非零一条，双轴可合成
 * · 辅助线 xfe：每对齐对画 ①盒外缘连线（ee/Z 沿轴外推自身盒宽+10，
 *   轴心近对齐退化为 max(宽)/2+10 短线）②ee、Z 两点 ±2 的 × 叉；
 *   色 rgba(255,0,0,.7)、线宽 .7/zoom、叉 ±2/zoom
 * · 门槛：zoom<.2 不启用；attached 默认不显示（用户拍板=对齐 Vana，
 *   options.showForMovingTopics 开关；detached/callout 自由定位族显示；
 *   Ctrl 反转对拍 Vana `ctrl !== !!opt`）
 * · 邻居集 DP=排除拖拽子树 + 可见区过滤（zone 吸附未实现=tomind 无 zone）
 *
 * 松手命中双路消费：单节点拖拽经 'snap:controller' 取位移并入 drag 落库
 * 同一事务（一次 undo）；框选多拖走 'snap:suggest'（dragConsumed=false）
 * 独立补正。调参走 createSnapGuideExtension。
 */
import { createExtension } from '@tomind/core'
import { Group, Line } from 'leafer-ui'

// ==================== 磁吸几何（纯函数） ====================

export interface SnapBox {
  id: string
  x: number
  y: number
  width: number
  height: number
}

export interface SnapPoint { x: number; y: number }

export interface SnapHit {
  /** 对齐边方位（供未来样式区分主/次轴） */
  side: 'left' | 'right' | 'top' | 'bottom'
  /** 被吸附到的邻居 id */
  with: string
  /** 线轴：x=横向对齐（线沿 x 展铺），y=纵向对齐 */
  axis: 'x' | 'y'
  /** 该轴磁吸偏移 */
  offset: number
  /** 拖拽盒对齐点 ee（磁吸后；射线-盒出射近似 Vana 轮廓交点） */
  sourcePoint: SnapPoint
  /** 邻居盒对齐点 Z */
  targetPoint: SnapPoint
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

export const center = (b: SnapBox): SnapPoint => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

/** 盒轮廓沿"中心→toward"射线的出射点（Vana Os/Fu 轮廓交点的矩形近似） */
export function exitToward(box: SnapBox, toward: SnapPoint): SnapPoint {
  const c = center(box)
  const dx = toward.x - c.x
  const dy = toward.y - c.y
  const tx = dx !== 0 ? (dx > 0 ? box.x + box.width - c.x : box.x - c.x) / dx : Infinity
  const ty = dy !== 0 ? (dy > 0 ? box.y + box.height - c.y : box.y - c.y) / dy : Infinity
  const t = Math.min(Math.max(tx, 0), Math.max(ty, 0), 1)
  return { x: c.x + dx * t, y: c.y + dy * t }
}

/**
 * 磁吸主计算（Vana IP+SP 语义）：拖拽盒（已含位移）× 邻居盒，源点
 * 3×3 边点组合（含中心，Vana 4 角+中心的矩形近似），两轴各取最短
 * 非零吸附、双轴合成。阈值严格 <（Vana ZL=10）。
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

  const consider = (
    cur: { dist: number; hit: SnapHit } | null,
    dist: number,
    hit: SnapHit,
  ): { dist: number; hit: SnapHit } | null =>
    dist !== 0 && Math.abs(dist) < threshold && (!cur || Math.abs(dist) < Math.abs(cur.dist))
      ? { dist, hit }
      : cur

  for (const n of neighbors) {
    // 横向轴（对齐同一 x → 线沿 x 展铺，axis='x'）
    const ne = edgesX(n)
    for (const dk of EDGE_X) {
      for (const nk of EDGE_X) {
        const diff = ne[nk] - de[dk]
        const after = { ...dragBox, x: dragBox.x + diff }
        bestX = consider(bestX, diff, {
          side: dk === 'center' ? (diff >= 0 ? 'left' : 'right') : dk,
          with: n.id, axis: 'x', offset: diff,
          sourcePoint: exitToward(after, center(n)),
          targetPoint: exitToward(n, center(after)),
        })
      }
    }
    const ney = edgesY(n)
    for (const dk of EDGE_Y) {
      for (const nk of EDGE_Y) {
        const diff = ney[nk] - dEy[dk]
        const after = { ...dragBox, y: dragBox.y + diff }
        bestY = consider(bestY, diff, {
          side: dk === 'center' ? (diff >= 0 ? 'top' : 'bottom') : dk,
          with: n.id, axis: 'y', offset: diff,
          sourcePoint: exitToward(after, center(n)),
          targetPoint: exitToward(n, center(after)),
        })
      }
    }
  }

  return {
    offset: { x: bestX?.dist ?? 0, y: bestY?.dist ?? 0 },
    hits: [...(bestX ? [bestX.hit] : []), ...(bestY ? [bestY.hit] : [])],
  }
}

// ==================== 辅助线绘制参数（对拍 Vana xfe） ====================

export interface GuideVisuals {
  /** 对齐对连线 */
  line: { x1: number; y1: number; x2: number; y2: number }
  /** 两端 × 叉中心（ee、Z） */
  marks: [SnapPoint, SnapPoint]
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.5

/**
 * 每对齐对 → 盒外缘连线 + 两端叉。输入 dragBox 需已含磁吸偏移。
 * 对拍 xfe：ee 沿轴外推 ±(自身盒宽+extra)、Z 外推 ±(邻居盒宽+extra)，
 * 方向按两盒相对位置；轴心近对齐退化为 max(尺寸)/2+extra 短线。
 */
export function snapGuideVisuals(
  hit: SnapHit,
  dragBox: SnapBox,
  neighbor: SnapBox,
  extra = 10,
): GuideVisuals {
  const ee = hit.sourcePoint
  const Z = hit.targetPoint
  if (hit.axis === 'x') {
    if (near(center(dragBox).x, center(neighbor).x)) {
      const half = Math.max(dragBox.width, neighbor.width) / 2 + extra
      const cx = center(neighbor).x
      return {
        line: { x1: cx - half, y1: center(neighbor).y, x2: cx + half, y2: center(neighbor).y },
        marks: [ee, Z],
      }
    }
    if (dragBox.x <= neighbor.x) {
      return {
        line: { x1: ee.x - (dragBox.width + extra), y1: ee.y, x2: Z.x + (neighbor.width + extra), y2: Z.y },
        marks: [ee, Z],
      }
    }
    return {
      line: { x1: ee.x + (dragBox.width + extra), y1: ee.y, x2: Z.x - (neighbor.width + extra), y2: Z.y },
      marks: [ee, Z],
    }
  }
  if (near(center(dragBox).y, center(neighbor).y)) {
    const half = Math.max(dragBox.height, neighbor.height) / 2 + extra
    const cy = center(neighbor).y
    return {
      line: { x1: center(neighbor).x, y1: cy - half, x2: center(neighbor).x, y2: cy + half },
      marks: [ee, Z],
    }
  }
  if (dragBox.y <= neighbor.y) {
    return {
      line: { x1: ee.x, y1: ee.y - (dragBox.height + extra), x2: Z.x, y2: Z.y + (neighbor.height + extra) },
      marks: [ee, Z],
    }
  }
  return {
    line: { x1: ee.x, y1: ee.y + (dragBox.height + extra), x2: Z.x, y2: Z.y - (neighbor.height + extra) },
    marks: [ee, Z],
  }
}

// ==================== 文档查询 ====================

/** doc 中定位节点：返回节点与其所在 children 槽（root 无槽='root'） */
export function findNodeWithSlot(
  doc: any,
  nodeId: string,
): { node: any; slot: string } | null {
  if (!doc) return null
  const walk = (n: any, slot: string): { node: any; slot: string } | null => {
    if (n.id === nodeId) return { node: n, slot }
    for (const [k, arr] of Object.entries(n.children ?? {})) {
      for (const c of arr as any[]) {
        const f = walk(c, k)
        if (f) return f
      }
    }
    return null
  }
  return walk(doc, 'root')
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

// ==================== 显隐门控（用户拍板=对齐 Vana） ====================

/**
 * attached（结构性主题）默认不显示磁吸辅助线；detached/callout
 * （自由定位族）显示。ctrlDown=按住 Ctrl/Cmd 反转判定（对拍 Vana
 * `ctrl !== !!shouldShowGuidelineForMovingTopics`）。
 */
export function guideEligible(
  slot: string,
  showForMovingTopics: 'off' | 'on' | 'always',
  ctrlDown: boolean,
): boolean {
  const base =
    showForMovingTopics === 'always'
      ? true
      : slot === 'detached' || slot === 'callout'
        ? true
        : showForMovingTopics === 'on'
          ? true
          : false
  return ctrlDown ? !base : base
}

// ==================== 扩展 ====================

export interface SnapGuideOptions {
  /** 吸附阈值（世界 px，默认 10 对拍 Vana，严格小于） */
  threshold?: number
  /** 辅助线端点出盒外延（世界 px，默认 10 对拍 Vana yfe） */
  guidePad?: number
  /** × 叉半尺寸（世界 px 基准，默认 2 对拍 Vana _fe；渲染 /zoom） */
  markSize?: number
  /** attached 主题拖动显隐（默认 'off'=对拍 Vana；'always'=含 attached 全显） */
  showForMovingTopics?: 'off' | 'on' | 'always'
  /** 低于该 zoom 不启用磁吸（默认 0.2 对拍 Vana） */
  minZoom?: number
  /** 辅助线颜色（默认红；alpha .7 走 strokeOpacity 对拍 Vana） */
  color?: string
  [key: string]: unknown
}

export interface SnapGuideEvents {
  /**
   * 松手且磁吸生效：建议落位（模型空间）。dragConsumed=true 表示单节点
   * 拖拽落库已把 offset 并入事务（snap:correction 通道），勿二次修正；
   * false/缺省（框选多拖等）消费方应把 offset 补正到落库 attrs.position
   */
  'snap:suggest': {
    id: string
    position: { x: number; y: number } | null
    offset: { x: number; y: number }
    dragConsumed?: boolean
  }
  /** 磁吸控制器注册（drag 落库侧松手时取位移并入同一事务）；get=null 撤除 */
  'snap:controller': { get: ((id: string) => { x: number; y: number } | null) | null }
  /** 底层 drag 会话总线事件（TopicNodeViewDesc → 宿主总线，嵌入态带 sheetId） */
  'topic:dragStart': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:drag': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragEnd': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragCancel': { nodeId: string; x: number; y: number; sheetId?: string }
}

/** 画布运行时窄接口（ActiveSheet 对象的结构切片） */
interface SnapSheet {
  dom?: HTMLElement
  layoutEngine?: { getLayoutResult(): { nodes: Map<string, { x: number; y: number; width: number; height: number }> } }
  viewport?: { x: number; y: number; zoom: number }
  getDecorLayer?: () => any
  /** 渲染图盒（世界坐标）——对拍 Vana figureBounds，几何一律以渲染真相为准 */
  getWorldBounds?: (id: string) => { x: number; y: number; width: number; height: number } | null
  state?: { doc?: any }
}

interface DragProbe {
  nodeId: string
  start: { x: number; y: number }
  base: SnapBox
  /** 起始模型空间位（layout 盒原点）：suggest 落位=此值+offset */
  basePos?: { x: number; y: number }
  skipIds: Set<string>
  lastOffset: { x: number; y: number }
  session: object
  /** drag 落库通道已把本位移并入事务，suggest 消费方勿二次修正 */
  dragConsumed?: boolean
}

function buildSnapGuide(inject: SnapGuideOptions = {}) {
  const opts = {
    threshold: 10, guidePad: 10, markSize: 2,
    showForMovingTopics: 'off' as const, minZoom: 0.2, color: '#ff0000',
    ...inject,
  }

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
      let getCorrection: ((id: string) => { x: number; y: number } | null) | null = null
      // Vana 门槛的 ctrl 反转需实时修饰键（drag 总线 payload 无修饰键面）
      let ctrlDown = false
      const syncCtrl = (e: KeyboardEvent): void => { ctrlDown = e.ctrlKey || e.metaKey }
      window.addEventListener('keydown', syncCtrl)
      window.addEventListener('keyup', syncCtrl)
      window.addEventListener('blur', () => { ctrlDown = false })

      // ---- 绘制：装饰层 Group，Line=盒外缘连线 + 两端 ×（对拍 xfe） ----
      let root: any = null
      const clearLines = (): void => {
        root?.remove?.()
        root = null
      }
      const renderVisuals = (
        hits: SnapHit[],
        dragAfter: SnapBox,
        neighbors: Map<string, SnapBox>,
      ): void => {
        clearLines()
        const sh = sheet()
        const layer = sh?.getDecorLayer?.()
        const zoom = sh?.viewport?.zoom ?? 1
        if (!layer || !hits.length) return
        root = new Group({ hittable: false, pointerEvents: 'none' } as never)
        layer.add(root)
        const stroke = {
          stroke: opts.color,
          strokeOpacity: 0.7, // Vana dt(255,0,0,.7)
          strokeWidth: 0.7 / zoom, // Vana Afe/zoom
        }
        const addLine = (x1: number, y1: number, x2: number, y2: number): void => {
          root.add(new Line({ ...stroke, x1, y1, x2, y2 } as never))
        }
        const m = opts.markSize / zoom
        for (const h of hits) {
          const nb = neighbors.get(h.with)
          if (!nb) continue
          const v = snapGuideVisuals(h, dragAfter, nb, opts.guidePad)
          addLine(v.line.x1, v.line.y1, v.line.x2, v.line.y2)
          for (const p of v.marks) {
            addLine(p.x - m, p.y - m, p.x + m, p.y + m)
            addLine(p.x - m, p.y + m, p.x + m, p.y - m)
          }
        }
      }

      // ---- 拖拽会话（订阅底层 topic:drag* 总线，selection 同款消费面） ----
      // leafer 会话多源 dragStart：按下节点先发、组祖先冒泡补发；
      // 会话首见定主（后到祖先不得覆盖，2026-12 e2e 实测锁）
      let session: object | null = null
      const onStart = (e: SnapGuideEvents['topic:dragStart']): void => {
        const D = ((window as any).__sgDbg = (window as any).__sgDbg ?? { ev: 0, gate: [], probe: 0, drag: 0, hits: -1, err: null })
        D.ev++
        try {
        const sh = sheet()
        if (!sh || !e?.nodeId) return
        if (probe && probe.session === session) return
        // 盒源=渲染图盒（与 drag 事件世界坐标同空间；layout 盒存在已知
        // 渲染错位，混用两套空间=歪线）
        const b = sh.getWorldBounds?.(e.nodeId)
        if (!b || !Number.isFinite(b.x)) return
        // 门控：zoom 下限 + attached/detached 显隐（Ctrl 反转）
        if ((sh.viewport?.zoom ?? 1) < opts.minZoom) return
        const found = findNodeWithSlot(sh.state?.doc, e.nodeId)
        if (!found) return
        D.gate.push(found.slot + ':' + guideEligible(found.slot, opts.showForMovingTopics, ctrlDown))
        if (!guideEligible(found.slot, opts.showForMovingTopics, ctrlDown)) return
        D.probe++
        session = session ?? {}
        const layoutBox = sh.layoutEngine?.getLayoutResult?.().nodes.get(e.nodeId)
        probe = {
          nodeId: e.nodeId,
          start: { x: e.x, y: e.y },
          base: { id: e.nodeId, x: b.x, y: b.y, width: b.width, height: b.height },
          basePos: layoutBox ? { x: layoutBox.x, y: layoutBox.y } : undefined,
          skipIds: collectSubtreeIds(sh.state?.doc, e.nodeId),
          lastOffset: { x: 0, y: 0 },
          session,
        }
        } catch (err) { D.err = String(err) }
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
        // 邻居集：排除拖拽子树 + 可见区过滤（Vana DP visibleArea 语义）
        const neighbors: SnapBox[] = []
        const nbMap = new Map<string, SnapBox>()
        const vp = sh.viewport
        const dom = sh.dom
        let vis: { x0: number; y0: number; x1: number; y1: number } | null = null
        if (vp && dom) {
          const zoom = vp.zoom || 1
          vis = {
            x0: -vp.x / zoom - 50, y0: -vp.y / zoom - 50,
            x1: (dom.clientWidth - vp.x) / zoom + 50,
            y1: (dom.clientHeight - vp.y) / zoom + 50,
          }
        }
        sh.layoutEngine?.getLayoutResult?.().nodes.forEach((_l, id) => {
          if (p.skipIds.has(id)) return
          const b = sh.getWorldBounds?.(id)
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return
          if (vis && (b.x > vis.x1 || b.x + b.width < vis.x0
            || b.y > vis.y1 || b.y + b.height < vis.y0)) return
          const box: SnapBox = { id, x: b.x, y: b.y, width: b.width, height: b.height }
          neighbors.push(box)
          nbMap.set(id, box)
        })
        const snap = computeSnap(dragBox, neighbors, opts.threshold)
        ;(window as any).__sgDbg.drag++
        ;(window as any).__sgDbg.hits = snap.hits.length
        ;(window as any).__sgDbg.off = snap.offset
        p.lastOffset = snap.offset
        const dragAfter = { ...dragBox, x: dragBox.x + snap.offset.x, y: dragBox.y + snap.offset.y }
        renderVisuals(snap.hits, dragAfter, nbMap)
      }

      const onEnd = (): void => {
        const p = probe
        probe = null
        session = null
        clearLines()
        if (!p) return
        if (p.lastOffset.x === 0 && p.lastOffset.y === 0) return
        // 落位修正两消费路径（时序上拖拽落库先于本事件）：
        // - 单节点：drag 落库时读 snap:correction 并入同一事务（一次 undo）
        //   ——本 session 还活着，getCorrection 命中
        // - 框选多拖（snap 未启用）：emit snap:suggest 独立补正
        // dragConsumed 防双修
        ctx.emit('snap:suggest', {
          id: p.nodeId,
          position: p.basePos ? {
            x: p.basePos.x + p.lastOffset.x,
            y: p.basePos.y + p.lastOffset.y,
          } : null,
          offset: p.lastOffset,
          dragConsumed: p.dragConsumed === true,
        })
      }

      // 拖拽落库侧（drag-handler）松手瞬间取吸附位移并入本次事务；
      // 取用即标记 dragConsumed，防 suggest 消费方二次修正
      getCorrection = (id: string): { x: number; y: number } | null => {
        if (!probe || probe.nodeId !== id) return null
        if (probe.lastOffset.x === 0 && probe.lastOffset.y === 0) return null
        probe.dragConsumed = true
        return { ...probe.lastOffset }
      }
      ctx.emit('snap:controller', { get: getCorrection })

      ctx.on('topic:dragStart', onStart)
      ctx.on('topic:drag', onDrag)
      ctx.on('topic:dragEnd', onEnd)
      ctx.on('topic:dragCancel', onEnd)

      return () => {
        window.removeEventListener('keydown', syncCtrl)
        window.removeEventListener('keyup', syncCtrl)
        ctx.emit('snap:controller', { get: null })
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

/** 默认实例（阈值 10 / 外延 10 / attached 默认隐藏，全对拍 Vana） */
export const SnapGuideExtension = buildSnapGuide()

/** 调参工厂（createExtension 闭包不回读 defaultOptions，参数构建期冻结） */
export function createSnapGuideExtension(options: SnapGuideOptions = {}) {
  return buildSnapGuide(options)
}
