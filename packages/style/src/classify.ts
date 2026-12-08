/**
 * 从 doc 树推断节点的样式类名
 * 等效旧系统的 getClassName() + getSuggestedClassName()
 */

import type { NodeDesc } from '@tomind/schema'
import type { NodeType } from './style-types'

// ==================== 节点类型常量 ====================

const NODE_TYPES = {
  ROOT: 'ROOT',
  TOPIC: 'TOPIC',
  RELATIONSHIP: 'RELATIONSHIP',
  BOUNDARY: 'BOUNDARY',
  SUMMARY: 'SUMMARY',
  // NodeDesc.type 直接携带（formats 解析 callout/detached 槽时写入）
  CALLOUT: 'callout',
  DETACHED: 'detached',
} as const

// ==================== 文档索引（性能） ====================
// findById/getDepth/getParentId 的递归全树扫描在 235 题级文档上被样式管道
// （每节点沿父链重复查询）放大成 O(n²·depth)：拖拽一帧 CPU 上百 ms。
// doc 是不可变的（tr apply 出新根），用 WeakMap 按根引用记忆 id→节点/父/深度
// 索引，构建 O(n) 一次，同帧内全管道复用。调用方与签名零改动。

interface DocIndex {
  byId: Map<string, NodeDesc>
  parent: Map<string, string>
  depth: Map<string, number>
}

const indexCache = new WeakMap<NodeDesc, DocIndex>()

function indexOf(root: NodeDesc): DocIndex {
  let hit = indexCache.get(root)
  if (hit) return hit
  hit = { byId: new Map(), parent: new Map(), depth: new Map() }
  const walk = (n: NodeDesc, parentId: string | null, d: number): void => {
    if (!hit!.byId.has(n.id)) {
      hit!.byId.set(n.id, n)
      if (parentId) hit!.parent.set(n.id, parentId)
      hit!.depth.set(n.id, d)
    }
    for (const kids of Object.values(n.children ?? {})) {
      if (!Array.isArray(kids)) continue
      for (const c of kids) walk(c, n.id, d + 1)
    }
  }
  walk(root, null, 0)
  indexCache.set(root, hit)
  return hit
}

// ==================== 核心函数 ====================

/**
 * 推断节点的样式类名
 */
export function classifyNode(
  doc: NodeDesc,
  nodeId: string,
): NodeType {
  const node = findById(doc, nodeId)
  if (!node) return 'subTopic'

  // 非 topic 类型
  if (node.type === NODE_TYPES.ROOT) return 'centralTopic'
  if (node.type === NODE_TYPES.BOUNDARY) return 'boundary'
  if (node.type === NODE_TYPES.SUMMARY) return 'summary'
  if (node.type === NODE_TYPES.RELATIONSHIP) return 'relationship'
  if (node.type === NODE_TYPES.CALLOUT) return 'calloutTopic'
  if (node.type === NODE_TYPES.DETACHED) return 'floatingTopic'

  // Topic 类型：根据层级和 topicType 推断
  const topicType = typeof node.attrs.topicType === 'string' ? node.attrs.topicType : undefined
  if (topicType === 'detached') return 'floatingTopic'
  if (topicType === 'callout') return 'calloutTopic'
  if (topicType === 'summary') return 'summaryTopic'

  // 槽位判定（对齐 SB isCalloutBranch / isDetachedBranch：看的是父分支的 children 槽，
  // 不是模型属性）。xmind 解析出来的 callout 子节点只有 id/title/position，
  // 没有 topicType，缺了这一步 callout 会被当成 subTopic：
  // 主题取错类（calloutTopic 的 shape-corner 5pt / callout-shape-class 全丢），
  // shape-class 也不会被改写成 callout-shape-class（SB protectedHandleKey）。
  const parentId = getParentId(doc, nodeId)
  if (parentId) {
    const parent = findById(doc, parentId)
    if (parent) {
      const inSlot = (slot: string): boolean =>
        (parent.children[slot] ?? []).some((child) => child.id === nodeId)
      if (inSlot('callout')) return 'calloutTopic'
      if (inSlot('detached')) return 'floatingTopic'
      if (inSlot('summary')) return 'summaryTopic'
    }
  }

  const depth = getDepth(doc, nodeId)
  if (depth <= 0) return 'centralTopic'
  if (depth === 1) return 'mainTopic'
  return 'subTopic'
}

