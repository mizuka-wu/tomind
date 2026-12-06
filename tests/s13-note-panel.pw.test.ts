/**
 * S13 备注面板 e2e 锁（Vana showNotesEditor）：
 * Cmd+Shift+N 开面板 → 键入 debounce 落库；富文本 bold 进 noteHtml；
 * 选区切换跟随（旧题先落库）；Esc 关闭 flush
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

async function pickTwoLeaves(page: Page) {
  return page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const hits: string[] = []
    const walk = (n: any, parent: any) => {
      if (hits.length >= 2 || !n) return
      const cs = n?.children?.attached ?? []
      if (parent && parent.id !== doc.id && cs.length === 0) hits.push(n.id)
      for (const c of cs) walk(c, n)
    }
    walk(doc, null)
    return hits
  })
}

const attrsOf = (page: Page, id: string) =>
  page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === nid) { hit = n.attrs; return }
      for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    return hit ?? null
  }, id)

test('Cmd+Shift+N 开面板键入落库，bold 进 noteHtml，Esc 关闭', async ({ page }) => {
  await boot(page)
  const leaves = await pickTwoLeaves(page)
  expect(leaves.length).toBe(2)
  const pos = await topicPos(page, leaves[0])
  await page.mouse.click(pos.x, pos.y)
  await page.waitForTimeout(150)

  await page.keyboard.press('Meta+Shift+n')
  const panel = page.locator('.tomind-note-panel')
  await expect(panel).toBeVisible()

  const body = panel.locator('div[contenteditable="true"]')
  await body.click()
  await page.keyboard.type('传感器备注')
  await page.waitForTimeout(700) // debounce 500ms
  let attrs = await attrsOf(page, leaves[0])
  expect(attrs.note).toBe('传感器备注')

  // 富文本：全选加粗（面板 stopPropagation，Meta+B 归 contenteditable 原生）
  await body.click()
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(700)
  attrs = await attrsOf(page, leaves[0])
  expect(String(attrs.noteHtml)).toMatch(/font-weight:\s*bold|<b>/i)
  expect(attrs.note).toBe('传感器备注')

  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})

test('面板跟选区切题：旧题先 flush 落库', async ({ page }) => {
  await boot(page)
  const leaves = await pickTwoLeaves(page)
  const p1 = await topicPos(page, leaves[0])
  await page.mouse.click(p1.x, p1.y)
  await page.waitForTimeout(150)
  await page.keyboard.press('Meta+Shift+n')
  const panel = page.locator('.tomind-note-panel')
  await expect(panel).toBeVisible()
  const body = panel.locator('div[contenteditable="true"]')
  await body.click()
  await page.keyboard.type('甲题备注')
  // 不手动等待 debounce：直接点另一题，靠 followSelection 的 flush 兜底
  const p2 = await topicPos(page, leaves[1])
  await page.mouse.click(p2.x, p2.y)
  await page.waitForTimeout(400)
  const a1 = await attrsOf(page, leaves[0])
  expect(a1.note).toBe('甲题备注')
  // 面板内容应换成新题（空）
  const bodyText = await body.innerText()
  expect(bodyText.trim()).toBe('')
  // 新题写备注 → 落新题
  await body.click()
  await page.keyboard.type('乙题备注')
  await page.waitForTimeout(700)
  const a2 = await attrsOf(page, leaves[1])
  expect(a2.note).toBe('乙题备注')
})
