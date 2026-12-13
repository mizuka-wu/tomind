/**
 * NodeViewDesc — 节点视图描述（对标 ProseMirror NodeViewDesc）
 *
 * 职责：
 * 1. 渲染节点（Topic/Relationship/Boundary/Summary）
 * 2. 管理 PartViewDesc（标题、图片、标记等）
 * 3. 处理样式和布局
 * 4. 应用 Node Decoration（样式装饰）
 */
import { createLogger } from '@tomind/log'
import { Group, Line, Path } from 'leafer-ui'
import { RangeHandles, hitRangeIndex } from './range-handles'

import { ViewDesc, DirtyFlag } from './view-desc'
import type { PartViewDesc } from './part-view-desc'
import type {
  NodeDesc,
} from '@tomind/schema'
import { isRelationshipNode, isBoundaryNode, isSummaryNode } from '@tomind/schema'
import type { StyleEngine, LeaferStyle, ResolvedStyle } from '@tomind/style'
import { classifyNode } from '@tomind/style'
import type { LayoutEngine, LayoutResult } from '@tomind/layout'
import { getAttr, getEffectiveStructureClass, getStructurePreset, BOUNDARYGAP, computeBoundaryTitleBand } from '@tomind/layout'
import type { BoundaryTitleBand } from '@tomind/layout'
import { getShapeBox, getShapeHeight, withShapeHeight } from './shape-box'
import {
  computeConnectionGeometry,
  normalizeStructureClass,
  resolveChildStructureClass,
  resolveCalloutStructureClass,
  resolveDetachedStructureClass,
  type ConnBox,
  type ConnDirection,
  type ConnPoint,
  type ConnSideStyle,
} from './connection-geometry'
import { getTitleText } from '@tomind/schema'
import type { SheetState } from '@tomind/state'
import type { NodeDecoration } from '@tomind/state'
import { TopicRenderer } from './renderers/topic-renderer'
import { RelationshipRenderer } from './renderers/relationship-renderer'
import { BoundaryRenderer } from './renderers/boundary-renderer'
import { SummaryRenderer } from './renderers/summary-renderer'
import { CollapseExtendRenderer } from './renderers/collapse-extend-renderer'
import { NumberingRenderer } from './renderers/numbering-renderer'
import { TopicTitleRenderer } from './renderers/topic-title-renderer'
import { InformationRenderer } from './renderers/information-renderer'
import { LabelRenderer } from './renderers/label-renderer'
import { PlaceholderTopicRenderer } from './renderers/placeholder-topic-renderer'
import { ImageRenderer } from './renderers/image-renderer'
import { IndicatorRenderer } from './renderers/indicator-renderer'
import { BoundaryTitleRenderer } from './renderers/boundary-title-renderer'
import { MathjaxRenderer } from './renderers/mathjax-renderer'
import { SelectBoxRenderer } from './renderers/select-box-renderer'
import { TopicSelectBoxRenderer } from './renderers/topic-select-box-renderer'
import { ResizeBoxRenderer } from './renderers/resize-box-renderer'
import { FishboneMainLineRenderer } from './renderers/fishbone-main-line-renderer'
import { FishboneHeadLineRenderer } from './renderers/fishbone-head-line-renderer'
import { MatrixCellRenderer } from './renderers/matrix-cell-renderer'
import { TreeTableCellRenderer } from './renderers/tree-table-cell-renderer'
import { ConnectionRenderer } from './renderers/connection-renderer'
import { LegendRenderer } from './renderers/legend-renderer'
import type { Renderer } from './renderers/renderer'
import { isPlainRecord } from './style-accessors'

const viewLog = createLogger('view.desc')

// ==================== ViewContext ====================

export interface ViewContext {
  styleEngine: StyleEngine | null
  layoutEngine: LayoutEngine | null
  state: SheetState | null
  eventEmitter: { emit: (event: string, ...args: unknown[]) => void } | null
  widgetViewFactory?: (widgetType: string, widgetId: string, node: NodeDesc) => ViewDesc | null
  /** PartViewDesc 注册表（extension registerPartView 写入；TopicNodeViewDesc.syncParts 消费） */
  partViewRegistry?: Map<string, new (node: NodeDesc, role: string) => PartViewDesc>
}

// ==================== 工具函数 ====================

/** 获取类型化的 LeaferStyle（消除 Record<string, unknown> 断言） */
export function getLeaferStyle(ctx: ViewContext, nodeId: string): LeaferStyle {
  if (!ctx.styleEngine || !ctx.state) return {}
  return ctx.styleEngine.getLeaferStyle(ctx.state, nodeId)
}

// ==================== NodeViewDesc ====================

export abstract class NodeViewDesc extends ViewDesc {
  /** 视图上下文（由 SheetEditor 注入） */
  protected readonly ctx: ViewContext

  constructor(node: NodeDesc, role: string, ctx: ViewContext) {
    super(node, role)
    this.ctx = ctx
  }

  // ==================== 样式计算 ====================

  protected getNodeStyle(): ResolvedStyle {
    if (this.ctx.styleEngine && this.ctx.state) {
      return this.ctx.styleEngine.computeStyle(this.ctx.state, this.node.id)
    }
    return {}
  }

  protected getNodeAttrs(): Record<string, unknown> {
    return this.node.attrs
  }

  // ==================== Decoration 应用 ====================

  /**
   * 应用 Node Decoration 到元素
   */
  protected applyNodeDecorations(decorations: readonly NodeDecoration[]): void {
    if (!this._element || decorations.length === 0) return

    // 合并所有 Decoration 的 attrs
    let mergedClass = ''
    const mergedStyle: Record<string, string | number> = {}

    for (const dec of decorations) {
      if (dec.attrs.class) {
        mergedClass += (mergedClass ? ' ' : '') + dec.attrs.class
      }
      if (dec.attrs.style) {
        Object.assign(mergedStyle, dec.attrs.style)
      }
    }

    // 应用到元素
    if (mergedClass) {
      this._element.setAttr('className', mergedClass)
    }
    for (const [key, value] of Object.entries(mergedStyle)) {
      this._element.setAttr(key, value)
    }
  }

  // ==================== 更新 ====================

  /** 子类覆写：node.id 变化时同步内部 renderer 的 nodeId（命中名契约） */
  protected syncRendererNodeId(): void {}

  override update(newNode: NodeDesc): boolean {
    if (this._destroyed) return false

    if (newNode.type !== this.node.type) return false

    this.updateNode(newNode)
    // 换挂新 doc（id 变）时 renderer 实例复用，先同步其 nodeId/命中名，
    // 再走 updateStyle 重写位置（updateNode 已标 STYLE 脏）
    this.syncRendererNodeId()

    // 确保 element/renderer 已创建，否则 updateStyle 会因 renderer=null 提前返回并丢失样式
    void this.element

    if (this.isDirty(DirtyFlag.STYLE)) this.updateStyle()
    if (this.isDirty(DirtyFlag.CONTENT)) this.updateContent()

    // 应用 Node Decoration
    if (this.ctx.state) {
      const nodeDecs = this.ctx.state.decorations.getNodeDecorations(this.node.id)
      this.applyNodeDecorations(nodeDecs)
      
      // 应用 Widget Decoration
      if (this.ctx.widgetViewFactory) {
        const widgetDecs = this.ctx.state.decorations.getWidgets(this.node.id)
        this.updateWidgets(widgetDecs, this.ctx.widgetViewFactory)
      }
    }

    this.clearDirty()
    return true
  }

  protected abstract updateStyle(): void
  protected abstract updateContent(): void
}

// ==================== RootViewDesc ====================

/** 根节点 ViewDesc — 透明容器，不渲染自身，只管理子节点 */
export class RootViewDesc extends NodeViewDesc {
  protected createElement(): Group {
    return new Group()
  }

  protected createContentGroup(): Group {
    return new Group()
  }

  protected updateStyle(): void {}
  protected updateContent(): void {}
}

/**
 * 生效结构类推导（对齐 SB utils/branch.getStructureClass）
 *
 * 连线的出线/入线方向、拐点、线型全部依赖**每个节点自己的生效结构类**，
 * 而 tomind 的 style 层只按角色（centralTopic/mainTopic/subTopic）查 skeleton，
 * 拿不到「map 左侧主分支及其子树 = logic.left」这种继承结果
 * （实测 demo：SB 有 6 个 logic.left 主分支 + 106 个 logic.left 子节点，TM 全给 logic.right）。
 * 这里从根开始按 SB 的 getChildStructure 规则推导一次并缓存。
 */
const structureMapCache = new WeakMap<object, { layout: LayoutResult; map: Map<string, string> }>()

const EMPTY_BOX: ConnBox = { x: 0, y: 0, width: 0, height: 0 }

