/**
 * 隐形编辑器（armed 键入）行为锁：
 * 1) 选中主题静置 ~400ms → armed；打字母 = 全量替换进入编辑，Enter 提交写回 model
 * 2) armed 态按编辑键集（Tab）→ 跳过编辑、放行 keymap（建子题），隐形 input 不接管
 */
import { test, expect } from '@playwright/test'

/** 在场景树里找一个可点的 topic 标题 Text，返回屏幕坐标（必要时平移 tree 入画） */
async function pickTopicAt(page: import('@playwright/test').Page) {
  return page.evaluate(() => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    const kids = (n: any): any[] => (n?.children?.length ? n.children : n?.list ?? [])
    let hit: any = null
    const walk = (n: any, d = 0) => {
      if (hit || d > 40) return
      if (String(n?.tag).toLowerCase() === 'text' && String(n?.name ?? '').startsWith('topic-title:') && n.text) hit = n
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    if (!hit) return { err: 'no topic title text' }
    let sx = 0, sy = 0, n: any = hit
    const chain: any[] = []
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
    const nodeId = String(hit.name).replace('topic-title:', '')
    return { x: sx, y: sy, text: String(hit.text), nodeId }
  })
}

async function boot(page: import('@playwright/test').Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

/** 点 topic 并等 armed（隐形 input 聚焦）；满载并发下 tap 偶发丢失/调度延迟 → 补点一次再等 */
async function clickAndWaitArmed(page: import('@playwright/test').Page, x: number, y: number) {
  const armedNow = () => page.waitForFunction(() => {
    const el = document.querySelector<HTMLInputElement>('.tomind-hidden-editor')
    return el !== null && el === document.activeElement
  }, undefined, { timeout: 10_000, polling: 100 })
  await page.mouse.click(x, y)
  try {
    await armedNow()
  } catch {
    // 补一次干净选择（先点空白清 selection，再点目标）
    const rect = await page.locator('canvas').first().boundingBox()
    await page.mouse.click(rect!.x + 20, rect!.y + rect!.height - 20)
    await page.waitForTimeout(150)
    await page.mouse.click(x, y)
    await armedNow()
  }
}

test('armed 键入：选中静置后打字母 = 全量替换编辑，Enter 提交写回 model', async ({ page }) => {
  await boot(page)
  const t = await pickTopicAt(page)
  expect((t as any).err).toBeUndefined()
  const rect = await page.locator('canvas').first().boundingBox()

  await clickAndWaitArmed(page, rect!.x + (t as any).x + 24, rect!.y + (t as any).y + 8)

  // armed：隐形 input 已聚焦但未编辑
  const armed = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>('.tomind-hidden-editor')
    return { focused: el === document.activeElement, value: el?.textContent ?? null }
  })
  expect(armed.focused).toBe(true)

  // 键入 → 全量替换（首字符即内容），继续打字，Enter 提交
  await page.keyboard.press('A')
  await page.keyboard.press('b')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)

  const after = await page.evaluate((id: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return find(doc)?.attrs?.title ?? null
  }, (t as any).nodeId)
  expect(after).toBe('Ab')
})

test('armed 编辑键集跳过：静置后按 Tab = 放行 keymap 建子题，不进编辑态', async ({ page }) => {
  await boot(page)
  const t = await pickTopicAt(page)
  expect((t as any).err).toBeUndefined()
  const rect = await page.locator('canvas').first().boundingBox()

  await clickAndWaitArmed(page, rect!.x + (t as any).x + 24, rect!.y + (t as any).y + 8)

  const kidsBefore = await page.evaluate((id: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    return find(doc)?.children?.attached?.length ?? 0
  }, (t as any).nodeId)

  await page.keyboard.press('Tab')
  await page.waitForTimeout(400)

  const res = await page.evaluate((id: string) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const find = (n: any): any =>
      n.id === id ? n : (n.children?.attached ?? []).reduce((a: any, c: any) => a ?? find(c), null)
    const el = document.querySelector<HTMLInputElement>('.tomind-hidden-editor')
    return {
      kids: find(doc)?.children?.attached?.length ?? 0,
      title: find(doc)?.attrs?.title ?? null,
      editorActive: el === document.activeElement && (el?.textContent ?? '') !== '',
    }
  }, (t as any).nodeId)

  expect(res.kids).toBe(kidsBefore + 1) // keymap 生效
  expect(res.title).toBe((t as any).text) // 未被键入编辑改动
  expect(res.editorActive).toBe(false) // 隐形编辑器没接管
})
