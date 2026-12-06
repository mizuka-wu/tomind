// @vitest-environment node
/**
 * Vana A 批行为锁：折叠族 / 副本 / 层内排序 / marker 直标 / 按类型全选 / 横向扩展选
 * 对表 XMind Vana main.js 加速器表的命令语义（键位联动在 s11 e2e 锁）
 */
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { HeadlessEditor } from '@tomind/starter-headless'
import { getShortcutFromEvent } from '@tomind/extensions'

function node(id: string, title: string, kids: NodeDesc[] = []): NodeDesc {
  return {
    id, type: 'topic', attrs: { title },
    children: { attached: kids, detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}

/** root: c1(c1a,c1b), c2(c2a), c3 */
function makeDoc(): NodeDesc {
  return {
    id: 'root',
    type: 'topic',
    attrs: { title: '中心主题', structureClass: 'logicRight' },
    children: {
      attached: [
        node('c1', '子一', [node('c1a', '孙一', [node('c1aa', '曾孙')]), node('c1b', '孙二')]),
        node('c2', '子二', [node('c2a', '孙三')]),
        node('c3', '子三'),
      ],
      detached: [node('f1', '自由题')],
      callout: [], summary: [], label: [], image: [], marker: [], note: [],
    },
  } as unknown as NodeDesc
}

const kidsOf = (n: NodeDesc) => n.children.attached as NodeDesc[]
const titles = (n: NodeDesc) => kidsOf(n).map(c => c.attrs.title)

describe('collapse.toLevel / branchOnly（Vana 真值语义）', () => {
  const find = (n: NodeDesc, id: string): NodeDesc =>
    id === n.id ? n : kidsOf(n).reduce((a: NodeDesc, c) => a ?? (c.id === id ? c : find(c, id)), null as any)

  it('锚=根 toLevel(1)：一层带子者折叠、叶子跳过、深层不动；undo 还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('collapse.toLevel', { level: 1, nodeId: 'root' })).toBe(true)
    const doc = wb.getDoc()
    expect(kidsOf(doc)[0].attrs.collapsed).toBe(true)             // c1 有子 → 折
    expect(kidsOf(doc)[1].attrs.collapsed).toBe(true)             // c2 有子 → 折
    expect(kidsOf(doc)[2].attrs.collapsed).toBeUndefined()        // c3 无子 → 跳过
    expect(find(doc, 'c1a').attrs.collapsed).toBeUndefined()      // 深层不碰
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(kidsOf(wb.getDoc())[0].attrs.collapsed).toBeUndefined()
  })

  it('锚=根 toLevel(2)：一层保持展开、二层带子者折叠', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('collapse.toLevel', { level: 2, nodeId: 'root' })).toBe(true)
    const doc = wb.getDoc()
    expect(find(doc, 'c1a').attrs.collapsed).toBe(true)   // 二层带子 → 折
    expect(find(doc, 'c1b').attrs.collapsed).toBeUndefined() // 二层叶 → 跳过
  })

  it('toggle 式：先折到 1 再展到 2，此前折叠的一层被展开（Vana 中间层展开语义）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('collapse.toLevel', { level: 1, nodeId: 'root' })).toBe(true)
    expect(kidsOf(wb.getDoc())[0].attrs.collapsed).toBe(true)
    expect(wb.executeCommand('collapse.toLevel', { level: 2, nodeId: 'root' })).toBe(true)
    const doc = wb.getDoc()
    expect(kidsOf(doc)[0].attrs.collapsed).toBeFalsy()      // 一层被展开
    expect(find(doc, 'c1a').attrs.collapsed).toBe(true)     // 折点下移到二层
  })

  it('锚=选中子题：只作用其子树（Vana AR 相对层）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('collapse.toLevel', { level: 1 })).toBe(true)
    const doc = wb.getDoc()
    expect(find(doc, 'c1a').attrs.collapsed).toBe(true)     // c1 的一层子带孙 → 折
    expect(kidsOf(doc)[1].attrs.collapsed).toBeUndefined()  // c2 别树不碰
  })

  it('超深层无目标返回 false（幂等）', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('collapse.toLevel', { level: 9, nodeId: 'root' })).toBe(false)
  })

  it('branchOnly：仅保选中链，链外带子兄弟支折叠；undo 还原', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1a' })).toBe(true)
    expect(wb.executeCommand('collapse.branchOnly')).toBe(true)
    const doc = wb.getDoc()
    expect(kidsOf(doc)[1].attrs.collapsed).toBe(true)   // c2 折
    expect(kidsOf(doc)[0].attrs.collapsed).toBeUndefined() // c1 链上不动
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(kidsOf(wb.getDoc())[1].attrs.collapsed).toBeUndefined()
  })
})

