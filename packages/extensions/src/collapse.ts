/**
 * CollapseExtension — 折叠/展开扩展
 *
 * 折叠状态存储在 node.attrs.collapsed。
 * 折叠后子节点不参与布局计算和渲染。
 *
 * 命令：
 * - collapse.toggle: 切换节点折叠状态
 * - collapse.expand: 展开节点
 * - collapse.collapse: 折叠节点
 * - collapse.expandAll: 展开所有
 * - collapse.collapseAll: 折叠所有
 */

import { createExtension, parseArgs, UpdateNodeStep, Transaction } from '@tomind/core'
import type { SheetState, NodeDesc, ExtensionContext } from '@tomind/core'

// ==================== 命令文档（AI/HTTP 面说明的一手来源） ====================

import type { CommandMeta } from '@tomind/core'

const CMD_DOCS: Record<string, CommandMeta> = {
  'collapse.toggle': { desc: '翻转目标节点折叠状态', args: { nodeId: 'string?' } },
  'collapse.expand': { desc: '展开目标节点子树', args: { nodeId: 'string?' } },
  'collapse.collapse': { desc: '折叠目标节点子树', args: { nodeId: 'string?' } },
  'collapse.expandAll': { desc: '展开全树' },
  'collapse.collapseAll': { desc: '折叠全树（根的一层子节点全折）' },
  'collapse.toLevel': { desc: '折叠到第 N 层（Vana 真值：锚=选中主题为相对层 0 的子树，<N 层展开、=N 层折叠、>N 层不动，toggle 式）', args: { level: 'number 1-9', nodeId: 'string? — 锚点主题，缺省用当前选中' } },
  'collapse.branchOnly': { desc: '仅显示选中主题所在支（收起链外所有带子兄弟支）' },
}

// ==================== Options ====================

export interface CollapseOptions extends Record<string, unknown> {
  enabled?: boolean
}

// ==================== 工具函数 ====================

function getSelectedNodeId(state: SheetState): string | null {
  return state.selection.elements[0]?.id ?? null
}

/** 深拷贝 doc 并对指定节点执行 mutation */
function cloneAndMutate(doc: NodeDesc, nodeId: string, fn: (node: NodeDesc) => void): NodeDesc {
  const clone = structuredClone(doc)
  function walk(node: NodeDesc): boolean {
    if (node.id === nodeId) { fn(node); return true }
    for (const children of Object.values(node.children ?? {})) {
      if (!Array.isArray(children)) continue
      for (const child of children) {
        if (walk(child)) return true
      }
    }
    return false
  }
  walk(clone)
  return clone
}

/** 收集所有需要更新 collapsed 属性的节点信息 */
function collectCollapsedUpdates(node: NodeDesc, collapsed: boolean): Array<{ nodeId: string; oldCollapsed: unknown }> {
  const updates: Array<{ nodeId: string; oldCollapsed: unknown }> = []
  
  function walk(n: NodeDesc) {
    // 只收集需要变更的节点（当前值与目标值不同）
    if (n.attrs?.collapsed !== collapsed) {
      updates.push({ nodeId: n.id, oldCollapsed: n.attrs?.collapsed })
    }
    if (n.children) {
      for (const children of Object.values(n.children)) {
        if (Array.isArray(children)) {
          for (const child of children) {
            walk(child)
          }
        }
      }
    }
  }
  
  walk(node)
  return updates
}

// ==================== Extension ====================

