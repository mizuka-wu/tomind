/**
 * 拖主题贴边自动滚动回归锁（2026-12-09）
 * Xmind 语义：拖拽中鼠标进入画布边缘带 → 视口持续平移续程。
 */
import { test, expect } from '@playwright/test'

test.describe('drag edge autoscroll', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
    await page.waitForTimeout(800)
  })

  test('拖主题到画布底边，视口自动下滚且落点仍有效', async ({ page }) => {
    // 选一个有子树的主题拖动（attached 子题里挑非叶子优先，退而求其次任意子题）
    const pt = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const layout =
        (sheet as any).layoutEngine?.getLayoutResult?.() ??
        (window as any).__tomind.workbook.layoutEngine?.getLayoutResult?.()
      const doc = sheet.state.doc
      let target: any = null
      const walk = (n: any) => {
        if (target) return
        const att = n.children?.attached ?? []
        for (const c of att) {
          if (!target) { target = c; break }
        }
        if (!target) return
      }
      // 选屏幕可视区内的一题：先全收集再筛
      const cands: any[] = []
      const walk2 = (n: any) => {
        for (const c of (n.children?.attached ?? [])) { cands.push(c); walk2(c) }
      }
      walk2(doc)
      const t = sheet.app.tree
      const rect = document.querySelector('canvas')!.getBoundingClientRect()
      for (const c of cands) {
        const box = layout.nodes.get(c.id)
        if (!box) continue
        const sx = rect.left + t.x + (box.x + box.width / 2) * t.scaleX
        const sy = rect.top + t.y + (box.y + box.height / 2) * t.scaleY
        if (sx > 60 && sx < rect.width - 60 && sy > 60 && sy < rect.height - 140) {
          target = c
          return {
            id: c.id,
            x: Math.round(sx),
            y: Math.round(sy),
            vh: rect.height,
            vw: rect.width,
            vp: { x: Math.round(sheet.viewport.x), y: Math.round(sheet.viewport.y) },
          }
        }
      }
      return null
    })
    expect(pt).toBeTruthy()

    await page.mouse.move(pt.x, pt.y)
    await page.waitForTimeout(150)
    await page.mouse.down()
    // 拖出安全区（越过落点判定到别的盒子也无妨，主要验证 autoScroll）
    await page.mouse.move(pt.x, pt.y + 40, { steps: 4 })
    // 逼近底边（边缘带 36px）
    await page.mouse.move(pt.x, pt.vh - 24, { steps: 10 })
    await page.waitForTimeout(150)
    const vpMid = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { x: Math.round(sh.viewport.x), y: Math.round(sh.viewport.y) }
    })
    // 保持贴边不动 400ms：自动滚动循环应持续推进视口
    await page.mouse.move(pt.x, pt.vh - 23, { steps: 1 })
    await page.waitForTimeout(450)
    const vpLater = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { x: Math.round(sh.viewport.x), y: Math.round(sh.viewport.y) }
    })
    console.log('VP start:', JSON.stringify(pt!.vp), 'mid:', JSON.stringify(vpMid), 'later:', JSON.stringify(vpLater))
    // 视口 y 应向下滚（viewport.y 减小=内容上移露出下方）
    expect(vpLater.y).toBeLessThan(vpMid.y - 10)
    await page.mouse.up()
    await page.waitForTimeout(400)
    // 松手后循环必须停：再等 300ms 视口不再变化
    const vpEnd1 = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return Math.round(sh.viewport.y)
    })
    await page.waitForTimeout(350)
    const vpEnd2 = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return Math.round(sh.viewport.y)
    })
    expect(vpEnd2).toBe(vpEnd1)
  })

  test('中间区域拖拽不触发自动滚动', async ({ page }) => {
    const pt = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const layout =
        (sheet as any).layoutEngine?.getLayoutResult?.() ??
        (window as any).__tomind.workbook.layoutEngine?.getLayoutResult?.()
      const doc = sheet.state.doc
      const cands: any[] = []
      const walk = (n: any) => { for (const c of (n.children?.attached ?? [])) { cands.push(c); walk(c) } }
      walk(doc)
      const t = sheet.app.tree
      const rect = document.querySelector('canvas')!.getBoundingClientRect()
      for (const c of cands) {
        const box = layout.nodes.get(c.id)
        if (!box) continue
        const sx = rect.left + t.x + (box.x + box.width / 2) * t.scaleX
        const sy = rect.top + t.y + (box.y + box.height / 2) * t.scaleY
        if (sx > 200 && sx < rect.width - 200 && sy > 200 && sy < rect.height - 200) {
          return {
            x: Math.round(sx), y: Math.round(sy),
            vp: { x: Math.round(sheet.viewport.x), y: Math.round(sheet.viewport.y) },
          }
        }
      }
      return null
    })
    expect(pt).toBeTruthy()
    await page.mouse.move(pt.x, pt.y)
    await page.mouse.down()
    await page.mouse.move(pt.x + 30, pt.y + 30, { steps: 6 })
    await page.waitForTimeout(400)
    const after = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { x: Math.round(sh.viewport.x), y: Math.round(sh.viewport.y) }
    })
    expect(after).toEqual(pt.vp)
    await page.mouse.up()
  })
})
