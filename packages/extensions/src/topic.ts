/**
 * TopicExtension — 主题节点扩展
 *
 * 注册 topic 节点类型和核心编辑命令：
 * - topic.addChild: 添加子主题（Tab）
 * - topic.addSibling: 添加同级主题（Enter）
 * - topic.addSiblingBefore: 添加同级主题（前）（Shift+Enter）
 * - topic.delete: 删除选中节点（Delete/Backspace）
 *
 * 同时注册导航命令：
 * - navigation.up/down/left/right: 方向键导航
 *
 * 以及选区扩展命令：
 * - selection.extendUp/extendDown: Mod+方向键扩展选择
 *
 * 以及文件操作：
 * - file.save: 保存文件
 */

import { createExtension, parseArgs, InsertNodeStep, RemoveNodeStep, RemoveNodePromoteChildrenStep, Transaction, Transform } from '@tomind/core'
import type { SheetState, NodeDesc, ExtensionContext, SelectionElement, SelectionState, ContextMenuItemSpec } from '@tomind/core'
import { createAttributeTitleFromPlainText } from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'topic.addChild': { desc: '给目标节点添加子主题（末尾追加）', args: { nodeId: 'string? — 缺省当前选中（HTTP 面务必显式传）', title: 'string? — 初始标题', extraAttrs: 'object? — 附加 attrs' } },
  'topic.addSibling': { desc: '在目标节点之后添加同级主题', args: { nodeId: 'string?', title: 'string?' } },
  'topic.addSiblingBefore': { desc: '在目标节点之前添加同级主题', args: { nodeId: 'string?', title: 'string?' } },
  'topic.addParent': { desc: '给目标节点添加父主题（目标降为唯一子节点，根不可用）', args: { nodeId: 'string?' } },
  'topic.delete': { desc: '删除主题', args: { nodeId: 'string?', promoteChildren: 'boolean? — true 子节点上提补位，默认连子树删' } },
  'topic.exchangeSibling': { desc: '与同级兄弟交换位置', args: { nodeId: 'string?', direction: 'up | down | left | right' } },
  'add_floating_topic': { desc: '在画布坐标处添加悬浮主题框', args: { x: 'number?', y: 'number?', title: 'string?', extraAttrs: 'object?' } },
  'navigation.up': { desc: '选中焦点上移（仅 UI 语境有意义）' },
  'navigation.down': { desc: '选中焦点下移（仅 UI 语境有意义）' },
  'navigation.left': { desc: '选中焦点移向父/左（仅 UI 语境有意义）' },
  'navigation.right': { desc: '选中焦点移向子/右（仅 UI 语境有意义）' },
  'selection.extendUp': { desc: '向上扩展多选（仅 UI 语境有意义）' },
  'selection.extendDown': { desc: '向下扩展多选（仅 UI 语境有意义）' },
  'selection.extendLeft': { desc: '沿左向导航扩展多选（同 navigation.left 检索、追加不替换）' },
  'selection.extendRight': { desc: '沿右向导航扩展多选（同 navigation.right 检索、追加不替换）' },
  'topic.duplicate': { desc: '复制选中主题为副本插在其后（可带整个子树，副本成为选中）', args: { nodeId: 'string?（缺省用当前选中，可多选逐个复制）' } },
  'topic.moveToPosition': { desc: '移动主题到本层首位或末位', args: { nodeId: 'string?', position: "'first' | 'last'" } },
  'file.save': { desc: '触发保存事件（服务端随命令落盘，headless 下近似 no-op）' },
}

export interface TopicEvents {
  'topic:addChild': Record<string, unknown>
  'topic:addFloating': Record<string, unknown>
  'topic:createFloating': Record<string, unknown>
  'topic:customWidthChanged': Record<string, unknown>
}

// ==================== Options ====================

export interface TopicOptions extends Record<string, unknown> {
  enabled?: boolean
}

// ==================== 工具函数 ====================

