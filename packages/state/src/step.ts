/**
 * Step — 原子操作（对标 ProseMirror Step）
 *
 * 分两类：
 * 1. Doc Steps — 操作 NodeDesc 树（InsertNodeStep, RemoveNodeStep, UpdateNodeStep）
 * 2. Meta Steps — 操作 state 元数据（SetSelectionStep, SetViewportStep）
 *
 * 设计原则：
 * - 不可变
 * - 可逆（invert）
 * - 可序列化（toJSON）
 * - 原子性（一个 Step 只做一件事）
 */

import type { NodeDesc, SelectionElement, SetSelectionOptions, Viewport } from '@tomind/schema'

// ==================== Step 基类 ====================

export type StepType = 'insertNode' | 'removeNode' | 'updateNode' | 'setSelection' | 'setViewport' | 'removeNodePromoteChildren'

export abstract class Step {
  constructor(
    public readonly stepType: StepType
  ) {}

  /**
   * 应用 Step 到 NodeDesc 树，返回新 NodeDesc
   * Meta Steps 直接返回传入的 doc
   */
  apply(doc: NodeDesc): NodeDesc {
    return doc
  }

  /**
   * 生成可逆 Step（用于 undo）
   */
  abstract invert(): Step

  /**
   * 序列化
   */
  abstract toJSON(): StepJSON
}

// ==================== Step JSON ====================

export type StepJSON =
  | { stepType: 'insertNode'; parentId: string; node: NodeDesc; index?: number }
  | { stepType: 'removeNode'; nodeId: string; node?: NodeDesc }
  | { stepType: 'updateNode'; nodeId: string; attrs: Record<string, unknown>; oldAttrs: Record<string, unknown> }
  | { stepType: 'setSelection'; elements: readonly SelectionElement[]; options?: SetSelectionOptions; oldElements?: readonly SelectionElement[] }
  | { stepType: 'setViewport'; viewport: Viewport; oldViewport?: Viewport }
  | { stepType: 'removeNodePromoteChildren'; nodeId: string }

// ==================== 工具函数 ====================

/**
 * 递归替换节点树中指定 ID 的节点
 * 返回新的根节点（不可变）
 */
function replaceNodeInTree(root: NodeDesc, targetId: string, replacer: (node: NodeDesc) => NodeDesc): NodeDesc {
  if (root.id === targetId) {
    return replacer(root)
  }

  // 递归子节点
  let changed = false
  const newChildren: Record<string, readonly NodeDesc[]> = {}

  for (const [key, children] of Object.entries(root.children)) {
    const newChildrenList: NodeDesc[] = []
    for (const child of children) {
      const result = replaceNodeInTree(child, targetId, replacer)
      if (result !== child) changed = true
      newChildrenList.push(result)
    }
    newChildren[key] = newChildrenList
  }

  if (!changed) return root

  // 重建父节点（不可变）
  return { ...root, children: newChildren }
}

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
 * 递归删除节点树中指定 ID 的节点
 * 返回新的根节点（不可变）
 */
function removeNodeFromTree(root: NodeDesc, targetId: string): NodeDesc {
  // 检查直接子节点
  let changed = false
  const newChildren: Record<string, readonly NodeDesc[]> = {}

  for (const [key, children] of Object.entries(root.children)) {
    const newChildrenList: NodeDesc[] = []
    for (const child of children) {
      if (child.id === targetId) {
        changed = true
        // 跳过此子节点
      } else {
        const result = removeNodeFromTree(child, targetId)
        if (result !== child) changed = true
        newChildrenList.push(result)
      }
    }
    newChildren[key] = newChildrenList
  }

  if (!changed) return root

  return { ...root, children: newChildren }
}

/**
 * 在父节点下插入子节点
 */
/**
 * 查找直接包含目标节点的父节点
 */
function findParentOfNode(root: NodeDesc, targetId: string): NodeDesc | null {
  for (const children of Object.values(root.children)) {
    for (const child of children as readonly NodeDesc[]) {
      if (child.id === targetId) return root
      const found = findParentOfNode(child, targetId)
      if (found) return found
    }
  }
  return null
}

