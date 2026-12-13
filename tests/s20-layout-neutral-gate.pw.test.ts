/**
 * 布局免重算闸行为锁（P1 第一刀）：
 * 1) 纯绘制键（svg:fill）的 tr → layoutEngine.compute 零调用，attrs 生效，undo 也零重算
 * 2) 非白名单键（shapeClass）的 tr → compute 照常发生（对照组）
 * 雷防：若未来有人把影响 box 的键错加进白名单，只需给该键补一条本文件的
 * 「应重算」断言即可爆炸性暴露；反之漏加只是少一个性能优化。
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
  // 给 layoutEngine 实例装 compute 计数器（实例属性遮蔽原型方法）
  await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const eng = sheet.layoutEngine
    const orig = eng.compute.bind(eng)
    ;(window as any).__computeCount = 0
    eng.compute = (s: any, o?: any) => { (window as any).__computeCount++; return orig(s, o) }
  })
}

const count = (page: Page) => page.evaluate(() => (window as any).__computeCount as number)

test('白名单键 fillColor：compute 零调用 + attrs 生效 + undo 零重算', async ({ page }) => {
  await boot(page)
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? [])[0]?.id ?? null
  })
  expect(target).toBeTruthy()

  const before = await count(page)
  const applied = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const ok = sheet.executeCommand('node.setStyle', { nodeId: id, style: { fillColor: '#ff0000' } })
    const node = sheet.state._nodeMap?.get(id)
    return { ok, fill: (node?.attrs as any)?.style?.fillColor }
  }, target)
  expect(applied.ok?.success, 'node.setStyle 应成功').toBe(true)
  expect(applied.fill).toBe('#ff0000')
  expect(await count(page) - before, '纯绘制键 tr 不应触发 compute').toBe(0)

  // undo：回退 tr 同样只含白名单键 → 依旧零重算，attrs 回原
  const undone = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const ok = sheet.executeCommand('history.undo')
    const node = sheet.state._nodeMap?.get(id)
    return { ok, fill: (node?.attrs as any)?.style?.fillColor ?? null }
  }, target)
  expect(undone.ok?.success ?? undone.ok === true, 'undo 应成功').toBe(true)
  expect(undone.fill ?? null).not.toBe('#ff0000')
  expect(await count(page) - before, 'undo 回退纯绘制键也应零重算').toBe(0)
})

test('对照组：非白名单键 shapeClass 照常触发 compute', async ({ page }) => {
  await boot(page)
  const target = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    return (doc.children?.attached ?? [])[0]?.id ?? null
  })
  expect(target).toBeTruthy()

  const before = await count(page)
  const applied = await page.evaluate((id) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('node.setStyle', { nodeId: id, style: { shapeClass: 'org.chart.rounded' } })
  }, target)
  expect(applied?.success ?? applied === true, 'node.setStyle 应成功').toBe(true)
  expect(await count(page) - before, '非白名单键必须照常全量重算').toBeGreaterThanOrEqual(1)
})