/** 获取选中节点 ID */
function getSelectedNodeId(state: SheetState): string | null {
  const sel = state.selection
  return sel?.elements?.[0]?.id ?? null
}

/** 获取所有选中节点 ID */
function getSelectedNodeIds(state: SheetState): string[] {
  return state.selection?.elements?.map(el => el.id) ?? []
}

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

/**
 * 无选区键盘兜底（2026-12-09 用户实测事故）：Esc 清空选区+焦点掉 body 后，
 * 方向键/Tab/Enter 全体失联。Xmind 语义：空选区方向键 = 选根主题。
 */
function rootFallbackSelect(
  doc: NodeDesc,
  dispatch: ((tr: unknown) => void) | null,
): boolean {
  if (dispatch) {
    let tr = new Transaction(doc, [])
    tr = tr.setSelection({ elements: [{ id: doc.id, type: 'topic' }] })
    dispatch(tr)
  }
  return true
}

/** 获取节点在父节点 attached 子节点中的索引 */
function getAttachedIndex(parent: NodeDesc, childId: string): number {
  const attached = parent.children['attached'] ?? []
  return attached.findIndex(c => c.id === childId)
}

/** 获取节点的 attached 子节点列表 */
function getAttachedChildren(node: NodeDesc): readonly NodeDesc[] {
  return node.children['attached'] ?? []
}

/** 判断节点是否是 topic 类型 */
function isTopicNode(node: NodeDesc | null): boolean {
  return node?.type === 'topic'
}

