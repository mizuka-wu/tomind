/**
 * DragHandlerExtension — 内部节点拖拽扩展
 *
 * 处理思维导图内部节点的拖拽移动：
 * - 分支拖拽（attached/detached）
 * - 浮动分支拖拽（free position）
 * - 标注拖拽（callout）
 * - 图片拖拽
 * - 矩阵标签拖拽
 * - MathJax 拖拽
 */

import { Group, Line, Rect } from 'leafer-ui'
import { createExtension, parseArgs, Transaction, Transform, InsertNodeStep, RemoveNodeStep, UpdateNodeStep } from '@tomind/core'
import type { CommandFn, SheetState } from '@tomind/core'
import { onDocEvent, offDocEvent } from '@tomind/core'
import type { NodeDesc } from '@tomind/core'
import type { NodeViewDesc } from '@tomind/view'

import type { DragViewDesc } from '@tomind/core'


export interface DragBranchEvents {
  // ─── Drag (basic) ───
  'drag:start': { sourceId: string | null }
  'drag:end': { sourceId: string | null }
  'drag:drop': { sourceId: string; targetId: string; data?: unknown }

  // ─── Drag Image/MathJax/MatrixLabel ───
  'drag:image:move': unknown
  'drag:matrix-label:move': unknown
  'drag:mathjax:move': unknown

  // ─── Drag Branch ───
  'drag:branch:start': void
  'drag:branch:end': void
  'drag:branch:placeholder:update': unknown
  'drag:branch:mount:detached': { views: DragViewDesc[]; position: { x: number; y: number }; isDuplicate?: boolean }
  'drag:branch:mount:attach': { views: DragViewDesc[]; parentView: DragViewDesc; at: number; isDuplicate?: boolean }
  'drag:branch:mount:free': { views: DragViewDesc[]; parentView: DragViewDesc; at: number; position: { x: number; y: number }; isDuplicate?: boolean }

  // ─── Snap 磁吸（snap-guide 生产，落库侧消费） ───
  'snap:controller': { get: ((id: string) => { x: number; y: number } | null) | null }

  // ─── view 层 leafer drag 会话（本扩展桥接落库） ───
  'topic:dragStart': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:drag': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragEnd': { nodeId: string; x: number; y: number; sheetId?: string }
  'topic:dragCancel': { nodeId: string; x: number; y: number; sheetId?: string }
}

type EmitData<T> = T extends void ? [] : [T]

// ==================== 类型定义 ====================

interface DragHandlerOptions {
  enabled?: boolean
  threshold?: number
  draggingOpacity?: number
  moveStep?: number
  [key: string]: unknown
}

interface DragTransferData {
  position: { x: number; y: number }
  draggedView: DragViewDesc | null
  dropView: DragViewDesc | null
  selections: DragViewDesc[]
  keyPress: { shiftKey: boolean; altKey: boolean }
  [key: string]: unknown
}

interface IDragHandler {
  dragStart(data: DragTransferData): Partial<DragTransferData> | void
  dragMoving(data: DragTransferData): void
  dragFinish(data: DragTransferData): void
  dragCancel(): boolean
  getDragOverView(data: DragTransferData): any | null
}

type DragHandlerConstructor = new (context: DragHandlerContext) => IDragHandler

interface SheetEditorLike {
  /** 唯一事务入口：接受 state 层 Transaction（裸 {type,payload} 会被静默丢弃） */
  dispatch(tr: unknown): void
  /** SheetEditor 公开面是 get state() 属性；历史上的 getState() 方法不存在
   * （所有走它的消费=静默死路），state 兜底并存防宿主差异 */
  state?: { doc: NodeDesc } | null
  getState?: () => { doc: NodeDesc } | null
  isReadOnly?: () => boolean
  dom?: HTMLElement
}

const sheetDocOf = (s: SheetEditorLike | null): NodeDesc | null =>
  s?.state?.doc ?? s?.getState?.()?.doc ?? null

interface SelectionManagerLike {
  getSelections?: () => unknown[]
}

interface DragHandlerContext {
  getWorkbookEditor: () => unknown
  getSheetEditor: () => SheetEditorLike | null | undefined
  getCentralBranch: () => unknown
  getSelectionManager: () => SelectionManagerLike | null | undefined
  emit: <K extends keyof DragBranchEvents>(event: K, ...args: EmitData<DragBranchEvents[K]>) => void
  executeCommand?: (name: string, args?: unknown) => boolean
}

// ==================== 工具函数 ====================

function filterMultiSelectedBranches(selections: DragViewDesc[]): DragViewDesc[] {
  return selections.filter((view) => {
    if (!view || !view.node) return false
    return view.node.type === 'topic' || view.node.type === 'root'
  })
}

function isFreePositionBranch(view: any): boolean {
  return view?.node?.attrs?.position !== undefined
}

function isCalloutBranch(view: any): boolean {
  return view?.node?.attrs?.type === 'callout'
}

function isDetachedBranch(view: any): boolean {
  return view?.node?.parent === undefined || isFreePositionBranch(view)
}

function relativePositionFor(
  pos: { x: number; y: number },
  base: { x: number; y: number }
): { x: number; y: number } {
  return { x: pos.x - base.x, y: pos.y - base.y }
}

function isPointInPolygon(
  point: { x: number; y: number },
  polygon: { x: number; y: number }[]
): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x
    const yi = polygon[i].y
    const xj = polygon[j].x
    const yj = polygon[j].y
    const intersect = yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function forEachBranch(branch: any, callback: (branch: any) => void): void {
  if (!branch) return
  const traverse = (node: any) => {
    if (!node) return
    const children = node.getChildrenBranches?.() || []
    for (const child of children) traverse(child)
    callback(node)
  }
  traverse(branch)
}

function forEachBranchArray(branches: any[], callback: (branch: any) => boolean): void {
  for (const branch of branches) {
    if (callback(branch)) return
  }
}

// ==================== BaseDragHandler ====================

class BaseDragHandler implements IDragHandler {
  protected context: DragHandlerContext
  protected centralBranch: any

  constructor(context: DragHandlerContext) {
    this.context = context
    this.centralBranch = context.getCentralBranch()
  }

