/**
 * 五区蓝图第三批行为锁：悬浮胶囊 #tomind-capsule
 * 1) 选中单 topic → 胶囊浮出，items 复用 contextMenu 通道（含"添加子主题"）
 * 2) 点胶囊按钮 → action 生效（addChild 节点数 +1）
 * 3) 编辑态 → 胶囊切富文本组（B/I/A/大/清），点 B 不吃编辑焦点
 * 4) Esc 结束编辑 → 胶囊回选中组；清空选区 → 隐藏
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const selectFirstTopic = (page: Page) => page.evaluate(() => {
  const sheet = (window as any).__tomind.workbook.getActiveSheet()
  // 先把图拉进视野（与真实用户"看图点题"一致；首屏不自动 fit 是产品现状）
  ;(window as any).__tomind.workbook.executeCommand('viewport.fitMap')
  const id = (sheet.state.doc.children?.attached ?? [])[0]?.id
  sheet.executeCommand('selection.select', { nodeId: id })
  return id as string
})

const capsule = (page: Page) => page.locator('#tomind-capsule')

test.describe('悬浮胶囊', () => {
  test('选中出选中组；点添加子主题节点+1', async ({ page }) => {
    await boot(page)
    await expect(capsule(page)).toBeHidden()
    await selectFirstTopic(page)
    await expect(capsule(page)).toBeVisible()
    const labels = await capsule(page).locator('.tm-btn').allTextContents()
    expect(labels.some(l => l.includes('添加子主题'))).toBe(true)
    expect(labels.some(l => l.includes('添加同级主题'))).toBe(true)

    const before = await page.evaluate(() =>
      (window as any).__tomind.workbook.getActiveSheet().state._nodeMap.size)
    await capsule(page).locator('.tm-btn', { hasText: '添加子主题' }).first().click()
    await page.waitForTimeout(300)
    const after = await page.evaluate(() =>
      (window as any).__tomind.workbook.getActiveSheet().state._nodeMap.size)
    expect(after).toBe(before + 1)
  })

  test('编辑态切富文本组；点 B 不吃焦点；Esc 回选中组；清空选区隐藏', async ({ page }) => {
    await boot(page)
    await selectFirstTopic(page)
    await expect(capsule(page)).toBeVisible()

    // 进编辑：双击标题（借 s12 招式——leafer 树找 topic-title，父链求和，出安全区平移）
    const pos = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const id = (sheet.state.doc.children?.attached ?? [])[0]?.id
      const app = sheet.app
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
      }
      return { x: sx, y: sy, id }
    })
    expect(pos).not.toBeNull()
    await page.mouse.dblclick(pos!.x, pos!.y)
    await expect(capsule(page).locator('.tm-btn', { hasText: 'B' })).toBeVisible({ timeout: 3000 })
    await expect(capsule(page).locator('.tm-btn', { hasText: '添加子主题' })).toHaveCount(0)

    // 编辑态点 B：焦点必须还在编辑载体（capsule mousedown preventDefault 保选区）
    await capsule(page).locator('.tm-btn', { hasText: 'B' }).click()
    await page.waitForTimeout(200)
    const focusInEditor = await page.evaluate(() =>
      !!(document.activeElement as HTMLElement)?.closest?.('[contenteditable="true"], [data-tomind-rich-editing], textarea, input'))
    expect(focusInEditor).toBe(true)

    // Esc 结束编辑 → 回选中组（B 消失，添加子主题回来）
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    await expect(capsule(page).locator('.tm-btn', { hasText: '添加子主题' })).toBeVisible({ timeout: 3000 })
    await expect(capsule(page).locator('.tm-btn', { hasText: 'B' })).toHaveCount(0)

    // 清空选区 → 隐藏
    await page.evaluate(() => {
      ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('selection.clear')
    })
    await expect(capsule(page)).toBeHidden()
  })
})
