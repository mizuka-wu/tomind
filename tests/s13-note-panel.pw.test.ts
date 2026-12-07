/**
 * S13 备注面板 e2e 锁（Vana showNotesEditor）：
 * Cmd+Shift+N 开面板 → 键入 debounce 落库；富文本 bold 进 noteHtml；
 * 选区切换跟随（旧题先落库）；Esc 关闭 flush
 */
import { test, expect } from '@playwright/test'

test.describe.configure({ mode: 'serial' }) // flush 链在满 workers 下 90s 墙（全量稳定红、单跑全绿）
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  page.on('console', m => { const t = m.text(); if (t.startsWith('DBG')) console.log(t) })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

async function topicPos(page: Page, nodeId: string, tx = 220, ty = 220) {
  // 界外主题用正规 viewport.moveDelta 平移（手改 tree.x 绕过命中树更新），两轮收敛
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

/** 点选题：已选短路 → 平移 → 点击 → 选区确认+落定复检 → 掉选移开重击（防 dblclick 进编辑） */
async function clickTopic(page: Page, nodeId: string, tx = 220, ty = 220) {
  if (await isSelected(page, nodeId)) return
  const p = await topicPos(page, nodeId, tx, ty)
  for (let i = 0; i < 4; i++) {
    await page.mouse.click(p.x, p.y)
    const ok = await page
      .waitForFunction(
        (id) => ((window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? [])
          .some((e: any) => e.type === 'topic' && e.id === id),
        nodeId,
        { timeout: 2500, polling: 200 },
      )
      .then(() => true)
      .catch(() => false)
    if (ok) {
      await page.waitForTimeout(150) // 渲染落定复检（重绘竞态可瞬时吞选区）
      if (await isSelected(page, nodeId)) return
    }
    await page.mouse.move(p.x + 300, p.y + 180) // 复位双击检测窗口
    await page.waitForTimeout(300)
  }
  throw new Error(`click on topic ${nodeId} never became stable selection`)
}

/** 开面板键确认环：掉选导致 openPanel 拒绝时补击选区再按（面板未开状态按键无副作用） */
async function openPanelConfirmed(page: Page, nodeId: string, tx = 220, ty = 220) {
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Meta+Shift+n')
    const vis = await page.waitForSelector('.tomind-note-panel', { timeout: 1500, state: 'attached' }).then(() => true).catch(() => false)
    if (vis) return
    await clickTopic(page, nodeId, tx, ty) // 掉选则补击复检后再来一发
  }
  throw new Error('note panel never opened after 4 confirmed attempts')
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
  await clickTopic(page, leaves[0])
  await openPanelConfirmed(page, leaves[0])
  const panel = page.locator('.tomind-note-panel')
  await expect(panel).toBeVisible()
  const body = panel.locator('div[contenteditable="true"]')
  await body.click()
  await page.keyboard.type('传感器备注')
  await page.waitForTimeout(700)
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
  await clickTopic(page, leaves[0])
  await openPanelConfirmed(page, leaves[0])
  const panel = page.locator('.tomind-note-panel')
  await expect(panel).toBeVisible()
  const body = panel.locator('div[contenteditable="true"]')
  await body.click()
  await page.keyboard.type('甲题备注')
  // 不手动等待 debounce：直接点另一题，靠 followSelection 的 flush 兜底
  await clickTopic(page, leaves[1], 760, 470)
  await page.waitForTimeout(400)
  const a1 = await attrsOf(page, leaves[0])
  expect(a1.note).toBe('甲题备注')
  // 面板内容应换成新题（空）——高负载下回写可能滞后，轮询等离开甲题内容
  await page.waitForFunction(async () => {
    const el = document.querySelector('.tomind-note-panel [contenteditable="true"]')
    return !!el && !el.textContent?.includes('甲题备注')
  }, undefined, { timeout: 4000, polling: 200 })
  const bodyText = await body.innerText()
  expect(bodyText.trim()).toBe('')
  // 新题写备注 → 落新题
  await body.click()
  await page.keyboard.type('乙题备注')
  await page.waitForTimeout(700)
  const a2 = await attrsOf(page, leaves[1])
  expect(a2.note).toBe('乙题备注')
})