/** 生成唯一 ID */
function generateId(): string {
  return `topic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** 创建空主题节点 */
function createEmptyTopic(id: string): NodeDesc {
  return {
    id,
    type: 'topic',
    attrs: {
      title: '',
      attributeTitle: createAttributeTitleFromPlainText(''),
    },
    children: {},
  }
}

// ==================== Extension ====================

export const TopicExtension = createExtension<TopicOptions, Record<string, unknown>, TopicEvents>({
  name: 'topic',
  type: 'extension',
  priority: 500,
  // 右键菜单声明（contextMenu 扩展统一收集，tiptap addXxx 式）
  addContextMenu: () => (c) => {
    const TOPIC_LIKE = ['topic', 'root', 'detached', 'callout']
    if (c.mode !== 'edit' || !c.targetId || !TOPIC_LIKE.includes(c.nodeType ?? '')) return []
    const st = c.state as SheetState | null
    const node = st?.getNode(c.targetId) ?? undefined
    const items: ContextMenuItemSpec[] = [
      { id: 'node.addChild', label: '添加子主题', icon: '＋', shortcut: 'Tab', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.addChild', { nodeId: targetId }) } },
      { id: 'node.addSibling', label: '添加同级主题', icon: '＋', shortcut: 'Enter', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.addSibling', { nodeId: targetId }) } },
    ]
    // 根不换位（无父）
    if (st?.doc?.id !== c.targetId) {
      items.push({ id: 'node.moveUp', label: '上移', icon: '↑', shortcut: 'Alt↑', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.exchangeSibling', { nodeId: targetId, direction: 'up' }) } })
      items.push({ id: 'node.moveDown', label: '下移', icon: '↓', shortcut: 'Alt↓', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.exchangeSibling', { nodeId: targetId, direction: 'down' }) } })
    }
    const kids = node?.children?.attached
    if (kids && kids.length > 0) {
      const collapsed = !!node?.attrs?.collapsed
      items.push({ id: 'node.collapse', label: collapsed ? '展开子树' : '折叠子树', icon: collapsed ? '▸' : '▾', shortcut: 'Space', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('collapse.toggle', { nodeId: targetId }) } })
    }
    items.push({ id: 'node.rename', label: '重命名', icon: '✎', shortcut: 'F2', action: ({ ctx }) => { ctx.executeCommand('topic.edit') } })
    if (st?.doc?.id !== c.targetId) {
      items.push({ id: 'node.delete', label: '删除', icon: '🗑', shortcut: 'Delete', action: ({ ctx, targetId }) => { if (targetId) ctx.executeCommand('topic.delete', { nodeId: targetId }) } })
    }
    return items
  },
  defaultOptions: { enabled: true },

  onCreate(ctx) {
    // ==================== topic.addChild ====================
    ctx.registerCommand<SheetState>('topic.addChild', (

      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId, title, extraAttrs } = parseArgs<{
        nodeId?: string; title?: string; extraAttrs?: Record<string, unknown>
      }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const targetNode = findInTree(sheetState.doc, targetId)
      // 概要主题也可加子题（Xmind：概要本体挂分支，子题续在其右）
      if (!targetNode || (targetNode.type !== 'topic' && targetNode.type !== 'summary')) return false

      if (!dispatch) return true

      const newId = generateId()
      const newNode = title
        ? { ...createEmptyTopic(newId), attrs: { title, attributeTitle: createAttributeTitleFromPlainText(title) } }
        : createEmptyTopic(newId)
      const finalNode = extraAttrs
        ? { ...newNode, attrs: { ...(newNode as NodeDesc).attrs, ...extraAttrs } }
        : newNode

      let tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(targetId, finalNode),
      ])

      // 自动选中新节点
      const newSel: SelectionState = { elements: [{ id: newId, type: 'topic' }] }
      tr = tr.setSelection(newSel)

      dispatch(tr)
      return true
    }, CMD_DOCS['topic.addChild'])

    // ==================== add_floating_topic ====================
    // 浮动主主题 = root 下带 attrs.position 的模型节点（与 drag detached 落位同语义）。
    // pre-add-floating 幽灵视图与 drop.ts 浮动分支的最终归宿，全部变更走 Transaction。

    ctx.registerCommand<SheetState>('add_floating_topic', (
      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { x, y, title, extraAttrs } = parseArgs<{
        x?: number; y?: number; title?: string; extraAttrs?: Record<string, unknown>
      }>(params) ?? {}
      if (!dispatch) return true

      const newId = generateId()
      const base = title
        ? { ...createEmptyTopic(newId), attrs: { title, attributeTitle: createAttributeTitleFromPlainText(title) } }
        : createEmptyTopic(newId)
      const node = {
        ...base,
        attrs: {
          ...(base as NodeDesc).attrs,
          position: { x: x ?? 0, y: y ?? 0 },
          ...(extraAttrs ?? {}),
        },
      }

      let tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(sheetState.doc.id, node as NodeDesc),
      ])
      tr = tr.setSelection({ elements: [{ id: newId, type: 'topic' }] })
      dispatch(tr)
      return true
    }, CMD_DOCS['add_floating_topic'])

    // ==================== topic.exchangeSibling ====================
    // SB EXCHANGE_SIBLING（Alt+方向）：同父子组内索引移动。
    // SB 实证方向映射：LEFT/UP=向组首，RIGHT/DOWN=向组尾。
    // ⚠️ map/unbalanced 的右半区(rightNumber)保护未接——遗留，见 docs/internals/07。

    ctx.registerCommand<SheetState>('topic.exchangeSibling', (
      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId, direction } = parseArgs<{
        nodeId?: string; direction?: 'up' | 'down' | 'left' | 'right'
      }>(params) ?? {}
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId || !dispatch) return false

      const dir = (direction === 'down' || direction === 'right') ? 'down' : 'up'

      // map 分侧保护：unbalanced 与 MapLayout.calcUnbalancedNumRight 同源
      // （attrs.numRight 优先，缺省 children>0 → 1）；balanced 的动态
      // rightNumber 只在 layout 层=命令算不出，由键位层实测注入
      // sideBoundary 参（2026-12-10 补口，遗留清账）
      const { sideBoundary: injected } = parseArgs<{ sideBoundary?: number }>(params) ?? {}
      let sideBoundary: number | undefined =
        typeof injected === 'number' && injected > 0 ? injected : undefined
      const rootAttrs = sheetState.doc.attrs ?? {}
      if (sideBoundary === undefined && rootAttrs.structureClass === 'org.xmind.ui.map.unbalanced') {
        const attached = sheetState.doc.children['attached'] ?? []
        const raw = rootAttrs.numRight
        sideBoundary = (typeof raw === 'number' && raw >= 0 && !Number.isNaN(raw))
          ? raw
          : (attached.length > 0 ? 1 : 0)
      }

      const t = new Transform(sheetState.doc).exchangeSibling(targetId, dir, { sideBoundary })
      if (t.steps.length === 0) return false
      dispatch(Transaction.fromTransform(t))
      return true
    }, CMD_DOCS['topic.exchangeSibling'])

    // ==================== topic.addSibling ====================
    ctx.registerCommand<SheetState>('topic.addSibling', (

      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId, title } = parseArgs<{ nodeId?: string; title?: string }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode || !isTopicNode(targetNode)) return false

      // 根节点不能添加同级
      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      if (!dispatch) return true

      const newId = generateId()
      const newNode = title
        ? { ...createEmptyTopic(newId), attrs: { title, attributeTitle: createAttributeTitleFromPlainText(title) } }
        : createEmptyTopic(newId)

      // 在父节点的 attached 中，插入到目标节点之后
      const index = getAttachedIndex(parent, targetId)
      let tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(parent.id, newNode, index + 1),
      ])

      // 自动选中新节点
      tr = tr.setSelection({ elements: [{ id: newId, type: 'topic' }] })

      dispatch(tr)
      return true
    }, CMD_DOCS['topic.addSibling'])

    // ==================== topic.addSiblingBefore ====================
    ctx.registerCommand<SheetState>('topic.addSiblingBefore', (

      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId, title } = parseArgs<{ nodeId?: string; title?: string }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode || !isTopicNode(targetNode)) return false

      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      if (!dispatch) return true

      const newId = generateId()
      const newNode = title
        ? { ...createEmptyTopic(newId), attrs: { title, attributeTitle: createAttributeTitleFromPlainText(title) } }
        : createEmptyTopic(newId)

      // 在父节点的 attached 中，插入到目标节点之前
      const index = getAttachedIndex(parent, targetId)
      let tr = new Transaction(sheetState.doc, [
        new InsertNodeStep(parent.id, newNode, Math.max(0, index)),
      ])

      tr = tr.setSelection({ elements: [{ id: newId, type: 'topic' }] })

      dispatch(tr)
      return true
    }, CMD_DOCS['topic.addSiblingBefore'])

    // ==================== topic.delete ====================
    // ==================== topic.addParent（Mod-Enter） ====================
    // 给选中主题套一层新父题：Remove + Insert 两步原子（undo 一步还原），随后进改名编辑
    ctx.registerCommand<SheetState>('topic.addParent', (

      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode || !isTopicNode(targetNode)) return false

      // 中心主题（doc 根）本身不允许加父题；一级子题可以（= 拆出新主分支，Xmind 行为）
      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      const attached = getAttachedChildren(parent)
      const index = attached.findIndex(c => c.id === targetId)
      if (index < 0) return false

      if (!dispatch) return true

      const newId = generateId()
      const parentTitle = '父主题'
      const newParent: NodeDesc = {
        ...createEmptyTopic(newId),
        attrs: { title: parentTitle, attributeTitle: createAttributeTitleFromPlainText(parentTitle) },
        children: { attached: [targetNode] },
      }
      let tr = new Transaction(sheetState.doc, [
        new RemoveNodeStep(targetId),
        new InsertNodeStep(parent.id, newParent, index),
      ])
      tr = tr.setSelection({ elements: [{ id: newId, type: 'topic' }] })
      dispatch(tr)
      // Xmind 行为：插完直接改名（edit:start 属 edit-bridge 事件域，不在本扩展 Events 类型内）
      ctx.emit('edit:start', { nodeId: newId, node: newParent })
      return true
    }, CMD_DOCS['topic.addParent'])

    ctx.registerCommand<SheetState>('topic.delete', (

      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      const { nodeId, promoteChildren } = parseArgs<{ nodeId?: string; promoteChildren?: boolean }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode || !isTopicNode(targetNode)) return false

      // 根节点不能删除
      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      if (!dispatch) return true

      // promoteChildren（Mod-Delete）：只删本题、子题上移——原子快照 Step，undo 无子题双引用
      const kids = targetNode.children['attached'] ?? []
      const usePromote = promoteChildren && kids.length > 0
      // 显式传父 id + 槽键：dirty 分析据此标父（兄弟 boundary/summary 联动），
      // 且 invert 无需运行时定位即回原位
      const delKey = (parent.children['attached'] ?? []).some(c => c.id === targetId) ? 'attached'
        : (parent.children['detached'] ?? []).some(c => c.id === targetId) ? 'detached' : undefined
      let tr = new Transaction(sheetState.doc, usePromote
        ? [new RemoveNodePromoteChildrenStep(targetId)]
        : [new RemoveNodeStep(targetId, parent.id, undefined, delKey)])

      // 选中父节点
      tr = tr.setSelection({ elements: [{ id: parent.id, type: 'topic' }] })

      dispatch(tr)
      return true
    }, CMD_DOCS['topic.delete'])

    // ==================== navigation.up ====================
    ctx.registerCommand<SheetState>('navigation.up', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const targetId = getSelectedNodeId(sheetState)
      if (!targetId) return rootFallbackSelect(sheetState.doc, dispatch)

      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      const attached = getAttachedChildren(parent)
      const index = attached.findIndex(c => c.id === targetId)
      if (index <= 0) {
        // 已经是第一个或不存在，尝试选中父节点
        if (dispatch && parent.id !== sheetState.doc.id) {
          let tr = new Transaction(sheetState.doc, [])
          tr = tr.setSelection({ elements: [{ id: parent.id, type: 'topic' }] })
          dispatch(tr)
        }
        return true
      }

      if (dispatch) {
        const prevId = attached[index - 1].id
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements: [{ id: prevId, type: 'topic' }] })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['navigation.up'])

    // ==================== navigation.down ====================
    ctx.registerCommand<SheetState>('navigation.down', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const targetId = getSelectedNodeId(sheetState)
      if (!targetId) return rootFallbackSelect(sheetState.doc, dispatch)

      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false

      const attached = getAttachedChildren(parent)
      const index = attached.findIndex(c => c.id === targetId)
      if (index < 0 || index >= attached.length - 1) {
        // 已经是最后一个，尝试选中父节点
        if (dispatch && parent.id !== sheetState.doc.id) {
          let tr = new Transaction(sheetState.doc, [])
          tr = tr.setSelection({ elements: [{ id: parent.id, type: 'topic' }] })
          dispatch(tr)
        }
        return true
      }

      if (dispatch) {
        const nextId = attached[index + 1].id
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements: [{ id: nextId, type: 'topic' }] })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['navigation.down'])

    // ==================== navigation.left ====================
    ctx.registerCommand<SheetState>('navigation.left', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const targetId = getSelectedNodeId(sheetState)
      if (!targetId) return rootFallbackSelect(sheetState.doc, dispatch)

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode) return false

      const attached = getAttachedChildren(targetNode)
      if (attached.length > 0 && !targetNode.attrs?.collapsed) {
        // 有子节点且未折叠 → 选中第一个子节点
        if (dispatch) {
          let tr = new Transaction(sheetState.doc, [])
          tr = tr.setSelection({ elements: [{ id: attached[0].id, type: 'topic' }] })
          dispatch(tr)
        }
      } else {
        // 无子节点或已折叠 → 选中父节点
        const parent = findParent(sheetState.doc, targetId)
        if (parent && dispatch) {
          let tr = new Transaction(sheetState.doc, [])
          tr = tr.setSelection({ elements: [{ id: parent.id, type: 'topic' }] })
          dispatch(tr)
        }
      }
      return true
    }, CMD_DOCS['navigation.left'])

    // ==================== navigation.right ====================
    ctx.registerCommand<SheetState>('navigation.right', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const targetId = getSelectedNodeId(sheetState)
      if (!targetId) return rootFallbackSelect(sheetState.doc, dispatch)

      const targetNode = findInTree(sheetState.doc, targetId)
      if (!targetNode) return false

      const attached = getAttachedChildren(targetNode)
      if (attached.length > 0 && !targetNode.attrs?.collapsed) {
        // 有子节点且未折叠 → 选中第一个子节点
        if (dispatch) {
          let tr = new Transaction(sheetState.doc, [])
          tr = tr.setSelection({ elements: [{ id: attached[0].id, type: 'topic' }] })
          dispatch(tr)
        }
      } else if (attached.length > 0 && targetNode.attrs?.collapsed) {
        // 有子节点但已折叠 → 展开
        ctx.executeCommand('collapse.expand', { nodeId: targetId })
      }
      return true
    }, CMD_DOCS['navigation.right'])

    // ==================== selection.extendUp ====================
    ctx.registerCommand<SheetState>('selection.extendUp', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const currentIds = getSelectedNodeIds(sheetState)
      if (currentIds.length === 0) return false

      const lastId = currentIds[currentIds.length - 1]
      const parent = findParent(sheetState.doc, lastId)
      if (!parent) return false

      const attached = getAttachedChildren(parent)
      const index = attached.findIndex(c => c.id === lastId)
      if (index <= 0) return false

      const prevId = attached[index - 1].id
      if (currentIds.includes(prevId)) return false

      if (dispatch) {
        const elements: SelectionElement[] = [...currentIds, prevId].map(id => ({ id, type: 'topic' as const }))
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['selection.extendUp'])

    // ==================== selection.extendDown ====================
    ctx.registerCommand<SheetState>('selection.extendDown', (

      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const currentIds = getSelectedNodeIds(sheetState)
      if (currentIds.length === 0) return false

      const lastId = currentIds[currentIds.length - 1]
      const parent = findParent(sheetState.doc, lastId)
      if (!parent) return false

      const attached = getAttachedChildren(parent)
      const index = attached.findIndex(c => c.id === lastId)
      if (index < 0 || index >= attached.length - 1) return false

      const nextId = attached[index + 1].id
      if (currentIds.includes(nextId)) return false

      if (dispatch) {
        const elements: SelectionElement[] = [...currentIds, nextId].map(id => ({ id, type: 'topic' as const }))
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['selection.extendDown'])

    // ==================== topic.duplicate（Vana Cmd+D） ====================
    ctx.registerCommand<SheetState>('topic.duplicate', (
      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      if (!dispatch) return true
      const p = parseArgs<{ nodeId?: string }>(params ?? {})
      const ids = p.nodeId ? [p.nodeId] : getSelectedNodeIds(sheetState)
      if (ids.length === 0) return false

      const reassignIds = (n: NodeDesc) => {
        (n as { id: string }).id = generateId()
        for (const list of Object.values(n.children ?? {})) {
          if (Array.isArray(list)) for (const c of list) reassignIds(c as NodeDesc)
        }
      }

      // Transform 不可变（append 返回新实例），必须链式收集
      let t = new Transform(sheetState.doc)
      let clones: string[] = []
      let offset = 0
      for (const id of ids) {
        if (id === sheetState.doc.id) continue // 根不可复制
        const node = findInTree(sheetState.doc, id)
        const parent = findParent(sheetState.doc, id)
        if (!node || !parent) continue
        const attached = getAttachedChildren(parent)
        const idx = attached.findIndex(c => c.id === id)
        if (idx < 0) continue
        const clone = structuredClone(node) as NodeDesc
        reassignIds(clone)
        t = t.insertNode(parent.id, idx + 1 + offset, clone)
        clones.push(clone.id)
        offset++
      }
      if (t.steps.length === 0) return false
      let tr = Transaction.fromTransform(t)
      if (clones.length > 0) {
        tr = tr.setSelection({ elements: clones.map(cid => ({ id: cid, type: 'topic' as const })) })
      }
      dispatch(tr)
      return true
    }, CMD_DOCS['topic.duplicate'])

    // ==================== topic.moveToPosition（Vana moveTopicToTop/Bottom） ====================
    ctx.registerCommand<SheetState>('topic.moveToPosition', (
      state,
      dispatch: ((tr: unknown) => void) | null,
      params?: unknown,
    ): boolean => {
      const sheetState = state
      if (!dispatch) return true
      const p = parseArgs<{ nodeId?: string; position?: 'first' | 'last' }>(params ?? {})
      const targetId = p.nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId || targetId === sheetState.doc.id) return false
      const parent = findParent(sheetState.doc, targetId)
      if (!parent) return false
      const attached = getAttachedChildren(parent)
      const idx = attached.findIndex(c => c.id === targetId)
      if (idx < 0) return false
      const target = p.position === 'last' ? attached.length - 1 : 0
      if (idx === target) return false
      // moveNode = 先删后插，索引按删除后数组计（transform.ts 实证）
      const t = new Transform(sheetState.doc).moveNode(targetId, parent.id, target)
      if (t.steps.length === 0) return false
      dispatch(Transaction.fromTransform(t))
      return true
    }, CMD_DOCS['topic.moveToPosition'])

    // ==================== selection.extendLeft / extendRight（Vana Shift+左右） ====================
    // 检索逻辑与 navigation.left/right 一致，区别：追加进选区不替换
    ctx.registerCommand<SheetState>('selection.extendLeft', (
      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const currentIds = getSelectedNodeIds(sheetState)
      if (currentIds.length === 0) return false
      const lastId = currentIds[currentIds.length - 1]
      const targetNode = findInTree(sheetState.doc, lastId)
      if (!targetNode) return false
      const attached = getAttachedChildren(targetNode)
      // 与 navigation.left 同检索：有子未折叠→首子；否则→父
      let addId: string | null = null
      if (attached.length > 0 && !targetNode.attrs?.collapsed) {
        addId = attached[0].id
      } else {
        addId = findParent(sheetState.doc, lastId)?.id ?? null
      }
      if (!addId || currentIds.includes(addId)) return false
      if (dispatch) {
        const elements: SelectionElement[] = [...currentIds, addId].map(id => ({ id, type: 'topic' as const }))
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['selection.extendLeft'])

    ctx.registerCommand<SheetState>('selection.extendRight', (
      state,
      dispatch: ((tr: unknown) => void) | null,
    ): boolean => {
      const sheetState = state
      const currentIds = getSelectedNodeIds(sheetState)
      if (currentIds.length === 0) return false
      const lastId = currentIds[currentIds.length - 1]
      const targetNode = findInTree(sheetState.doc, lastId)
      if (!targetNode) return false
      const attached = getAttachedChildren(targetNode)
      let addId: string | null = null
      if (attached.length > 0 && !targetNode.attrs?.collapsed) {
        addId = attached[0].id
      }
      if (!addId || currentIds.includes(addId)) return false
      if (dispatch) {
        const elements: SelectionElement[] = [...currentIds, addId].map(id => ({ id, type: 'topic' as const }))
        let tr = new Transaction(sheetState.doc, [])
        tr = tr.setSelection({ elements })
        dispatch(tr)
      }
      return true
    }, CMD_DOCS['selection.extendRight'])

    // ==================== file.save ====================
    ctx.registerCommand<SheetState>('file.save', (
      _state,
      _dispatch,
    ): boolean => {
      // 发出保存事件（由应用层处理）
      ctx.emit('file:save')
      return true
    }, CMD_DOCS['file.save'])
  },
})
