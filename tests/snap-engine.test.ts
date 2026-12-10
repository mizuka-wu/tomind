/**
 * 引擎级单测：snap-guide 磁吸几何/门控纯函数（Vana 对拍语义锁）
 */
import { describe, it, expect } from 'vitest'
import {
  computeSnap, snapGuideVisuals, exitToward,
  findNodeWithSlot, collectSubtreeIds, guideEligible,
} from '../packages/extensions/src/snap-guide'
import type { SnapBox, SnapHit } from '../packages/extensions/src/snap-guide'

const box = (id: string, x: number, y: number, w = 100, h = 40): SnapBox =>
  ({ id, x, y, width: w, height: h })

describe('computeSnap（Vana IP/SP 语义）', () => {
  it('阈值内横轴磁吸：左缘差 5px → offset.x=-5 取最短', () => {
    const r = computeSnap(box('d', 105, 300), [box('t', 100, 100)])
    expect(r.offset.x).toBeCloseTo(-5)
    expect(r.offset.y).toBe(0)
    expect(r.hits.length).toBe(1)
    expect(r.hits[0]!.axis).toBe('x')
  })

  it('双轴合成：横纵各取最短一条', () => {
    const r = computeSnap(box('d', 103, 142), [box('t', 100, 100, 100, 40)])
    expect(r.offset.x).toBeCloseTo(-3)
    expect(r.offset.y).toBeCloseTo(-2)
    expect(r.hits.map(h => h.axis).sort()).toEqual(['x', 'y'])
  })

  it('阈值外不吸附', () => {
    const r = computeSnap(box('d', 115, 300), [box('t', 100, 100)])
    expect(r.offset).toEqual({ x: 0, y: 0 })
    expect(r.hits).toHaveLength(0)
  })

  it('边界=阈值整不吸附（Vana 严格 <）', () => {
    // d 左110/中160/右210 vs t 左100/中150/右200：全组合最小差=10
    expect(computeSnap(box('d', 110, 300), [box('t', 100, 100)]).offset.x).toBe(0)
    expect(computeSnap(box('d', 109.5, 300), [box('t', 100, 100)]).offset.x).toBeCloseTo(-9.5)
  })

  it('零差已对齐不产 hit（Vana SP 跳零）', () => {
    const r = computeSnap(box('d', 100, 300), [box('t', 100, 100)])
    expect(r.hits.every(h => h.offset !== 0)).toBe(true)
    expect(r.hits.find(h => h.axis === 'x' && Math.abs(h.offset) <= 10)).toBeUndefined()
  })

  it('多邻居取全局最短而非先遇', () => {
    const r = computeSnap(box('d', 105, 300), [box('t1', 100, 100), box('t2', 103, 500)])
    expect(r.offset.x).toBeCloseTo(-2)
    expect(r.hits.find(h => h.axis === 'x')!.with).toBe('t2')
  })

  it('center 对 center 参与对齐', () => {
    const r = computeSnap(box('d', 205, 300), [box('t', 200, 100)])
    expect(r.offset.x).toBeCloseTo(-5)
  })

  it('自定义阈值生效', () => {
    expect(computeSnap(box('d', 115, 300), [box('t', 100, 100)], 20).offset.x).toBeCloseTo(-15)
  })

  it('hit 带 ee/Z 对齐点（磁吸后几何自洽）', () => {
    const r = computeSnap(box('d', 105, 300), [box('t', 100, 100, 100, 40)])
    const h = r.hits.find(x => x.axis === 'x')!
    expect(h.sourcePoint.x).toBeGreaterThanOrEqual(100)
    expect(h.sourcePoint.x).toBeLessThanOrEqual(200)
    expect(h.targetPoint.x).toBeGreaterThanOrEqual(100)
    expect(h.targetPoint.x).toBeLessThanOrEqual(200)
  })

  it('空邻居零磁吸', () => {
    const r = computeSnap(box('d', 0, 0), [])
    expect(r.offset).toEqual({ x: 0, y: 0 })
    expect(r.hits).toHaveLength(0)
  })
})

