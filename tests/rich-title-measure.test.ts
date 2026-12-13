/**
 * 富文本标题统一测量 + boundary 动态标题带（F21 活体公式的守门人）
 */
import { describe, it, expect } from 'vitest'
import { computeBoundaryTitleBand, boundaryTitleText } from '@tomind/layout'
import { toTitleRuns, measureRichTitle } from '@tomind/layout'
import type { LayoutOptions } from '@tomind/layout'

// 确定性测量：宽度 = 字符数 × 该 font 的字号（CJK/ASCII 同宽，够测换行逻辑）
const opts: LayoutOptions = {
  horizontalGap: 30,
  verticalGap: 20,
  nodePadding: { top: 4, right: 10, bottom: 4, left: 10 },
  measureText: (t: string, font: string) => {
    const m = /(\d+(?:\.\d+)?)px/.exec(font)
    const fs = m ? parseFloat(m[1]) : 14
    return t.length * fs
  },
} as unknown as LayoutOptions

describe('computeBoundaryTitleBand', () => {
  it('空标题 → 全零', () => {
    const b = computeBoundaryTitleBand('', 100, { options: opts })
    expect(b.height).toBe(0)
    expect(b.lines).toHaveLength(0)
    expect(boundaryTitleText([{ text: 'a' }, { text: 'b' }])).toBe('ab')
  })

  it('F21 活体复刻：「内框」限宽 23 → 一字一行 2 行 → 2×18+10=46', () => {
    // coveredMax=53：53+GAP×2(20)−borderWidth2−28−20 = 23 < 14×2 → 两行
    const b = computeBoundaryTitleBand('内框', 53, { options: opts, borderWidth: 2 })
    expect(b.lines).toHaveLength(2)
    expect(b.lines.map((l) => l.runs.map((r) => r.text).join(''))).toEqual(['内', '框'])
    expect(b.height).toBe(2 * 18 + 10)
  })

  it('单行标题 = 18+10 = 28（旧常量对齐）', () => {
    const b = computeBoundaryTitleBand('框', 200, { options: opts })
    expect(b.height).toBe(28)
  })

  it('master 档：parent 主盒宽参与限宽', () => {
    // (44+200)+20−2−48 = 214 宽 → 长标题一行；不带 master 则 170
    const b = computeBoundaryTitleBand('x'.repeat(15), 200, {
      options: opts, isMaster: true, parentMainBoxWidth: 44,
    })
    expect(b.height).toBe(28)
    const narrow = computeBoundaryTitleBand('x'.repeat(15), 200, { options: opts })
    expect(narrow.lines.length).toBeGreaterThanOrEqual(1)
  })
})

describe('measureRichTitle / toTitleRuns', () => {
  it('string → 单 run 继承 base 字号', () => {
    const runs = toTitleRuns('abc', { fontSize: 14, fontFamily: 'PF' })
    expect(runs).toHaveLength(1)
    expect(runs[0].fontSize).toBe(14)
    expect(runs[0].fontFamily).toBe('PF')
  })

  it('富文本 unit 各自字号：混排行高取行内最大 floor(fs×1.34)', () => {
    const title = [{ text: 'ab', 'fo:font-size': '20' }, { text: 'cd' }]
    const size = measureRichTitle(title, { fontSize: 14, fontFamily: 'PF' }, 1000, (t, f) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(f)
      return t.length * (m ? parseFloat(m[1]) : 14)
    })
    expect(size.lines).toHaveLength(1)
    expect(size.height).toBe(Math.floor(20 * 1.34)) // 26（行内最大 20）
    expect(size.width).toBe(2 * 20 + 2 * 14) // 68
  })

  it('富文本跨 run 换行：宽口径按各 run 字号累加', () => {
    const title = [{ text: 'aaaa' }, { text: 'bbbb', 'fo:font-size': '30' }]
    const size = measureRichTitle(title, { fontSize: 10, fontFamily: 'PF' }, 100, (t, f) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(f)
      return t.length * (m ? parseFloat(m[1]) : 10)
    })
    // 行1: 'aaaa'=40 + 'bbb'=90 >100 → 断行；行2: 'b'×3=90
    expect(size.lines.length).toBeGreaterThanOrEqual(2)
  })

  it('纯字符串与旧 measureTextSize 行高同构：lines × floor(fs×1.34)', () => {
    const size = measureRichTitle('一二三四五', { fontSize: 14 }, 28, (t, f) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(f)
      return t.length * (m ? parseFloat(m[1]) : 14)
    })
    expect(size.lines.length).toBe(3) // 每行至多两字（28/14）：一二|三|四五
    expect(size.height).toBe(3 * Math.floor(14 * 1.34))
  })
})
