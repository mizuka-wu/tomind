/**
 * 富文本 R 行为锁：
 * 1) title.applyStyle 选区 → attributeTitle 分裂 + plain 镜像守恒 + undo
 * 2) 面板文本组：点 B 整题加粗、点清回 plain
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const firstTopic = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  return (doc.children?.attached ?? [])[0]?.id ?? null
})

const titleState = (page: Page, id: string) => page.evaluate((nid) => {
  const st = (window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs
  const at = st?.attributeTitle as Array<Record<string, unknown>> | undefined
  return {
    units: (at ?? []).map(u => ({ text: u.text, bold: u['fo:font-weight'] ?? null })),
    title: String(st?.title ?? ''),
  }
}, id)

test('选区加粗 → attributeTitle 两段、plain 镜像守恒、undo 回原', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  expect(id).toBeTruthy()
  const before = await titleState(page, id!)
  expect(before.title.length).toBeGreaterThan(1)

  const applied = await page.evaluate((nid) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('title.applyStyle', {
      nodeId: nid, range: [0, 1], style: { 'fo:font-weight': 'bold' },
    })
  }, id!)
  expect((applied as any)?.success).toBe(true)

  const after = await titleState(page, id!)
  expect(after.units).toHaveLength(2)
  expect(after.units[0]).toMatchObject({ bold: 'bold' })
  expect(after.units[1].bold).toBeNull()
  expect(after.title).toBe(before.title) // plain 镜像不变

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const undone = await titleState(page, id!)
  // undo 回原始态：样例题本无 attributeTitle 键（units 可为空），bold 必须消失
  expect(undone.units.every(u => !u.bold)).toBe(true)
  expect(undone.title).toBe(before.title)
})

test('面板文本组：点 B 整题加粗；点清回 plain', async ({ page }) => {
  await boot(page)
  const id = await firstTopic(page)
  await page.evaluate((nid) => {
    ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('selection.select', { nodeId: nid })
  }, id!)
  const panel = page.locator('#tomind-inspector')
  await expect(panel).toHaveAttribute('data-disabled', 'false', { timeout: 3000 })

  await panel.locator('[data-rich="fo:font-weight"]').click()
  await page.waitForTimeout(250)
  const bolded = await titleState(page, id!)
  expect(bolded.units.length).toBeGreaterThanOrEqual(1)
  expect(bolded.units.every(u => u.bold === 'bold')).toBe(true)

  await panel.locator('[data-rich-clear="1"]').click()
  await page.waitForTimeout(250)
  const cleared = await titleState(page, id!)
  expect(cleared.units).toHaveLength(1)
  expect(cleared.units[0].bold).toBeNull()
  expect(cleared.title).toBe(bolded.title)
})
