/**
 * S14 查找替换面板 e2e（Vana Cmd+F）：开面板 / 输入即搜计数 / Enter 循环跳转选中
 * / 替换当前 / 全部替换 undo / Esc 关闭
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

async function topicPos(page: Page, nodeId: string) {
  const pos = await page.evaluate((id) => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    let hit: any = null
    const walk = (n: any, d = 0) => {
      if (hit || d > 40) return
      if (String(n?.name ?? '') === 'topic-title:' + id) { hit = n; return }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    if (!hit) return null
    let sx = 0, sy = 0
    const chain: any[] = []
    let n = hit
    while (n) { chain.push(n); n = n.parent }
    for (const m of chain) { sx += m.x ?? 0; sy += m.y ?? 0 }
    const pad = 220
    const vw = app.config?.width ?? 1280, vh = app.config?.height ?? 720
    if (sx < pad || sy < pad || sx > vw - pad || sy > vh - pad) {
      const t = chain.find((m) => m.tag === 'Leafer') ?? app.tree
      t.x = pad - (sx - (t.x ?? 0))
      t.y = pad - (sy - (t.y ?? 0))
      sx = pad; sy = pad
      app.tree.__updateRenderBounds?.()
    }
    return { x: sx, y: sy }
  }, nodeId)
  expect(pos, `topic element ${nodeId} not found`).not.toBeNull()
  return pos!
}

const panel = (page: Page) => page.locator('.tomind-find-panel')
const searchBox = (page: Page) => panel(page).locator('input').first()
const replaceBox = (page: Page) => panel(page).locator('input').nth(1)
const countText = (page: Page) => panel(page).locator('span').first()

const selTopic = (page: Page) =>
  page.evaluate(() => {
    const els = (window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? []
    return els.filter((e: any) => e.type === 'topic').map((e: any) => e.id)
  })

const allTitles = (page: Page) =>
  page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const out: Record<string, string> = {}
    const walk = (n: any) => {
      if (!n) return
      if (n.type === 'topic') out[n.id] = String(n.attrs?.title ?? '')
      for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    return out
  })

test('Cmd+F 搜索→计数→Enter 跳转选中→Esc 关闭', async ({ page }) => {
  await boot(page)
  await page.keyboard.press('Meta+f')
  await expect(panel(page)).toBeVisible()

  // 用一个确定存在于 demo 数据的题面词
  const titles = await allTitles(page)
  const sample = Object.values(titles).find(t => t.length >= 2)
  expect(sample).toBeTruthy()
  const word = sample!.slice(0, 2)

  await searchBox(page).fill(word)
  await page.waitForTimeout(450) // debounce 300
  await expect(countText(page)).toHaveText(/^1\/[1-9]\d*$/)
  const firstSel = await selTopic(page)
  expect(firstSel.length).toBe(1)

  await page.keyboard.press('Enter') // 下一处
  await page.waitForTimeout(200)
  await expect(countText(page)).toHaveText(/^2\/[1-9]\d*$/)

  await page.keyboard.press('Escape')
  await expect(panel(page)).toBeHidden()
})

test('替换当前与全部替换（undo 一步还原）', async ({ page }) => {
  await boot(page)
  const before = await allTitles(page)
  const entries = Object.entries(before).filter(([, t]) => t.length >= 2)
  expect(entries.length).toBeGreaterThanOrEqual(2)
  const word = entries[0]![1].slice(0, 2)

  await page.keyboard.press('Meta+f')
  await searchBox(page).fill(word)
  await page.waitForTimeout(450)

  // 替换当前一处
  await replaceBox(page).fill('ZZ')
  await panel(page).getByTitle('替换当前').click()
  await page.waitForTimeout(300)
  let mid = await allTitles(page)
  const changedNow = Object.entries(mid).filter(([id, t]) => t !== before[id])
  expect(changedNow.length).toBe(1)
  expect(changedNow[0]![1]).toContain('ZZ')

  // 全部替换（与上一操作隔 >1s，避免 history 时间窗并组，undo 才可逐步验）
  await page.waitForTimeout(1200)
  await panel(page).getByTitle('全部').click()
  await page.waitForTimeout(300)
  const after = await allTitles(page)
  const changedAll = Object.entries(after).filter(([id, t]) => t !== before[id])
  expect(changedAll.length).toBeGreaterThanOrEqual(2)
  for (const [, t] of changedAll) expect(t).not.toContain(word)

  // undo：全部替换单事务一步回 → 再一步回单题替换
  // （undo 键走 keymap document 监听；先焦点归位主题再按键）
  await panel(page).getByTitle('关闭').click()
  const focusStage = async () => {
    const pos = await topicPos(page, entries[3]![0])
    await page.mouse.click(pos.x, pos.y)
    await page.waitForTimeout(200)
  }
  const canU = () => page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet() as any
    return (sheet.executeCommand ?? (window as any).__tomind.workbook.executeCommand).call(sheet, 'history.canUndo') === true
  })
  console.log('CAN-UNDO-BEFORE:', await canU())
  await focusStage()
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  console.log('CAN-UNDO-MID:', await canU())
  const undone = await allTitles(page)
  const still = Object.entries(undone).filter(([id, t]) => t !== before[id])
  expect(still.length).toBe(1) // 只剩第一次单题替换的差异
  await focusStage()
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  const restored = await allTitles(page)
  console.log('FINAL-DIFFS:', JSON.stringify(Object.entries(restored).filter(([id, t]) => t !== before[id])))
  expect(Object.entries(restored).filter(([id, t]) => t !== before[id]).length).toBe(0)
})
