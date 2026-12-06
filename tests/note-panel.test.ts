// @vitest-environment node
/** note.set 语义锁：双通道写入 / 空删 / 多选单事务 / undo */
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { HeadlessEditor } from '@tomind/starter-headless'

function node(id: string, title: string): NodeDesc {
  return {
    id, type: 'topic', attrs: { title },
    children: { attached: [], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}
function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'topic', attrs: { title: '中心主题' },
    children: {
      attached: [node('c1', '甲'), node('c2', '乙'), node('c3', '丙')],
      detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [],
    },
  } as unknown as NodeDesc
}
const attrsOf = (wb: HeadlessEditor, id: string) => {
  const doc = wb.getDoc()
  return ((doc.children.attached as NodeDesc[]).find(c => c.id === id)!.attrs) as Record<string, any>
}

describe('历史栈纯度（PM docChanged 语义）', () => {
  it('命令 → 选区切换 → 单次 undo 仍还原（选区不入栈，无幽灵组）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('note.set', { note: '甲' })).toBe(true)
    expect(wb.executeCommand('selection.select', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('selection.select', { nodeId: 'root' })).toBe(true)
    expect(wb.executeCommand('history.undo')).toBe(true) // 一步直达，不被选区组吃掉
    const n1 = ((wb.getDoc().children.attached as NodeDesc[]).find(c => c.id === 'c1')!.attrs) as Record<string, any>
    expect(n1.note ?? null).toBeNull()
  })

  it('删题 promoteChildren 也计入 docChanged 可 undo', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    const childCount = () => (wb.getDoc().children.attached as NodeDesc[]).length
    const n0 = childCount()
    expect(wb.executeCommand('topic.delete', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(childCount()).toBe(n0)
  })
})

describe('note.set', () => {
  it('写 plain+html 双通道，undo 一步清', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('note.set', { note: '粗体词 普通', noteHtml: '<b>粗体词</b> 普通' })).toBe(true)
    expect(attrsOf(wb, 'c1').note).toBe('粗体词 普通')
    expect(attrsOf(wb, 'c1').noteHtml).toBe('<b>粗体词</b> 普通')
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(attrsOf(wb, 'c1').note ?? null).toBeNull()
  })

  it('空字符串 = 删除备注', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('note.set', { nodeId: 'c1', note: 'x', noteHtml: '<i>x</i>' })).toBe(true)
    expect(wb.executeCommand('note.set', { nodeId: 'c1', note: '', noteHtml: '' })).toBe(true)
    expect(attrsOf(wb, 'c1').note ?? null).toBeNull()
    expect(attrsOf(wb, 'c1').noteHtml ?? null).toBeNull()
  })

  it('多选一批单事务；无选中且无 nodeId 拒绝；无变化拒绝', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('note.set', { note: 'x' })).toBe(false) // 无选中
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('selection.add', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('note.set', { note: '共享备注' })).toBe(true)
    expect(attrsOf(wb, 'c1').note).toBe('共享备注')
    expect(attrsOf(wb, 'c2').note).toBe('共享备注')
    expect(attrsOf(wb, 'c3').note).toBeUndefined()
    expect(wb.executeCommand('note.set', { note: '共享备注' })).toBe(false) // 无变化
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(attrsOf(wb, 'c1').note ?? attrsOf(wb, 'c2').note ?? null).toBeNull()
  })
})
