/**
 * History 插件（对标 ProseMirror history）
 *
 * 管理 undo/redo 栈：
 * - 每次 dispatch 的 Transaction 自动入栈
 * - undo 弹出栈顶 Transaction，压入 redo 栈
 * - redo 弹出栈顶 Transaction，压入 undo 栈
 * - 新操作清空 redo 栈
 *
 * 设计原则：
 * - 不可变：所有操作返回新 HistoryState
 * - 事务合并：连续的小事务可合并为一个 undo 步骤
 * - 可配置：maxDepth（最大历史深度）、preserveItems（是否保留每步细节）
 */

import { Transaction } from '@tomind/state'
import type { SheetState, Plugin } from '@tomind/state'
import type { PluginKey } from '@tomind/state'
import { PluginState } from './plugin-state'

// ==================== HistoryState ====================

/**
 * History 状态
 */
export class HistoryState extends PluginState<HistoryState> {
  /** undo 栈（最近的在末尾） */
  readonly undoStack: readonly Transaction[]
  /** redo 栈（最近的在末尾） */
  readonly redoStack: readonly Transaction[]
  /** 最大历史深度 */
  readonly maxDepth: number

  constructor(
    undoStack: readonly Transaction[] = [],
    redoStack: readonly Transaction[] = [],
    maxDepth: number = 100
  ) {
    super()
    this.undoStack = undoStack
    this.redoStack = redoStack
    this.maxDepth = maxDepth
  }

  /**
   * 应用事务
   * - 普通事务：压入 undo 栈，清空 redo 栈
   * - undo 事务：undo 栈弹顶 → 压入 redo 栈（否则 redo 永远不可用、重复 undo）
   * - redo 事务：redo 栈弹顶 → 压回 undo 栈
   */
  apply(tr: Transaction, _state: SheetState): HistoryState {
    if (tr.getMeta('history') === 'undo') {
      if (this.undoStack.length === 0) return this
      const popped = this.undoStack[this.undoStack.length - 1]
      return new HistoryState(
        this.undoStack.slice(0, -1),
        [...this.redoStack, popped],
        this.maxDepth
      )
    }
    if (tr.getMeta('history') === 'redo') {
      if (this.redoStack.length === 0) return this
      const popped = this.redoStack[this.redoStack.length - 1]
      return new HistoryState(
        [...this.undoStack, popped],
        this.redoStack.slice(0, -1),
        this.maxDepth
      )
    }

    // 新操作入栈准入（PM 语义 docChanged，置于 undo/redo 分支之后以免误拦栈搬移）：
    // - meta history:false 显式豁免（viewport 命令 —— 滚轮缩放不应埋掉编辑历史）
    // - 非文档 tr 不入栈（PM：selection/viewport 变更 docChanged=false，undo 无意义；
    //   纯选区 tr 也带 setSelection step，steps.length 过滤挡不住——幽灵撤销组根源）
    if (tr.getMeta('history') === false) return this
    if (!tr.docChanged) return this

    // 新操作清空 redo 栈，压入 undo 栈
    const newUndoStack = [...this.undoStack, tr]
    
    // 限制深度
    const trimmedStack = newUndoStack.length > this.maxDepth
      ? newUndoStack.slice(newUndoStack.length - this.maxDepth)
      : newUndoStack

    return new HistoryState(trimmedStack, [], this.maxDepth)
  }

  /**
   * 是否可以 undo
   */
  get canUndo(): boolean {
    return this.undoStack.length > 0
  }

  /**
   * 是否可以 redo
   */
  get canRedo(): boolean {
    return this.redoStack.length > 0
  }

  /**
   * 获取 undo 深度
   */
  get undoDepth(): number {
    return this.undoStack.length
  }

  /**
   * 获取 redo 深度
   */
  get redoDepth(): number {
    return this.redoStack.length
  }
}

// ==================== HistoryPlugin ====================

/**
 * History 插件配置
 */
export interface HistoryConfig {
  /** 最大历史深度 */
  maxDepth?: number
}

/**
 * 创建 History 插件
 *
 * @example
 * ```typescript
 * const historyKey = new PluginKey<HistoryState>('history')
 * const historyPlugin = createHistoryPlugin(historyKey, { maxDepth: 50 })
 *
 * // 在 SheetEditor 中使用
 * const editor = new SheetEditor({ plugins: [historyPlugin], ... })
 *
 * // undo
 * const history = editor.field(historyKey)
 * if (history.canUndo) {
 *   const tr = history.undoStack[history.undoStack.length - 1]
 *   const undoTr = tr.invert(editor.state.doc).setMeta('history', 'undo')
 *   editor.dispatch(undoTr)
 * }
 * ```
 */
export function createHistoryPlugin(
  key: PluginKey<HistoryState>,
  config: HistoryConfig = {}
): Plugin<HistoryState> {
  return {
    key,
    state: {
      init: () => new HistoryState([], [], config.maxDepth),
      apply: (tr, value, state) => value.apply(tr, state),
    },
  }
}

/**
 * 创建 undo Transaction
 *
 * 从 undo 栈顶取出 Transaction，反转后标记为 undo
 */
export function createUndoTransaction(history: HistoryState, doc: import('@tomind/schema').NodeDesc): Transaction | null {
  if (!history.canUndo) return null
  
  const lastTr = history.undoStack[history.undoStack.length - 1]
  // Transaction.invert 自带重放（fromTransform 直通分支，doc 即反转后终态）；
  // 旧写法 new Transaction(doc, steps, docs) 会把 doc 停留在起点，undo 实际空操作。
  const inverted = lastTr.invert(doc)
  return inverted.setMeta('history', 'undo')
}

/**
 * 创建 redo Transaction
 *
 * 从 redo 栈顶取出 Transaction，重新执行后标记为 redo
 */
export function createRedoTransaction(history: HistoryState): Transaction | null {
  if (!history.canRedo) return null
  
  const lastTr = history.redoStack[history.redoStack.length - 1]
  return lastTr.setMeta('history', 'redo')
}
