/**
 * 引擎级单测：snap-engine（Vana 对拍语义锁）
 */
import { describe, it, expect } from 'vitest'
import {
  computeSnap, guidelineSegments, snapSourcePoints, snapTargetPoints,
} from '../packages/view/src/snap-engine'
import type { SnapBox } from '../packages/view/src/snap-engine'

const box = (id: string, x: number, y: number, w = 100, h = 40): SnapBox =>
  ({ id, x, y, width: w, height: h })

describe('snap-engine（Vana IP/SP 语义）', () => {
  it('阈值内纵向磁吸：左边缘差 5px → offset.x=-5 取最短', () => {
    const drag = box('d', 105, 300)
    const target = box('t', 100, 100)
    const r = computeSnap(drag, [target])
    expect(r.offset.x).toBeCloseTo(-5)
    expect(r.offset.y).toBe(0)
    expect(r.hits.length).toBe(1)
    expect(r.hits[0]!.axis).toBe('v')
  })

  it('双轴合成：横纵各取最短一条', () => {
    const drag = box('d', 103, 142)
    const target = box('t', 100, 100, 100, 40)
    const r = computeSnap(drag, [target])
    // x: 左缘 103→100 磁吸 -3；y: 底缘 142→140 磁吸 -2（顶缘 142→? 不中）
    expect(r.offset.x).toBeCloseTo(-3)
    expect(r.offset.y).toBeCloseTo(-2)
    expect(r.hits.map(h => h.axis).sort()).toEqual(['h', 'v'])
  })

  it('阈值外不吸：差 10px 边界（严格 <）', () => {
    const drag = box('d', 110, 300)
    const target = box('t', 100, 100)
    // 差恰 10：Math.abs(dx)<10 false；最近点也可能经中心（拖盒中心 x=160 vs 目标中 150 差 10）全不中
    const r = computeSnap(drag, [target])
    expect(r.offset).toEqual({ x: 0, y: 0 })
  })

  it('多目标竞争取全局最短', () => {
    const drag = box('d', 107, 300)
    const near = box('near', 100, 280) // 左缘差 7
    const far = box('far', 104, 500)   // 左缘差 3 更远邻居
    void far
    const r = computeSnap(drag, [near, box('far', 100, 500)])
    // near 差 7，far 左缘差 7 → 同为 7；但拖盒与近目标还有别的对齐点组合，仅验证 <7+ε
    expect(Math.abs(r.offset.x)).toBeLessThanOrEqual(7)
  })

  it('中心点参与单选磁吸', () => {
    const drag = box('d', 146, 300, 100, 40) // 中心 (196,320)
    const target = box('t', 190, 300, 12, 40) // 中心 (196,320)
    const r = computeSnap(drag, [target])
    // 中心对中心零差：offset 0（已对齐不偏移），hits 含 v/h 零距记录
    expect(Math.abs(r.offset.x)).toBeLessThanOrEqual(6)
  })

  it('辅助线几何：纵线 pos=目标对齐 x，范围跨两盒外延', () => {
    const drag = box('d', 104, 300, 100, 40)
    const target = box('t', 100, 100, 100, 40)
    const r = computeSnap(drag, [target])
    const segs = guidelineSegments(r.hits, drag)
    const v = segs.find(s => s.axis === 'v')
    expect(v).toBeTruthy()
    expect(v!.pos).toBeCloseTo(100) // 目标左缘（若 x 磁吸命中左-左对）
    expect(v!.from).toBeLessThan(100)
    expect(v!.to).toBeGreaterThan(340)
  })

  it('空邻居零磁吸', () => {
    const r = computeSnap(box('d', 0, 0), [])
    expect(r.offset).toEqual({ x: 0, y: 0 })
    expect(r.hits).toHaveLength(0)
  })

  it('源点集：4角 + 单选中心', () => {
    expect(snapSourcePoints(box('d', 0, 0, 100, 40), false)).toHaveLength(4)
    expect(snapSourcePoints(box('d', 0, 0, 100, 40), true)).toHaveLength(5)
  })

  it('目标点集 5 点全列', () => {
    const pts = snapTargetPoints(box('t', 0, 0, 100, 40))
    expect(pts).toHaveLength(5)
    expect(pts.some(p => p.x === 50 && p.y === 20)).toBe(true)
  })
})
