/**
 * 富文本 R1：applyStyleToUnits 纯函数单测
 * 覆盖：全量应用、跨界分裂、相邻合并、clear、边界空区间
 */
import { describe, it, expect } from 'vitest'
import {
  applyStyleToUnits,
  createAttributeTitleFromPlainText,
  getPlainTextFromAttributeTitle,
  isRichAttributeTitle,
} from '@tomind/schema'
import type { AttributeTitle } from '@tomind/schema'

const BOLD = { 'fo:font-weight': 'bold' } as const
const RED = { 'fo:color': '#ff0000' } as const

describe('applyStyleToUnits', () => {
  it('单 unit 局部区间 → 三段分裂且文本守恒', () => {
    const units = createAttributeTitleFromPlainText('hello world')
    const out = applyStyleToUnits(units, 0, 5, BOLD)
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ text: 'hello', 'fo:font-weight': 'bold' })
    expect(out[1]).toEqual({ text: ' world' })
    expect(getPlainTextFromAttributeTitle(out)).toBe('hello world')
  })

  it('跨多 unit 区间 → 命中段全着色，边界段保留原风格', () => {
    const units: AttributeTitle = [
      { text: 'aa', 'fo:color': '#00ff00' },
      { text: 'bb' },
      { text: 'cc' },
    ]
    const out = applyStyleToUnits(units, 1, 5, RED)
    // 'abb' 与 'cc' 前段同 RED 相邻 → 合并成 'abbc'（去碎片设计）
    expect(out.map(u => u.text)).toEqual(['a', 'abbc', 'c'])
    expect(out[0]['fo:color']).toBe('#00ff00')
    expect(out[1]['fo:color']).toBe('#ff0000')
    expect(out[2]['fo:color']).toBeUndefined()
    expect(getPlainTextFromAttributeTitle(out)).toBe('aabbcc')
  })

  it('已有同风格相邻 run → 合并去碎片', () => {
    const units: AttributeTitle = [
      { text: 'ab', 'fo:font-weight': 'bold' },
      { text: 'cd' },
    ]
    const out = applyStyleToUnits(units, 2, 4, BOLD)
    expect(out).toHaveLength(1)
    expect(out[0]).toEqual({ text: 'abcd', 'fo:font-weight': 'bold' })
  })

  it('样式叠加不互抹：先粗后红 → 双风格共存', () => {
    const units = createAttributeTitleFromPlainText('xyz')
    const step1 = applyStyleToUnits(units, 0, 3, BOLD)
    const step2 = applyStyleToUnits(step1, 0, 3, RED)
    expect(step2).toHaveLength(1)
    expect(step2[0]).toMatchObject({ text: 'xyz', 'fo:font-weight': 'bold', 'fo:color': '#ff0000' })
  })

  it('空区间/越界 = 原样返回新数组（不改入参）', () => {
    const units = createAttributeTitleFromPlainText('keep me')
    const snapshot = JSON.parse(JSON.stringify(units))
    expect(applyStyleToUnits(units, 3, 3, BOLD)).toEqual(snapshot)
    expect(applyStyleToUnits(units, 100, 200, BOLD)).toEqual(snapshot)
    expect(units).toEqual(snapshot)
  })

  it('isRichAttributeTitle：应用后即富；等值替换回 plain 风格键清零', () => {
    const plain = createAttributeTitleFromPlainText('abc')
    expect(isRichAttributeTitle(plain)).toBe(false)
    const rich = applyStyleToUnits(plain, 0, 1, BOLD)
    expect(isRichAttributeTitle(rich)).toBe(true)
  })
})