export function getConnectionStructureMap(doc: NodeDesc, layout: LayoutResult): Map<string, string> {
  const cached = structureMapCache.get(doc)
  if (cached && cached.layout === layout) return cached.map

  const boxOf = (id: string): ConnBox => {
    const nl = layout.nodes.get(id)
    return nl ? getShapeBox(nl) : EMPTY_BOX
  }
  const map = new Map<string, string>()
  // SB: 中央分支 = presetStructure（自身 structure-class || skeleton['centralTopic']），
  // 否则 DEFAULT_STRUCTURE（org.xmind.ui.map）
  const rootStructure = normalizeStructureClass(getStructurePreset(doc, doc)) || 'map'

  const walk = (node: NodeDesc, structure: string): void => {
    map.set(node.id, structure)
    const box = boxOf(node.id)
    for (const slot of ['attached', 'callout', 'detached'] as const) {
      const list = node.children?.[slot] ?? []
      for (let i = 0; i < list.length; i++) {
        const child = list[i]
        // SB getViewStructure 的 presetStructure = 模型属性 || skeleton[className]（**精确取**，
        // 不退回 mainTopic）；取不到就交给 resolveChildStructureClass 走 getChildStructure
        const own = getStructurePreset(doc, child)
        const childBox = boxOf(child.id)
        // callout / detached 各有自己的规则（SB utils/branch.getStructureClass）：
        // callout 走父结构的 getCalloutStructure（map 系按 position.x<=0 判左、其余继承父侧），
        // detached 按自己的显式 structure-class 或 position.x<0
        const position = getAttr<{ x?: number; y?: number }>(child, 'position')
        const childStructure = slot === 'callout'
          ? resolveCalloutStructureClass(structure, box, childBox, position)
          : slot === 'detached'
            ? resolveDetachedStructureClass(own, box, childBox, position)
            : resolveChildStructureClass(structure, own, box, childBox, i)
        walk(child, childStructure)
      }
    }
  }
  walk(doc, rootStructure)

  structureMapCache.set(doc, { layout, map })
  return map
}

// ==================== TopicNodeViewDesc ====================

export class TopicNodeViewDesc extends NodeViewDesc {
  private renderer: Renderer | null = null
  private _selectBoxElement: Group | null = null
  private _connectionPaths: Array<Line | Path> = []

  protected override syncRendererNodeId(): void {
    this.renderer?.setNodeId?.(this.node.id)
  }

  protected createElement(): Group {
    const group = new Group()
    
    // 创建 Renderer
    this.renderer = new TopicRenderer(this.node.id)
    this.renderer.create(group)
    
    // 注册事件
    this.setupEvents(group)
    
    return group
  }

