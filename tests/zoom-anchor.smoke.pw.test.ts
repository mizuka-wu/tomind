/**
 * 缩放锚定回归锁（2026-12-09 对拍 Vana）：
 * +/- 命令缩放必须保持视口中心的世界点不动（旧行为钉 x/y → 内容朝原点跑偏）。
 */
import { test, expect } from '@playwright/test'

const exec = (page: import('@playwright/test').Page, name: string, params: unknown) =>
  page.evaluate(({ n, p }) => {
    const ed = (window as any).__tomind.workbook.getActiveSheet()
    const r = ed.executeCommand(n, p)
    return r?.success === true || r === true
  }, { n: name, p: params })

test.describe('zoom anchoring', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
    await page.waitForTimeout(800)
  })

  test('viewport.zoomIn 保持视口中心世界点不动', async ({ page }) => {
    const vp: any = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { ...sh.viewport, cw: sh.dom.clientWidth, ch: sh.dom.clientHeight }
    })
    // 中心世界点
    const cx = vp.cw / 2, cy = vp.ch / 2
    const w0 = { x: (cx - vp.x) / vp.zoom, y: (cy - vp.y) / vp.zoom }

    await exec(page, 'viewport.zoomIn', { step: 0.5 })
    await page.waitForTimeout(250)

    const vp1: any = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { ...sh.viewport }
    })
    const w1 = { x: (cx - vp1.x) / vp1.zoom, y: (cy - vp1.y) / vp1.zoom }
    expect(vp1.zoom).toBeCloseTo(vp.zoom + 0.5, 5)
    // 中心世界点漂移 < 0.5px
    expect(Math.abs(w1.x - w0.x)).toBeLessThan(0.5)
    expect(Math.abs(w1.y - w0.y)).toBeLessThan(0.5)
  })

  test('viewport.zoom 自定义锚点：锚点世界点零漂移', async ({ page }) => {
    const vp: any = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { ...sh.viewport, cw: sh.dom.clientWidth, ch: sh.dom.clientHeight }
    })
    const ax = vp.cw * 0.25, ay = vp.ch * 0.3
    const w0 = { x: (ax - vp.x) / vp.zoom, y: (ay - vp.y) / vp.zoom }

    await exec(page, 'viewport.zoom', { scale: vp.zoom * 2, anchorX: ax, anchorY: ay })
    await page.waitForTimeout(250)

    const vp1: any = await page.evaluate(() => ({ ... (window as any).__tomind.workbook.getActiveSheet().viewport }))
    const w1 = { x: (ax - vp1.x) / vp1.zoom, y: (ay - vp1.y) / vp1.zoom }
    expect(vp1.zoom).toBeCloseTo(vp.zoom * 2, 5)
    expect(Math.abs(w1.x - w0.x)).toBeLessThan(0.5)
    expect(Math.abs(w1.y - w0.y)).toBeLessThan(0.5)
  })

  test('Mod-= 键走同款锚定（键盘缩放不跑偏）', async ({ page }) => {
    const vp: any = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { ...sh.viewport, cw: sh.dom.clientWidth, ch: sh.dom.clientHeight }
    })
    const w0 = { x: (vp.cw / 2 - vp.x) / vp.zoom, y: (vp.ch / 2 - vp.y) / vp.zoom }
    await page.keyboard.press('Control+=')
    await page.waitForTimeout(300)
    const vp1: any = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      return { ...sh.viewport, cw: sh.dom.clientWidth, ch: sh.dom.clientHeight }
    })
    expect(vp1.zoom).toBeGreaterThan(vp.zoom) // 键必须真接通
    const w1 = { x: (vp1.cw / 2 - vp1.x) / vp1.zoom, y: (vp1.ch / 2 - vp1.y) / vp1.zoom }
    expect(Math.abs(w1.x - w0.x)).toBeLessThan(0.5)
    expect(Math.abs(w1.y - w0.y)).toBeLessThan(0.5)
  })
})
