/**
 * 富文本同构枢纽守门：measureNodeTitle 的富路径与老 measureTextSize 纯串路径
 * 在单一字号下必须逐像素等值（cap/换行/行高/ratio 全语义同源）。
 */
import { describe, it, expect } from 'vitest'
import { measureNodeTitle, measureTextSize } from '@tomind/layout'
import type { LayoutOptions } from '@tomind/layout'
import type { NodeDesc } from '@tomind/schema'

const measureText = (t: string, font: string) => {
  const m = /(\d+(?:\.\d+)?)px/.exec(font)
  const fs = m ? parseFloat(m[1]) : 14
  return t.length * fs
}
const opts = {
  measureText,
  maxTitleWidth: 60,
  lineHeight: 1.34,
} as unknown as LayoutOptions

const nodeOf = (title: unknown, fontSize = 14): NodeDesc =>
  ({
    type: 'topic', id: 'n1',
    attrs: Array.isArray(title)
      ? { attributeTitle: title, title: title.map((u: { text?: string }) => u.text ?? '').join(''), fontSize }
      : { title, fontSize },
  }) as unknown as NodeDesc

describe('measureNodeTitle 同构性', () => {
  const samples = [
    '短',
    'english short',
    '这是一段足够长的中文标题用来触发换行逻辑测试',
    '带\n换行的\n标题',
    '标点边界测试，逗号后面很长很长的一段内容',
    '',
  ]
  for (const s of samples) {
    it(`纯串 vs 单字号 unit 等值：${JSON.stringify(s.slice(0, 10))}`, () => {
      const plain = measureNodeTitle(nodeOf(s), opts)
      // 带无害 color 键强制走富路径（不影响宽度），验证换行/行高语义同源
      const unit = measureNodeTitle(nodeOf([{ text: s, 'fo:color': '#000' }]), opts)
      expect(unit).toEqual(plain)
    })
    it(`vs measureTextSize 直测等值：${JSON.stringify(s.slice(0, 10))}`, () => {
      const viaNode = measureNodeTitle(nodeOf(s), opts)
      const direct = measureTextSize(s, 14, opts, undefined, 'normal', 'normal')
      expect(viaNode).toEqual(direct)
    })
  }

  it('混排字号：富路径按各 run 字号累计（大字号更宽更高）', () => {
    const rich = measureNodeTitle(
      nodeOf([{ text: '大', 'fo:font-size': '30' }, { text: '小' }]), opts,
    )
    const plain = measureNodeTitle(nodeOf('大小'), opts)
    expect(rich.width).toBeGreaterThan(plain.width)
    expect(rich.height).toBeGreaterThanOrEqual(plain.height)
  })
})