  private setupEvents(group: Group): void {
    // 单击 → 选择意图（selection 扩展接成 selection.select 命令，落 model）
    group.on_('tap', (e: any) => {
      e.stop?.()
      this.ctx.eventEmitter?.emit('selection:select', this.node.id)
    })

    // 双击 - 进入编辑模式
    group.on_('double_tap', (e: any) => {
      e.stop?.()
      this.ctx.eventEmitter?.emit('edit:start', {
        nodeId: this.node.id,
        node: this.node,
      })
    })
    
    // 鼠标进入 - 通知选区扩展
    
    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })
    
    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 拖拽链 → 宿主总线（leafer 对无 draggable 的节点仍发 drag 会话；
    // e.x/e.y 为 zoomLayer 世界坐标，消费方免 DOM 换算）。拖拽落库通道
    // 与吸附类功能扩展统一订阅 topic:drag*（对拍 2026-12 probe：
    // 画布级 tree.on capture 会绕开本总线且动态画布静默失联）
    // 就近 emit + 拦泡：leafer drag 事件沿 view 树冒泡，祖先 topic 的
    // group 若不拦截会把子孙的 drag 会话复读成自己的（一次 pointer 多
    // 节点齐发=落库/吸附消费错乱）。drag 只有单一发起者，stop 安全。
    group.on_('drag.start', (e: any) => {
      e.stopPropagation?.()
      // leafer 把 drag 事件发给祖先链每个 draggable group（tree 结构下
      // 父主题容器也收）——祖先重复建会话=拖拽后幽灵落库 tr（undo 被
      // 幽灵吃掉）。按下目标明确是他节点的 shape 时本节点不处理。
      // leafer 把 drag 事件发给祖先链每个 draggable group（tree 结构下
      // 父主题容器也收）——祖先重复建会话=松手后幽灵落库 tr 吃掉 undo
      // 一步。按下目标 name 形如 `<kind>:<nodeId>`（shape/title/...），
      // 归属别的节点=冒泡重复事件，本节点不处理。
      const m = /^.+:(.+)$/.exec(String(e.target?.name ?? ''))
      if (m && m[1] !== this.node.id) return
      this.ctx.eventEmitter?.emit('topic:dragStart', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
    group.on_('drag', (e: any) => {
      e.stopPropagation?.()
      this.ctx.eventEmitter?.emit('topic:drag', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
    group.on_('drag.end', (e: any) => {
      e.stopPropagation?.()
      this.ctx.eventEmitter?.emit('topic:dragEnd', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
    group.on_('drag.cancel', (e: any) => {
      e.stopPropagation?.()
      this.ctx.eventEmitter?.emit('topic:dragCancel', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
  }

  protected createContentGroup(): Group {
    const content = new Group({ x: 0, y: 40 })
    return content
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) {
      viewLog.warn('style.skip', { node: `${this.node.type}#${this.node.id}`, renderer: !!this.renderer, styleEngine: !!this.ctx.styleEngine, state: !!this.ctx.state })
      return
    }
    
    // 获取 LeaferJS 格式样式
    const style = getLeaferStyle(this.ctx, this.node.id)
    
    // 读取缓存的布局结果（由 SheetEditor.updateState 统一 compute）
    let layout: LayoutResult
    if (this.ctx.layoutEngine) {
      layout = this.ctx.layoutEngine.getLayoutResult()
    } else {
      layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    }
    
    // 布局坐标设到 element（节点根 Group），不是 renderer.group（内部渲染 Group）
    // renderer.group 保持 (0,0)，只负责 rect+text 的相对布局
    // 子节点在父节点的 contentGroup(y:40) 里，所以坐标需要减去父节点的绝对位置
    const nodeLayout = layout.nodes.get(this.node.id)
    if (nodeLayout && this.element) {
      const parentViewDesc = this._parent
      const parentLayout = parentViewDesc ? layout.nodes.get(parentViewDesc.node.id) : null
      if (parentLayout) {
        // 子节点：相对坐标（减去父节点绝对位置和 contentGroup y 偏移）
        const contentOffsetY = parentViewDesc!.contentGroup?.y ?? 40
        this.element.x = nodeLayout.x - parentLayout.x
        this.element.y = nodeLayout.y - parentLayout.y - contentOffsetY
      } else {
        // 根节点：绝对坐标
        this.element.x = nodeLayout.x
        this.element.y = nodeLayout.y
      }
    } else {
      console.warn(`[updateStyle] ${this.node.type}#${this.node.id} NO LAYOUT — nodeLayout=${!!nodeLayout} element=${!!this.element} layoutNodes=${layout.nodes.size}`)
    }

    // 形状与标题都按 shape 盒画（SB topicView.shapeBounds）：
    // 主题盒高含 labels，直接用 layout.height 会把带 labels 的主题画高 24px、标题下移 12px。
    // 只有带 labels 的节点才需要替换（避免每次渲染都复制整张 nodes Map）
    const shapedLayout = nodeLayout && getShapeHeight(nodeLayout) !== nodeLayout.height
      ? { ...layout, nodes: new Map(layout.nodes).set(this.node.id, withShapeHeight(nodeLayout)) }
      : layout
    this.renderer.render(shapedLayout, style, this.node.attrs)

    // 绘制父子连线
    this.renderConnections(layout)

    // Part 子元素（备注/链接/图片角标）随 attrs 同步
    this.syncParts(shapedLayout.nodes.get(this.node.id))
  }

  /**
   * 渲染子节点连接线
   *
   * 锚点与 path 公式全部走 `connection-geometry`（snowbrush 精确移植版）：
   * - 出线点 = 父盒在 startDirection 上的关节点（map 结构再叠加 diver/order 偏移）
   * - 拐点   = 关节点沿方向外推 LINECOLPOS(13)；map 的 diver/order 与 bight 例外（= 出线点）
   * - 终点   = 子盒在 endDirection 上的关节点回退 1（END_OFFSET）
   * - 线型   = 父的 line-class（lineWidth 0 → 不画），org-chart up/down 走 vertical brush
   *
   * 坐标以父 element 原点（= 父布局盒左上角）为参考：几何公式对平移不变，
   * 所以直接把「子盒减去父盒左上角」喂进去即可，无需再平移 path。
   */
  private renderConnections(layout: LayoutResult): void {
    const group = this.element
    if (!group) return

    // 清除旧连线
    for (const p of this._connectionPaths) {
      p.destroy()
    }
    this._connectionPaths = []

    const myLayout = layout.nodes.get(this.node.id)
    if (!myLayout) return

    const attachedChildren = this.node.children['attached'] ?? []
    // SB abstractstructure.drawConnectLine：detached 子分支不是 callout → 走同一条
    // `drawAttachedConnectLine(parentBranch, childBranch)`（父结构的），
    // 所以「中央主题 → 自由主题」也画线，锚点/线型与 attached 完全同一套。
    // conn-parity 实测 test-detached：SB 243 条边 = 234 attached + 3 (root→detached) + 6 (detached→子)。
    const detachedChildren = this.node.children['detached'] ?? []
    if (attachedChildren.length === 0 && detachedChildren.length === 0) return

    const doc = this.ctx.state?.doc
    if (!doc) return

    const parentLeafer = getLeaferStyle(this.ctx, this.node.id)
    // 锚点基于 shape 盒（SB getJointPosition(topicView.shapeBounds, dir)），不是含 labels 的主题盒
    const parentShape = getShapeBox(myLayout)
    const parentBox: ConnBox = { x: 0, y: 0, width: parentShape.width, height: parentShape.height }
    const structureMap = getConnectionStructureMap(doc, layout)
    const parentStyle: ConnSideStyle = {
      structureClass: structureMap.get(this.node.id) ?? getEffectiveStructureClass(doc, this.node),
      shapeClass: parentLeafer.shapeClass,
      lineClass: parentLeafer.lineClass,
      // SB connectionview: setLineWidth(startBranchView.figure.lineWidth) = parseInt(父的 line-width)
      lineWidth: parentLeafer.lineStrokeWidth,
      // SB getLineEndSpacingPatchPoint：有箭头时线尾要回缩 lineWidth*4 + 16
      arrowEndClass: parentLeafer.arrowEndClass,
    }
    const parentIsCentral = classifyNode(doc, this.node.id) === 'centralTopic'
    // SB arrowSelector: endArrowClass 取父分支的 arrow-end-class（锥形线时强制 none）
    const arrowEndClass = parentLeafer.arrowEndClass

    // 兄弟盒与 childIndex 用同一套下标（只算有布局结果的 attached 子节点）
    const entries: Array<{ child: NodeDesc; index: number; box: ConnBox }> = []
    const pushEntry = (child: NodeDesc, index: number): void => {
      const nl = layout.nodes.get(child.id)
      if (!nl) return
      const cs = getShapeBox(nl)
      entries.push({
        child,
        index,
        box: { x: cs.x - myLayout.x, y: cs.y - myLayout.y, width: cs.width, height: cs.height },
      })
    }
    for (const child of attachedChildren) pushEntry(child, entries.length)
    // siblingBoxes 只含 attached：SB 的兄弟干线共享（horizon）与 order 线下标
    // （calcSinusStartYPoint 的 `attached.indexOf(child)`）都只看 attached 子节点
    const siblingBoxes = entries.map((e) => e.box)
    // detached 不在 attached 列表里 → SB 的 indexOf 给 -1（diver 线不用下标，order 线才用）
    for (const child of detachedChildren) pushEntry(child, -1)

    for (const entry of entries) {
      const childLeafer = getLeaferStyle(this.ctx, entry.child.id)
      const geo = computeConnectionGeometry({
        parentBox,
        childBox: entry.box,
        parentStyle,
        // SB roundedelbow: corner = parseInt(child.topicView.figure.lineCorner || 0)
        childStyle: { lineCorner: childLeafer.lineCornerRadius },
        siblingBoxes,
        childIndex: entry.index,
        parentIsCentral,
      })
      if (!geo.path) continue

      // 连线颜色取子节点解析后的 lineColor（含 multiLineColors 分支色），对齐 SB
      // connectionview.initNormalConnectionEventListener: setLineColor(parentBranchView.figure.lineColor)
      const strokeColor = childLeafer.lineColor || parentLeafer.lineColor || '#999999'
      const width = parentStyle.lineWidth ?? 1
      const strokeDash = parentLeafer.dashPattern ?? parentLeafer.strokeDash

      const pathElement = new Path({
        name: `connection:${entry.child.id}`,
        path: geo.path,
        stroke: strokeColor,
        strokeWidth: width,
        strokeLinecap: 'round',
        // SB 语义：出线起点在父盒中心关节，首段靠父 shape 不透明填充盖住（视觉上
        // 从边缘出线）。leafer 同组 children 绘制序=加入序，conn 后加会盖住
        // shape/标题（连线骑在节点上的事故根源）→ 压到 -1 层。
        zIndex: -1,
        ...(Array.isArray(strokeDash) && strokeDash.length > 0 ? { dashPattern: strokeDash } : {}),
      })
      group.add(pathElement)
      this._connectionPaths.push(pathElement)

      if (arrowEndClass && arrowEndClass !== 'none') {
        const arrow = this.createArrow(geo.endPt, geo.endDirection, arrowEndClass, width, strokeColor)
        if (arrow) {
          group.add(arrow)
          this._connectionPaths.push(arrow)
        }
      }
    }
  }

  /**
   * 连线末端箭头（对齐 SB utils/linearrow.ts 的 marker 语义）
   *
   * SB 用 SVG marker（markerUnits 默认 = strokeWidth），TRIANGLE 的 endD = "M 0 0 L 4 2 L 0 4 Z"、
   * refX/refY = (0, 2) → 尖端在路径终点**前方 4 个单位**、半宽 2 个单位，
   * 1 单位 = lineWidth px（这也是布局侧 arrowSizeRatio = 4 的来源）。
   * 其余箭头形状（spearhead/dot/square/diamond/herringbone/doublearrow/ring/eye…）尚未实现。
   */
  private createArrow(
    endPt: { x: number; y: number },
    endDirection: ConnDirection,
    arrowClass: string,
    lineWidth: number,
    color: string,
  ): Path | null {
    const shape = arrowClass.replace(/^org\.xmind\.arrowShape\./, '')
    if (shape !== 'triangle') return null
    const unit = lineWidth
    const tipLen = 4 * unit
    const halfWidth = 2 * unit
    const dir: ConnPoint =
      endDirection === 'left' ? { x: -1, y: 0 }
        : endDirection === 'right' ? { x: 1, y: 0 }
          : endDirection === 'up' ? { x: 0, y: -1 }
            : { x: 0, y: 1 }
    const tip = { x: endPt.x + dir.x * tipLen, y: endPt.y + dir.y * tipLen }
    const perp = { x: -dir.y, y: dir.x }
    const b1 = { x: endPt.x + perp.x * halfWidth, y: endPt.y + perp.y * halfWidth }
    const b2 = { x: endPt.x - perp.x * halfWidth, y: endPt.y - perp.y * halfWidth }
    return new Path({
      path: `M ${tip.x} ${tip.y} L ${b1.x} ${b1.y} L ${b2.x} ${b2.y} Z`,
      fill: color,
    })
  }

  // ==================== Part 子元素（图标/缩略图，P0-5 接线） ====================

  /** partType → PartViewDesc 实例（生命周期由本类自管，不进 _children 避免 diff 干扰） */
  private _partViews = new Map<string, PartViewDesc>()

  /**
   * 按 attrs 同步 part 视图：注册表 ∩ attrs truthy → 实例化挂 element；消失即销毁。
   * key 语义 = attrs 字段名（note/link/image/markers…），由扩展 registerPartView 认领。
   */
  private syncParts(nodeLayout: { width: number; height: number } | undefined): void {
    const reg = this.ctx.partViewRegistry
    const el = this._element
    if (!reg || !el) return
    const attrs = this.node.attrs
    const has = (k: string): boolean => !!attrs[k]

    for (const [k, desc] of [...this._partViews]) {
      if (!has(k)) {
        desc.element?.remove()
        desc.destroy()
        this._partViews.delete(k)
      }
    }

    for (const [k, Cls] of reg) {
      if (!has(k)) continue
      let desc = this._partViews.get(k)
      if (!desc) {
        const fresh = new Cls(this.node, this.role)
        const pel = fresh.element
        if (!pel) { fresh.destroy(); continue }
        pel.name = `part-${k}:${this.node.id}`
        // 图标类 part 点击桥（link 开链接等）：part 元素级 tap 与 topic group
        // tap 同层通道是活的；PartViewDesc 无 ctx 不能自桥，在此代桥
        pel.on_('tap', () => {
          this.ctx.eventEmitter?.emit('information:tap', { nodeId: this.node.id, part: k })
        })
        el.add(pel)
        desc = fresh
        this._partViews.set(k, fresh)
      } else {
        // 刷新：node 引用换新 + updatePart（基类公开刷新通道）
        desc.updateNode(this.node)
        try { desc.refreshPart(attrs[k]) } catch { /* 占位实现可缺省 */ }
      }
    }

    // 摆放：right 右侧竖排（order 序）、top 顶部横排（markers 位）、center 下方居中
    const w = nodeLayout?.width ?? 0
    const h = nodeLayout?.height ?? 0
    const byPos: Record<string, Array<[string, PartViewDesc]>> = {}
    for (const ent of [...this._partViews].sort((a, b) => (a[1].order ?? 0) - (b[1].order ?? 0))) {
      (byPos[ent[1].position] ??= []).push(ent)
    }
    ;(byPos['right'] ?? []).forEach(([, d], i) => {
      if (d.element) { d.element.x = w + (d.order ?? 5); d.element.y = i * 20 }
    })
    ;(byPos['top'] ?? []).forEach(([, d], i) => {
      if (d.element) { d.element.x = 0; d.element.y = -20 - i * 20 }
    })
    for (const [, d] of byPos['center'] ?? []) {
      const ew = (d.element as { width?: number } | null)?.width ?? 100
      if (d.element) { d.element.x = Math.max(0, (w - ew) / 2); d.element.y = h + 6 }
    }
  }

  override destroy(): void {
    for (const desc of this._partViews.values()) {
      desc.element?.remove()
      desc.destroy()
    }
    this._partViews.clear()
    super.destroy()
  }

  protected updateContent(): void {
    // 内容更新在 render 中处理
    this.updateStyle()
  }

  /**
   * 设置选择框元素（用于动画）
   */
  setSelectBoxElement(element: Group | null): void {
    this._selectBoxElement = element
  }

  /**
   * 分支放大动画
   */
  zoomIn(): Promise<void> {
    return new Promise((resolve) => {
      const element = this.element
      if (!element) { resolve(); return }

      const doZoomIn = () => {
        // 放大分支
        const anim = element.animate(
          { scaleX: 1.05, scaleY: 1.05 },
          { duration: 200, easing: 'ease-in' }
        )
        anim.on('completed', () => {
          // 恢复原始大小
          const restore = element.animate(
            { scaleX: 1, scaleY: 1 },
            { duration: 100, easing: 'ease-out' }
          )
          restore.on('completed', () => resolve())
        })
      }

      // 淡出选择框
      if (this._selectBoxElement) {
        const fadeAnim = this._selectBoxElement.animate(
          { opacity: 0 },
          { duration: 200, easing: 'ease-in' }
        )
        fadeAnim.on('completed', doZoomIn)
      } else {
        doZoomIn()
      }
    })
  }

  /**
   * 高亮选择框动画
   */
  highlightSelectBox(): Promise<void> {
    return new Promise((resolve) => {
      const selectBox = this._selectBoxElement
      if (!selectBox) { resolve(); return }

      // 高亮动画
      const animation = selectBox.animate(
        { strokeWidth: 3, stroke: '#ef3420' },
        { duration: 400, easing: 'ease-out' }
      )

      animation.on('completed', () => {
        // 恢复原始样式
        const restore = selectBox.animate(
          { strokeWidth: 1, stroke: '#000' },
          { duration: 200, easing: 'ease-in' }
        )
        restore.on('completed', () => resolve())
      })
    })
  }

  /**
   * 杀死所有动画
   */
  killAnimations(): void {
    // LeaferJS 会自动处理动画清理
  }
}

// ==================== RelationshipNodeViewDesc ====================

export class RelationshipNodeViewDesc extends NodeViewDesc {
  private _isHovering = false
  private renderer: RelationshipRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new RelationshipRenderer(this.node.id)
    this.renderer.create(group)

    // 注册事件
    this.setupEvents(group)

    return group
  }

  protected createContentGroup(): null {
    return null
  }

  private setupEvents(group: Group): void {
    // 双击 - 选中关联关系
    group.on_('double_tap', (e: any) => {
      e.stop?.()
      this.ctx.eventEmitter?.emit('selection:select', this.node.id)
    })

    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // pointerenter - 关联线悬停高亮
    group.on_('pointerenter', () => {
      if (this._isHovering) return
      this._isHovering = true
      this.renderer?.setHovered(true)
    })

    // pointerleave - 恢复
    group.on_('pointerleave', () => {
      if (!this._isHovering) return
      this._isHovering = false
      this.renderer?.setHovered(false)
    })
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = this.ctx.layoutEngine?.getLayoutResult?.() ?? { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    if (!this.renderer || !this.ctx.state) return
    if (!isRelationshipNode(this.node)) return
    const { sourceId, targetId, title, controlPoints } = this.node.attrs

    // 端点优先用布局结果（topic 的 position/size 不在 attrs 里）
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const source = layout?.nodes?.get(sourceId)
    const target = layout?.nodes?.get(targetId)
    if (!source || !target) return

    // 端点锚到形状外缘（对齐 snowbrush getEndAnchorPosition：取朝向对方的那条边中点）
    const anchorTo = (self: { x: number; y: number; width: number; height: number }, other: { x: number; y: number; width: number; height: number }) => {
      const scx = self.x + self.width / 2
      const scy = self.y + self.height / 2
      const ocx = other.x + other.width / 2
      const ocy = other.y + other.height / 2
      const dx = ocx - scx
      const dy = ocy - scy
      if (Math.abs(dx) >= Math.abs(dy)) {
        // 水平方向占优：锚到左右边
        return { x: dx >= 0 ? self.x + self.width : self.x, y: scy }
      }
      return { x: scx, y: dy >= 0 ? self.y + self.height : self.y }
    }
    const from = anchorTo(source, target)
    const to = anchorTo(target, source)

    this.renderer.setEndpoints(from, to, controlPoints, title)
    this.updateStyle()
  }

  /**
   * 高亮选择框动画
   */
  highlightSelectBox(): Promise<void> {
    return new Promise((resolve) => {
      const element = this.element
      if (!element) { resolve(); return }

      // 高亮动画
      const animation = element.animate(
        { strokeWidth: 9, stroke: '#ef3420' },
        { duration: 400, easing: 'ease-out' }
      )

      animation.on('completed', () => {
        // 恢复原始样式
        const restore = element.animate(
          { strokeWidth: 1, stroke: '#000' },
          { duration: 200, easing: 'ease-in' }
        )
        restore.on('completed', () => resolve())
      })
    })
  }

  /**
   * 杀死所有动画
   */
  killAnimations(): void {
    // LeaferJS 会自动处理动画清理
  }
}

// ==================== BoundaryNodeViewDesc ====================

export class BoundaryNodeViewDesc extends NodeViewDesc {
  private renderer: BoundaryRenderer | null = null
  private rangeHandles: RangeHandles | null = null
  private _selectBoxVisible = false
  private _savedStroke: string | undefined
  private _savedStrokeWidth: number | undefined

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new BoundaryRenderer(this.node.id)
    this.renderer.create(group)
    // 双击外框标题 → 原地编辑（element 直传标题 Text，编辑桥经 sheet→wb 事件桥接住）
    this.renderer.onTitleDblClick = () => {
      this.ctx.eventEmitter?.emit('edit:start', {
        nodeId: this.node.id, node: this.node, element: this.renderer?.titleTextEl,
      })
    }

    // 范围把手（蓝边两端，拖拽扩/缩覆盖兄弟；view 只产参数 → 事件 → 扩展执行 Transaction）
    // 显隐门控：未选中不可见（SB/Vana 语义——抓手是选中态控件，非常驻家具）
    this.rangeHandles = new RangeHandles()
    this.rangeHandles.create(group, {
      onPreview: (side, treeY) => {
        const idx = this.hitRangeForDrag(side, treeY)
        if (idx === null) return
        const cur = this.currentRange()
        const next = side === 'start' ? { start: idx, end: cur.end } : { start: cur.start, end: idx }
        const box = this.computeBoxForRange(next.start, next.end)
        if (box && this.renderer) {
          this.renderer.setBounds(box.visual, typeof this.node.attrs.title === 'string' ? this.node.attrs.title : '', box.band)
          this.updateStyle()
          this.rangeHandles?.setBox(box.visual)
        }
      },
      onCommit: (side, treeY) => {
        const idx = this.hitRangeForDrag(side, treeY)
        if (idx === null) return
        const cur = this.currentRange()
        this.ctx.eventEmitter?.emit('boundary:updateRange', {
          nodeId: this.node.id,
          rangeStart: side === 'start' ? idx : cur.start,
          rangeEnd: side === 'end' ? idx : cur.end,
        })
      },
      onDragEnd: () => { this.updateContent() },
    }, this.node.id)
    this.rangeHandles.setVisible(false) // 初始隐藏，选中/hover 才亮

    // 注册事件
    this.setupEvents(group)
    
    return group
  }

  private setupEvents(group: Group): void {
    // 鼠标进入 - 显示选择框
    group.on_('pointerenter', () => {
      if (!this._selectBoxVisible) {
        this._selectBoxVisible = true
        this.updateSelectBoxVisibility(true)
      }
      this.rangeHandles?.setVisible(true)
    })
    
    // 鼠标离开 - 隐藏选择框（选中态除外：选中时抓手保持常亮）
    group.on_('pointerleave', () => {
      if (this._selectBoxVisible) {
        this._selectBoxVisible = false
        this.updateSelectBoxVisibility(false)
      }
      this.updateHandlesVisibility()
    })
    
    // 单击本体 → 选择（外框本体是选择对象，供调整范围等拓展功能；
    // 编辑入口唯一在标题——本体不 emit edit:start）
    group.on_('tap', (e: any) => {
      e.preventDefault?.()
      this.ctx.eventEmitter?.emit('selection:select', this.node.id)
    })
    
    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
    })
    
    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
    })
  }

  private updateSelectBoxVisibility(visible: boolean): void {
    if (!this.renderer) return
    const shape = this.renderer.getShapePath()
    if (!shape) return

    if (visible) {
      // 高亮：蓝色边框 + 加粗
      this._savedStroke = typeof shape.stroke === 'string' ? shape.stroke : undefined
      this._savedStrokeWidth = typeof shape.strokeWidth === 'number' ? shape.strokeWidth : undefined
      shape.stroke = '#2563eb'
      shape.strokeWidth = 2
    } else {
      // 恢复原始样式
      if (this._savedStroke !== undefined) shape.stroke = this._savedStroke
      if (this._savedStrokeWidth !== undefined) shape.strokeWidth = this._savedStrokeWidth
    }
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const rawLeafer = getLeaferStyle(this.ctx, this.node.id)
    // boundary 默认不填充：styleEngine 会把祖先 branch 的线色灌进 fill，
    // 不压掉就是一条实心大色块（实测大红砖）。但用户显式设过 fillColor 时必须放行。
    // 注意：getLeaferStyle 返回引擎缓存的冻结对象，打补丁必须先浅拷。
    let style = rawLeafer
    if (style && typeof style === 'object') {
      const rawStyle = this.node.attrs?.style
      const userFill = isPlainRecord(rawStyle) ? rawStyle : undefined
      const userSetFill = userFill?.fillColor
      if (userSetFill === undefined || userSetFill === 'none') {
        style = { ...style, fill: 'none' }
      }
    }
    viewLog.log('boundary.style', { id: this.node.id, fill: style?.fill, stroke: style?.stroke })
    const layout = this.ctx.layoutEngine?.getLayoutResult?.() ?? { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    if (!this.renderer || !this.ctx.state) return
    if (!isBoundaryNode(this.node)) return
    // 兄弟增删/换序使存储下标漂移/越界（盒冻结、幽灵括题的总根源）——
    // view 只产参数：发漂移报告，模型收敛由扩展层订阅执行（SB 按子列表重建 range 语义追平）
    this.reportRangeDrift()
    const { title, rangeStart } = this.node.attrs
    if (typeof rangeStart !== 'number') {
      // 旧数据 path（topicIds）不支持把手拖范围，仍走原逻辑
      this.updateContentLegacy()
      return
    }
    const box = this.computeBoxForRange(rangeStart, this.currentRange().end)
    if (!box) return
    this.renderer.setBounds(box.visual, title, box.band)
    this.updateStyle()
    if (this.rangeHandles) {
      this.rangeHandles.setBox(box.visual)
      this.updateHandlesVisibility()
    }
  }

  /** 宿主选中桥（sheet-editor #syncRangeHandleVisibility 写入） */
  _handlesSelected = false

  /** 抓手显隐：选中常亮 / hover 亮 / 其余隐藏（SB 语义：抓手是选中态控件） */
  updateHandlesVisibility(): void {
    this.rangeHandles?.setVisible(this._handlesSelected || this._selectBoxVisible)
  }

  /** 当前 model range（end 缺省 = 最后一个兄弟） */
  private currentRange(): { start: number; end: number } {
    const siblings = this._parent?.node.children.attached ?? []
    const start = typeof this.node.attrs.rangeStart === 'number' ? this.node.attrs.rangeStart : 0
    const end = typeof this.node.attrs.rangeEnd === 'number' ? this.node.attrs.rangeEnd : Math.max(0, siblings.length - 1)
    return { start, end }
  }

  /**
   * 下标漂移检测报告：兄弟数变化后 range 越界/隐含尾未贴新尾 → emit
   * 'boundary:rangeDrift'，扩展层 clamp 落库（history:false，undo 不受扰）。
   */
  private reportRangeDrift(): void {
    const siblings = this._parent?.node.children.attached ?? []
    if (siblings.length === 0 || !this.ctx.eventEmitter) return
    const last = siblings.length - 1
    const rawStart = typeof this.node.attrs.rangeStart === 'number' ? this.node.attrs.rangeStart : 0
    const hasExplicitEnd = typeof this.node.attrs.rangeEnd === 'number'
    const rawEnd = hasExplicitEnd ? (this.node.attrs.rangeEnd as number) : last
    const start = Math.min(Math.max(0, rawStart), last)
    const end = hasExplicitEnd ? Math.min(Math.max(start, rawEnd), last) : last
    if (start !== rawStart || end !== rawEnd) {
      this.ctx.eventEmitter.emit('boundary:rangeDrift', {
        nodeId: this.node.id, rangeStart: start, rangeEnd: end,
      })
    }
  }

  /** range → 外框盒（updateContent 与拖拽预览共用）
   *
   * SB `boundaryLayoutWorker._calcNormalBoundaryShapeSize` 逐字移植（F20 活体验收）：
   * - extent 源 = 被覆盖子的**子树 bounds**（含全部 attached 后代），不是主盒
   * - insection（UD 形态）：left/right = (idx+1)×GAP——idx 是本框在"覆盖该子的框列表"
   *   （SB sortBoundaries 交换序）中的位次，嵌套框逐层多切一个 GAP；
   *   rangeStart 子 up = (idx+1)×GAP + upInsectionFix（含自身在内的在前框标题高之和），
   *   rangeEnd 子 down = (idx+1)×GAP
   * - 视觉 stroke 盒 = (unionX, unionY + selfTitleH, W, H − selfTitleH)——
   *   盒顶 = 覆盖内容顶 − GAP，标题带 28 浮在盒顶上方（SB position=(minX,minY+title)，
   *   shapeSize=union−title；F20 活体盒 (215,-165) = union 顶 +28 实锤）
   */
  private computeBoxForRange(rangeStart: number, rangeEnd: number) {
    if (!isBoundaryNode(this.node)) return null
    const parent = this._parent?.node
    if (!parent) return null
    return this.boxOnParent(parent, this.node.id, rangeStart, rangeEnd)
  }

  /**
   * 通用盒计算（SB _calcNormalBoundaryShapeSize）：给定父节点与其上某 boundary 的
   * range，返回 { raw: union 含 padding 全盒（= SB boundaryBounds），visual: 去标题带 stroke 盒 }。
   * 嵌套 boundary 的子框吃**内层 raw 盒**（含内层标题带/GAP）——F21 外框 257×268 实锤：
   * 只吃主盒会少 104w/56h。
   */
  private boxOnParent(parent: NodeDesc, bndId: string, rangeStart: number, rangeEnd: number):
    { raw: { x: number; y: number; width: number; height: number }; visual: { x: number; y: number; width: number; height: number }; band: BoundaryTitleBand } | null {
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    if (!layout) return null
    const siblings = parent.children.attached ?? []
    const sorted = this.sortBoundariesOf(parent, layout)
    const self = sorted.find((b) => b.id === bndId)
    const selfTitleH = self?.titleH ?? 0

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (let i = rangeStart; i <= rangeEnd && i < siblings.length; i++) {
      const u = this.unionBoxOf(siblings[i], layout)
      if (!u) continue
      const covering = sorted
        .map((b) => (b.id === bndId ? { ...b, s: rangeStart, e: rangeEnd } : b))
        .filter((b) => b.s <= i && i <= b.e)
      const idx = covering.findIndex((b) => b.id === bndId)
      if (idx < 0) continue
      const gap = (idx + 1) * BOUNDARYGAP
      // F21 活体实证：被覆子树自身既挂 boundary 又有 summary 子题时，
      // SB 的 child.boundaryBounds 右缘多一个 GAP（bbfbl 嵌套回写）。
      const cov = siblings[i]
      const rightExtra = cov.children.boundary?.length && cov.children.summary?.length ? BOUNDARYGAP : 0
      const upInsectionFix = covering.slice(0, idx + 1).reduce((a, b) => a + b.titleH, 0)
      let up = 0, down = 0
      if (i === rangeStart) up = gap + upInsectionFix
      if (i === rangeEnd) down = gap
      minX = Math.min(minX, u.x - gap)
      minY = Math.min(minY, u.y - up)
      maxX = Math.max(maxX, u.r + gap + rightExtra)
      maxY = Math.max(maxY, u.b + down)
    }
    if (minX === Infinity) return null
    const raw = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
    const visual = { x: minX, y: minY + selfTitleH, width: maxX - minX, height: maxY - minY - selfTitleH }
    return { raw, visual, band: self?.band ?? { width: 0, height: 0, lines: [] } }
  }

  /**
   * 子树全盒（SB child.bounds = 子树视图 bb）：主盒 ∪ attached 后代 ∪
   * 自身 boundary 的 raw 全盒 ∪ 自身 summary 的主题盒+括号带（[x−20,x]）。
   * F21 活体：h.bounds w237 的右缘 = sm2 主题盒右缘（SB summary 主题盒=普通题规格）。
   */
  private unionBoxOf(n: NodeDesc, layout: { nodes: Map<string, { x: number; y: number; width: number; height: number }> }):
    { x: number; y: number; r: number; b: number } | null {
    const nl = layout.nodes.get(n.id)
    if (!nl) return null
    let x = nl.x, y = nl.y, r = nl.x + nl.width, b = nl.y + nl.height
    for (const c of n.children.attached ?? []) {
      const cu = this.unionBoxOf(c, layout)
      if (!cu) continue
      x = Math.min(x, cu.x); y = Math.min(y, cu.y)
      r = Math.max(r, cu.r); b = Math.max(b, cu.b)
    }
    for (const sm of n.children.summary ?? []) {
      const sl = layout.nodes.get(sm.id)
      if (!sl) continue
      x = Math.min(x, sl.x - 20)
      y = Math.min(y, sl.y); r = Math.max(r, sl.x + sl.width); b = Math.max(b, sl.y + sl.height)
    }
    for (const bnd of (n.children.boundary ?? [])) {
      const inner = this.boxOnParent(n, bnd.id,
        typeof bnd.attrs.rangeStart === 'number' ? bnd.attrs.rangeStart : 0,
        typeof bnd.attrs.rangeEnd === 'number' ? bnd.attrs.rangeEnd : Math.max(0, (n.children.attached ?? []).length - 1))
      if (!inner) continue
      x = Math.min(x, inner.raw.x); y = Math.min(y, inner.raw.y)
      r = Math.max(r, inner.raw.x + inner.raw.width); b = Math.max(b, inner.raw.y + inner.raw.height)
    }
    return { x, y, r, b }
  }

  /** 任意父节点 boundary 列表按 SB sortBoundaries 交换序；titleH/band = 富文本动态标题带 */
  private sortBoundariesOf(
    parent: NodeDesc,
    layout: { nodes: Map<string, { x: number; y: number; width: number; height: number }>; options?: import('@tomind/layout').LayoutOptions },
  ): { id: string; s: number; e: number; titleH: number; band: BoundaryTitleBand }[] {
    const attachedLen = Math.max(0, (parent.children.attached ?? []).length - 1)
    const attached = parent.children.attached ?? []
    const siblings = [...attached, ...(parent.children.summary ?? [])]
    const bnds = (parent.children.boundary ?? []).map((b) => {
      const s = typeof b.attrs.rangeStart === 'number' ? b.attrs.rangeStart : 0
      const e = typeof b.attrs.rangeEnd === 'number' ? b.attrs.rangeEnd : attachedLen
      const isMaster = b.attrs.range === 'master'
      let coveredMax = 0
      for (let i = s; i <= e && i < siblings.length; i++) {
        const u = this.unionBoxOf(siblings[i], layout)
        if (u) coveredMax = Math.max(coveredMax, u.r - u.x)
      }
      const selfParent = layout.nodes.get(parent.id)
      const band = computeBoundaryTitleBand(
        Array.isArray(b.attrs.attributeTitle) && (b.attrs.attributeTitle as unknown[]).length
          ? b.attrs.attributeTitle
          : b.attrs.title,
        coveredMax, {
        isMaster,
        parentMainBoxWidth: selfParent?.width ?? 0,
        borderWidth: 2,
        options: layout.options,
      })
      return { id: b.id, s, e, titleH: band.height, band }
    })
    for (let i = 0; i < bnds.length - 1; i++) {
      for (let j = i + 1; j < bnds.length; j++) {
        if (bnds[i].s < bnds[j].s || (bnds[i].s === bnds[j].s && bnds[i].e > bnds[j].e)) {
          const t = bnds[i]; bnds[i] = bnds[j]; bnds[j] = t
        }
      }
    }
    return bnds
  }

  /** 拖拽命中：把手 tree 空间 Y → 新 range（无变化 null）；兄弟 centerY 用 layout（同 tree 空间） */
  private hitRangeForDrag(side: 'start' | 'end', treeY: number) {
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const siblings = this._parent?.node.children.attached ?? []
    if (!layout) return null
    const list = siblings.map((c, i) => {
      const nl = layout.nodes.get(c.id)
      return { id: c.id, index: i, centerY: nl ? nl.y + nl.height / 2 : Number.MAX_SAFE_INTEGER }
    })
    return hitRangeIndex(side, treeY, list, this.currentRange())
  }


  /** 旧数据兼容：topicIds 直列 */
  private updateContentLegacy(): void {
    if (!this.renderer || !this.ctx.state || !isBoundaryNode(this.node)) return
    const { topicIds, title } = this.node.attrs
    if (!Array.isArray(topicIds) || topicIds.length === 0) return
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const positions: { x: number; y: number; width: number; height: number }[] = []
    for (const topicId of topicIds) {
      const nl = layout?.nodes?.get(topicId)
      if (nl) positions.push({ x: nl.x, y: nl.y, width: nl.width, height: nl.height })
    }
    if (positions.length === 0) return
    // 与 computeBoxForRange 同款视觉语义：盒=union±GAP（标题带在盒顶上方，不进盒）
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const p of positions) {
      minX = Math.min(minX, p.x)
      minY = Math.min(minY, p.y)
      maxX = Math.max(maxX, p.x + p.width)
      maxY = Math.max(maxY, p.y + p.height)
    }
    this.renderer.setBounds(
      { x: minX - BOUNDARYGAP, y: minY - BOUNDARYGAP, width: maxX - minX + BOUNDARYGAP * 2, height: maxY - minY + BOUNDARYGAP * 2 },
      title,
    )
    this.updateStyle()
  }

  /**
   * 高亮选择框动画
   */
  highlightSelectBox(): Promise<void> {
    return new Promise((resolve) => {
      const element = this.element
      if (!element) { resolve(); return }

      // 高亮动画
      const animation = element.animate(
        { strokeWidth: 3, stroke: '#ef3420' },
        { duration: 400, easing: 'ease-out' }
      )

      animation.on('completed', () => {
        // 恢复原始样式
        const restore = element.animate(
          { strokeWidth: 1, stroke: '#000' },
          { duration: 200, easing: 'ease-in' }
        )
        restore.on('completed', () => resolve())
      })
    })
  }

  /**
   * 杀死所有动画
   */
  killAnimations(): void {
    // LeaferJS 会自动处理动画清理
  }
}

// ==================== SummaryNodeViewDesc ====================

export class SummaryNodeViewDesc extends NodeViewDesc {
  private topicRenderer: TopicRenderer | null = null
  private summaryRenderer: SummaryRenderer | null = null
  private rangeHandles: RangeHandles | null = null
  /** 概要题盒 layout 原点（element 相对定位锚点，全局↔local 换算用） */
  private nlAnchor: { x: number; y: number } | null = null
  _handlesSelected = false
  private _handlesHasRange = true
  private _handlesHover = false

  /** 抓手显隐（同 boundary）：选中/hover 常亮，其余隐藏 */
  updateHandlesVisibility(): void {
    this.rangeHandles?.setVisible(this._handlesHasRange && (this._handlesSelected || this._handlesHover))
  }

  protected override syncRendererNodeId(): void {
    this.topicRenderer?.setNodeId?.(this.node.id)
  }

  protected createElement(): Group {
    const group = new Group()
    
    // Topic 部分
    this.topicRenderer = new TopicRenderer(this.node.id)
    this.topicRenderer.create(group)
    
    // Summary 括号线
    this.summaryRenderer = new SummaryRenderer(this.node.id)
    this.summaryRenderer.create(group)
    // 双击概要标题 → 原地编辑（同 boundary 模式）
    this.summaryRenderer.onTitleDblClick = () => {
      this.ctx.eventEmitter?.emit('edit:start', {
        nodeId: this.node.id, node: this.node, element: this.summaryRenderer?.titleTextEl,
      })
    }
    // 单击本体 → 选择（同 boundary：编辑入口唯一在标题，本体是选择对象）
    group.on_('tap', (e: any) => {
      e.preventDefault?.()
      this.ctx.eventEmitter?.emit('selection:select', this.node.id)
    })
    // hover → 抓手显隐（同 boundary）
    group.on_('pointerenter', () => { this._handlesHover = true; this.rangeHandles?.setVisible(true) })
    group.on_('pointerleave', () => { this._handlesHover = false; this.updateHandlesVisibility() })

    // 范围把手（同 boundary 模式：view 只产参数 → 事件 → summary 扩展执行 Transaction）
    this.rangeHandles = new RangeHandles()
    this.rangeHandles.create(group, {
      onPreview: (side, localY) => {
        const idx = this.hitRangeForDrag(side, localY)
        if (idx === null) return
        const cur = this.currentRange()
        const next = side === 'start' ? { start: idx, end: cur.end } : { start: cur.start, end: idx }
        const box = this.computeCoverBoxLocal(next.start, next.end)
        if (box && this.summaryRenderer) {
          this.summaryRenderer.setBounds(box, getTitleText(this.node.attrs))
          this.rangeHandles?.setBox(box)
        }
      },
      onCommit: (side, localY) => {
        const idx = this.hitRangeForDrag(side, localY)
        if (idx === null) return
        const cur = this.currentRange()
        this.ctx.eventEmitter?.emit('summary:updateRange', {
          nodeId: this.node.id,
          rangeStart: side === 'start' ? idx : cur.start,
          rangeEnd: side === 'end' ? idx : cur.end,
        })
      },
      onDragEnd: () => { this.updateContent() },
    }, this.node.id)

    return group
  }

  protected createContentGroup(): null {
    return null
  }

  /** model range（end 缺省 = 最后一个兄弟；同 boundary 语义） */
  private currentRange(): { start: number; end: number } {
    const siblings = this._parent?.node.children.attached ?? []
    const start = typeof this.node.attrs.rangeStart === 'number' ? this.node.attrs.rangeStart : 0
    const end = typeof this.node.attrs.rangeEnd === 'number' ? this.node.attrs.rangeEnd : Math.max(0, siblings.length - 1)
    return { start, end }
  }

  /** 拖拽命中：把手 box 空间 Y（锚 = nl.y）→ 新 range 索引（无变化 null） */
  private hitRangeForDrag(side: 'start' | 'end', localY: number) {
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const siblings = this._parent?.node.children.attached ?? []
    if (!layout || !this.nlAnchor) return null
    const anchorY = this.nlAnchor.y
    const list = siblings.map((c, i) => {
      const nl = layout.nodes.get(c.id)
      return { id: c.id, index: i, centerY: nl ? nl.y + nl.height / 2 - anchorY : Number.MAX_SAFE_INTEGER }
    })
    return hitRangeIndex(side, localY, list, this.currentRange())
  }

  /** range → 括号覆盖盒（element-local：x=0 = topic 左缘=括号尖顶线，renderer 内左移 belly 画带；
   *  y 锚 nl.y——免疫 element 相对定位偏移） */
  private computeCoverBoxLocal(rangeStart: number, rangeEnd: number) {
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const siblings = this._parent?.node.children.attached ?? []
    if (!layout || !this.nlAnchor) return null
    let minY = Infinity, maxY = -Infinity
    for (let i = rangeStart; i <= rangeEnd && i < siblings.length; i++) {
      const nl = layout.nodes.get(siblings[i].id)
      if (!nl) continue
      minY = Math.min(minY, nl.y)
      maxY = Math.max(maxY, nl.y + nl.height)
    }
    if (minY === Infinity) return null
    return { x: 0, y: minY - this.nlAnchor.y, width: 0, height: maxY - minY }
  }

  protected updateStyle(): void {
    if (!this.topicRenderer || !this.summaryRenderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = this.ctx.layoutEngine?.getLayoutResult?.() ?? { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    // element 相对定位（基类同款公式——此 override 曾漏掉这步，summary 元素
    // 永远钉在父 contentGroup 原点，蓝块盖在中心主题左下角事故）
    const nl = layout.nodes.get(this.node.id)
    if (nl && this.element) {
      const parentLayout = this._parent ? layout.nodes.get(this._parent.node.id) : null
      if (parentLayout) {
        const contentOffsetY = this._parent!.contentGroup?.y ?? 40
        this.element.x = nl.x - parentLayout.x
        this.element.y = nl.y - parentLayout.y - contentOffsetY
      } else {
        this.element.x = nl.x
        this.element.y = nl.y
      }
    }
    this.topicRenderer.render(layout, style)
    this.summaryRenderer.render(layout, style)
  }

  protected updateContent(): void {
    if (!this.summaryRenderer || !this.ctx.state) return
    if (!isSummaryNode(this.node)) return

    // 优先用布局结果定位（summary 在 layoutSummaries 中已算好位置）
    const layout = this.ctx.layoutEngine?.getLayoutResult?.()
    const nl = layout?.nodes?.get(this.node.id)
    if (nl) {
      // element 被基类按 (nl - parent) 相对定位 → renderer 必须画 local 坐标（旧版直传全局 nl = 括号错位一整位 nl）
      this.nlAnchor = { x: nl.x, y: nl.y }
      const hasRange = typeof this.node.attrs.rangeStart === 'number'
      const cur = this.currentRange()
      const cover = hasRange ? this.computeCoverBoxLocal(cur.start, cur.end) : null
      this.summaryRenderer.setBounds(
        cover ?? { x: 0, y: 0, width: 0, height: nl.height },
        getTitleText(this.node.attrs),
      )
      this.updateStyle()
      if (this.rangeHandles) {
        if (cover) this.rangeHandles.setBox(cover)
        // 门控同 boundary：选中/hover 才亮（hasRange 只决定有没有把手可显）
        this._handlesHasRange = hasRange
        this.updateHandlesVisibility()
      }
      return
    }

    // fallback：用 topicIds 推算范围
    const topicIds = this.node.attrs.topicIds
    if (!Array.isArray(topicIds) || topicIds.length === 0) return

    const positions: { x: number; y: number; height: number }[] = []
    for (const topicId of topicIds) {
      const topicNode = this.ctx.state.getNode(topicId)
      if (topicNode) {
        const pos = getAttr<{ x: number; y: number }>(topicNode, 'position')
        const size = getAttr<{ width: number; height: number }>(topicNode, 'size')
        if (pos && size) {
          positions.push({ x: pos.x, y: pos.y, height: size.height })
        }
      }
    }

    if (positions.length === 0) return

    const padding = 12
    let minY = Infinity, maxY = -Infinity
    let maxX = -Infinity
    for (const p of positions) {
      minY = Math.min(minY, p.y)
      maxY = Math.max(maxY, p.y + p.height)
      maxX = Math.max(maxX, p.x)
    }

    this.rangeHandles?.setVisible(false)
    this.summaryRenderer.setBounds(
      { x: maxX + padding, y: minY, width: 0, height: maxY - minY },
      getTitleText(this.node.attrs),
    )
    this.updateStyle()
  }
}

// ==================== CollapseExtendNodeViewDesc ====================

export class CollapseExtendNodeViewDesc extends NodeViewDesc {
  private _isHovering = false
  private renderer: CollapseExtendRenderer | null = null
  private _savedFill: string | undefined

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new CollapseExtendRenderer(this.node.id)
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 点击 → 折叠/展开
    group.on_('tap', (e: any) => {
      e.stop?.()
      const nodeId = this.node.id
      if (e.altKey) {
        // Alt+click: 全部折叠/展开
        this.ctx.eventEmitter?.emit('collapse:toggleAll', nodeId)
      } else {
        this.ctx.eventEmitter?.emit('collapse:toggle', nodeId)
      }
    })

    // 双击 → 阻止冒泡（防止触发节点编辑）
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })

    // hover 高亮 - 用父节点的 lineColor 做填充
    group.on_('pointerenter', () => {
      if (this._isHovering) return
      this._isHovering = true
      if (this.renderer && this.ctx.styleEngine && this.ctx.state) {
        // 获取父节点的 lineColor
        const parentId = this._parent?.node.id
        if (parentId) {
          const parentStyle = this.ctx.styleEngine.getLeaferStyle(this.ctx.state, parentId)
          const lineColor = parentStyle.lineColor
          if (lineColor) {
            const circleFill = this.renderer.getCircleFill()
            if (circleFill) {
              this._savedFill = typeof circleFill.fill === 'string' ? circleFill.fill : undefined
              circleFill.fill = lineColor
            }
          }
        }
      }
    })
    group.on_('pointerleave', () => {
      if (!this._isHovering) return
      this._isHovering = false
      if (this.renderer) {
        const circleFill = this.renderer.getCircleFill()
        if (circleFill) {
          circleFill.fill = this._savedFill ?? 'none'
        }
      }
    })
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = this.ctx.layoutEngine?.getLayoutResult?.() ?? { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    if (!this.renderer || !this.ctx.layoutEngine) return
    this.updateStyle()

    const layout = this.ctx.layoutEngine.getLayoutResult()
    const nl = layout.nodes.get(this.node.id)
    if (!nl) return

    const kids = this.node.children.attached ?? []
    const collapsed = this.node.attrs.collapsed === true

    // 侧向：按首个子节点相对位置判断
    let side: 'right' | 'left' | 'down' | 'up' = 'right'
    const firstKid = kids[0]
    const kn = firstKid ? layout.nodes.get(firstKid.id) : undefined
    if (kn) {
      const dx = kn.x - nl.x
      const dy = kn.y - nl.y
      if (Math.abs(dx) >= Math.abs(dy)) {
        side = dx >= 0 ? 'right' : 'left'
      } else {
        side = dy >= 0 ? 'down' : 'up'
      }
    }

    // 后代计数（对齐 snowbrush BIGGEST_NUM）
    let count = 0
    const walk = (n: typeof this.node) => {
      for (const c of (n.children.attached ?? [])) {
        count++
        walk(c)
      }
    }
    walk(this.node)

    this.renderer.place({ x: nl.x, y: nl.y, width: nl.width, height: nl.height }, side, collapsed, count)
    // 无子节点且未折叠时不显示
    const group = this.renderer as { place: (...a: unknown[]) => void }
    void group
    if (kids.length === 0 && !collapsed) {
      // place() 已定位，再靠 visible 隐藏
      const el = this.element
      if (el) el.visible = kids.length > 0 || collapsed
    }
  }
}

// ==================== NumberingNodeViewDesc ====================

export class NumberingNodeViewDesc extends NodeViewDesc {
  private renderer: NumberingRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new NumberingRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}


// ==================== TopicTitleNodeViewDesc ====================

export class TopicTitleNodeViewDesc extends NodeViewDesc {
  private renderer: TopicTitleRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new TopicTitleRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== InformationNodeViewDesc ====================

export class InformationNodeViewDesc extends NodeViewDesc {
  private renderer: InformationRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new InformationRenderer(this.node.id)
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 双击 - 阻止传播
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })

    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 点击图标 - 桥出给 link 扩展（有 href 时开链接；group 级 tap 在命名
    // desc 元素上是活的，与 righttap 同通道）
    group.on_('tap', () => {
      this.ctx.eventEmitter?.emit('information:tap', { nodeId: this.node.id })
    })
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
    // 有超链接的图标可点击 → 手型（XMind Vana 行为）；group 级
    // pointerenter 在 leafer 2.2.8 静默（HOVDBG 死监听已删），cursor 走元素属性
    if (this.element) {
      this.element.cursor = this.node.attrs?.link ? 'pointer' : 'default'
    }
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== LabelNodeViewDesc ====================

export class LabelNodeViewDesc extends NodeViewDesc {
  private renderer: LabelRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new LabelRenderer(this.node.id)
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 双击 - 阻止传播
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })

    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // （旧 pointerenter/leave 通知监听为死代码已删：group 级
    // pointerenter 在 leafer 2.2.8 静默，hover 通知走 editor 层 tree 根委托）
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== PlaceholderTopicNodeViewDesc ====================

export class PlaceholderTopicNodeViewDesc extends NodeViewDesc {
  private renderer: PlaceholderTopicRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new PlaceholderTopicRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== ImageNodeViewDesc ====================

export class ImageNodeViewDesc extends NodeViewDesc {
  private renderer: ImageRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new ImageRenderer(this.node.id)
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 双击 → 阻止冒泡
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })

    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // hover → 通知 ResizeBoxExtension 显示/隐藏调整大小框
    group.on_('pointerenter', () => {
      this.ctx.eventEmitter?.emit('selection:hoverEnter', { nodeId: this.node.id })
    })
    group.on_('pointerleave', () => {
      this.ctx.eventEmitter?.emit('selection:hoverLeave', { nodeId: this.node.id })
    })
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)

    // 从布局引擎获取 layout，查找父 topic 的 partBounds 来定位 image
    let layout: LayoutResult
    if (this.ctx.layoutEngine) {
      layout = this.ctx.layoutEngine.getLayoutResult()
    } else {
      layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    }

    // 查找父 topic 的 partBounds
    const parentViewDesc = this._parent
    const parentId = parentViewDesc?.node.id
    const parentLayout = parentId ? layout.nodes.get(parentId) : null
    const imageBounds = parentLayout?.partBounds?.get('image')

    if (imageBounds) {
      // 用 partBounds 构造一个虚拟的 LayoutResult 传给 renderer
      const virtualLayout: LayoutResult = {
        nodes: new Map([[this.node.id, {
          x: imageBounds.x,
          y: imageBounds.y,
          width: imageBounds.width,
          height: imageBounds.height,
          titleWidth: 0,
          titleHeight: 0,
          branchHeight: 0,
        }]]),
        totalWidth: imageBounds.x + imageBounds.width,
        totalHeight: imageBounds.y + imageBounds.height,
      }
      this.renderer.render(virtualLayout, style)
    } else {
      this.renderer.render(layout, style)
    }
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== IndicatorNodeViewDesc ====================

export class IndicatorNodeViewDesc extends NodeViewDesc {
  private renderer: IndicatorRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new IndicatorRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== BoundaryTitleNodeViewDesc ====================

export class BoundaryTitleNodeViewDesc extends NodeViewDesc {
  private renderer: BoundaryTitleRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new BoundaryTitleRenderer(this.node.id)
    this.renderer.create(group)
    // 双击标题 → 原地编辑（edit:start 由 edit-bridge 桥接处理，写回 attrs.attributeTitle）
    group.on_('double_tap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('edit:start', { nodeId: this.node.id, node: this.node, element: this.renderer?.titleText })
    })
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== MathjaxNodeViewDesc ====================

export class MathjaxNodeViewDesc extends NodeViewDesc {
  private renderer: MathjaxRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new MathjaxRenderer(this.node.id)
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 双击 - 阻止传播
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })

    // 右键菜单
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // 长按菜单
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id,
        x: e.clientX ?? e.x,
        y: e.clientY ?? e.y,
      })
    })

    // （旧 pointerenter/leave 通知监听为死代码已删：group 级
    // pointerenter 在 leafer 2.2.8 静默，hover 通知走 editor 层 tree 根委托）
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== SelectBoxNodeViewDesc ====================

