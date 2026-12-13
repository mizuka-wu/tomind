/**
 * Transform — 纯步骤操作基类（对标 ProseMirror Transform）
 *
 * 职责：
 * 1. 管理 Step 序列
 * 2. 提供元数据（Meta）系统
 * 3. 提供便捷操作方法（结构操作、属性操作、UI 状态）
 *
 * 设计原则：
 * - 不可变：所有方法返回新 Transform
 * - 可组合：支持链式调用
 * - 纯数据：不包含业务逻辑
 */

import type { NodeDesc, SelectionState, Viewport } from '@tomind/schema'
import type { Step } from './step'
import { InsertNodeStep, RemoveNodeStep, RemoveNodePromoteChildrenStep, UpdateNodeStep, SetSelectionStep, SetViewportStep } from './step'

// ==================== Transform 实现 ====================

export class Transform {
  readonly doc: NodeDesc
  readonly steps: readonly Step[]
  readonly docs: readonly NodeDesc[]
  private readonly _meta: ReadonlyMap<string, unknown>

  constructor(
    doc: NodeDesc,
    steps: Step[] = [],
    docs: NodeDesc[] = [],
    meta: ReadonlyMap<string, unknown> = new Map()
  ) {
    // 未提供已计算 docs 时（如 new Transform(doc, [steps]) / 反转重放场景），
    // 必须立即重放 steps —— 否则构造器式事务是静默空操作。
    // append/filter/map/fromTransform 传入已计算 docs，走直通分支。
    if (steps.length > 0 && docs.length === 0) {
      let currentDoc = doc
      const applied: NodeDesc[] = []
      for (const step of steps) {
        currentDoc = step.apply(currentDoc)
        applied.push(currentDoc)
      }
      this.doc = currentDoc
      this.steps = steps
      this.docs = applied
      this._meta = meta
      return
    }
    this.doc = doc
    this.steps = steps
    this.docs = docs
    this._meta = meta
  }

  // ==================== 核心方法 ====================

  /**
   * 添加 Step 并应用到 doc
   */
  append(...steps: Step[]): Transform {
    let currentDoc = this.doc
    const newDocs = [...this.docs]
    
    for (const step of steps) {
      currentDoc = step.apply(currentDoc)
      newDocs.push(currentDoc)
    }

    return new Transform(
      currentDoc,
      [...this.steps, ...steps],
      newDocs,
      this._meta
    )
  }

  /**
   * 过滤 Steps（返回新 Transform，重新应用过滤后的 steps）
   */
  filter(predicate: (step: Step) => boolean): Transform {
    const filteredSteps = this.steps.filter(predicate)
    // 从原始 doc（docs[0]）重新应用过滤后的 steps
    const baseDoc = this.docs[0] ?? this.doc
    let currentDoc = baseDoc
    const newDocs: NodeDesc[] = [currentDoc]
    for (const step of filteredSteps) {
      currentDoc = step.apply(currentDoc)
      newDocs.push(currentDoc)
    }
    return new Transform(
      currentDoc,
      filteredSteps,
      newDocs,
      new Map(this._meta),
    )
  }

  /**
   * 映射 Steps（返回新 Transform，重新应用映射后的 steps）
   */
  map(fn: (step: Step) => Step): Transform {
    const mappedSteps = this.steps.map(fn)
    // 从原始 doc（docs[0]）重新应用映射后的 steps
    const baseDoc = this.docs[0] ?? this.doc
    let currentDoc = baseDoc
    const newDocs: NodeDesc[] = [currentDoc]
    for (const step of mappedSteps) {
      currentDoc = step.apply(currentDoc)
      newDocs.push(currentDoc)
    }
    return new Transform(
      currentDoc,
      mappedSteps,
      newDocs,
      new Map(this._meta),
    )
  }

  // ==================== Meta 系统 ====================

  /** 公开 meta 访问（消除 Transaction 中的 transform['_meta'] as Map 访问） */
  get meta(): ReadonlyMap<string, unknown> {
    return this._meta
  }

  /**
   * 设置元数据（对标 ProseMirror setMeta）
   */
  setMeta(key: string, value: unknown): Transform {
    const newMeta = new Map(this._meta)
    newMeta.set(key, value)
    return new Transform(this.doc, [...this.steps], [...this.docs], newMeta)
  }

  /**
   * 获取元数据（对标 ProseMirror getMeta）
   */
  getMeta<T>(key: string): T | undefined {
    return this._meta.get(key) as T | undefined
  }

  // ==================== 结构操作 ====================

  /**
   * 插入节点（childKey 缺省 attached；boundary/summary/detached 等 part 节点传各自槽）
   */
  insertNode(parentId: string, index: number | undefined, node: NodeDesc, childKey = 'attached'): Transform {
    return this.append(new InsertNodeStep(parentId, node, index, childKey))
  }