export const CollapseExtension = createExtension<CollapseOptions>({
  name: 'collapse',
  type: 'extension',
  defaultOptions: { enabled: true },

  onCreate(ctx: ExtensionContext<any, any>) {
    // collapse.toggle — 切换折叠状态
    ctx.registerCommand<SheetState>('collapse.toggle', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      const targetId = nodeId ?? getSelectedNodeId(sheetState)
      if (!targetId) return false

      const node = sheetState.doc.id === targetId
        ? sheetState.doc
        : findInTree(sheetState.doc, targetId)
      if (!node) return false

      const newCollapsed = !node.attrs?.collapsed
      const oldAttrs = { collapsed: node.attrs?.collapsed }
      let tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(targetId, { collapsed: newCollapsed }, oldAttrs),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['collapse.toggle'])

    // collapse.expand — 展开节点
    ctx.registerCommand<SheetState>('collapse.expand', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      if (!nodeId) return false

      const node = findInTree(sheetState.doc, nodeId)
      const oldAttrs = { collapsed: node?.attrs?.collapsed }
      let tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(nodeId, { collapsed: false }, oldAttrs ?? {}),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['collapse.expand'])

    // collapse.collapse — 折叠节点
    ctx.registerCommand<SheetState>('collapse.collapse', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const sheetState = state
      const { nodeId } = parseArgs<{ nodeId?: string }>(params)
      if (!nodeId) return false

      const collapseNode = findInTree(sheetState.doc, nodeId)
      const collapseOldAttrs = { collapsed: collapseNode?.attrs?.collapsed }
      let tr = new Transaction(sheetState.doc, [
        new UpdateNodeStep(nodeId, { collapsed: true }, collapseOldAttrs ?? {}),
      ])

      dispatch(tr)
      return true
    }, CMD_DOCS['collapse.collapse'])

    // collapse.toLevel — 折叠到第 N 层（Vana toggleBranchLevelOne..Nine）
    // 深度计法同 XMind：中央题=1；第 N 层带子节点者置 collapsed=true，更深层不动
    // collapse.toLevel — 折叠到第 N 层（Vana foldBranchLevelN 真值，renderer/8420.js wie/AR 逆向）：
    // 锚=选中主题（相对层 0，多选取并）；相对层 <N 展开、==N 折叠、>N 不动 —— toggle 式行为
    ctx.registerCommand<SheetState>('collapse.toLevel', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const { level, nodeId } = parseArgs<{ level?: number; nodeId?: string }>(params)
      if (typeof level !== 'number' || level < 1) return false
      const doc = state.doc
      if (!doc) return false
      const anchors = nodeId
        ? [nodeId]
        : state.selection.elements.filter(e => e.type === 'topic').map(e => e.id)
      if (anchors.length === 0) return false
      const steps: UpdateNodeStep[] = []
      // 同一节点被多锚覆盖以最后写为准（Vana reduce 同构），Map 保序去重
      const wanted = new Map<string, { collapsed: boolean; node: NodeDesc }>()
      for (const id of anchors) {
        const anchor = id === doc.id ? doc : findInTree(doc, id)
        if (!anchor) continue
        const walk = (n: NodeDesc, depth: number) => {
          if (depth === level) {
            wanted.set(n.id, { collapsed: true, node: n })
            return // 比 N 深的不动
          }
          wanted.set(n.id, { collapsed: false, node: n }) // 中间层展开
          for (const c of (n.children?.attached ?? []) as NodeDesc[]) walk(c, depth + 1)
        }
        for (const c of (anchor.children?.attached ?? []) as NodeDesc[]) walk(c, 1)
      }
      for (const [id, { collapsed, node }] of wanted) {
        if (id === doc.id) continue // 根永不折叠
        const cur = node.attrs?.collapsed === true
        if (cur === collapsed) continue
        if (collapsed && ((node.children?.attached ?? []) as NodeDesc[]).length === 0) continue
        steps.push(new UpdateNodeStep(id, { collapsed }, { collapsed: node.attrs?.collapsed }))
      }
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps))
      return true
    }, CMD_DOCS['collapse.toLevel'])

    ctx.registerCommand<SheetState>('collapse.branchOnly', (state, dispatch: ((tr: unknown) => void) | null, params?: unknown) => {
      if (!dispatch) return true
      const doc = state.doc
      if (!doc) return false
      const p = parseArgs<{ nodeIds?: string[] }>(params)
      const selIds = p?.nodeIds?.length
        ? p.nodeIds
        : state.selection.elements.map(e => e.id)
      if (selIds.length === 0) return false
      // 祖先链标签集合（node + 其全部祖先）
      const keep = new Set<string>()
      for (const id of selIds) {
        const chain: string[] = []
        const collect = (n: NodeDesc, trail: string[]): boolean => {
          if (n.id === id) { chain.push(...trail, n.id); return true }
          for (const c of (n.children?.attached ?? []) as NodeDesc[]) {
            if (collect(c, [...trail, n.id])) return true
          }
          return false
        }
        if (collect(doc, [])) for (const k of chain) keep.add(k)
      }
      if (keep.size === 0) return false
      const steps: UpdateNodeStep[] = []
      const walk = (node: NodeDesc) => {
        for (const c of (node.children?.attached ?? []) as NodeDesc[]) {
          if (keep.has(c.id)) { walk(c); continue }
          const hasKids = ((c.children?.attached ?? []) as NodeDesc[]).length > 0
          if (hasKids && c.attrs?.collapsed !== true) {
            steps.push(new UpdateNodeStep(c.id, { collapsed: true }, { collapsed: c.attrs?.collapsed }))
          }
        }
      }
      walk(doc)
      if (steps.length === 0) return false
      dispatch(new Transaction(doc, steps))
      return true
    }, CMD_DOCS['collapse.branchOnly'])

    // collapse.expandAll — 展开所有
    ctx.registerCommand<SheetState>('collapse.expandAll', (state, dispatch: ((tr: unknown) => void) | null) => {
      if (!dispatch) return true
      const sheetState = state
      
      // 收集所有需要展开的节点
      const updates = collectCollapsedUpdates(sheetState.doc, false)
      if (updates.length === 0) return true
      
      // 为每个节点创建 UpdateNodeStep
      const steps = updates.map(({ nodeId, oldCollapsed }) => 
        new UpdateNodeStep(nodeId, { collapsed: false }, { collapsed: oldCollapsed })
      )
      
      // 通过 append 正确追踪变更
      const tr = Transaction.empty(sheetState.doc).append(...steps)
      dispatch(tr)
      return true
    }, CMD_DOCS['collapse.expandAll'])

    // collapse.collapseAll — 折叠所有
    ctx.registerCommand<SheetState>('collapse.collapseAll', (state, dispatch: ((tr: unknown) => void) | null) => {
      if (!dispatch) return true
      const sheetState = state
      
      // 收集所有需要折叠的节点
      const updates = collectCollapsedUpdates(sheetState.doc, true)
      if (updates.length === 0) return true
      
      // 为每个节点创建 UpdateNodeStep
      const steps = updates.map(({ nodeId, oldCollapsed }) => 
        new UpdateNodeStep(nodeId, { collapsed: true }, { collapsed: oldCollapsed })
      )
      
      // 通过 append 正确追踪变更
      const tr = Transaction.empty(sheetState.doc).append(...steps)
      dispatch(tr)
      return true
    }, CMD_DOCS['collapse.collapseAll'])
  },
})

// ==================== 工具函数（外部用） ====================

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
