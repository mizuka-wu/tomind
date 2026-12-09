/**
 * 引擎级单测：snap-guide 磁吸几何纯函数（Vana 对拍语义锁）
 */
import { describe, it, expect } from 'vitest'
import {
  computeSnap, snapGuideRects, collectSubtreeIds,
} from '../packages/extensions/src/snap-guide'
import type { SnapBox } from '../packages/extensions/src/snap-guide'

const box = (id: string, x: number, y: number, w = 100, h = 40): SnapBox =>
  ({ id, x, y, width: w, height: h })

describe('computeSnap（Vana 磁吸语义）', () => {
  it('阈值内 X 轴磁吸：左边缘差 5px → offset.x=-5 取最短', () => {
    const drag = box('d', 105, 300)
    const target = box('t', 100, 100)
    const r = computeSnap(drag, [target])
    expect(r.offset.x).toBeCloseTo(-5)
    expect(r.offset.y).toBe(0)
    const xh = r.hits.filter(h => h.axis === 'x')
    expect(xh.length).toBe(1)
    expect(xh[0]!.pos).toBe(100)
  })

  it('双轴合成：横纵各取最短一条', () => {
    const drag = box('d', 103, 142)
    const target = box('t', 100, 100, 100, 40)
    const r = computeSnap(drag, [target])
    // x: 左缘 103→100 磁吸 -3；y: 底缘 142→140 磁吸 -2
    expect(r.offset.x).toBeCloseTo(-3)
    expect(r.offset.y).toBeCloseTo(-2)
    expect(r.hits.map(h => h.axis).sort()).toEqual(['x', 'y'])
  })

  it('阈值外不吸附', () => {
    const drag = box('d', 115, 300)
    const target = box('t', 100, 100)
    const r = computeSnap(drag, [target])
    expect(r.offset).toEqual({ x: 0, y: 0 })
    expect(r.hits).toHaveLength(0)
  })

  it('边界=阈值整吸附（<=，对拍 Vana 宽松边界）', () => {
    const drag = box('d', 110.5, 300) // 各对齐点差 ≥10.5？中心 160.5 vs 150 差 10.5，左 110.5 差 10.5
    const target = box('t', 100, 100)
    expect(computeSnap(drag, [target]).offset.x).toBe(0)
    const drag2 = box('d', 110, 300) // 中心 160 vs 150 差 10 → 恰界吸附
    expect(computeSnap(drag2, [target]).offset.x).toBeCloseTo(-10)
  })

  it('多邻居取全局最短而非先遇', () => {
    const drag = box('d', 105, 300)
    const far = box('t1', 100, 100) // 左缘差 5
    const near = box('t2', 103, 500) // 左缘差 2
    const r = computeSnap(drag, [far, near])
    expect(r.offset.x).toBeCloseTo(-2)
    expect(r.hits.find(h => h.axis === 'x')!.with).toBe('t2')
  })

  it('center 对 center 参与对齐', () => {
    const drag = box('d', 205, 300, 100, 40) // 中心 255
    const target = box('t', 200, 100, 100, 40) // 中心 250
    const r = computeSnap(drag, [target])
    expect(r.offset.x).toBeCloseTo(-5)
  })

  it('自定义阈值生效', () => {
    const drag = box('d', 115, 300) // 左缘差 15，中心 165 vs 150 差 15
    const target = box('t', 100, 100)
    expect(computeSnap(drag, [target], 20).offset.x).toBeCloseTo(-15)
  })

  it('hit 带正交轴跨度（两盒并集）供画线', () => {
    const drag = box('d', 105, 300)
    const target = box('t', 100, 100)
    const h = computeSnap(drag, [target]).hits.find(x => x.axis === 'x')!
    expect(h.spanFrom).toBe(100)
    expect(h.spanTo).toBe(340)
  })

  it('空邻居零磁吸', () => {
    const r = computeSnap(box('d', 0, 0), [])
    expect(r.offset).toEqual({ x: 0, y: 0 })
    expect(r.hits).toHaveLength(0)
  })
})

describe('snapGuideRects', () => {
  it('竖轴线：x 居中 1px 宽，纵向=跨度+2*pad', () => {
    const rects = snapGuideRects([{
      side: 'left', with: 't', axis: 'x', pos: 100, spanFrom: 100, spanTo: 340,
    }], 20)
    expect(rects[0]).toEqual({ x: 99.5, y: 80, width: 1, height: 280 })
  })

  it('横轴线：y 居中 1px 高，横向=跨度+2*pad', () => {
    const rects = snapGuideRects([{
      side: 'top', with: 't', axis: 'y', pos: 100, spanFrom: 50, spanTo: 250,
    }], 10)
    expect(rects[0]).toEqual({ x: 40, y: 99.5, width: 220, height: 1 })
  })
})

describe('collectSubtreeIds', () => {
  it('收集自身+全部子孙（多 slot）', () => {
    const doc = {
      id: 'root',
      children: {
        attached: [
          { id: 'a', children: { attached: [{ id: 'a1', children: {} }] } },
          { id: 'b', children: {} },
        ],
        detached: [],
      },
    }
    expect([...collectSubtreeIds(doc, 'a')].sort()).toEqual(['a', 'a1'])
  })

  it('doc 缺失只含自身', () => {
    expect([...collectSubtreeIds(null, 'x')]).toEqual(['x'])
  })
})