  dragStart(_data: DragTransferData): Partial<DragTransferData> | void {}
  dragMoving(_data: DragTransferData): void {}
  dragFinish(_data: DragTransferData): void {}
  dragCancel(): boolean { return false }
  getDragOverView(_data: DragTransferData): any | null { return null }
}

// ==================== BranchDragHandler ====================

class BranchDragHandler extends BaseDragHandler {
  protected _draggedViews: DragViewDesc[] = []
  protected _draggedViewOldIndex: number | null = null
  protected _draggedViewOldParentView: DragViewDesc | null = null
  protected _draggedViewNewIndex: number | null = null
  protected _draggedViewNewParentView: DragViewDesc | null = null
  protected _isFreePositionBranch = false
  protected _isCurrentAddToRight = false
  protected _isDuplicate = false
  protected _noChangeIfDropping = false
  protected _currentPolygon: any = null
  protected _relatedDraggingViewsSet = new Set<any>()
  protected _isSelectionBranchStable = true
  protected _isSelectionBranchStableDirty = false

  dragStart(data: DragTransferData): Partial<DragTransferData> | void {
    this.context.emit('drag:branch:start')
    this._draggedViews = data.selections ?? []
    this._draggedViewOldIndex = this._getBranchIndex(data.draggedView)
    this._draggedViewOldParentView = isDetachedBranch(data.draggedView)
      ? null : this._getParentView(data.draggedView)
    this._isFreePositionBranch = isFreePositionBranch(data.draggedView)
    this._isDuplicate = data.keyPress.altKey
    this._relatedDraggingViewsSet = this._getRelatedDraggingViewsSet(this._draggedViews)
    this._noChangeIfDropping = false
    this._setIsSelectionBranchStable(false)
    return data
  }

  dragMoving(data: DragTransferData): void {
    const { dropView, position, keyPress } = data
    const disableAttaching = keyPress.shiftKey
      ? !this._isFreePositionBranch : this._isFreePositionBranch
    const noDropView = dropView === null

    if (disableAttaching || noDropView) {
      this._clearDropInfo()
      return
    }

    const newIndex = this._getTargetIndex(dropView, position)
    const structure = dropView.getStructureClass?.() || ''
    const isAnticlockwise = structure.includes('anticlockwise')
    let isAddToRight = this._currentPolygon?.side === 'right'
    if (isAnticlockwise) isAddToRight = !isAddToRight

    this._updatePlaceholder(dropView, newIndex, isAddToRight)
    this._draggedViewNewParentView = dropView
    this._draggedViewNewIndex = newIndex
    this._isCurrentAddToRight = isAddToRight
  }

  dragCancel(): boolean {
    this._setIsSelectionBranchStable(true)
    this._clearDropInfo()
    this.context.emit('drag:branch:end')
    return true
  }

  dragFinish(data: DragTransferData): void {
    this.context.emit('drag:branch:end')
    this._setIsSelectionBranchStable(true)

    if (this._noChangeIfDropping) return

    if (!this._draggedViewNewParentView) {
      this._mountAsDetached(data.position)
    } else if (this._isFreePositionBranch) {
      this._mountAsFreePosition(this._draggedViewNewParentView, {
        at: this._draggedViewNewIndex!,
        position: data.position,
        addToRight: this._isCurrentAddToRight,
      })
    } else {
      const newIndex = this._getNewTargetIndex()
      this._mountAsAttach(this._draggedViewNewParentView, {
        at: newIndex,
        addToRight: this._isCurrentAddToRight,
      })
    }
  }

  getDragOverView(data: DragTransferData): any | null {
    const { position } = data
    const rootView = this.centralBranch
    let targetView: any = null

    const checkIsInBranchPolygonArea = (branchView: any): boolean => {
      if (!branchView) return false
      if (this._relatedDraggingViewsSet.has(branchView)) return false

      const basedPosition = this._getRealPosition(branchView)
      const relativePos = relativePositionFor(position, basedPosition)
      const polygonPointsArray = this._getPolyPointsArr(branchView)

      for (const polygon of polygonPointsArray) {
        if (isPointInPolygon(relativePos, polygon.pointList)) {
          this._currentPolygon = polygon
          targetView = branchView
          return true
        }
      }
      return false
    }

    forEachBranchArray([rootView], checkIsInBranchPolygonArea)
    return targetView
  }

  protected _getBranchIndex(view: any): number {
    if (!view?.node) return -1
    const parent = view.node.parent
    if (!parent) return -1
    const childrenKey = view.node.attrs?.type === 'callout' ? 'callout' : 'main'
    const children = parent.children?.[childrenKey] || []
    return children.indexOf(view.node)
  }

  protected _getParentView(_view: any): any {
    return null
  }

  protected _getRelatedDraggingViewsSet(selections: any[]): Set<any> {
    const result = new Set<any>()
    for (const view of selections) {
      result.add(view)
      forEachBranch(view, (branch) => result.add(branch))
    }
    return result
  }

  protected _setIsSelectionBranchStable(isStable: boolean): void {
    if (this._isSelectionBranchStable !== isStable) {
      this._isSelectionBranchStable = isStable
      this._isSelectionBranchStableDirty = true
    }
    if (this._isSelectionBranchStableDirty) {
      this._updateSelectionBranchOpacity()
      this._isSelectionBranchStableDirty = false
    }
  }

  protected _updateSelectionBranchOpacity(): void {
    const opacity = this._isSelectionBranchStable ? 1 : 0.5
    this._relatedDraggingViewsSet.forEach((view: any) => {
      if (view.opacity !== undefined) view.opacity = opacity
    })
  }

  protected _clearDropInfo(): void {
    this._draggedViewNewParentView = null
    this._draggedViewNewIndex = null
  }

  protected _updatePlaceholder(dropView: any, index: number, addToRight: boolean): void {
    this._noChangeIfDropping = this._predictIfResultIsStable(dropView, index)
    if (this._noChangeIfDropping) {
      this._setIsSelectionBranchStable(true)
    } else {
      this._setIsSelectionBranchStable(false)
      this.context.emit('drag:branch:placeholder:update', { dropView, index, addToRight })
    }
  }