function insertNodeInTree(
  root: NodeDesc,
  parentId: string,
  node: NodeDesc,
  index?: number,
  childKey = 'attached',
): NodeDesc {
  return replaceNodeInTree(root, parentId, (parent) => {
    const newChildren: Record<string, readonly NodeDesc[]> = {}
    
    for (const [key, children] of Object.entries(parent.children)) {
      if (key === childKey) {
        // 在目标 children 槽（默认 attached，boundary/summary 用各自键）中插入
        const newChildrenList = [...children]
        if (index !== undefined && index >= 0 && index <= newChildrenList.length) {
          newChildrenList.splice(index, 0, node)
        } else {
          newChildrenList.push(node)
        }
        newChildren[key] = newChildrenList
      } else {
        newChildren[key] = children
      }
    }

    // 目标槽不存在则新建
    if (!newChildren[childKey]) {
      newChildren[childKey] = [node]
    }

    return { ...parent, children: newChildren }
  })
}

// ==================== InsertNodeStep ====================

/**
 * 在父节点下插入子节点
 */
export class InsertNodeStep extends Step {
  constructor(
    public readonly parentId: string,
    public readonly node: NodeDesc,
    public readonly index?: number,
    /** children 槽，默认 attached；boundary/summary 节点写各自键 */
    public readonly childKey = 'attached'
  ) {
    super('insertNode')
  }

  apply(doc: NodeDesc): NodeDesc {
    return insertNodeInTree(doc, this.parentId, this.node, this.index, this.childKey)
  }

  invert(): Step {
    return new RemoveNodeStep(this.node.id, this.parentId, this.index, this.childKey)
  }

  toJSON(): StepJSON {
    return {
      stepType: 'insertNode',
      parentId: this.parentId,
      node: this.node,
      index: this.index
    }
  }
}

// ==================== RemoveNodeStep ====================

/**
 * 删除节点
 */
export class RemoveNodeStep extends Step {
  /** 被删除节点的完整数据快照，由 apply() 填充供 invert() 使用 */
  private _deletedNode: NodeDesc | null = null
  /** apply() 时定位到的原父节点 id / attached 内索引（构造方可不传） */
  private _foundParentId: string | null = null
  private _foundIndex = -1

  constructor(
    public readonly nodeId: string,
    public readonly parentId?: string,
    public readonly index?: number,
    /** children 槽；缺省时 apply 自动定位（findNodeById 全键遍历） */
    public readonly childKey?: string
  ) {
    super('removeNode')
  }

  /** apply 时定位到的 children 槽（invert 回原位用） */
  private _foundKey = 'attached'

  apply(doc: NodeDesc): NodeDesc {
    // 保存被删除节点的完整数据与原位置，用于 invert() 精确恢复
    this._deletedNode = findNodeById(doc, this.nodeId)
    const parent = findParentOfNode(doc, this.nodeId)
    if (parent) {
      this._foundParentId = parent.id
      // 定位节点所在的 children 槽与槽内索引（boundary/summary 不再错回 attached）
      outer: for (const [key, list] of Object.entries(parent.children)) {
        const i = list.findIndex(c => c.id === this.nodeId)
        if (i >= 0) {
          this._foundKey = key
          this._foundIndex = i
          break outer
        }
      }
    }
    return removeNodeFromTree(doc, this.nodeId)
  }

  invert(): Step {
    if (this._deletedNode) {
      const parentId = this.parentId ?? this._foundParentId ?? ''
      const index = this.index ?? (this._foundIndex >= 0 ? this._foundIndex : undefined)
      return new InsertNodeStep(parentId, this._deletedNode, index, this.childKey ?? this._foundKey)
    }
    // fallback：创建最小可用节点
    return new InsertNodeStep(
      this.parentId || '',
      { id: this.nodeId, type: 'topic', attrs: {}, children: {} },
      this.index,
      this.childKey,
    )
  }

  toJSON(): StepJSON {
    return {
      stepType: 'removeNode',
      nodeId: this.nodeId
    }
  }
}

// ==================== UpdateNodeStep ====================

/**
 * 更新节点属性
 */
export class UpdateNodeStep extends Step {
  constructor(
    public readonly nodeId: string,
    public readonly attrs: Record<string, unknown>,
    public readonly oldAttrs: Record<string, unknown>
  ) {
    super('updateNode')
  }