describe('topic.duplicate / moveToPosition', () => {
  it('duplicate：副本紧随其后、id 全新、子树完整、副本成为选中；undo 一步', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('topic.duplicate')).toBe(true)
    const doc = wb.getDoc()
    expect(titles(doc)).toEqual(['子一', '子一', '子二', '子三'])
    const dup = kidsOf(doc)[1]
    expect(dup.id).not.toBe('c1')
    expect(titles(dup)).toEqual(['孙一', '孙二'])
    expect(dup.children.attached[0].id).not.toBe('c1a') // 子树 id 全新生成
    const sel = ((wb.getState() as any)?.selection?.elements ?? []) as any[]
    expect(sel.map(e => e.id)).toContain(dup.id)
    expect(wb.executeCommand('history.undo')).toBe(true)
    expect(titles(wb.getDoc())).toEqual(['子一', '子二', '子三'])
  })

  it('moveToPosition last：末位为删除后数组尾；first 复原位', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('topic.moveToPosition', { nodeId: 'c1', position: 'last' })).toBe(true)
    expect(titles(wb.getDoc())).toEqual(['子二', '子三', '子一'])
    expect(wb.executeCommand('topic.moveToPosition', { nodeId: 'c1', position: 'first' })).toBe(true)
    expect(titles(wb.getDoc())).toEqual(['子一', '子二', '子三'])
    expect(wb.executeCommand('topic.moveToPosition', { nodeId: 'root', position: 'last' })).toBe(false)
  })
})

describe('marker.addPriority', () => {
  it('打 priority-3 → 换 4 同族替换 → 重复同键幂等 false；undo 清干净', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('marker.addPriority', { index: 3 })).toBe(true)
    let m = (wb.getDoc().children.attached[1].attrs as any).markers
    expect(m).toEqual([{ id: 'priority-3' }])
    expect(wb.executeCommand('marker.addPriority', { index: 4 })).toBe(true)
    m = (wb.getDoc().children.attached[1].attrs as any).markers
    expect(m).toEqual([{ id: 'priority-4' }])
    expect(wb.executeCommand('marker.addPriority', { index: 4 })).toBe(false) // 幂等
    expect(wb.executeCommand('history.undo')).toBe(true)
    m = (wb.getDoc().children.attached[1].attrs as any).markers
    expect(m).toEqual([{ id: 'priority-3' }])
  })

  it('越界 index 拒绝', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('marker.addPriority', { index: 8 })).toBe(false)
  })
})