  protected _predictIfResultIsStable(dropView: any, dropIndex: number): boolean {
    if (this._draggedViews.length > 1) return false
    const dropToSameParent = dropView === this._draggedViewOldParentView
    const dropToSamePosition = dropIndex === this._draggedViewOldIndex ||
      dropIndex === this._draggedViewOldIndex! + 1
    return dropToSameParent && dropToSamePosition
  }

  protected _getTargetIndex(dropView: any, position: { x: number; y: number }): number {
    const children = dropView.getChildrenBranches?.() || []
    if (children.length === 0) return 0
    for (let i = 0; i < children.length; i++) {
      const childPos = this._getRealPosition(children[i])
      if (position.y < childPos.y) return i
    }
    return children.length
  }

  protected _getNewTargetIndex(): number {
    if (this._draggedViews.length > 1) {
      const children = this._draggedViewNewParentView?.getChildrenBranches?.() || []
      const restChildren = children.filter((child: any) => !this._draggedViews.includes(child))
      const sortedIndices = restChildren
        .map((child: any) => this._getBranchIndex(child))
        .sort((a: number, b: number) => a - b)
      for (let i = 0; i < sortedIndices.length; i++) {
        if (sortedIndices[i] >= this._draggedViewNewIndex!) return i
      }
      return sortedIndices.length
    } else if (this._draggedViewNewParentView !== this._draggedViewOldParentView) {
      return this._draggedViewNewIndex!
    } else if (this._draggedViewNewIndex! > this._draggedViewOldIndex!) {
      return this._draggedViewNewIndex! - 1
    } else {
      return this._draggedViewNewIndex!
    }
  }

  protected _getRealPosition(view: any): { x: number; y: number } {
    return view.getRealPosition?.() || { x: 0, y: 0 }
  }

  protected _getPolyPointsArr(view: any): any[] {
    return view.getPolyPointsArr?.() || []
  }

  protected _mountAsDetached(position: { x: number; y: number }): void {
    this.context.emit('drag:branch:mount:detached', {
      views: this._draggedViews, position, isDuplicate: this._isDuplicate,
    })
  }

  protected _mountAsFreePosition(parentView: DragViewDesc, options: { at: number; position: { x: number; y: number }; addToRight: boolean }): void {
    this.context.emit('drag:branch:mount:free', {
      views: this._draggedViews, parentView, ...options, isDuplicate: this._isDuplicate,
    })
  }

  protected _mountAsAttach(parentView: DragViewDesc, options: { at: number; addToRight: boolean }): void {
    this.context.emit('drag:branch:mount:attach', {
      views: this._draggedViews, parentView, ...options, isDuplicate: this._isDuplicate,
    })
  }
}

// ==================== FreeBranchDragHandler ====================

class FreeBranchDragHandler extends BranchDragHandler {
  constructor(context: DragHandlerContext) {
    super(context)
    this._isFreePositionBranch = true
  }

  dragStart(data: DragTransferData): Partial<DragTransferData> | void {
    const result = super.dragStart(data)
    this._setIsSelectionBranchStable(false)
    return result
  }

  dragMoving(data: DragTransferData): void {
    const { dropView, draggedView, position, keyPress } = data
    const index = this._getBranchIndex(draggedView)
    const addToRight = position.x > 0

    if (keyPress.shiftKey) {
      this._draggedViewNewParentView = null
      this._draggedViewNewIndex = -1
      this._isCurrentAddToRight = false
    } else {
      this._draggedViewNewParentView = dropView
      this._draggedViewNewIndex = index
      this._isCurrentAddToRight = addToRight
    }

    this.context.emit('drag:branch:placeholder:update', {
      dropView: this._draggedViewNewParentView,
      index: this._draggedViewNewIndex,
      addToRight: this._isCurrentAddToRight,
      freePosition: keyPress.shiftKey ? null : position,
    })
  }

  getDragOverView(data: DragTransferData): any | null {
    const { position } = data
    const dropView = this.centralBranch
    const basedPosition = this._getRealPosition(dropView)
    const relativePos = relativePositionFor(position, basedPosition)
    const cloneViewSide = relativePos.x < 0 ? 'left' : 'right'
    const polygonPointsArray = this._getPolyPointsArr(dropView)
    this._currentPolygon = polygonPointsArray.find((polygon: any) => polygon.side === cloneViewSide)
    return dropView
  }
}

// ==================== CalloutDragHandler ====================

class CalloutDragHandler extends BaseDragHandler {
  dragFinish(data: DragTransferData): void {
    const { draggedView, position } = data
    if (!draggedView?.node) return
    const parentPos = { x: 0, y: 0 }
    const newPosition = relativePositionFor(position, parentPos)
    const sheetEditor = this.context.getSheetEditor()
    const doc = sheetEditor?.getState?.()?.doc
    if (!sheetEditor || !doc) return
    const old = draggedView.node.attrs as Record<string, unknown>
    sheetEditor.dispatch(new Transaction(doc, [
      new UpdateNodeStep(draggedView.node.id, { ...old, position: newPosition }, { ...old }),
    ]))
  }
}

// ==================== 其他处理器 ====================

class ImageDragHandler extends BaseDragHandler {
  dragFinish(data: DragTransferData): void {
    if (!data.draggedView || !data.dropView) return
    this.context.emit('drag:image:move', data)
  }
}

class MatrixLabelDragHandler extends BaseDragHandler {
  dragFinish(data: DragTransferData): void {
    if (!data.draggedView || !data.dropView) return
    this.context.emit('drag:matrix-label:move', data)
  }
}

class MathJaxDragHandler extends BaseDragHandler {
  dragFinish(data: DragTransferData): void {
    if (!data.draggedView || !data.dropView) return
    this.context.emit('drag:mathjax:move', data)
  }
}

// ==================== DragHandlerManager ====================

class DragHandlerManager {
  private _context: DragHandlerContext
  private _options: Required<DragHandlerOptions>
  private _handler: IDragHandler | null = null
  private _transferData: DragTransferData | null = null
  private _prePosition = { x: 0, y: 0 }
  private _keyPress = { shiftKey: false, altKey: false }
  private _dragSelections: any[] = []
  private _originalDragSelections: any[] = []
  private _handlerMap = new Map<string, DragHandlerConstructor>()

