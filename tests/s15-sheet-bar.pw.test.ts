/**
 * S15 多画布 e2e（Vana addSheet/切换）：Cmd+Alt+N 新建并切入 / 标签点击切回（文档独立）
 * / Shift+Cmd+] 循环 / × 关闭落相邻 / 最后一张拒关
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const tabs = (page: Page) => page.locator('.tomind-sheet-tab')
const activeName = async (page: Page) =>
  page.evaluate(() => {
    const wb = (window as any).__tomind.workbook
    const hit = wb.getSheetList().find((s: any) => s.id === wb.activeSheetId)
    return hit?.name ?? null
  })
/** 当前活动画布 root 的直接子题标题列表 */
const activeChildTitles = async (page: Page) =>
  page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    return (sheet?.state.doc?.children?.attached ?? []).map((c: any) => String(c.attrs?.title ?? ''))
  })
const addChildOnActive = (page: Page, title: string) =>
  page.evaluate((t) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    sheet.executeCommand('topic.addChild', { nodeId: sheet.state.doc.id, title: t })
  }, title)

test('新建画布→独立文档→标签切回→循环→关闭', async ({ page }) => {
  await boot(page)
  await expect(tabs(page)).toHaveCount(1)

  await addChildOnActive(page, '原始子题')
  expect(await activeChildTitles(page)).toContain('原始子题')

  // 新建画布
  await page.keyboard.press('Alt+Meta+n')
  await expect(tabs(page)).toHaveCount(2)
  expect(await activeName(page)).toBe('画布 2')
  expect(await activeChildTitles(page)).toHaveLength(0)

  // 新画布编辑互不串台
  await addChildOnActive(page, '第二画布子题')
  expect(await activeChildTitles(page)).toEqual(['第二画布子题'])

  // 标签切回第一张：老文档原样
  await tabs(page).first().click()
  await page.waitForTimeout(250)
  expect(await activeName(page)).not.toBe('画布 2')
  const back = await activeChildTitles(page)
  expect(back).toContain('原始子题')
  expect(back).not.toContain('第二画布子题')

  // Shift+Cmd+] 循环切到第二张
  await page.keyboard.press('Meta+Shift+]')
  await page.waitForTimeout(250)
  const second = await activeChildTitles(page)
  expect(second).toContain('第二画布子题')
  expect(second).not.toContain('原始子题')

  // 关闭第二张：× 后落回第一张，tab 少一个
  await tabs(page).nth(1).locator('span').click()
  await page.waitForTimeout(250)
  await expect(tabs(page)).toHaveCount(1)
  expect(await activeChildTitles(page)).toContain('原始子题')

  // 最后一张拒关
  await tabs(page).first().locator('span').click()
  await page.waitForTimeout(250)
  await expect(tabs(page)).toHaveCount(1)
})
