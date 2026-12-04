/**
 * 模型层对齐测试（PM 原则：一切变更皆 doc 上的 Step/Transaction）
 *
 * 覆盖本轮新接通的路径所依赖的模型语义：
 * - exchangeSibling（SB Alt+方向）：组内索引移动、边界不动、单 tr 可撤销
 * - add_floating_topic：root 下带 position 的模型节点，undo 一步还原
 * - addChild extraAttrs 等价语义：title+attributeTitle 与 extraAttrs 合并进 attrs
 */
import { describe, it, expect } from 'vitest'
import { PluginKey, SheetState, Transaction, InsertNodeStep, RemoveNodeStep, Transform } from '@tomind/state'
import type { NodeDesc } from '@tomind/schema'
import { HistoryState, createHistoryPlugin, createUndoTransaction } from '@tomind/plugins'
import { createAttributeTitleFromPlainText } from '@tomind/core'

function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'root', attrs: {},
    children: { attached: [
      { id: 't1', type: 'topic', attrs: { title: 'One' }, children: {} },
      { id: 't2', type: 'topic', attrs: { title: 'Two' }, children: {} },
      { id: 't3', type: 'topic', attrs: { title: 'Three' }, children: {} },
    ] },
  } as unknown as NodeDesc
}

function attachedIds(doc: NodeDesc): string[] {
  return (doc.children['attached'] as readonly NodeDesc[]).map(c => c.id)
}

describe('exchangeSibling（模型层）', () => {
  it('down：组内索引后移一位', () => {
    const t = new Transform(makeDoc()).exchangeSibling('t2', 'down')
    expect(t.steps.length).toBeGreaterThan(0)
    expect(attachedIds(t.doc)).toEqual(['t1', 't3', 't2'])
  })

  it('up：组内索引前移一位', () => {
    const t = new Transform(makeDoc()).exchangeSibling('t2', 'up')
    expect(attachedIds(t.doc)).toEqual(['t2', 't1', 't3'])
  })

  it('组首 up / 组尾 down：不动（steps 空 → 命令层据此返回 false）', () => {
    expect(new Transform(makeDoc()).exchangeSibling('t1', 'up').steps.length).toBe(0)
    expect(new Transform(makeDoc()).exchangeSibling('t3', 'down').steps.length).toBe(0)
  })

  it('map 分侧保护（guard.sideBoundary）：跨侧移动被拒，同侧正常', () => {
    // b=1：右半区 [t1]，左半区 [t2,t3]
    const g = { sideBoundary: 1 }
    // 右半末项 down 跨侧 → 拒
    expect(new Transform(makeDoc()).exchangeSibling('t1', 'down', g).steps.length).toBe(0)
    // 左半首项 up 跨侧 → 拒
    expect(new Transform(makeDoc()).exchangeSibling('t2', 'up', g).steps.length).toBe(0)
    // 左半内部 down 正常
    expect(attachedIds(new Transform(makeDoc()).exchangeSibling('t2', 'down', g).doc))
      .toEqual(['t1', 't3', 't2'])
    // guard 越界值退化为无保护
    expect(new Transform(makeDoc()).exchangeSibling('t1', 'down', { sideBoundary: 0 }).steps.length)
      .toBeGreaterThan(0)
  })

  it('单 tr 撤销一步回原序', () => {
    const doc = makeDoc()
    const state = SheetState.create({ doc })
    let history = createHistoryPlugin(new PluginKey<HistoryState>('history')).state.init(state)

    const t = new Transform(doc).exchangeSibling('t1', 'down')
    const tr = Transaction.fromTransform(t)
    const moved = state.apply(tr)
    expect(attachedIds(moved.doc)).toEqual(['t2', 't1', 't3'])

    history = history.apply(tr, state)
    const undoTr = createUndoTransaction(history, moved.doc)
    expect(undoTr).not.toBeNull()
    expect(attachedIds(moved.apply(undoTr!).doc)).toEqual(['t1', 't2', 't3'])
  })
})

describe('add_floating_topic（模型层等价语义）', () => {
  it('浮动主主题 = root 子级 + attrs.position，undo 一步移除', () => {
    const doc = makeDoc()
    const state = SheetState.create({ doc })
    const position = { x: 220, y: -60 }
    const node: NodeDesc = {
      id: 'fl-1', type: 'topic',
      attrs: { title: 'Float', position },
      children: {},
    }

    let tr = new Transaction(doc, [new InsertNodeStep('root', node)])
    tr = tr.setSelection({ elements: [{ id: 'fl-1', type: 'topic' }] })
    const next = state.apply(tr)

    expect(attachedIds(next.doc)).toContain('fl-1')
    const inserted = (next.doc.children['attached'] as readonly NodeDesc[]).find(c => c.id === 'fl-1')!
    expect(inserted.attrs.position).toEqual(position)

    const history = createHistoryPlugin(new PluginKey<HistoryState>('history')).state.init(state).apply(tr, state)
    const undoTr = createUndoTransaction(history, next.doc)
    expect(undoTr).not.toBeNull()
    expect(attachedIds(next.apply(undoTr!).doc)).not.toContain('fl-1')
  })
})

describe('addChild extraAttrs 等价语义', () => {
  it('title→attributeTitle 与 extraAttrs（href/image）合并进 attrs', () => {
    const doc = makeDoc()
    const title = '拖入的图片.png'
    const extraAttrs = { image: { src: 'data:image/png;base64,xx' } }
    const newNode: NodeDesc = {
      id: 'new-1', type: 'topic',
      attrs: { title, attributeTitle: createAttributeTitleFromPlainText(title), ...extraAttrs },
      children: {},
    }
    const tr = new Transaction(doc, [new InsertNodeStep('t1', newNode)])
    const parent = (tr.doc.children['attached'] as readonly NodeDesc[]).find(c => c.id === 't1')!
    const child = (parent.children['attached'] as readonly NodeDesc[])[0]

    expect(child.attrs.title).toBe(title)
    expect(child.attrs.attributeTitle).toBeTruthy()
    expect(child.attrs.image).toEqual(extraAttrs.image)
    void RemoveNodeStep // step 类型引用占位（保持与产品代码同款导入面）
  })
})
