/**
 * boundary 模型层语义（SB/xmind 同源）：
 * boundary 节点写 parent 的 children.boundary 独立槽 + attrs.rangeStart/rangeEnd。
 */
import { describe, it, expect } from 'vitest'
import { Transaction, InsertNodeStep, RemoveNodeStep, UpdateNodeStep } from '@tomind/state'
import type { NodeDesc } from '@tomind/schema'

function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'root', attrs: {},
    children: { attached: [
      { id: 'central', type: 'topic', attrs: {}, children: { attached: [
        { id: 'm1', type: 'topic', attrs: { title: 'A' }, children: {} },
        { id: 'm2', type: 'topic', attrs: { title: 'B' }, children: {} },
        { id: 'm3', type: 'topic', attrs: { title: 'C' }, children: {} },
      ] } },
    ] },
  } as unknown as NodeDesc
}

function boundaryNode(id = 'b1'): NodeDesc {
  return {
    id, type: 'boundary',
    attrs: { label: '', rangeStart: 0, rangeEnd: 1 },
    children: {},
  } as unknown as NodeDesc
}

const slot = (doc: NodeDesc, parentId: string, key: string): readonly NodeDesc[] => {
  const find = (n: NodeDesc): NodeDesc | null =>
    n.id === parentId ? n : Object.values(n.children ?? {}).flat().reduce<NodeDesc | null>((a, c) => a ?? find(c), null)
  return (find(doc)?.children?.[key] ?? []) as readonly NodeDesc[]
}

describe('children 槽位插入/删除（InsertNodeStep childKey）', () => {
  it('boundary 节点写入 children.boundary 独立槽，attached 不受污染', () => {
    const doc = makeDoc()
    const tr = new Transaction(doc, [new InsertNodeStep('central', boundaryNode(), undefined, 'boundary')])
    expect(slot(tr.doc, 'central', 'boundary').map(c => c.id)).toEqual(['b1'])
    expect(slot(tr.doc, 'central', 'attached').map(c => c.id)).toEqual(['m1', 'm2', 'm3'])
  })

  it('默认 childKey 仍写 attached（向后兼容）', () => {
    const doc = makeDoc()
    const t: NodeDesc = { id: 'x', type: 'topic', attrs: {}, children: {} }
    const tr = new Transaction(doc, [new InsertNodeStep('central', t, 1)])
    expect(slot(tr.doc, 'central', 'attached').map(c => c.id)).toEqual(['m1', 'x', 'm2', 'm3'])
  })

  it('remove boundary 节点后 undo 回原槽（invert 保 key）', () => {
    const doc0 = new Transaction(makeDoc(), [
      new InsertNodeStep('central', boundaryNode('bx'), undefined, 'boundary'),
    ]).doc
    const rm = new Transaction(doc0, [new RemoveNodeStep('bx')])
    expect(slot(rm.doc, 'central', 'boundary').length).toBe(0)

    // invert 回滚：应回到 boundary 槽而不是掉进 attached
    const undoSteps = rm.steps.map((s) => s.invert())
    let restored = rm.doc
    for (const s of undoSteps) restored = s.apply(restored)
    expect(slot(restored, 'central', 'boundary').map(c => c.id)).toEqual(['bx'])
    expect(slot(restored, 'central', 'attached').map(c => c.id)).toEqual(['m1', 'm2', 'm3'])
  })
})

describe('boundary range 属性更新', () => {
  it('UpdateNodeStep 改 rangeStart/rangeEnd 且可反转', () => {
    const doc0 = new Transaction(makeDoc(), [
      new InsertNodeStep('central', boundaryNode('br'), undefined, 'boundary'),
    ]).doc
    const step = new UpdateNodeStep('br', { rangeStart: 1, rangeEnd: 2 }, { rangeStart: 0, rangeEnd: 1 })
    const next = step.apply(doc0)
    const find = (n: NodeDesc): NodeDesc | null =>
      n.id === 'br' ? n : Object.values(n.children ?? {}).flat().reduce<NodeDesc | null>((a, c) => a ?? find(c), null)
    expect(find(next)?.attrs.rangeStart).toBe(1)
    const back = step.invert().apply(next)
    expect(find(back)?.attrs.rangeEnd).toBe(1)
  })
})