  apply(doc: NodeDesc): NodeDesc {
    return replaceNodeInTree(doc, this.nodeId, (node) => {
      return {
        ...node,
        attrs: { ...node.attrs, ...this.attrs }
      }
    })
  }

  invert(): Step {
    return new UpdateNodeStep(this.nodeId, this.oldAttrs, this.attrs)
  }

  toJSON(): StepJSON {
    return {
      stepType: 'updateNode',
      nodeId: this.nodeId,
      attrs: this.attrs,
      oldAttrs: this.oldAttrs
    }
  }
}

// ==================== SetSelectionStep ====================

/**
 * 设置选区（Meta Step）
 */
export class SetSelectionStep extends Step {
  constructor(
    public readonly elements: readonly SelectionElement[],
    public readonly options?: SetSelectionOptions,
    public readonly oldElements?: readonly SelectionElement[]
  ) {
    super('setSelection')
  }

  // Meta Step 不修改 doc
  // apply 直接返回 doc

  invert(): Step {
    return new SetSelectionStep(
      this.oldElements || [],
      this.options,
      this.elements
    )
  }

  toJSON(): StepJSON {
    return {
      stepType: 'setSelection',
      elements: this.elements,
      options: this.options,
      oldElements: this.oldElements
    }
  }
}

// ==================== SetViewportStep ====================

/**
 * 设置视口（Meta Step）
 */
export class SetViewportStep extends Step {
  constructor(
    public readonly viewport: Viewport,
    public readonly oldViewport?: Viewport
  ) {
    super('setViewport')
  }

  // Meta Step 不修改 doc
  // apply 直接返回 doc

  invert(): Step {
    return new SetViewportStep(this.oldViewport || { x: 0, y: 0, zoom: 1 }, this.viewport)
  }

  toJSON(): StepJSON {
    return {
      stepType: 'setViewport',
      viewport: this.viewport,
      oldViewport: this.oldViewport
    }
  }
}

// ==================== RemoveNodePromoteChildren ====================

/**
 * 删除单节点，其 attached 子节点整体上移到原位置（Mod-Delete 删题留子）。
 * 原子替换父节点 children 快照——避免 Insert+Remove 组合的 undo 双引用重复。
 *
 * 快照对协议：_newChildren = 本实例 apply 时施加的 children；
 * _oldChildren = invert 实例要施加的反向值。首次 apply 计算快照对；
 * invert 返回持有互换对的实例（直接可 apply，供 undo/redo 重放）。
 */
export class RemoveNodePromoteChildrenStep extends Step {
  private _parentId: string | null = null
  // children 快照只读保存（NodeDesc.children 协议为 Readonly 槽位）
  private _oldChildren: Readonly<Record<string, readonly NodeDesc[]>> | null = null
  private _newChildren: Readonly<Record<string, readonly NodeDesc[]>> | null = null

  constructor(public readonly nodeId: string) {
    super('removeNodePromoteChildren')
  }

  apply(doc: NodeDesc): NodeDesc {
    // invert 实例 / redo 重放通道：直接施加持有快照
    if (this._parentId && this._newChildren) {
      const children = this._newChildren
      return replaceNodeInTree(doc, this._parentId, (n) => ({ ...n, children }))
    }
    const parent = findParentOfNode(doc, this.nodeId)
    if (!parent) return doc
    const attached = parent.children['attached'] ?? []
    const idx = attached.findIndex((c) => c.id === this.nodeId)
    if (idx < 0) return doc
    const node = attached[idx]
    const kids = node.children?.['attached'] ?? []
    const next = [...attached]
    next.splice(idx, 1, ...kids)
    this._parentId = parent.id
    this._oldChildren = parent.children
    this._newChildren = { ...parent.children, attached: next }
    const newChildren = this._newChildren
    return replaceNodeInTree(doc, parent.id, (n) => ({ ...n, children: newChildren }))
  }

  invert(): Step {
    if (!this._parentId || !this._newChildren || !this._oldChildren) return this
    const s = new RemoveNodePromoteChildrenStep(this.nodeId)
    // TS 允许同类内部互访 private，无需断言
    s._parentId = this._parentId
    s._newChildren = this._oldChildren
    s._oldChildren = this._newChildren
    return s
  }

  toJSON(): StepJSON {
    return { stepType: 'removeNodePromoteChildren', nodeId: this.nodeId }
  }
}