  /**
   * 删除节点（定位信息缺省时 step apply 自动定位槽/索引，invert 精确恢复）
   */
  deleteNode(nodeId: string, parentId?: string, index?: number, childKey?: string): Transform {
    return this.append(new RemoveNodeStep(nodeId, parentId, index, childKey))
  }

  /**
   * 删除节点并把子节点提升补位（topic.remove 的 promote 语义）
   */
  removeNodePromoteChildren(nodeId: string): Transform {
    return this.append(new RemoveNodePromoteChildrenStep(nodeId))
  }

  /**
   * 移动节点（简化实现，实际需要更复杂的逻辑）
   */
  moveNode(nodeId: string, newParentId: string, newIndex: number): Transform {
    // 需要先找到节点，然后删除，再插入
    // 这里简化处理，实际应该用 MoveNodeStep
    const node = findNodeById(this.doc, nodeId)
    if (!node) return this

    return this
      .append(new RemoveNodeStep(nodeId))
      .append(new InsertNodeStep(newParentId, node, newIndex))
  }

  /**
   * 交换兄弟节点位置
   */
  exchangeSibling(
    nodeId: string,
    direction: 'up' | 'down',
    guard?: { sideBoundary?: number },
  ): Transform {
    // 找到父节点
    const parent = findParentOfNode(this.doc, nodeId)
    if (!parent) return this

    // 找到节点在父节点 attached 子节点中的索引
    const attached = parent.children['attached']
    if (!attached) return this
    const index = attached.findIndex(child => child.id === nodeId)
    if (index < 0) return this

    // 计算目标索引
    const targetIndex = direction === 'up' ? index - 1 : index + 1
    if (targetIndex < 0 || targetIndex >= attached.length) return this

    // map 系分侧保护（SB ExchangeSiblingTopicAction）：右半区 [0,b-1]、
    // 左半区 [b,n-1]，普通移动禁止跨侧边界。
    const b = guard?.sideBoundary
    if (b !== undefined && b > 0 && b < attached.length) {
      if (direction === 'up' && index === b) return this
      if (direction === 'down' && index === b - 1) return this
    }

    // 兄弟换位等价于「把自己移动一格」：remove + 单 insert。
    // 旧 4 步实现（删两个再按旧坐标插回）存在 index-shift：remove 之后
    // 坐标系已变，插入索引全部错位（down 不动、up 乱序），已用测试坐实。
    const node = attached[index]

    return this
      .append(new RemoveNodeStep(node.id, parent.id, index))
      .append(new InsertNodeStep(parent.id, node, targetIndex))
  }

  // ==================== 属性操作 ====================

  /**
   * 设置节点属性（统一入口，Sheet/Topic/Part 都走这个）
   */
  setAttrs(nodeId: string, attrs: Record<string, unknown>): Transform {
    // 需要找到旧属性，用于 invert
    const node = findNodeById(this.doc, nodeId)
    if (!node) return this

    const oldAttrs: Record<string, unknown> = {}
    for (const key of Object.keys(attrs)) {
      oldAttrs[key] = node.attrs[key]
    }

    return this.append(new UpdateNodeStep(nodeId, attrs, oldAttrs))
  }

  // ==================== UI 状态 ====================

  /**
   * 设置选区
   */
  setSelection(selection: SelectionState): Transform {
    return this.append(new SetSelectionStep(selection.elements, selection.options))
  }

  /**
   * 设置视口
   */
  setViewport(viewport: Viewport): Transform {
    return this.append(new SetViewportStep(viewport))
  }

  /**
   * 反转 Transform（用于 undo）
   * 将所有 Step 反转，顺序也反转
   */
  invert(doc: NodeDesc): Transform {
    const invertedSteps = [...this.steps].reverse().map(step => step.invert())
    return new Transform(doc, invertedSteps, [], new Map(this._meta))
  }
}

// ==================== 工具函数 ====================

/**
 * 在节点树中查找指定 ID 的节点
 */
function findNodeById(root: NodeDesc, targetId: string): NodeDesc | null {
  if (root.id === targetId) return root

  for (const children of Object.values(root.children)) {
    for (const child of children) {
      const found = findNodeById(child, targetId)
      if (found) return found
    }
  }

  return null
}

/**
 * 查找指定节点的父节点
 */
function findParentOfNode(root: NodeDesc, targetId: string): NodeDesc | null {
  for (const children of Object.values(root.children)) {
    for (const child of children) {
      if (child.id === targetId) return root
      const found = findParentOfNode(child, targetId)
      if (found) return found
    }
  }
  return null
}
