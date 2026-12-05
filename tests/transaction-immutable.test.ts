import { describe, expect, it } from 'vitest'
import { Transaction } from '../packages/state/src/transaction'

/* eslint-disable @typescript-eslint/no-explicit-any */
function makeDoc(): any {
  const topic = (id: string, title: string): any => ({
    id, type: 'topic', attrs: { title },
    children: { attached: [], summary: [], boundary: [], callout: [] },
  })
  const boundary: any = {
    id: 'bd-1', type: 'boundary',
    attrs: { title: '外框要点', range: { start: 0, end: 1 } },
    children: { attached: [], summary: [], boundary: [], callout: [] },
  }
  return {
    id: 'root', type: 'sheet', attrs: {},
    children: {
      attached: [topic('t1', '一'), topic('t2', '二')],
      summary: [], boundary: [boundary], callout: [],
    },
  }
}

describe('Transaction 不可变语义（setAttrs 返回值必须接住）', () => {
  it('丢返回值的调用不产生任何变更（不可变语义锁定）', () => {
    const doc = makeDoc()
    const tr = new Transaction(doc)
    tr.setAttrs('bd-1', { title: '改后标题' })
    const anyTr = tr as unknown as { steps: unknown[] }
    console.log('丢返回值 steps =', anyTr.steps?.length)
    expect(anyTr.steps.length).toBe(0) // 调用方必须链接接住返回值，否则是空事务
  })

  it('链式正确写法：boundary slot title 更新且原 doc 不可变', () => {
    const doc = makeDoc()
    const tr = new Transaction(doc).setAttrs('bd-1', { title: '改后标题' })
    expect((tr as unknown as { steps: unknown[] }).steps.length).toBe(1)
    const out = (tr as unknown as { doc: any }).doc
    expect(out.children.boundary[0].attrs.title).toBe('改后标题')
    expect(doc.children.boundary[0].attrs.title).toBe('外框要点')
  })
})
