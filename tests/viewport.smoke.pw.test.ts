import { test, expect } from '@playwright/test'

/**
 * viewport 命令 smoke（2026-12-08 找茬回归防线）
 * - fitMap 必须是真 fit（zoom 随地图尺寸收缩），不得退化为 reset{x:0,y:0,zoom:1}
 * - 视口命令后 leafer transform 必须落位（metaOnly 快速通道 render 修复守卫）
 */
test.describe('viewport fitMap', () => {
  test('fitMap 真缩放适配 + transform 同步', async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
    await page.waitForTimeout(2000)

    const out = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      // 大 demo 地图（2000x2800 世界盒）fit 进小视口必然远小于 100%
      const ok = sh.executeCommand('viewport.fitMap')
      const vp = JSON.parse(JSON.stringify(sh.viewport))
      const tree = sh.app.tree
      return {
        ok,
        zoom: vp.zoom,
        syncX: Math.abs(tree.x - vp.x) < 1e-6,
        syncScale: Math.abs(tree.scaleX - vp.zoom) < 1e-6
      }
    })
    expect(out.ok.success).toBe(true)
    expect(out.zoom).toBeLessThan(0.6) // 假 fit（reset）会得 1 —— 老 bug 现场
    expect(out.zoom).toBeGreaterThan(0.05)
    expect(out.syncX).toBe(true) // state → leafer transform 必须一致
    expect(out.syncScale).toBe(true)
  })

  test('reset 回 100% 原点', async ({ page }) => {
    await page.goto('/')
    await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
    await page.waitForTimeout(2000)
    const out = await page.evaluate(() => {
      const sh = (window as any).__tomind.workbook.getActiveSheet()
      sh.executeCommand('viewport.fitMap')
      sh.executeCommand('viewport.reset')
      const vp = JSON.parse(JSON.stringify(sh.viewport))
      return { x: vp.x, y: vp.y, zoom: vp.zoom }
    })
    expect(out).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})