describe('exitToward（矩形射线出盒点）', () => {
  const b = box('t', 0, 0, 100, 40)
  it('正右方 → 右缘中点', () => {
    expect(exitToward(b, { x: 500, y: 20 })).toEqual({ x: 100, y: 20 })
  })
  it('右上斜向 → 出射在右缘或顶缘', () => {
    const p = exitToward(b, { x: 400, y: 120 })
    const onRight = p.x === 100 && p.y >= 0 && p.y <= 40
    const onTop = p.y === 40 && p.x >= 0 && p.x <= 100
    expect(onRight || onTop).toBe(true)
  })
  it('同心 → 中心原样兜底', () => {
    expect(exitToward(b, { x: 50, y: 20 })).toEqual({ x: 50, y: 20 })
  })
})

describe('snapGuideVisuals（xfe 盒外缘连线+两端叉）', () => {
  const hitX = (over: Partial<SnapHit>): SnapHit => ({
    side: 'left', with: 't', axis: 'x', offset: 0,
    sourcePoint: { x: 100, y: 12 }, targetPoint: { x: 100, y: 40 }, ...over,
  })

  it('源左邻右：line 从 ee 左推(源宽+extra) 到 Z 右推(邻宽+extra)', () => {
    const v = snapGuideVisuals(hitX({}), box('d', 100, 0), box('t', 100, 40, 80, 40), 10)
    expect(v.line.x1).toBeCloseTo(100 - (100 + 10))
    expect(v.line.x2).toBeCloseTo(100 + (80 + 10))
    expect(v.marks).toHaveLength(2)
  })

  it('轴心近对齐退化为 max(宽)/2+extra 短横', () => {
    const v = snapGuideVisuals(
      hitX({ sourcePoint: { x: 50, y: 20 }, targetPoint: { x: 50, y: 80 } }),
      box('d', 0, 0), box('t', 20, 60, 60, 40), 10,
    )
    const half = Math.max(100, 60) / 2 + 10
    expect(v.line.x2 - v.line.x1).toBeCloseTo(half * 2)
    expect(v.line.y1).toBe(v.line.y2)
  })

  it('纵轴源上邻下：竖线 y2=Z 下推(邻高+extra)', () => {
    const v = snapGuideVisuals(
      hitX({ axis: 'y', side: 'top', sourcePoint: { x: 30, y: 40 }, targetPoint: { x: 30, y: 60 } }),
      box('d', 0, 0), box('t', 0, 60), 10,
    )
    expect(v.line.y2).toBeCloseTo(60 + (40 + 10))
    expect(v.line.x1).toBe(v.line.x2)
  })
})

describe('findNodeWithSlot / collectSubtreeIds', () => {
  const doc = {
    id: 'root',
    children: {
      attached: [
        { id: 'a', children: { attached: [{ id: 'a1', children: {} }] } },
        { id: 'b', children: {} },
      ],
      detached: [{ id: 'F', children: {} }],
    },
  }
  it('槽定位：attached/detached/root', () => {
    expect(findNodeWithSlot(doc, 'a')!.slot).toBe('attached')
    expect(findNodeWithSlot(doc, 'F')!.slot).toBe('detached')
    expect(findNodeWithSlot(doc, 'root')!.slot).toBe('root')
    expect(findNodeWithSlot(doc, 'nope')).toBeNull()
  })
  it('子树收集自身+全部子孙', () => {
    expect([...collectSubtreeIds(doc, 'a')].sort()).toEqual(['a', 'a1'])
  })
  it('doc 缺失只含自身', () => {
    expect([...collectSubtreeIds(null, 'x')]).toEqual(['x'])
  })
})

describe('guideEligible（Vana 门控+Ctrl 反转）', () => {
  it('默认 off：attached/root 隐藏、detached/callout 显示', () => {
    expect(guideEligible('attached', 'off', false)).toBe(false)
    expect(guideEligible('detached', 'off', false)).toBe(true)
    expect(guideEligible('callout', 'off', false)).toBe(true)
    expect(guideEligible('root', 'off', false)).toBe(false)
  })
  it('Ctrl 反转两侧', () => {
    expect(guideEligible('attached', 'off', true)).toBe(true)
    expect(guideEligible('detached', 'off', true)).toBe(false)
  })
  it('on=attached 显示；always=root 也显示', () => {
    expect(guideEligible('attached', 'on', false)).toBe(true)
    expect(guideEligible('root', 'always', false)).toBe(true)
  })
})
