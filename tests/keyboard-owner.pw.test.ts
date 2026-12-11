import { test, expect, type Page } from '@playwright/test'

const EDITOR_URL = process.env.TOMIND_EDITOR_URL ?? 'http://localhost:5199/'

async function boot(page: Page): Promise<void> {
  await page.goto(EDITOR_URL)
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(1500)
}

const isEditing = (page: Page) =>
  page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    return sheet.executeCommand('keyboard.isEditing')?.success === true
  })

const focusOnCarrier = (page: Page) =>
  page.evaluate(() => document.activeElement?.classList?.contains('tomind-hidden-editor') === true)

test('键盘归属 state 化：F2 进编辑 owner=editing，Enter 提交回 canvas', async ({ page }) => {
  await boot(page)
  await page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    const kid = sheet.state.doc.children.attached[1]
    sheet.executeCommand('selection.select', { nodeId: String(kid.id) })
  })
  expect(await isEditing(page)).toBe(false)

  await page.keyboard.press('F2')
  await page.waitForTimeout(300)
  expect(await isEditing(page), 'F2 后 keyboard state 应换主 editing').toBe(true)
  expect(await focusOnCarrier(page), '编辑态焦点投影必须在载体').toBe(true)

  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  expect(await isEditing(page), '提交后归属回 canvas').toBe(false)
})

test('编辑中焦点被外夺：blur 提交退编辑（Vana 语义=点外面即提交，重构后不变）', async ({ page }) => {
  await boot(page)
  await page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    const kid = sheet.state.doc.children.attached[1]
    sheet.executeCommand('selection.select', { nodeId: String(kid.id) })
  })
  await page.keyboard.press('F2')
  await page.waitForTimeout(300)
  expect(await focusOnCarrier(page)).toBe(true)

  // 模拟浏览器/宿主把焦点搬走（native undo 等）：载体 blur → commit 链收尾
  await page.evaluate(() => {
    const div = document.createElement('div')
    div.tabIndex = -1
    div.id = 'focus-thief'
    document.body.appendChild(div)
    document.getElementById('focus-thief')!.focus()
  })
  await page.waitForTimeout(300)
  expect(await isEditing(page), '焦点离开编辑载体应提交退编辑（不卡 editing 死态）').toBe(false)
  const r = await page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    const kid = sheet.state.doc.children.attached[1]
    const title = typeof kid.attrs?.title === 'string' ? kid.attrs.title : JSON.stringify(kid.attrs?.title ?? '')
    return { title, kbStuck: JSON.stringify(sheet.executeCommand('keyboard.isEditing')?.success) }
  })
  expect(r.kbStuck).toBe('false')
})

test('回归：canvas 归属下载体焦点不吞 Delete（passthrough 标记退役后链路）', async ({ page }) => {
  await boot(page)
  const kidsBefore = await page.evaluate(() =>
    (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached.length)
  // Esc 把焦点驻留键盘坞（载体持焦）——旧病=此时 Delete 被载体吞
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await page.evaluate(() => {
    const sheet: any = (window as any).__tomind.workbook.getActiveSheet()
    const kid = sheet.state.doc.children.attached[1]
    sheet.executeCommand('selection.select', { nodeId: String(kid.id) })
  })
  await page.keyboard.press('Delete')
  await page.waitForTimeout(300)
  const kidsAfter = await page.evaluate(() =>
    (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached.length)
  expect(kidsAfter, '载体持焦+canvas 归属=键归 keymap，Delete 必须生效').toBe(kidsBefore - 1)
})