describe('按类型全选族 + 横向扩展', () => {
  const els = (wb: HeadlessEditor) => (wb.getState() as any)?.selection?.elements ?? []
  const selIds = (wb: HeadlessEditor) => els(wb).map((e: any) => e.id).sort()
  const selTypes = (wb: HeadlessEditor) => els(wb).map((e: any) => e.type).sort()

  it('Sibling / SameLevel / Descendant / Floating', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('selection.selectAllSiblingTopics')).toBe(true)
    expect(selIds(wb)).toEqual(['c1', 'c2', 'c3'])

    expect(wb.executeCommand('selection.select', { nodeId: 'c1a' })).toBe(true)
    expect(wb.executeCommand('selection.selectAllSameLevelTopics')).toBe(true)
    expect(selIds(wb)).toEqual(['c1a', 'c1b', 'c2a']) // 同深度=3 全树

    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('selection.selectAllDescendantTopics')).toBe(true)
    expect(selIds(wb)).toEqual(['c1a', 'c1aa', 'c1b']) // c1a 现带子 c1aa

    expect(wb.executeCommand('selection.selectAllFloatingTopics')).toBe(true)
    expect(selIds(wb)).toEqual(['f1'])
  })

  it('Boundaries / SummaryTopics / Relationships：无元素返回 false', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.selectAllBoundaries')).toBe(false)
    expect(wb.executeCommand('selection.selectAllSummaryTopics')).toBe(false)
    expect(wb.executeCommand('selection.selectAllRelationships')).toBe(false)
    // 造一个外框后按类型全选，type 必须是原生 boundary
    expect(wb.executeCommand('boundary.add', { nodeId: 'c1' })).toBe(true)
    expect(wb.executeCommand('selection.selectAllBoundaries')).toBe(true)
    expect(selTypes(wb)).toEqual(['boundary'])
  })

  it('extendLeft/Right：追加不替换，重复扩展幂等 false', () => {
    const wb = new HeadlessEditor({ doc: makeDoc() })
    expect(wb.executeCommand('selection.select', { nodeId: 'c1' })).toBe(true)
    // extendRight：c1 有子未折 → 加首子 c1a；c1a 有子 → 再加 c1aa（同检索逻辑）
    expect(wb.executeCommand('selection.extendRight')).toBe(true)
    expect(selIds(wb)).toEqual(['c1', 'c1a'])
    expect(wb.executeCommand('selection.extendRight')).toBe(true)
    expect(selIds(wb)).toEqual(['c1', 'c1a', 'c1aa'])
    // 叶子无右向目标 → false
    expect(wb.executeCommand('selection.select', { nodeId: 'c3' })).toBe(true)
    expect(wb.executeCommand('selection.extendRight')).toBe(false)
    // extendLeft 同 navigation.left 检索：有子未折→首子；叶→父
    expect(wb.executeCommand('selection.select', { nodeId: 'c2' })).toBe(true)
    expect(wb.executeCommand('selection.extendLeft')).toBe(true)
    expect(selIds(wb)).toEqual(['c2', 'c2a'])
    expect(wb.executeCommand('selection.select', { nodeId: 'c3' })).toBe(true)
    expect(wb.executeCommand('selection.extendLeft')).toBe(true)
    expect(selIds(wb)).toEqual(['c3', 'root'])
  })
})

describe('getShortcutFromEvent 数字归一化（Mac Alt+数字出怪字符）', () => {
  it('Alt+Cmd+2（key=¡, code=Digit2）归一为 Mod-Alt-2（keymap 匹配序）', () => {
    const e = { metaKey: true, altKey: true, shiftKey: false, ctrlKey: false, code: 'Digit2', key: '¡', length: 1 }
    expect(getShortcutFromEvent(e as unknown as KeyboardEvent)).toBe('Mod-Alt-2')
  })

  it('Mod+/、Mod+;、Shift+Up 常规形态', () => {
    expect(getShortcutFromEvent({ metaKey: true, altKey: false, shiftKey: false, ctrlKey: false, code: 'Slash', key: '/' } as unknown as KeyboardEvent)).toBe('Mod-/')
    expect(getShortcutFromEvent({ metaKey: true, altKey: false, shiftKey: false, ctrlKey: false, code: 'Semicolon', key: ';' } as unknown as KeyboardEvent)).toBe('Mod-;')
    expect(getShortcutFromEvent({ metaKey: false, altKey: false, shiftKey: true, ctrlKey: false, code: 'ArrowDown', key: 'ArrowDown' } as unknown as KeyboardEvent)).toBe('Shift-Down')
  })
})
