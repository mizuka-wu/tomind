// @vitest-environment node
/**
 * 导出插件 Node 通道锁：headless（零 DOM）下 markdown/opml/freeplane/tree 直出，
 * image 无 leafer 宿主时优雅返回 null。导出是插件能力，不依赖任何 UI。
 */
import { describe, expect, it } from 'vitest'
import type { NodeDesc } from '@tomind/schema'
import { HeadlessEditor } from '@tomind/starter-headless'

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
    attrs: { title: '中心主题' },
    children: { attached: [leaf('c1', '子题一'), leaf('c2', '子题二')], detached: [], callout: [], summary: [], label: [], image: [], marker: [], note: [] },
  } as unknown as NodeDesc
}

describe('ExportExtension Node 通道', () => {
  it('markdown 直出层级文本', () => {
    const t = new HeadlessEditor({ doc: makeDoc() })
    const md = t.query<string>('export.markdown')
    expect(md).toBeTruthy()
    expect(md!).toContain('中心主题')
    expect(md!).toContain('子题一')
    expect(md!).toContain('子题二')
  })

  it('opml 输出 XML 含全部主题', () => {
    const t = new HeadlessEditor({ doc: makeDoc() })
    const xml = t.query<string>('export.opml')
    expect(xml).toContain('<?xml')
    expect(xml).toContain('outline')
    expect(xml).toContain('子题二')
  })

  it('freeplane(FreeMind) XML 直出', () => {
    const t = new HeadlessEditor({ doc: makeDoc() })
    const xml = t.query<string>('export.freeplane')
    expect(xml).toContain('<node')
    expect(xml).toContain('中心主题')
  })

  it('tree 通道给结构化 ModelNode（宿主自行序列化）', () => {
    const t = new HeadlessEditor({ doc: makeDoc() })
    const tree = t.query<{ root: { title: string; children: unknown[] } }>('export.tree')
    expect(tree?.root.title).toBe('中心主题')
    expect(tree?.root.children).toHaveLength(2)
  })

  it('image 无 leafer 宿主时优雅 null（不炸）', async () => {
    const t = new HeadlessEditor({ doc: makeDoc() })
    const img = await t.query<Promise<string> | null>('export.image', { format: 'png', scale: 3 })
    expect(img ?? null).toBe(null)
  })
})
