/**
 * S16 超链接 e2e（Vana insertHyperlink）：Cmd+K 对话框 → 落库 attrs.link.href
 * / 重开回显 / 空串清除 / undo 一步还原
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

async function topicPos(page: Page, nodeId: string, tx = 220, ty = 220) {
  const read = () =>
    page.evaluate(([id, x, y]) => {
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
      let n = hit
      while (n) { sx += n.x ?? 0; sy += n.y ?? 0; n = n.parent }
      const pad = 220
      const vw = app.config?.width ?? 1280, vh = app.config?.height ?? 720
      if (sx < pad || sy < pad || sx > vw - pad || sy > vh - pad) {
        return { x: sx, y: sy, dx: Number(x) - sx, dy: Number(y) - sy }
      }
      return { x: sx, y: sy, dx: 0, dy: 0 }
    }, [nodeId, tx, ty])
  let pos = await read()
  for (let i = 0; i < 3 && pos && (pos.dx !== 0 || pos.dy !== 0); i++) {
    await page.evaluate(([dx, dy]) => {
      ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('viewport.moveDelta', { deltaX: dx, deltaY: dy })
    }, [pos.dx, pos.dy])
    await page.waitForTimeout(250)
    pos = await read()
  }
  expect(pos, `topic element ${nodeId} not found`).not.toBeNull()
  return pos!
}

async function isSelected(page: Page, id: string) {
  return page.evaluate((nid) => ((window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? [])
    .some((e: any) => e.type === 'topic' && e.id === nid), id)
}

async function clickTopic(page: Page, nodeId: string) {
  if (await isSelected(page, nodeId)) return
  const p = await topicPos(page, nodeId)
  for (let i = 0; i < 4; i++) {
    await page.mouse.click(p.x, p.y)
    const ok = await page.waitForFunction(
      (id) => ((window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? [])
        .some((e: any) => e.type === 'topic' && e.id === id),
      nodeId, { timeout: 2500, polling: 200 }).then(() => true).catch(() => false)
    if (ok) {
      await page.waitForTimeout(150)
      if (await isSelected(page, nodeId)) return
    }
    await page.mouse.move(p.x + 300, p.y + 180)
    await page.waitForTimeout(300)
  }
  throw new Error(`click on topic ${nodeId} never became stable selection`)
}

const linkOf = (page: Page, id: string) =>
  page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === nid) { hit = n.attrs?.link ?? null; return }
      for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    return hit
  }, id)

/** headless 下 Meta+K 可能被浏览器保留键抢走——合成页面级 keydown 走完整 keymap 链，返回 defaultPrevented */
async function pressMetaK(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })
    document.body.dispatchEvent(e)
    return e.defaultPrevented
  })
}

const iconOn = (page: Page, id: string) =>
  page.evaluate((nid) => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    let hit = false
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    const walk = (n: any, d = 0) => { if (hit || d > 60) return; if (String(n?.name ?? '') === 'part-link:' + nid) hit = true; for (const c of kids(n)) walk(c, d + 1) }
    walk(app.tree)
    return hit
  }, id)

const firstLeaf = (page: Page) =>
  page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached[0].id)

test('Cmd+K 落库 href→重开回显→undo→空串清除', async ({ page }) => {
  await boot(page)
  const id = await firstLeaf(page)
  await clickTopic(page, id)

  // Cmd+K 开对话框（合成 keydown；断言 keymap 已 preventDefault 拦截浏览器抢键）
  expect(await pressMetaK(page)).toBe(true)
  const box = page.locator('.tomind-link-dialog input')
  await expect(box).toBeVisible()

  // 落库
  await box.fill('https://example.com/notes')
  await box.press('Enter')
  await expect(page.locator('.tomind-link-dialog')).toHaveCount(0)
  await page.waitForTimeout(250)
  expect(await linkOf(page, id)).toMatchObject({ href: 'https://example.com/notes' })
  expect(await iconOn(page, id)).toBe(true) // part-link 角标上屏

  // undo 一步还原
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(250)
  expect(await linkOf(page, id)).toBeNull()

  // 重开：回显（undo 后为空）
  await clickTopic(page, id)
  await pressMetaK(page)
  await expect(box).toBeVisible()
  expect(await box.inputValue()).toBe('')
  await box.fill('https://x.io/a')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(250)
  expect(await linkOf(page, id)).toMatchObject({ href: 'https://x.io/a' })

  // 再开：回显现有 href；空串回车=清除
  await clickTopic(page, id)
  await pressMetaK(page)
  expect(await box.inputValue()).toBe('https://x.io/a')
  await box.fill('')
  await box.press('Enter')
  await page.waitForTimeout(250)
  expect(await linkOf(page, id)).toBeNull()
  expect(await iconOn(page, id)).toBe(false) // 清除后角标消失

  // Esc 取消不落库
  await clickTopic(page, id)
  await pressMetaK(page)
  await box.fill('https://never.saved')
  await box.press('Escape')
  await expect(page.locator('.tomind-link-dialog')).toHaveCount(0)
  await page.waitForTimeout(200)
  expect(await linkOf(page, id)).toBeNull()
})

test('链接图标点击 → window.open 开链（part 桥）', async ({ page }) => {
  await boot(page)
  const id = await firstLeaf(page)
  await clickTopic(page, id)
  expect(await pressMetaK(page)).toBe(true)
  const box = page.locator('.tomind-link-dialog input')
  await expect(box).toBeVisible()
  await box.fill('https://xmind.app/')
  await box.press('Enter')
  await expect(page.locator('.tomind-link-dialog')).toHaveCount(0)
  await page.waitForTimeout(300)

  const calls = await page.evaluate((nid: string) => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const tree = (sheet as any).app.tree
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    let el: any = null
    const walk = (n: any, d = 0) => {
      if (el || !n || d > 60) return
      if (String(n?.name ?? '') === 'part-link:' + nid) { el = n; return }
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(tree)
    if (!el) return ['NO_ELEMENT']
    const got: string[] = []
    const orig = window.open
    ;(window as any).open = ((...a: any[]) => { got.push(String(a[0])); return null }) as any
    try { el.emit('tap') } finally { window.open = orig }
    return got
  }, id)
  expect(calls).toEqual(['https://xmind.app/'])
})
