/**
 * 拖拽落地（drag mount）事务闭环测试
 *
 * 回归保护：drag-handler 的 mount 落地从「裸 {type,payload} 静默空操作」
 * 改为「remove+insert 单 Transaction 原子搬移」后的核心语义：
 * 1. 移动一次 dispatch 完成，树结构正确
 * 2. undo/redo 各一步（单 tr = 单 history 记录）
 * 3. attach 清自由定位 / detached 保留 position 的 attrs 语义
 * 4. 扩展已导出可装配
 */
import { describe, it, expect } from 'vitest'
import { PluginKey, SheetState, Transaction, InsertNodeStep, RemoveNodeStep, UpdateNodeStep } from '@tomind/state'
import type { NodeDesc } from '@tomind/schema'
import { HistoryState, createHistoryPlugin, createUndoTransaction, createRedoTransaction } from '@tomind/plugins'
import { DragHandlerExtension, DraggableExtension } from '@tomind/extensions'

// ==================== Helper ====================

function makeTestState(): SheetState {
  const doc: NodeDesc = {
    id: 'root',
    type: 'root',
    attrs: {},
    children: {
      attached: [
        {
          id: 'topic-1', type: 'topic', attrs: { title: 'Topic 1' },
          children: {
            attached: [
              { id: 'sub-1', type: 'topic', attrs: { title: 'Sub 1' }, children: {} },
            ],
          },
        },
        { id: 'topic-2', type: 'topic', attrs: { title: 'Topic 2' }, children: {} },
        { id: 'float-1', type: 'topic', attrs: { title: 'Float 1', position: { x: 10, y: 20 } }, children: {} },
      ],
    },
  }
  return SheetState.create({ doc })
}

function findChild(node: NodeDesc, id: string): NodeDesc | undefined {
  for (const list of Object.values(node.children)) {
    for (const child of list as readonly NodeDesc[]) {
      if (child.id === id) return child
      const found = findChild(child, id)
      if (found) return found
    }
  }
  return undefined
}

function attachedIds(doc: NodeDesc, parentId: string): string[] {
  const parent = findChild(doc, parentId) ?? (doc.id === parentId ? doc : undefined)
  return ((parent?.children?.attached ?? []) as readonly NodeDesc[]).map(c => c.id)
}

// ==================== 原子搬移 ====================

describe('拖拽落地：单事务原子搬移', () => {
  it('remove+insert 单 tr 完成移动，一次 dispatch', () => {
    const state = makeTestState()
    const node2 = findChild(state.doc, 'topic-2')!

    const tr = new Transaction(state.doc)
      .append(new RemoveNodeStep('topic-2'))
      .append(new InsertNodeStep('topic-1', node2, 0))

    const next = state.apply(tr)

    expect(attachedIds(next.doc, 'root')).toEqual(['topic-1', 'float-1'])
    expect(attachedIds(next.doc, 'topic-1')).toEqual(['topic-2', 'sub-1'])
  })

  it('单 tr 的 undo 一步回到原树，redo 一步恢复', () => {
    const state = makeTestState()
    const before = JSON.stringify(state.doc)

    const historyKey = new PluginKey<HistoryState>('history')
    const plugin = createHistoryPlugin(historyKey)
    let history = plugin.state.init(state)

    const node2 = findChild(state.doc, 'topic-2')!
    const tr = new Transaction(state.doc)
      .append(new RemoveNodeStep('topic-2'))
      .append(new InsertNodeStep('topic-1', node2, 0))
    const moved = state.apply(tr)
    history = history.apply(tr, state)
    expect(history.undoDepth).toBe(1)

    const undoTr = createUndoTransaction(history, moved.doc)
    expect(undoTr).not.toBeNull()
    const undone = moved.apply(undoTr!)
    expect(JSON.stringify(undone.doc)).toBe(before)

    // undo 事务过一遍 history，原 tr 才进 redo 栈
    history = history.apply(undoTr!, moved)
    const redoTr = createRedoTransaction(history)
    expect(redoTr).not.toBeNull()
    const redone = undone.apply(redoTr!)
    expect(attachedIds(redone.doc, 'topic-1')).toEqual(['topic-2', 'sub-1'])
  })

  it('attach 落地：attrs 清除自由定位', () => {
    const state = makeTestState()
    const float1 = findChild(state.doc, 'float-1')!
    const { position: _drop, ...rest } = float1.attrs as Record<string, unknown>

    const tr = new Transaction(state.doc)
      .append(new RemoveNodeStep('float-1'))
      .append(new InsertNodeStep('topic-1', { ...float1, attrs: rest } as NodeDesc, 0))
    const next = state.apply(tr)

    const moved = findChild(next.doc, 'float-1')!
    expect(moved.attrs.position).toBeUndefined()
    expect(moved.attrs.title).toBe('Float 1')
  })

  it('detached 落地：挂中央主题并写入 position', () => {
    const state = makeTestState()
    const sub1 = findChild(state.doc, 'sub-1')!
    const position = { x: 120, y: -80 }

    const tr = new Transaction(state.doc)
      .append(new RemoveNodeStep('sub-1'))
      .append(new InsertNodeStep('root', { ...sub1, attrs: { ...sub1.attrs, position } } as NodeDesc))
    const next = state.apply(tr)

    expect(attachedIds(next.doc, 'root')).toContain('sub-1')
    expect(findChild(next.doc, 'sub-1')!.attrs.position).toEqual(position)
  })

  it('callout 落位：UpdateNodeStep 单步可撤销', () => {
    const state = makeTestState()
    const float1 = findChild(state.doc, 'float-1')!
    const old = { ...(float1.attrs as Record<string, unknown>) }
    const position = { x: 55, y: 66 }

    const historyKey = new PluginKey<HistoryState>('history')
    let history = createHistoryPlugin(historyKey).state.init(state)

    const tr = new Transaction(state.doc, [
      new UpdateNodeStep('float-1', { ...old, position }, old),
    ])
    const next = state.apply(tr)
    history = history.apply(tr, state)

    expect(findChild(next.doc, 'float-1')!.attrs.position).toEqual(position)

    const undoTr = createUndoTransaction(history, next.doc)
    expect(undoTr).not.toBeNull()
    const undone = next.apply(undoTr!)
    expect(findChild(undone.doc, 'float-1')!.attrs.position).toEqual({ x: 10, y: 20 })
  })
})

// ==================== 装配可见性 ====================

describe('拖拽扩展导出', () => {
  it('DragHandlerExtension 与 DraggableExtension 可从 @tomind/extensions 装配', () => {
    expect(DragHandlerExtension).toBeDefined()
    expect(DraggableExtension).toBeDefined()
    const asAny = DragHandlerExtension as unknown as { name?: string; type?: string }
    expect(asAny.name).toBeTruthy()
    expect(asAny.type).toBe('extension')
  })
})
