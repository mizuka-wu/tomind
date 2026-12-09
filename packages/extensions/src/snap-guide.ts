/**
 * snap-guide — 拖拽磁吸辅助线装配层（对拍 XMind Vana 2026-12 解剖）
 *
 * 分层（对齐仓库铁律：view 产参数与绘制件，扩展只做编排，Transaction
 * 只在落库通道出现）：
 *   view/snap-engine   纯几何：阈值判定、双轴合成、辅助线段（世界坐标）
 *   view/snap-overlay  绘制层：参数 → zoomLayer 红色 Rect，生命周期自管
 *   本扩展             编排：drag 捕获链、指针→世界换算、邻居集组装、
 *                      snap:suggest 事件广播
 *
 * 现场链路（2026-12 probe 实测）：topic group 无 draggable，leafer 死拖
 * （drag 事件照发但不动 view 不落库）。挂各画布 tree 的 drag 捕获链
 * （leafer 冒泡事件 capture=false 静默失听有案，必开 capture）：
 *   drag.start → target 上溯/下扫定位 topic-title:{id}，快照 base 盒
 *   drag       → DOM pointer client 位 →（sheet.viewport 同源自 sheet-editor
 *              帧循环同步）世界位移 → computeSnap → overlay.render + 记偏移
 *   drag.end   → 清线；命中则 emit('snap:suggest') 供落库通道消费
 *              （现状 topic 拖拽无落库=dragHandler 未 bind，另案接）
 *
 * 可扩展点：
 * - 'snap:suggest'（SnapGuideEvents）：落库通道（dragHandler bind / 新落库
 *   扩展）监听即可拿到磁吸落位，本层零 Transaction。
 * - options.threshold / guidePad：磁吸灵敏度按 app 配置注入。
 * - 画布发现：sheet:created（addSheet 新增 emit）+ sheet:change 事件驱动，
 *   低频 sweep 兜底裸 addSheet。
 */
import { createExtension } from '@tomind/core'
import { computeSnap, SnapGuideOverlay } from '@tomind/view'
import type { SnapBox } from '@tomind/view'

// ==================== 类型面 ====================

export interface SnapGuideOptions {
  /** 吸附阈值（世界 px，默认 10 对拍 Vana） */
  threshold?: number
  /** 辅助线出盒外延（世界 px，默认 20） */
  guidePad?: number
  [key: string]: unknown
}

export interface SnapGuideEvents {
  /** 松手且磁吸生效：建议落位（世界坐标）。消费方=拖拽落库通道（另案） */
  'snap:suggest': {
    id: string
    position: { x: number; y: number }
    offset: { x: number; y: number }
  }
  /** 画布生命周期（workbook-editor emit；本扩展借 events 面做类型化监听） */
  'sheet:created': { id: string }
  'sheet:change': { id: string }
}

// （实例化见文件尾：SnapGuideExtension 默认实例 / createSnapGuideExtension 调参工厂）

/** 画布运行时窄接口（sheet 对象的结构切片，替代散落的 as any） */
interface SnapCanvas {
  dom?: HTMLElement
  viewport?: { x: number; y: number; zoom: number }
  app?: { tree?: any }
  layoutEngine?: { getLayoutResult(): { nodes: Map<string, { x: number; y: number; width: number; height: number }> } }
  state?: { doc?: any }
}

interface SnapWorkbook {
  getActiveSheet?: () => SnapCanvas | null
  getSheetIds?: () => string[]
  getSheet?: (id: string) => SnapCanvas | null | undefined
}

interface DragProbe {
  nodeId: string
  startClient: { x: number; y: number }
  base: SnapBox
  skipIds: Set<string>
  lastOffset: { x: number; y: number }
}

// ==================== 工具 ====================

/** target 祖先链上找 topic-title:{id}（上溯 6 层，每层下扫 4 层子树） */
function resolveTopicId(target: any): string | null {
  const scanDown = (n: any, d: number): string | null => {
    const name = String(n?.name ?? '')
    if (name.startsWith('topic-title:')) return name.slice('topic-title:'.length)
    if (d >= 4) return null
    for (const c of n?.children ?? []) {
      const f = scanDown(c, d + 1)
      if (f) return f
    }
    return null
  }
  let n = target
  for (let i = 0; i < 6 && n; i++) {
    const id = scanDown(n, 0)
    if (id) return id
    n = n.parent
  }
  return null
}

