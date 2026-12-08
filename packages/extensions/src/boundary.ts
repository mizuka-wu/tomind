/**
 * BoundaryExtension — 边界框扩展
 *
 * Boundary 是 topic 的附属子节点，存在 parent.children.boundary[]。
 * 视觉上包裹一组子节点，带标签和样式。
 *
 * 命令：
 * - boundary.add: 在选中节点的父节点下添加 boundary
 * - boundary.remove: 移除 boundary 节点
 * - boundary.updateLabel: 更新 boundary 标签
 */

import { createExtension, parseArgs, Transaction, InsertNodeStep, RemoveNodeStep, UpdateNodeStep } from '@tomind/core'
import type { SheetState, NodeDesc, ExtensionContext, ContextMenuItemSpec } from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'boundary.add': { desc: '给一批兄弟主题加外框', args: { parentId: 'string? — 框成员的父亲', nodeId: 'string? — 起点成员', nodeIdEnd: 'string? — 终点成员', rangeStart: 'number?', rangeEnd: 'number?', title: 'string? — 框标签' } },
  'boundary.remove': { desc: '删除外框（成员回归普通子节点）', args: { nodeId: 'string? — 外框节点 id' } },
  'boundary.updateLabel': { desc: '修改外框标签', args: { nodeId: 'string?', label: 'string?' } },
  'boundary.updateRange': { desc: '调整外框覆盖范围', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?' } },
}

// ==================== Options ====================

export interface BoundaryOptions extends Record<string, unknown> {
  enabled?: boolean
}

// ==================== 工具函数 ====================

/** 在 doc 树中查找节点 */
function findInTree(doc: NodeDesc, id: string): NodeDesc | null {
  if (doc.id === id) return doc
  for (const children of Object.values(doc.children ?? {})) {
    if (!Array.isArray(children)) continue
    for (const child of children) {
      const found = findInTree(child, id)
      if (found) return found
    }
  }
  return null
}

/** 查找节点的父节点 */
function findParent(doc: NodeDesc, childId: string): NodeDesc | null {
  for (const children of Object.values(doc.children ?? {})) {
    if (!Array.isArray(children)) continue
    for (const child of children) {
      if (child.id === childId) return doc
      const found = findParent(child, childId)
      if (found) return found
    }
  }
  return null
}

/** 获取选中节点 ID */
function getSelectedNodeId(state: SheetState): string | null {
  return state.selection.elements[0]?.id ?? null
}

// ==================== Extension ====================