export class SelectBoxNodeViewDesc extends NodeViewDesc {
  private renderer: SelectBoxRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new SelectBoxRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== TopicSelectBoxNodeViewDesc ====================

export class TopicSelectBoxNodeViewDesc extends NodeViewDesc {
  private renderer: TopicSelectBoxRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new TopicSelectBoxRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== ResizeBoxNodeViewDesc ====================

export class ResizeBoxNodeViewDesc extends NodeViewDesc {
  private renderer: ResizeBoxRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new ResizeBoxRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== FishboneMainLineNodeViewDesc ====================

export class FishboneMainLineNodeViewDesc extends NodeViewDesc {
  private renderer: FishboneMainLineRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new FishboneMainLineRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== FishboneHeadLineNodeViewDesc ====================

export class FishboneHeadLineNodeViewDesc extends NodeViewDesc {
  private renderer: FishboneHeadLineRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new FishboneHeadLineRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== MatrixCellNodeViewDesc ====================

export class MatrixCellNodeViewDesc extends NodeViewDesc {
  private renderer: MatrixCellRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new MatrixCellRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== TreeTableCellNodeViewDesc ====================

export class TreeTableCellNodeViewDesc extends NodeViewDesc {
  private renderer: TreeTableCellRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new TreeTableCellRenderer(this.node.id)
    this.renderer.create(group)
    return group
  }

