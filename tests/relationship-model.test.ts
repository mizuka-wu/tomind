/** relationship 模型语义：挂 root.children.relationship 独立槽（xmind 同源） */
import { describe, it, expect } from 'vitest'
import { Transaction, InsertNodeStep, RemoveNodeStep } from '@tomind/state'
import type { NodeDesc } from '@tomind/schema'

function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'root', attrs: {},
    children: { attached: [
      { id: 'central', type: 'topic', attrs: {}, children: { attached: [
        { id: 'm1', type: 'topic', attrs: { title: 'A' }, children: {} },
        { id: 'm2', type: 'topic', attrs: { title: 'B' }, children: {} },
      ] } },
    ] },
  } as unknown as NodeDesc
}

const rel = (id = 'r1'): NodeDesc => ({
  id, type: 'relationship',
  attrs: { title: '关联', sourceId: 'm1', targetId: 'm2' },
  children: {},
} as unknown as NodeDesc)

const slot = (doc: NodeDesc, key: string): readonly NodeDesc[] =>
  ((doc.children?.[key] ?? []) as readonly NodeDesc[])

describe('relationship 模型层', () => {
  it('add 写入 root 的 relationship 独立槽，attached 不污染', () => {
    const tr = new Transaction(makeDoc(), [new InsertNodeStep('root', rel(), undefined, 'relationship')])
    expect(slot(tr.doc, 'relationship').map(c => c.id)).toEqual(['r1'])
    expect(slot(tr.doc, 'attached').length).toBe(1)
  })

  it('remove 后 undo（invert）回 relationship 槽', () => {
    const doc0 = new Transaction(makeDoc(), [
      new InsertNodeStep('root', rel('rx'), undefined, 'relationship'),
    ]).doc
    const rm = new Transaction(doc0, [new RemoveNodeStep('rx')])
    expect(slot(rm.doc, 'relationship').length).toBe(0)
    let restored = rm.doc
    for (const s of rm.steps.map((s) => s.invert())) restored = s.apply(restored)
    expect(slot(restored, 'relationship').map(c => c.id)).toEqual(['rx'])
  })

  it('attrs 携带 sourceId/targetId（渲染层契约）', () => {
    const doc0 = new Transaction(makeDoc(), [
      new InsertNodeStep('root', rel(), undefined, 'relationship'),
    ]).doc
    const r = slot(doc0, 'relationship')[0]
    expect(r.attrs.sourceId).toBe('m1')
    expect(r.attrs.targetId).toBe('m2')
  })
})
