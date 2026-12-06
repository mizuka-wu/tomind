/**
 * SummaryExtension — 摘要扩展
 *
 * Summary 是 topic 的附属子节点，存在 parent.children.summary[]。
 * 用花括号连接一组兄弟节点，显示范围摘要。
 *
 * 命令：
 * - summary.add: 在父节点下添加 summary
 * - summary.remove: 移除 summary 节点
 * - summary.updateRange: 更新摘要覆盖的兄弟节点范围
 */

import { UpdateNodeStep, createExtension, parseArgs, InsertNodeStep, RemoveNodeStep, Transaction } from '@tomind/core'
import type { SheetState, NodeDesc, ExtensionContext, ContextMenuItemSpec } from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'summary.add': { desc: '给一批兄弟主题加概要（括号+概要主题）', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?', label: 'string? — 概要标题' } },
  'summary.remove': { desc: '删除概要', args: { nodeId: 'string? — 概要节点 id' } },
  'summary.updateRange': { desc: '调整概要覆盖范围', args: { nodeId: 'string?', rangeStart: 'number?', rangeEnd: 'number?' } },
}

// ==================== Options ====================

export interface SummaryOptions extends Record<string, unknown> {
  enabled?: boolean
}

// ==================== 工具函数 ====================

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

function getSelectedNodeId(state: SheetState): string | null {
  return state.selection.elements[0]?.id ?? null
}

// ==================== Extension ====================

export const SummaryExtension = createExtension<SummaryOptions>({
  name: 'summary',
  type: 'extension',
  priority: 300,
  // 右键菜单声明：对 topic 插概要（≥2 兄弟）；对 summary 删除
  addContextMenu: () => (c) => {
    if (c.mode !== 'edit' || !c.targetId) return []
    const st = c.state as { _parentMap?: ReadonlyMap<string, string>; _nodeMap?: Map<string, NodeDesc> } | null
    if (c.nodeType === 'summary') {
      return [{ id: 'summary.delete', label: '删除概要', icon: '🗑', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('summary.remove', { nodeId: targetId }) } }]
    }
    if (c.nodeType !== 'topic' && c.nodeType !== 'detached') return []
    const parentId = st?._parentMap?.get(c.targetId)
    const siblings = parentId ? (st?._nodeMap?.get(parentId)?.children?.attached ?? []).filter(k => k.type === 'topic') : []
    if (!parentId || siblings.length < 2) return []
    return [{ id: 'summary.insert', label: '插入概要（括住本主题）', icon: '⌒', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('summary.add', { nodeId: targetId }) } }]
  },
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    // summary.add — 在父节点下添加 summary
    ctx.registerCommand<SheetState>('summary.add', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId, rangeStart, rangeEnd, label } = parseArgs<{
        nodeId?: string; rangeStart?: number; rangeEnd?: number; label?: string
      }>(params)

      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const parentNode = findParent(sheetState.doc, targetId)
      if (!parentNode) return false

      const summaryNode: NodeDesc = {
        id: `summary-${Date.now()}`,
        type: 'summary',
        attrs: {
          rangeStart: rangeStart ?? 0,
          rangeEnd: rangeEnd ?? 0,
          // ViewDesc/渲染层读 title（label 为历史键，保留写入兼容）
          title: label ?? '',
          attributeTitle: { type: 'plain', text: label ?? '' },
          label: label ?? '',
        },
        children: {},
      }

      let tr = new Transaction(sheetState.doc, [
        // xmind 语义：summary 落 parent 的 children.summary 独立槽（同 boundary）
        new InsertNodeStep(parentNode.id, summaryNode, undefined, 'summary'),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['summary.add'])

    // summary.remove — 移除 summary 节点
    ctx.registerCommand<SheetState>('summary.remove', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      if (!nodeId) return false

      const node = findInTree(sheetState.doc, nodeId)
      if (!node || node.type !== 'summary') return false

      let tr = new Transaction(sheetState.doc, [
        new RemoveNodeStep(nodeId),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['summary.remove'])

    // summary.updateRange — 更新摘要覆盖范围
    ctx.registerCommand<SheetState>('summary.updateRange', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId, rangeStart, rangeEnd } = parseArgs<{
        nodeId?: string; rangeStart?: number; rangeEnd?: number
      }>(params)
      if (!nodeId) return false

      const node = findInTree(sheetState.doc, nodeId)
      if (!node || node.type !== 'summary') return false
      if (rangeStart === undefined || rangeEnd === undefined || rangeStart < 0 || rangeStart > rangeEnd) return false

      // 模型层属性更新（旧实现 Remove+Insert(自身id 当 parentId) 会让 summary 消失——boundary 同款已修坑）
      const tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(
          nodeId,
          { rangeStart, rangeEnd },
          { rangeStart: node.attrs?.rangeStart, rangeEnd: node.attrs?.rangeEnd },
        ),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['summary.updateRange'])

    // 把手拖范围提交（view 层 range-handles 产参数 → 此处执行模型 Transaction，undo 一步；同 boundary 桥）
    ctx.on('summary:updateRange', (data: { nodeId: string; rangeStart: number; rangeEnd: number }) => {
      ctx.executeCommand('summary.updateRange', data)
    })
  },
})