  protected createContentGroup(): null {
    return null
  }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)
    const layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    this.renderer.render(layout, style)
  }

  protected updateContent(): void {
    this.updateStyle()
  }
}

// ==================== ConnectionNodeViewDesc ====================

export class ConnectionNodeViewDesc extends NodeViewDesc {
  private renderer: ConnectionRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new ConnectionRenderer()
    this.renderer.create(group)
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    group.on_('tap', (e: any) => {
      e.stop?.()
      this.ctx.eventEmitter?.emit('selection:select', this.node.id)
    })
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
  }

  protected createContentGroup(): null { return null }

  protected updateStyle(): void {
    if (!this.renderer || !this.ctx.styleEngine || !this.ctx.state) return
    const style = getLeaferStyle(this.ctx, this.node.id)

    // 读取缓存的布局结果（由 SheetEditor.updateState 统一 compute）
    let layout: LayoutResult
    if (this.ctx.layoutEngine) {
      layout = this.ctx.layoutEngine.getLayoutResult()
    } else {
      layout = { nodes: new Map(), totalWidth: 0, totalHeight: 0 }
    }

    if (!isRelationshipNode(this.node)) return
    const { sourceId, targetId } = this.node.attrs
    const sourceLayout = layout.nodes.get(sourceId)
    const targetLayout = layout.nodes.get(targetId)
    if (sourceLayout && targetLayout) {
      const anchorTo = (self: { x: number; y: number; width: number; height: number }, other: { x: number; y: number; width: number; height: number }) => {
        const scx = self.x + self.width / 2
        const scy = self.y + self.height / 2
        const ocx = other.x + other.width / 2
        const ocy = other.y + other.height / 2
        const dx = ocx - scx
        const dy = ocy - scy
        if (Math.abs(dx) >= Math.abs(dy)) {
          return { x: dx >= 0 ? self.x + self.width : self.x, y: scy }
        }
        return { x: scx, y: dy >= 0 ? self.y + self.height : self.y }
      }
      const from = anchorTo(sourceLayout, targetLayout)
      const to = anchorTo(targetLayout, sourceLayout)
      this.renderer.setEndpoints(from, to)
    }

    this.renderer.render(layout, style)
  }