export const BoundaryExtension = createExtension<BoundaryOptions>({
  name: 'boundary',
  type: 'extension',
  priority: 300,
  // 右键菜单声明：对 topic 插外框（≥2 兄弟，SB 同款约束）；对 boundary 删除
  addContextMenu: () => (c) => {
    if (c.mode !== 'edit' || !c.targetId) return []
    const st = c.state as { _parentMap?: ReadonlyMap<string, string>; _nodeMap?: Map<string, NodeDesc> } | null
    if (c.nodeType === 'boundary') {
      return [{ id: 'boundary.delete', label: '删除外框', icon: '🗑', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('boundary.remove', { nodeId: targetId }) } }]
    }
    if (c.nodeType !== 'topic' && c.nodeType !== 'detached') return []
    const parentId = st?._parentMap?.get(c.targetId)
    const siblings = parentId ? (st?._nodeMap?.get(parentId)?.children?.attached ?? []).filter(k => k.type === 'topic') : []
    if (!parentId || siblings.length < 2) return []
    return [{ id: 'boundary.insert', label: '插入外框（括住本主题）', icon: '▢', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('boundary.add', { nodeId: targetId }) } }]
  },
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    // boundary.add — SB 语义：括住"有兄弟的组"。
    // boundary 节点挂 parent 的 children.boundary 独立槽（xmind 格式同源），
    // attrs.rangeStart/rangeEnd = 被括 attached 子题的下标区间（闭区间）。
    // 参数三选一：
    //   { nodeId, nodeIdEnd? }   —— 括这个节点（到兄弟尾节点），range 自动算下标
    //   { parentId, rangeStart, rangeEnd } —— 显式指定
    ctx.registerCommand<SheetState>('boundary.add', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const p = parseArgs<{
        nodeId?: string; nodeIdEnd?: string; parentId?: string
        rangeStart?: number; rangeEnd?: number
        title?: string; label?: string; style?: Record<string, unknown>
        /** 多选批量：同父并框、异父分框 */
        nodeIds?: string[]
      }>(params)

      let parentId = p?.parentId
      let start = p?.rangeStart
      let end = p?.rangeEnd

      const makeBoundary = (pid: string, s: number, e: number): NodeDesc => ({
        id: `boundary-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${Math.random().toString(36).slice(2, 4)}`,
        type: 'boundary',
        attrs: {
          // ViewDesc/渲染层读 title（label 为历史键，保留写入兼容）
          title: p?.title ?? p?.label ?? '',
          attributeTitle: { type: 'plain', text: p?.title ?? p?.label ?? '' },
          label: p?.label ?? '',
          rangeStart: s,
          rangeEnd: e,
          ...(p?.style ?? {}),
        },
        children: {},
      })

      // 多选批量：按父分组——同父兄弟并一框（range=min..max），异父分框；
      // 全部 step 同 tr，undo 一步移除全部框
      if (p?.nodeIds?.length) {
        const groups = new Map<string, number[]>()
        for (const id of p.nodeIds) {
          const parentNode = findParent(sheetState.doc, id)
          if (!parentNode) continue // 中心主题等无父节点跳过
          const attached = (parentNode.children['attached'] ?? []) as readonly NodeDesc[]
          const i = attached.findIndex(c => c.id === id)
          if (i < 0) continue
          const arr = groups.get(parentNode.id) ?? []
          arr.push(i)
          groups.set(parentNode.id, arr)
        }
        if (groups.size === 0) return false
        const steps = [...groups.entries()].map(([pid, idxs]) =>
          new InsertNodeStep(pid, makeBoundary(pid, Math.min(...idxs), Math.max(...idxs)), undefined, 'boundary'))
        dispatch(new Transaction(sheetState.doc, steps))
        return true
      }

      if (parentId === undefined || start === undefined || end === undefined) {
        const targetId = p?.nodeId ?? getSelectedNodeId(sheetState)
        if (!targetId) return false
        const parentNode = findParent(sheetState.doc, targetId)
        if (!parentNode) return false // 唯一直子（如中心主题）不可画框 —— SB 同款约束
        const attached = (parentNode.children['attached'] ?? []) as readonly NodeDesc[]
        const i0 = attached.findIndex(c => c.id === targetId)
        if (i0 < 0) return false
        let i1 = i0
        if (p?.nodeIdEnd) {
          const j = attached.findIndex(c => c.id === p.nodeIdEnd)
          if (j < 0) return false
          i1 = j
        }
        parentId = parentNode.id
        start = Math.min(i0, i1)
        end = Math.max(i0, i1)
      }

      const boundaryNode = makeBoundary(parentId, start, end)

      // 单 Transaction 单 undo；写入 children.boundary 独立槽
      const tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(parentId, boundaryNode, undefined, 'boundary'),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['boundary.add'])

    // boundary.remove — 移除 boundary 节点
    ctx.registerCommand<SheetState>('boundary.remove', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      if (!nodeId) return false

      const node = findInTree(sheetState.doc, nodeId)
      if (!node || node.type !== 'boundary') return false

      let tr = new Transaction(sheetState.doc, [
        new RemoveNodeStep(nodeId),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['boundary.remove'])

    // boundary.updateLabel — 更新 boundary 标签
    ctx.registerCommand<SheetState>('boundary.updateLabel', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId, label } = parseArgs<{ nodeId?: string; label?: string }>(params)
      if (!nodeId || label === undefined) return false

      const node = findInTree(sheetState.doc, nodeId)
      if (!node || node.type !== 'boundary') return false

      // 模型层属性更新（旧实现把节点 id 当 parentId 传给 InsertNodeStep，静默失败）
      const tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(nodeId, { label }, { label: node.attrs?.label }),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['boundary.updateLabel'])

    // boundary.updateRange — 调整括题范围（拖框手柄的模型动作）
    ctx.registerCommand<SheetState>('boundary.updateRange', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId, rangeStart, rangeEnd } = parseArgs<{
        nodeId?: string; rangeStart?: number; rangeEnd?: number
      }>(params)
      if (!nodeId || rangeStart === undefined || rangeEnd === undefined) return false
      if (rangeStart < 0 || rangeStart > rangeEnd) return false

      const node = findInTree(sheetState.doc, nodeId)
      if (!node || node.type !== 'boundary') return false

      const tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(
          nodeId,
          { rangeStart, rangeEnd },
          { rangeStart: node.attrs?.rangeStart, rangeEnd: node.attrs?.rangeEnd },
        ),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['boundary.updateRange'])

    // 把手拖范围提交（view 层 range-handles 产参数 → 此处执行模型 Transaction，undo 一步）
    ctx.on('boundary:updateRange', (data: { nodeId: string; rangeStart: number; rangeEnd: number }) => {
      ctx.executeCommand('boundary.updateRange', data)
    })

    // 下标漂移收敛（view 层 updateContent 报告兄弟增删后的越界/隐含尾脱节）：
    // clamp 直接落库，history:false——自愈不占撤销栈，undo 语义不被污染。
    // 不收敛的后果 = 边界盒冻结在旧几何 + range 下标漂移到错误兄弟（幽灵括题）。
    ctx.on('boundary:rangeDrift', (data: { nodeId: string; rangeStart: number; rangeEnd: number }) => {
      const state = ctx.getState<any>()
      const dispatch = ctx.dispatch
      if (!state?.doc || !dispatch || !data?.nodeId) return
      const node = findInTree(state.doc, data.nodeId)
      if (!node || node.type !== 'boundary') return
      if (node.attrs?.rangeStart === data.rangeStart && node.attrs?.rangeEnd === data.rangeEnd) return
      const tr = new Transaction(state.doc, [
        new UpdateNodeStep(node.id,
          { rangeStart: data.rangeStart, rangeEnd: data.rangeEnd },
          { rangeStart: node.attrs?.rangeStart, rangeEnd: node.attrs?.rangeEnd }),
      ]).setMeta('history', false)
      dispatch(tr)
    })
  },
})