/** doc 中 nodeId 子树 id 集（邻居排除：Vana 语义子树跟拖不吸附自身） */
function collectSubtreeIds(doc: any, nodeId: string): Set<string> {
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

function buildSnapGuide(inject: SnapGuideOptions = {}) {
  const opts = { threshold: 10, guidePad: 20, ...inject }
  return createExtension<SnapGuideOptions, Record<string, unknown>, SnapGuideEvents>({
    name: 'snap-guide',
    type: 'extension',
    defaultOptions: { threshold: opts.threshold, guidePad: opts.guidePad },

    onCreate(ctx) {

    const wb = (): SnapWorkbook | null => (ctx.getWorkbook() as unknown as SnapWorkbook) ?? null
    const sheet = (): SnapCanvas | null => wb()?.getActiveSheet?.() ?? null

    let probe: DragProbe | null = null
    let lastClient: { x: number; y: number } | null = null
    const overlay = new SnapGuideOverlay(() => sheet()?.app?.tree?.zoomLayer ?? sheet()?.app?.tree)

    const clientToWorld = (sh: SnapCanvas, cx: number, cy: number) => {
      const dom = sh.dom
      const vp = sh.viewport
      if (!dom || !vp?.zoom) return null
      const rect = dom.getBoundingClientRect()
      return { x: (cx - rect.left - vp.x) / vp.zoom, y: (cy - rect.top - vp.y) / vp.zoom }
    }

    const onDragStart = (e: any): void => {
      const sh = sheet()
      if (!sh) return
      const id = resolveTopicId(e?.target)
      if (!id) return
      const b = sh.layoutEngine?.getLayoutResult?.().nodes.get(id)
      if (!b || !Number.isFinite(b.x)) return
      probe = {
        nodeId: id,
        startClient: { ...(lastClient ?? { x: 0, y: 0 }) },
        base: { id, x: b.x, y: b.y, width: b.width, height: b.height },
        skipIds: collectSubtreeIds(sh.state?.doc, id),
        lastOffset: { x: 0, y: 0 },
      }
    }

    const doSnap = (): void => {
      const p = probe
      const sh = sheet()
      if (!p || !sh || !lastClient) return
      p.lastOffset = { x: 0, y: 0 }
      const zoom = sh.viewport?.zoom ?? 1
      const start = clientToWorld(sh, p.startClient.x, p.startClient.y)
      const cur = clientToWorld(sh, lastClient.x, lastClient.y)
      if (!start || !cur) { overlay.clear(); return }
      const dragBox: SnapBox = {
        ...p.base,
        x: p.base.x + (cur.x - start.x),
        y: p.base.y + (cur.y - start.y),
      }
      const neighbors: SnapBox[] = []
      sh.layoutEngine?.getLayoutResult?.().nodes.forEach((b, id) => {
        if (!p.skipIds.has(id) && Number.isFinite(b.x) && Number.isFinite(b.y)) {
          neighbors.push({ id, x: b.x, y: b.y, width: b.width, height: b.height })
        }
      })
      const snap = computeSnap(dragBox, neighbors, opts.threshold)
      p.lastOffset = snap.offset
      overlay.render(snap.hits, dragBox, zoom, { pad: opts.guidePad })
    }

    // client 位持续记录：drag.start 取最新值做世界位移起点；移动中实时重算
    const onMouseMove = (e: MouseEvent): void => {
      lastClient = { x: e.clientX, y: e.clientY }
      if (probe) doSnap()
    }

    const onDragEnd = (): void => {
      const p = probe
      probe = null
      overlay.clear()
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

    // ---- 画布树绑定：sheet 为纯画布且可动态新建（addSheet 不重跑扩展
    // onCreate），只挂活动树会在新画布静默失听（2026-12 e2e 实测）。
    // 事件驱动（sheet:created/sheet:change）+ 低频 sweep 兜底裸 addSheet。
    const onTreeDrag = (): void => { if (probe) doSnap() }
    const boundTrees = new Set<any>()
    const bindTree = (t: any): void => {
      if (!t || boundTrees.has(t)) return
      boundTrees.add(t)
      t.on('drag.start', onDragStart, true)
      t.on('drag', onTreeDrag, true)
      t.on('drag.end', onDragEnd, true)
      t.on('drag.cancel', onDragEnd, true)
    }
    const scanTrees = (): void => {
      const w = wb()
      for (const id of w?.getSheetIds?.() ?? []) bindTree(w?.getSheet?.(id)?.app?.tree)
      const cur = sheet()?.app?.tree
      if (cur) bindTree(cur)
    }
    scanTrees()
    ctx.on('sheet:created', scanTrees)
    ctx.on('sheet:change', scanTrees)
    document.addEventListener('mousemove', onMouseMove)
    const sweepTimer = setInterval(scanTrees, 2000)

    return () => {
      clearInterval(sweepTimer)
      ctx.off?.('sheet:created', scanTrees)
      ctx.off?.('sheet:change', scanTrees)
      for (const t of boundTrees) {
        t.off('drag.start', onDragStart, true)
        t.off('drag', onTreeDrag, true)
        t.off('drag.end', onDragEnd, true)
        t.off('drag.cancel', onDragEnd, true)
      }
      boundTrees.clear()
      document.removeEventListener('mousemove', onMouseMove)
      overlay.destroy()
      probe = null
      }
  },
  })
}

/** 默认实例（阈值 10 / 外延 20，对拍 Vana） */
export const SnapGuideExtension = buildSnapGuide()

/** 调参工厂：磁吸灵敏度按宿主注入（createExtension 闭包不回读
 *  defaultOptions 是框架现状，configure 仅改展示性字段，故参数在
 *  构建期冻结进闭包——需要动态调参时注册命令消费层再议） */
export function createSnapGuideExtension(options: SnapGuideOptions = {}) {
  return buildSnapGuide(options)
}