  protected updateContent(): void { this.updateStyle() }
}

// ==================== LegendNodeViewDesc ====================

export class LegendNodeViewDesc extends NodeViewDesc {
  private renderer: LegendRenderer | null = null

  protected createElement(): Group {
    const group = new Group()
    this.renderer = new LegendRenderer()
    this.renderer.create(group)
    // LeaferJS 原生拖拽
    group.draggable = true
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    // 拖拽结束 → 保存图例位置
    group.on_('dragend', () => {
      this.ctx.eventEmitter?.emit('legend:positionChanged', this.node.id, {
        x: group.x,
        y: group.y,
      })
    })
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
  }

  protected createContentGroup(): null { return null }

  protected updateStyle(): void {
    if (!this.renderer) return

    // 可见性
    const visibility = getAttr<string>(this.node, 'visibility')
    this.renderer.setVisible(visibility !== 'hidden')

    // 位置
    const position = getAttr<{ x: number; y: number }>(this.node, 'position')
    if (position) {
      this.renderer.setPosition(position.x, position.y)
    }
  }

  protected updateContent(): void {
    if (!this.renderer || !this.ctx.state) return

    // 从 state 中收集所有 topic 的 markers
    const markerSet = new Map<string, string>()
    const topicIds = this.ctx.state.getTopicIds()
    for (const topicId of topicIds) {
      const nodeInfo = this.ctx.state.getNode(topicId)
      if (!nodeInfo) continue
      const markers = getAttr<string[]>(nodeInfo, 'markers')
      if (!markers) continue
      for (const markerId of markers) {
        if (!markerSet.has(markerId)) {
          markerSet.set(markerId, markerId)
        }
      }
    }

    // 用户自定义的 marker 描述（attrs.markers 为 Record<markerId, {name?: string}> 时）
    const userMarkerDescMap = getAttr<Record<string, { name?: string }>>(this.node, 'markers') ?? {}

    const markerItems = Array.from(markerSet.entries()).map(([id]) => ({
      id,
      name: userMarkerDescMap[id]?.name ?? id,
    }))

    this.renderer.updateMarkers(markerItems)
  }
}

// ==================== MarkerNodeViewDesc ====================

export class MarkerNodeViewDesc extends NodeViewDesc {
  protected createElement(): Group {
    const group = new Group()
    this.setupEvents(group)
    return group
  }

  private setupEvents(group: Group): void {
    group.on_('double_tap', (e: any) => {
      e.stop?.()
    })
    group.on_('righttap', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
    group.on_('longpress', (e: any) => {
      e.preventDefault?.()
      e.stop?.()
      this.ctx.eventEmitter?.emit('contextmenu:show', {
        nodeId: this.node.id, x: e.x, y: e.y,
      })
    })
  }

  protected createContentGroup(): null { return null }
  protected updateStyle(): void {}
  protected updateContent(): void {}
}