  constructor(context: DragHandlerContext, options: DragHandlerOptions = {}) {
    this._context = context
    this._options = { enabled: true, threshold: 5, draggingOpacity: 0.5, moveStep: 10, ...options }
    this._registerDefaultHandlers()
  }

  registerHandler(type: string, handler: DragHandlerConstructor): void {
    this._handlerMap.set(type, handler)
  }

  prepareStartDrag(event: MouseEvent | TouchEvent, view: any): void {
    const sheetEditor = this._context.getSheetEditor()
    if (sheetEditor?.isReadOnly?.()) return
    // 浏览模式闸门：workbook.editable=false（toolbar.setMode 同步）禁拖拽改结构
    const wbEditor = this._context.getWorkbookEditor?.() as { editable?: boolean } | null | undefined
    if (wbEditor && wbEditor.editable === false) return

    const selectionManager = this._context.getSelectionManager()
    this._originalDragSelections = selectionManager?.getSelections?.() || []
    this._dragSelections = filterMultiSelectedBranches(this._originalDragSelections)

    const clientPos = this._getClientPosition(event)

    this._waitDragThreshold(event, clientPos, (startPosition) => {
      const isUseTouch = 'touches' in event
      const mouseRealPosition = startPosition
      this._startDrag(view, mouseRealPosition, event)

      const moveEvent = isUseTouch ? 'touchmove' : 'mousemove'
      const endEvent = isUseTouch ? 'touchend' : 'mouseup'

      const onMove = (e: MouseEvent | TouchEvent) => {
        this._onDragViewMoving(this._getClientPosition(e))
      }

      const onEnd = (e: MouseEvent | TouchEvent) => {
        this._onDragViewFinish(this._getClientPosition(e))
        offDocEvent(moveEvent, onMove)
        offDocEvent(endEvent, onEnd)
      }

      onDocEvent(moveEvent, onMove, { passive: false })
      onDocEvent(endEvent, onEnd)

      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          this.dragCancel()
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('keyup', onKeyUp)
        }
        this._keyPress = { shiftKey: e.shiftKey, altKey: e.altKey }
        if (this._transferData) this._transferData.keyPress = { ...this._keyPress }
        this._triggerDragMoving()
      }

      const onKeyUp = (e: KeyboardEvent) => {
        this._keyPress = { shiftKey: e.shiftKey, altKey: e.altKey }
        if (this._transferData) this._transferData.keyPress = { ...this._keyPress }
        this._triggerDragMoving()
      }

      document.addEventListener('keydown', onKeyDown)
      document.addEventListener('keyup', onKeyUp)
    })
  }

  dragCancel(): void {
    if (!this._handler) return
    if (this._handler.dragCancel()) {
      this._reset()
    }
  }

  private _registerDefaultHandlers(): void {
    this._handlerMap.set('branch.attached', BranchDragHandler)
    this._handlerMap.set('branch.detached', BranchDragHandler)
    this._handlerMap.set('branch.free', FreeBranchDragHandler)
    this._handlerMap.set('branch.callout', CalloutDragHandler)
    this._handlerMap.set('image', ImageDragHandler)
    this._handlerMap.set('matrix-label', MatrixLabelDragHandler)
    this._handlerMap.set('mathjax', MathJaxDragHandler)
  }

  private _getHandlerKey(view: any): string {
    if (!view?.node) return 'unknown'
    const nodeType = view.node.type
    if (nodeType === 'topic') {
      if (isFreePositionBranch(view)) return 'branch.free'
      if (isCalloutBranch(view)) return 'branch.callout'
      if (isDetachedBranch(view)) return 'branch.detached'
      return 'branch.attached'
    }
    return nodeType
  }

  private _waitDragThreshold(
    event: MouseEvent | TouchEvent,
    clientPos: { x: number; y: number },
    callback: (startPosition: { x: number; y: number }) => void
  ): void {
    const threshold = this._options.threshold
    if (threshold === 0) { callback(clientPos); return }

    const isTouch = 'touches' in event
    const moveEvent = isTouch ? 'touchmove' : 'mousemove'
    const endEvent = isTouch ? 'touchend' : 'mouseup'

    const onMove = (e: MouseEvent | TouchEvent) => {
      const currentPos = this._getClientPosition(e)
      const deltaX = currentPos.x - clientPos.x
      const deltaY = currentPos.y - clientPos.y
      if (Math.sqrt(deltaX * deltaX + deltaY * deltaY) >= threshold) {
        offDocEvent(moveEvent, onMove)
        offDocEvent(endEvent, onEnd)
        callback(clientPos)
      }
    }

    const onEnd = () => {
      offDocEvent(moveEvent, onMove)
      offDocEvent(endEvent, onEnd)
    }

    onDocEvent(moveEvent, onMove, { passive: false })
    onDocEvent(endEvent, onEnd)
  }

  private _startDrag(view: any, mouseRealPosition: { x: number; y: number }, event: MouseEvent | TouchEvent): void {
    const HandlerClass = this._handlerMap.get(this._getHandlerKey(view))
    if (!HandlerClass) return

    this._handler = new HandlerClass(this._context)
    this._transferData = {
      event,
      position: mouseRealPosition,
      draggedView: view,
      dropView: null,
      selections: this._getFinalDragSelections(view),
      keyPress: { ...this._keyPress },
    }

    const startData = this._handler.dragStart(this._transferData!)
    if (startData) Object.assign(this._transferData, startData)
  }

  private _onDragViewMoving(mouseRealPosition: { x: number; y: number }): void {
    if (!this._transferData) return
    if (
      Math.abs(this._prePosition.x - mouseRealPosition.x) < this._options.moveStep &&
      Math.abs(this._prePosition.y - mouseRealPosition.y) < this._options.moveStep
    ) return

    this._prePosition = { ...mouseRealPosition }
    this._transferData.position = { ...mouseRealPosition }
    this._transferData.dropView = this._handler?.getDragOverView(this._transferData)
    this._transferData.keyPress = { ...this._keyPress }
    this._triggerDragMoving()
  }

  private _onDragViewFinish(mouseRealPosition: { x: number; y: number }): void {
    if (!this._transferData) return
    this._transferData.position = mouseRealPosition
    this._handler?.dragFinish(this._transferData)
    this._reset()
  }

  private _triggerDragMoving(): void {
    this._handler?.dragMoving(this._transferData!)
  }

  private _reset(): void {
    this._handler = null
    this._transferData = null
    this._keyPress = { shiftKey: false, altKey: false }
    this._originalDragSelections = []
    this._dragSelections = []
  }

  private _getFinalDragSelections(view: any): any[] {
    let selections = [...this._dragSelections]
    if (!view?.node) selections = []
    else if (isCalloutBranch(view)) selections = []
    else if (!selections.includes(view)) selections = [view]
    return selections
  }

  private _getClientPosition(e: MouseEvent | TouchEvent): { x: number; y: number } {
    if ('touches' in e) {
      const touch = e.touches[0] || e.changedTouches[0]
      return { x: touch.clientX, y: touch.clientY }
    }
    return { x: e.clientX, y: e.clientY }
  }
}