// ==================== 树遍历 ====================

/** 在 doc 树中查找节点 */
export function findById(node: NodeDesc, id: string): NodeDesc | null {
  if (node.id === id) return node
  return indexOf(node).byId.get(id) ?? null
}

/** 获取节点深度（root = 0） */
export function getDepth(node: NodeDesc, targetId: string, depth = 0): number {
  if (node.id === targetId) return depth
  const d = indexOf(node).depth.get(targetId)
  return d === undefined ? -1 : d + depth
}

/** 获取节点的父节点 ID */
export function getParentId(doc: NodeDesc, nodeId: string): string | null {
  return indexOf(doc).parent.get(nodeId) ?? null
}

/** 获取节点在父节点中的索引 */
export function getChildIndex(doc: NodeDesc, nodeId: string): number {
  const parentId = getParentId(doc, nodeId)
  if (!parentId) return -1
  const parent = findById(doc, parentId)
  if (!parent) return -1
  for (const children of Object.values(parent.children)) {
    const idx = children.findIndex((c) => c.id === nodeId)
    if (idx >= 0) return idx
  }
  return -1
}

/**
 * SB `modules/overridedstyle/smartcolordescriptor.isAncestorFloating`：
 * ```
 * if (!isType(SUB_TOPIC)(branchView)) return false
 * const parent = branchView.parent()
 * if (!(parent instanceof BranchView)) return false
 * const parentClassType = getClassName(parent)
 * if (parentClassType === FLOATING_TOPIC) return true
 * if (parentClassType === MAIN_TOPIC) return false
 * return isAncestorFloating(parent)          // ← 递归第一行又要求 parent 是 subTopic
 * ```
 * 即「往上走，遇到的第一个非 subTopic 祖先是不是 floatingTopic」。
 * 注意 callout 子树**不算** floating：calloutTopic 不是 subTopic → 递归立刻 false
 * （所以 callout 后代走 smartcolordescriptor 的 rule 4 = hsl(分支色, l=20)，
 *   而 detached 后代走 rule 2 = 主题 color-list；实测 #000466 vs #000229 的差别就来自这里）。
 */
export function isAncestorFloating(doc: NodeDesc, nodeId: string): boolean {
  if (classifyNode(doc, nodeId) !== 'subTopic') return false
  let currentId = nodeId
  for (;;) {
    const parentId = getParentId(doc, currentId)
    if (!parentId) return false
    const parentType = classifyNode(doc, parentId)
    if (parentType === 'floatingTopic') return true
    if (parentType !== 'subTopic') return false
    currentId = parentId
  }
}

export interface MainTopicAncestor {
  id: string
  index: number
  hasUserLineColor: boolean
}

/** 向上查找 mainTopic 祖先及其在兄弟中的索引 */
export function getMainTopicAncestor(
  doc: NodeDesc,
  nodeId: string,
  getUserStyle: (id: string) => Record<string, unknown> | undefined,
): MainTopicAncestor | null {
  let currentId: string | null = nodeId

  while (currentId) {
    const nodeType = classifyNode(doc, currentId)
    if (nodeType === 'centralTopic' || nodeType === 'floatingTopic') {
      return null
    }
    if (nodeType === 'mainTopic') {
      const index = getChildIndex(doc, currentId)
      return { id: currentId, index: Math.max(index, 0), hasUserLineColor: false }
    }
    const userStyle = getUserStyle(currentId)
    if (userStyle?.lineColor) {
      return null
    }
    currentId = getParentId(doc, currentId)
  }
  return null
}
