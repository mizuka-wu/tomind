// @vitest-environment node
/**
 * B 批样式组行为锁：选中态直打 / 大小写 / 字号步进 / 预设样式（Vana "Edit Text & Style" 真值）
 * 全部多选单事务 undo 一步；编辑态富文本在 s12 e2e 锁
 */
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
      attached: [node('c1', 'hello world'), node('c2', 'second one'), node('c3', 'third')],
      detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [],
    },
  } as unknown as NodeDesc
}

const attrsOf = (wb: HeadlessEditor, id: string) => {
  const doc = wb.getDoc()
  const n = (doc.children.attached as NodeDesc[]).find(c => c.id === id)!
  return n.attrs as Record<string, any>
}
const unit0 = (wb: HeadlessEditor, id: string): Record<string, any> => {
  const at = attrsOf(wb, id).attributeTitle
  const u = Array.isArray(at) ? at[0] : at
  return (u ?? {}) as Record<string, any>
}

describe('topic.applyTextStyle（选中态直打）', () => {
  it('Cmd+B 语义：选中主题整标题加粗，多选一批，undo 一步全还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('selection.add', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('topic.applyTextStyle', { mark: 'bold' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:font-weight']).toBe('bold')
    expect(unit0(wb, 'c2')['fo:font-weight']).toBe('bold')
    expect(unit0(wb, 'c3')['fo:font-weight']).toBeUndefined()
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(unit0(wb, 'c1')['fo:font-weight']).toBeUndefined()
  })

  it('on=false 移除；underline/strikethrough 走 text-decoration', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.applyTextStyle', { mark: 'underline' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:text-decoration']).toBe('underline')
    expect(wb.executeCommand('topic.applyTextStyle', { mark: 'underline', on: false })).toBe(true)
    expect(unit0(wb, 'c1')['fo:text-decoration']).toBe('none')
  })

  it('未知 mark 拒绝', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.applyTextStyle', { mark: 'rainbow' })).toBe(false)
  })
})

describe('topic.changeCase / changeFontSize', () => {
  it('uppercase / capitalize 写回 plain；undo 还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.changeCase', { case: 'uppercase' })).toBe(true)
    expect(attrsOf(wb, 'c1').title).toBe('HELLO WORLD')
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(attrsOf(wb, 'c1').title).toBe('hello world')
    expect(wb.executeCommand('topic.changeCase', { case: 'capitalize' })).toBe(true)
    expect(attrsOf(wb, 'c1').title).toBe('Hello World')
    expect(wb.executeCommand('topic.changeCase', { case: 'bogus' })).toBe(false)
  })

  it('字号步进：默认基 14 +2；到上限幂等 false', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.changeFontSize', {})).toBe(true)
    expect(Number(unit0(wb, 'c1')['fo:font-size'])).toBe(16)
    for (let i = 0; i < 40; i++) wb.executeCommand('topic.changeFontSize', {})
    expect(Number(unit0(wb, 'c1')['fo:font-size'])).toBe(72)
    expect(wb.executeCommand('topic.changeFontSize', {})).toBe(false) // 封顶无变化
    expect(wb.executeCommand('topic.changeFontSize', { delta: -100 })).toBe(true)
    expect(Number(unit0(wb, 'c1')['fo:font-size'])).toBe(10) // 地板
  })
})

describe('topic.applyPresetStyle（Shift+Alt+1/2/3）', () => {
  it('veryImportant 红+粗；重按撤销该族；换 important 直接覆盖色', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.applyPresetStyle', { preset: 'veryImportant' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:color']).toBe('#F5222D')
    expect(unit0(wb, 'c1')['fo:font-weight']).toBe('bold')
    expect(wb.executeCommand('topic.applyPresetStyle', { preset: 'veryImportant' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:font-weight']).toBe('normal') // 撤销族
    expect(wb.executeCommand('topic.applyPresetStyle', { preset: 'important' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:color']).toBe('#FA8C16')
    expect(wb.executeCommand('topic.applyPresetStyle', { preset: 'crossOut' })).toBe(true)
    expect(unit0(wb, 'c1')['fo:text-decoration']).toBe('line-through')
  })

  it('未知 preset 拒绝', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.applyPresetStyle', { preset: 'gold' })).toBe(false)
  })
})