// ==================== DragHandlerExtension ====================

export const DragHandlerExtension = createExtension<DragHandlerOptions, Record<string, unknown>, DragBranchEvents>({
  name: 'drag-handler',
  type: 'extension',
  defaultOptions: {
    enabled: true,
    threshold: 5,
    draggingOpacity: 0.5,
    moveStep: 10,
  },

  onCreate(ctx) {
    // select-drag 多选整体移动（历史上 executeCommand('node.move') 无人注册=死信）。
    // PM 语义：多节点单 Transaction，一次 undo 整组还原。
    ctx.registerCommand<SheetState>('node.move', (state, dispatch, params) => {
      const p = parseArgs<{ sourceIds?: string[]; targetId?: string; position?: number }>(params)
      if (!p?.sourceIds?.length || !p.targetId || !dispatch) return false
      const sheetState = state
      let t = new Transform(sheetState.doc)
      p.sourceIds.forEach((id, i) => {
        t = t.moveNode(id, p.targetId!, (p.position ?? 0) + i)
      })
      if (t.steps.length === 0) return false
      dispatch(Transaction.fromTransform(t))
      return true
    })
    const activeSheet = (): SheetEditorLike | null => {
      const s = ctx.getWorkbook().getActiveSheet()
      return (s && typeof s === 'object') ? s as SheetEditorLike : null
    }

    // 创建拖拽处理器上下文
    const handlerContext: DragHandlerContext = {
      getWorkbookEditor: () => ctx.getWorkbook(),
      getSheetEditor: activeSheet,
      getCentralBranch: () => null,
      getSelectionManager: () => null,
      emit: (event: string, ...args: unknown[]) => { ctx.emit(event, ...args) },
      executeCommand: (name: string, args?: unknown) => ctx.executeCommand(name, args),
    }

    // 创建管理器
    const manager = new DragHandlerManager(handlerContext)

    // 注册命令
    const commands: Record<string, CommandFn> = {
      'dragHandler.bind': (_state, _dispatch, args) => {
        const payload = parseArgs<{ element: { on?: (event: string, handler: Function) => void } }>(args)
        if (!payload?.element) return false
        const onPointerDown = (e: PointerEvent) => {
          manager.prepareStartDrag(e, payload.element)
        }
        payload.element.on?.('pointerdown', onPointerDown)
        return true
      },
      'dragHandler.cancel': () => {
        manager.dragCancel()
        return true
      },
    }

    for (const [name, command] of Object.entries(commands)) {
      ctx.registerCommand(name, command)
    }

    // 监听事件
    const handlePlaceholderUpdate = (data: unknown) => ctx.emit('indicator:update', data)

    // 单事务搬移：remove+insert 同 tr，history 一步撤销
    const applyMove = (
      views: DragViewDesc[],
      parentId: string,
      at: number | undefined,
      isDuplicate: boolean | undefined,
      transformAttrs?: (attrs: Record<string, unknown>) => Record<string, unknown>,
    ): boolean => {
      const sheetEditor = activeSheet()
      const doc = sheetDocOf(sheetEditor)
      if (!sheetEditor || !doc) return false
      let tr = new Transaction(doc)
      let touched = false
      views.forEach((view, i) => {
        const node = view.node
        if (!node) return
        if (!isDuplicate) {
          tr = tr.append(new RemoveNodeStep(node.id))
        }
        const attrs = transformAttrs ? transformAttrs(node.attrs) : { ...node.attrs }
        const index = at === undefined ? undefined : at + i
        tr = tr.append(new InsertNodeStep(parentId, { ...node, attrs } as NodeDesc, index))
        touched = true
      })
      if (!touched) return false
      sheetEditor.dispatch(tr)
      return true
    }

    // 磁吸修正通道（snap-guide 挂载时注册）：单节点拖拽把吸附位移并入
    // 本次落库事务（一次 undo 还原到位）。多拖无 probe（snap 单节点会话），
    // get 返回 null 自然旁路
    let snapGet: ((id: string) => { x: number; y: number } | null) | null = null
    ctx.on('snap:controller', (e: { get: ((id: string) => { x: number; y: number } | null) | null }) => {
      snapGet = e.get
    })
    const snapCorrected = (views: DragViewDesc[], position: { x: number; y: number }) => {
      if (views.length !== 1) return position
      const id = views[0]?.node?.id
      const c = id ? snapGet?.(id) : null
      return c ? { x: position.x + c.x, y: position.y + c.y } : position
    }

    const handleMountDetached = ({ views, position, isDuplicate }: { views: DragViewDesc[]; position: { x: number; y: number }; isDuplicate?: boolean }) => {
      const doc = sheetDocOf(activeSheet())
      if (!doc) return
      // 游离主题挂在中央主题下，靠 attrs.position 自由定位
      const pos = snapCorrected(views, position)
      applyMove(views, doc.id, undefined, isDuplicate, (a) => ({ ...a, position: pos }))
    }

    // ── topic:drag* 桥（leafer live 拖拽 → 事务落库，PM 铁律：一切变更
    // 经 Transaction/Step）───────────────────────────────────────────
    // view 层 drag 会话只做视觉跟随（element.x/y 被 leafer 直改，松手不
    // 回位）；落库走事务，layout→updateStyle 依 model 回写视觉=自动回位。
    // 首刀=detached 自由主题：新位=原位+世界位移（纯平移，绕开 position
    // 原点语义），磁吸修正并入同一事务（一次 undo 还原到位）。
    // attached 结构移动（占位插入）未接=已知缺口，dragEnd 仅回位不落库。
    // 会话表按 nodeId：leafer 一次 pointer 可能让多个重叠元素同时进
    // drag 会话（press 位多层命中），单槽位会被后来者覆盖致先前会话
    // 静默丢失。cal=指针与自身 layout 盒原点差（dragEnd 由 pointer 世界
    // 坐标反推自身 layout 位，attached 结构移动命中判定用）
    const liveDrag = new Map<string, { x0: number; y0: number; cur: { x: number; y: number }; cal: { x: number; y: number } }>()
    const findDetachedNode = (doc: NodeDesc, id: string): NodeDesc | null =>
      (doc.children?.detached ?? []).find((d) => d.id === id) ?? null

    ctx.on('topic:dragStart', (e) => {
      const sh = activeSheet() as ({ layoutEngine?: { getLayoutResult(): { nodes: Map<string, { x: number; y: number }> } } }) | null
      const box = sh?.layoutEngine?.getLayoutResult?.().nodes.get(e.nodeId)
      liveDrag.set(e.nodeId, { x0: e.x, y0: e.y, cur: { x: e.x, y: e.y }, cal: box ? { x: e.x - box.x, y: e.y - box.y } : { x: 0, y: 0 } })
    })
    // 落库指示条（对拍 Vana dropIndicatorView：拖拽实时预览落点。Vana
    // 真摆占位框全布局，v1 简化=缝隙横条 + 收子/盒命中高亮框）
    type HintBox = { x: number; y: number; width: number; height: number }
    type Hint =
      | { kind: 'none' }
      | { kind: 'box'; box: HintBox }
      | { kind: 'bar'; bar: { x: number; y: number; len: number } }
    type DropEx = { parentId: string; index: number | null; bar?: { x: number; y: number; len: number }; hitBox?: HintBox }
    // 多源 drag 会话（重叠元素同 pointer）各自刷 hint——统一收集清除，
    // 单例引用会被后到者顶掉致先前 Group 泄漏
    const hintRoots: InstanceType<typeof Group>[] = []
    const clearHint = (): void => {
      for (const g of hintRoots) g.remove?.()
      hintRoots.length = 0
    }
    const renderHint = (hint: Hint): void => {
      const sh = activeSheet() as ({ getDecorLayer?(): unknown; viewport?: { zoom: number } }) | null
      const layer = sh?.getDecorLayer?.()
      clearHint()
      if (hint.kind === 'none' || !layer) return
      const zoom = sh?.viewport?.zoom ?? 1
      const g = new Group({ hittable: false, pointerEvents: 'none', name: 'drop-hint' } as never)
      ;(layer as { add(node: unknown): void }).add(g)
      const stroke = { stroke: '#4A90D9', strokeWidth: 2 / zoom }
      if (hint.kind === 'bar') {
        const { x, y, len } = hint.bar
        g.add(new Line({ ...stroke, x1: x, y1: y, x2: x + len, y2: y } as never))
      } else {
        const b = hint.box
        g.add(new Rect({ ...stroke, x: b.x - 2 / zoom, y: b.y - 2 / zoom, width: b.width + 4 / zoom, height: b.height + 4 / zoom, cornerRadius: 4 / zoom, fill: 'none' } as never))
      }
      hintRoots.push(g)
    }
    // 拖拽中实时指示（dragMid）+ 松手落库共用命中。返回 drop（落库用）
    // 与 hint（画布用）。mid=true=拖拽中态：被拖题渲染盒随指针走，
    // body 命中须排除自身盒（否则永远命中自盒=伪自挂，槽永不见天日）；
    // 终态盒已回位，不排除（Vana isDropAvailableFor 对已回位盒无此虑）。
    const dropHit = (nodeId: string, st: { x0: number; y0: number; cur: { x: number; y: number }; cal: { x: number; y: number } }): { drop: DropEx | null; over: boolean; self: HintBox } | null => {
      const sheetEditor = activeSheet()
      const doc = sheetDocOf(sheetEditor)
      if (!sheetEditor || !doc) return null
      const sh = activeSheet() as ({ layoutEngine?: { getLayoutResult(): { nodes: Map<string, HintBox> } } }) | null
      const nodes = sh?.layoutEngine?.getLayoutResult?.().nodes
      if (!nodes) return null
      const self = nodes.get(nodeId)
      if (!self || !Number.isFinite(self.x)) return null
      const ids = [nodeId]
      const cx = st.cur.x - st.cal.x + self.width / 2
      const cy = st.cur.y - st.cal.y + self.height / 2
      const family = new Set<string>()
      const walkFamily = (n: NodeDesc, inF: boolean) => {
        if (inF) family.add(n.id)
        for (const c of n.children?.attached ?? []) walkFamily(c, true)
        for (const c of n.children?.detached ?? []) walkFamily(c, false)
      }
      walkFamily(doc, true)
      const banned = new Set<string>()
      const banWalk = (n: NodeDesc) => { banned.add(n.id); for (const slot of Object.values(n.children ?? {})) for (const c of Array.isArray(slot) ? slot : []) banWalk(c) }
      for (const id of ids) {
        const fw = (n: NodeDesc): boolean => {
          if (n.id === id) { banWalk(n); return true }
          for (const slot of Object.values(n.children ?? {})) for (const c of Array.isArray(slot) ? slot : []) if (fw(c)) return true
          return false
        }
        fw(doc)
      }
      // 落点压自己子树盒=禁地（回位，不得 detach）
      let over = false
      for (const [id, b] of nodes) {
        if (!banned.has(id)) continue
        if (cx >= b.x && cx <= b.x + b.width && cy >= b.y && cy <= b.y + b.height) { over = true; break }
      }
      let best: { id: string; area: number } | null = null
      nodes.forEach((b, id) => {
        if (!family.has(id) || banned.has(id)) return
        // 拖拽中被拖题渲染盒随指针走，pointer 恒在其盒内——排除被拖盒
        // 防伪自挂（dragEnd 瞬间盒亦未回位，终态同规则）
        if (ids.includes(id)) return
        if (cx < b.x || cx > b.x + b.width || cy < b.y || cy > b.y + b.height) return
        const area = b.width * b.height
        if (!best || area < (best as { id: string; area: number }).area) best = { id, area }
      })
      if (best) {
        const bb = nodes.get((best as { id: string }).id)!
        return { drop: { parentId: (best as { id: string }).id, index: null, hitBox: bb }, over, self }
      }
      type _Drop = DropEx
      const slotScan = (): _Drop | null => {
        const EXP = 24
        const tryParent = (n: NodeDesc): _Drop | null => {
          if (banned.has(n.id)) return null
          const pb = nodes.get(n.id)
          if (!pb || !Number.isFinite(pb.x)) return null
          const attached = n.children?.attached ?? []
          const kids = attached
            .map((c) => ({ c, b: nodes.get(c.id) }))
            .filter((k): k is { c: NodeDesc; b: HintBox } => !!k.b && Number.isFinite(k.b.x))
          const pcx = pb.x + pb.width / 2
          const sides: Array<'left' | 'right'> = ['right', 'left']
          if (kids.length === 0) {
            // 折叠题子盒不在 layout=伪装成 childless——扩槽收 index0=错
            // 插头部（Vana canHaveChildrenTopics 闸门）；折叠题只许 body
            // 面落库末位收子（子随折叠隐藏，XMind 同款）
            if (n.attrs?.collapsed) return null
            if (cy >= pb.y - EXP && cy <= pb.y + pb.height + EXP
              && ((cx >= pb.x + pb.width && cx <= pb.x + pb.width + EXP)
                || (cx <= pb.x && cx >= pb.x - EXP))) return { parentId: n.id, index: 0 }
            return null
          }
          for (const side of sides) {
            const col = kids
              .filter((k) => (side === 'right' ? k.b.x + k.b.width / 2 >= pcx : k.b.x + k.b.width / 2 < pcx))
              .sort((a, b2) => a.b.y - b2.b.y)
            if (col.length === 0) continue
            if (side === 'right') {
              const colRight = Math.max(...col.map((k) => k.b.x + k.b.width))
              if (cx < pb.x + pb.width || cx > colRight + EXP) continue
            } else {
              const colLeft = Math.min(...col.map((k) => k.b.x))
              if (cx > pb.x || cx < colLeft - EXP) continue
            }
            const lines: number[] = [col[0].b.y]
            for (let i = 1; i < col.length; i++) lines.push((col[i - 1].b.y + col[i - 1].b.height + col[i].b.y) / 2)
            lines.push(col[col.length - 1].b.y + col[col.length - 1].b.height)
            const bounds: number[] = [lines[0] - EXP]
            for (let i = 1; i < lines.length; i++) bounds.push((lines[i - 1] + lines[i]) / 2)
            bounds.push(lines[lines.length - 1] + EXP)
            for (let i = 0; i < bounds.length - 1; i++) {
              if (cy >= bounds[i] && cy <= bounds[i + 1]) {
                const adj = i < col.length ? col[i].b : col[col.length - 1].b
                return {
                  parentId: n.id,
                  index: i < col.length ? attached.indexOf(col[i].c) : attached.indexOf(col[col.length - 1].c) + 1,
                  bar: { x: adj.x, y: lines[i], len: adj.width },
                }
              }
            }
          }
          return null
        }
        const slotWalk = (n: NodeDesc): _Drop | null => {
          if (banned.has(n.id)) return null
          for (const c of n.children?.attached ?? []) { const r = slotWalk(c); if (r) return r }
          return tryParent(n)
        }
        return slotWalk(doc)
      }
      const sc = slotScan()
      return { drop: sc, over, self }
    }
    ctx.on('topic:drag', (e: { nodeId: string; x: number; y: number }) => {
      const st = liveDrag.get(e.nodeId)
      if (!st) return
      st.cur = { x: e.x, y: e.y }
      const hit = dropHit(e.nodeId, st)
      const d = hit?.drop ?? null
      // 多源会话的 dragEnd/drag 尾帧可能乱序：会话已全空=不再补画（防
      // 清场后泄漏一帧）
      if (liveDrag.size === 0) return
      renderHint(d ? (d.bar ? { kind: 'bar', bar: d.bar } : { kind: 'box', box: d.hitBox! }) : { kind: 'none' })
    })
    const liveFinish = (e: { nodeId: string; x: number; y: number }, isCancel: boolean): void => {
      const start = liveDrag.get(e.nodeId) ?? null
      liveDrag.delete(e.nodeId)
      clearHint()
      if (!start) return
      const sheetEditor = activeSheet()
      const doc = sheetDocOf(sheetEditor)
      if (!sheetEditor || !doc || sheetEditor.isReadOnly?.()) return
      const node = findDetachedNode(doc, e.nodeId)
      const dx = e.x - start.x0
      const dy = e.y - start.y0
      // attached 结构移动：非 detached 节点松手命中附树目标盒=挂其为
      // 子（末位）；盒间缝隙=槽位精准插位（对拍 Vana dropTargets：沿父
      // 子增长轴按相邻盒边中点切带，两端外扩；无子题增长方向扩槽收子）。
      // 命中自身子树/空区=回位。Remove+Insert 单事务=undo 一步回原父
      // 原位（RemoveNodeStep apply 自动记原槽原索引）。
      if (!isCancel && !node) {
        // 命中计算走 dropHit（与拖拽中指示条实时渲染同一函数=预览与
        // 落库永不打架）
        const hit = dropHit(e.nodeId, start)
        const nodes = (activeSheet() as ({ layoutEngine?: { getLayoutResult(): { nodes: Map<string, HintBox> } } }) | null)?.layoutEngine?.getLayoutResult?.().nodes
        const self = nodes?.get(e.nodeId)
        const drop = hit?.drop ?? null
        const overBanned = hit?.over ?? true
        if (self) {
          if (!drop && !overBanned && e.nodeId !== doc.id) {
            // 空白区落=脱离为浮动主题（对拍 Vana dh：attach 命中与槽位全
            // miss 时中心题容浮动→detached）；落位=layout 盒原点+拖拽位移
            const moved = ((): NodeDesc | null => {
              const wf = (n: NodeDesc): NodeDesc | null => {
                if (n.id === e.nodeId) return n
                for (const c of n.children?.attached ?? []) { const r = wf(c); if (r) return r }
                return null
              }
              return wf(doc)
            })()
            if (moved && moved.type === 'topic') {
              const floater: NodeDesc = { ...moved, attrs: { ...moved.attrs, position: { x: self.x + dx, y: self.y + dy } } }
              sheetEditor.dispatch(new Transaction(doc, [
                new RemoveNodeStep(moved.id),
                new InsertNodeStep(doc.id, floater, undefined, 'detached'),
              ]))
              return
            }
          }
          if (drop) {
            const dropId = drop.parentId
            const findIn = (n: NodeDesc): NodeDesc | null => {
              if (n.id === dropId) return n
              for (const slot of Object.values(n.children ?? {})) for (const c of Array.isArray(slot) ? slot : []) { const r = findIn(c); if (r) return r }
              return null
            }
            const movedFind = (n: NodeDesc): NodeDesc | null => {
              if (n.id === e.nodeId) return n
              for (const slot of Object.values(n.children ?? {})) for (const c of Array.isArray(slot) ? slot : []) { const r = movedFind(c); if (r) return r }
              return null
            }
            const target = findIn(doc)
            const moved = movedFind(doc)
            let curParent: NodeDesc | null = null
            const walkParent = (n: NodeDesc): boolean => {
              for (const c of n.children?.attached ?? []) { if (c.id === e.nodeId) { curParent = n; return true } if (walkParent(c)) return true }
              return false
            }
            walkParent(doc)
            const curKids: readonly NodeDesc[] = (curParent as NodeDesc | null)?.children?.attached ?? []
            const oldIndex = curKids.findIndex((c) => c.id === e.nodeId)
            // 目标索引换算到"先删后插"坐标系：同父且插位在原位之后=左移 1
            // curParent 由闭包赋值，TS 流分析盲（恒判 null）——显式断言
            const cp = curParent as NodeDesc | null
            const end = cp?.id === drop.parentId ? curKids.length - 1 : (target?.children?.attached?.length ?? 0)
            const rawIndex = drop.index ?? end
            const effIndex = cp?.id === drop.parentId && rawIndex > oldIndex ? rawIndex - 1 : rawIndex
            const isNoop = moved && target && cp && cp.id === target.id && effIndex === oldIndex
            if (moved && target && !isNoop) {
              sheetEditor.dispatch(new Transaction(doc, [
                new RemoveNodeStep(moved.id),
                new InsertNodeStep(target.id, moved, effIndex, 'attached'),
              ]))
              return
            }
          }
        }
      }

      const pos0 = node?.attrs?.position as { x: number; y: number } | undefined
      if (isCancel || !node || !pos0 || !Number.isFinite(pos0.x) || !Number.isFinite(pos0.y)) {
        // 无可落库变更：same-value updateNode 强制该节点 updateStyle，
        // 把 leafer live 拖走的视觉拽回 model 位（no-op 进 history 有 Undo
        // 空步代价，但视觉错乱更不可接受）
        const anyNode = doc
        const target = ((): NodeDesc | null => {
          const walk = (n: NodeDesc): NodeDesc | null => {
            if (n.id === e.nodeId) return n
            for (const slot of Object.values(n.children ?? {})) {
              for (const c of Array.isArray(slot) ? slot : []) {
                const r = walk(c)
                if (r) return r
              }
            }
            return null
          }
          return walk(anyNode)
        })()
        if (target) sheetEditor.dispatch(new Transaction(doc, [new UpdateNodeStep(target.id, { ...target.attrs }, { ...target.attrs })]))
        return
      }
      const c = snapGet?.(node.id)
      const position = { x: pos0.x + dx + (c?.x ?? 0), y: pos0.y + dy + (c?.y ?? 0) }
      sheetEditor.dispatch(new Transaction(doc, [
        new UpdateNodeStep(node.id, { ...node.attrs, position }, { ...node.attrs }),
      ]))
    }
    ctx.on('topic:dragEnd', (e) => liveFinish(e, false))
    ctx.on('topic:dragCancel', (e) => liveFinish(e, true))

    const handleMountAttach = ({ views, parentView, at, isDuplicate }: { views: DragViewDesc[]; parentView: DragViewDesc; at: number; isDuplicate?: boolean }) => {
      if (!parentView?.node) return
      // 挂回附着分支时清除自由定位
      applyMove(views, parentView.node.id, at, isDuplicate, (a) => {
        const { position: _drop, ...rest } = a
        return rest
      })
    }

    const handleMountFree = ({ views, parentView, at, position, isDuplicate }: { views: DragViewDesc[]; parentView: DragViewDesc; at: number; position: { x: number; y: number }; isDuplicate?: boolean }) => {
      if (!parentView?.node) return
      const pos = snapCorrected(views, position)
      applyMove(views, parentView.node.id, at, isDuplicate, (a) => ({ ...a, position: pos }))
    }

    ctx.on('drag:branch:placeholder:update', handlePlaceholderUpdate)
    ctx.on('drag:branch:mount:detached', handleMountDetached)
    ctx.on('drag:branch:mount:attach', handleMountAttach)
    ctx.on('drag:branch:mount:free', handleMountFree)

    return () => {
      for (const name of Object.keys(commands)) {
        ctx.unregisterCommand(name)
      }
      ctx.off('drag:branch:placeholder:update', handlePlaceholderUpdate)
      ctx.off('drag:branch:mount:detached', handleMountDetached)
      ctx.off('drag:branch:mount:attach', handleMountAttach)
      ctx.off('drag:branch:mount:free', handleMountFree)
    }
  },
})

export default DragHandlerExtension
