// 多步事务反转回归：移动=单 tr [Remove, InsertNode]，undo 必须整组回原
// （半反转=节点悬空消失，e2e undo 断言翻车根因对质）
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { InsertNodeStep, RemoveNodeStep, Transaction } from '@tomind/state'

function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'root', attrs: {},
    children: { attached: [
      { id: 'AAA', type: 'topic', attrs: { title: 'AAA' }, children: {} },
      { id: 'BBB', type: 'topic', attrs: { title: 'BBB' }, children: { attached: [
        { id: 'B1', type: 'topic', attrs: { title: 'B1' }, children: {} },
      ] } },
    ] },
  } as unknown as NodeDesc
}

const titles = (n: NodeDesc | null | undefined): string[] =>
  ((n?.children?.attached ?? []) as readonly NodeDesc[]).map((c) => String(c.attrs.title))

const byId = (n: NodeDesc, id: string): NodeDesc | null => {
  if (n.id === id) return n
  for (const slot of Object.values(n.children ?? {})) {
    for (const c of Array.isArray(slot) ? slot : []) {
      const r = byId(c as NodeDesc, id)
      if (r) return r
    }
  }
  return null
}

describe('移动事务整体反转', () => {
  it('undo 一步=回原位（非半反转悬空）', () => {
    const doc = makeDoc()
    const aaa = (doc.children!.attached as readonly NodeDesc[])[0]
    const tr = new Transaction(doc, [
      new RemoveNodeStep('AAA'),
      new InsertNodeStep('BBB', aaa, undefined, 'attached'),
    ])
    expect(tr.docChanged).toBe(true)
    const after = tr.doc
    expect(titles(after)).toEqual(['BBB'])
    expect(titles(byId(after, 'BBB'))).toEqual(['B1', 'AAA'])

    const undoTr = tr.invert(after)
    expect(undoTr.docChanged).toBe(true)
    expect(titles(undoTr.doc)).toEqual(['AAA', 'BBB'])
    expect(titles(byId(undoTr.doc, 'BBB'))).toEqual(['B1'])
  })

  it('缝隙插位（显式 index）反转同样整组回原', () => {
    const doc = makeDoc()
    const aaa = (doc.children!.attached as readonly NodeDesc[])[0]
    // AAA 挂进 BBB 的 B1 之前（index=0）
    const tr = new Transaction(doc, [
      new RemoveNodeStep('AAA'),
      new InsertNodeStep('BBB', aaa, 0, 'attached'),
    ])
    expect(tr.docChanged).toBe(true)
    expect(titles(byId(tr.doc, 'BBB'))).toEqual(['AAA', 'B1'])
    const back = tr.invert(tr.doc)
    expect(titles(back.doc)).toEqual(['AAA', 'BBB'])
    expect(titles(byId(back.doc, 'BBB'))).toEqual(['B1'])
  })

  it('detach 浮动化（Remove+Insert-detached）undo 整组回附树原位', () => {
    const doc = makeDoc()
    const aaa = (doc.children!.attached as readonly NodeDesc[])[0]
    const floater = { ...aaa, attrs: { ...aaa.attrs, position: { x: 800, y: 600 } } }
    const tr = new Transaction(doc, [
      new RemoveNodeStep('AAA'),
      new InsertNodeStep('root', floater, undefined, 'detached'),
    ])
    expect(tr.docChanged).toBe(true)
    expect(titles(tr.doc)).toEqual(['BBB'])
    expect((tr.doc.children!.detached as readonly NodeDesc[]).map((d) => d.id)).toEqual(['AAA'])
    const back = tr.invert(tr.doc)
    expect(titles(back.doc)).toEqual(['AAA', 'BBB'])
    expect((back.doc.children!.detached as readonly NodeDesc[]).length).toBe(0)
    // 回插的是原 attached 版（无 position 残留）
    const restored = (back.doc.children!.attached as readonly NodeDesc[])[0]
    expect(restored.attrs.position).toBeUndefined()
  })
})
