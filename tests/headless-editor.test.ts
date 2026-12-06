// @vitest-environment node
/**
 * headless 命令面底线证明：纯 node 环境（无 jsdom、无 DOM、无 leafer）
 * 命令执行 + undo 等价编辑器行为。这是「数据与渲染分离」铁律的回归锁。
 */
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { setLogSink } from '@tomind/log'
import { HeadlessEditor, createDataExtensions } from '@tomind/starter-headless'
setLogSink((lv, sc, ac, d) => { if (lv === 'error') console.error('[LOG]', sc + ':' + ac, (d as any)?.err, String((d as any)?.err?.stack ?? (d as any)?.stack ?? '').split('\n').slice(0,6).join(' <- ')) })

function leaf(id: string, title: string): NodeDesc {
  return {
    id, type: 'topic', attrs: { title },
    children: { attached: [], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}

function makeDoc(): NodeDesc {
  return {
    id: 'root',
    type: 'topic',
    attrs: { title: '中心主题', structureClass: 'logicRight' },
    children: { attached: [leaf('c1', '子题一'), leaf('c2', '子题二')], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}

describe('@tomind/starter-headless HeadlessEditor 命令面', () => {
  it('无 DOM 装配扩展并枚举命令目录', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    const cmds = wb.listCommands()
    for (const must of ['topic.addChild', 'topic.delete', 'boundary.add', 'boundary.updateRange', 'node.setStyle', 'history.undo', 'topic.addFree']) {
      expect(cmds, `缺命令 ${must}`).toContain(must)
    }
  })

  it('命令文档：注册即编目——所有命令带中文 meta，AI 面零中央目录', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    const docs = wb.getCommandDocs()
    const missing = Object.entries(docs).filter(([, d]) => d.desc.includes('未编目')).map(([n]) => n)
    expect(missing, '这些命令注册处缺 meta').toEqual([])
    expect(docs['topic.addChild'].desc).toContain('子主题')
    expect(docs['topic.addChild'].args.nodeId).toContain('string')
    expect(docs['history.undo'].returns).toContain('doc')
  })

  it('topic.addChild → doc 变化；history.undo 一步还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('topic.addChild', { nodeId: 'c1', title: '孙题' })).toBe(true)
    const after = wb.getDoc().children.attached[0]
    expect(after.children.attached.length).toBe(1)
    expect(after.children.attached[0].attrs.title).toBe('孙题')
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(wb.getDoc().children.attached[0].children.attached.length).toBe(0)
  })

  it('node.setStyle 写 attrs.style 嵌套（渲染 resolution 层1 同源键）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('node.setStyle', { nodeId: 'c1', style: { fillColor: '#00ff00' } })).toBe(true)
    const style = (wb.getDoc().children.attached[0].attrs as Record<string, unknown>).style as Record<string, unknown>
    expect(style.fillColor).toBe('#00ff00')
  })

  it('boundary.add：独立槽 +1，undo 移除', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('boundary.add', { nodeId: 'c1' })).toBe(true)
    expect(wb.getDoc().children.boundary.length).toBe(1)
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(wb.getDoc().children.boundary.length).toBe(0)
  })
})
