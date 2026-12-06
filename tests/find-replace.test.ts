// @vitest-environment node
/** 查找替换命令锁：单题替换 / 全图批量单事务 / 忽略大小写 / 富文本展平 / undo */
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { HeadlessEditor } from '@tomind/starter-headless'

function node(id: string, title: string, extraAttrs: Record<string, unknown> = {}): NodeDesc {
  return {
    id, type: 'topic', attrs: { title, ...extraAttrs },
    children: { attached: [], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}
function makeDoc(): NodeDesc {
  return {
    id: 'root', type: 'topic', attrs: { title: '传感器 Sensor 汇总' },
    children: {
      attached: [
        node('c1', '温度SENSOR甲'),
        node('c2', '压力sensor乙'),
        node('c3', '无关题'),
      ],
      detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [],
    },
  } as unknown as NodeDesc
}
const titleOf = (wb: HeadlessEditor, id: string) => {
  const doc = wb.getDoc()
  let hit: any = null
  const walk = (n: any) => {
    if (hit || !n) return
    if (n.id === id) { hit = n.attrs; return }
    for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
  }
  walk(doc)
  return hit?.title as string
}

describe('topic.replaceText / topic.replaceAll', () => {
  it('单题替换忽略大小写，只动一题；undo 还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.replaceText', { query: 'sensor', replacement: 'SENSOR_X' })).toBe(true)
    expect(titleOf(wb, 'c1')).toBe('温度SENSOR_X甲')
    expect(titleOf(wb, 'c2')).toBe('压力sensor乙') // 未选中不动
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(titleOf(wb, 'c1')).toBe('温度SENSOR甲')
  })

  it('无命中/无 query 拒绝；替换为空 = 删除片段', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c3' })).toBe(true)
    expect(wb.executeCommand('topic.replaceText', { query: 'sensor' })).toBe(false)
    expect(wb.executeCommand('topic.replaceText', {})).toBe(false)
    expect(wb.executeCommand('topic.replaceText', { nodeId: 'c3', query: '无关', replacement: '' })).toBe(true)
    expect(titleOf(wb, 'c3')).toBe('题')
  })

  it('replaceAll 全图命中（含 root）一批 undo 一步', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('topic.replaceAll', { query: 'SENSOR', replacement: 'S' })).toBe(true)
    expect(titleOf(wb, 'root')).toBe('传感器 S 汇总')
    expect(titleOf(wb, 'c1')).toBe('温度S甲')
    expect(titleOf(wb, 'c2')).toBe('压力S乙')
    expect(titleOf(wb, 'c3')).toBe('无关题')
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(titleOf(wb, 'c1')).toBe('温度SENSOR甲')
    expect(wb.executeCommand('topic.replaceAll', { query: '不存在词' })).toBe(false)
  })

  it('富文本标题替换后展平为纯文本（desc 已注明）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.applyTextStyle', { mark: 'bold' })).toBe(true)
    expect(wb.executeCommand('topic.replaceText', { query: '甲', replacement: '丙' })).toBe(true)
    expect(titleOf(wb, 'c1')).toBe('温度SENSOR丙')
    const doc = wb.getDoc()
    const unit = (doc.children.attached as any[]).find(c => c.id === 'c1').attrs.attributeTitle[0]
    expect(unit['fo:font-weight']).toBeUndefined()
  })
})
