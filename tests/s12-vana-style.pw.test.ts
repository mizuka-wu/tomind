/**
 * S12 B 批样式锁（e2e）：选中态 Cmd+B 直加粗（外框让位 Cmd+Shift+B）
 * 编辑态 Cmd+Enter 换行 / Cmd+B 富文本 / 字号 / Shift+Alt 预设
 * 命令语义在 vana-b-style.test.ts 单测锁，本锁验键→模型整链路
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  // 冷启动 demo.xmind 异步加载后 viewport 归位有二次布局刷新，未稳就取点
  // 位=基于中间态空挥（flaky 根源）——等 world 盒两次采样同值
  await page.waitForFunction(() => {
      const w = (window as any).__tomind?.workbook
      if (!w) return false
      const sheet = w.getActiveSheet()
      const doc = sheet?.state?.doc
      if (!doc) return false
      // 载入完成前初始空态两采样也同值——先见足量布局节点
      const min = (window as any).__minNodes ?? 2
      if ((sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < min) return false
      const b = sheet.getWorldBounds(doc.id)
      if (!b || !Number.isFinite(b.y)) return false
      // world 盒连续三采样同值才放行（二次刷新窗口 300ms 级）
      const key = `${Math.round(b.x)}:${Math.round(b.y)}`
      const st = (window as any).__layoutStable as { key: string; n: number } | undefined
      if (st && st.key === key) { st.n += 1; return st.n >= 2 }
      ;(window as any).__layoutStable = { key, n: 0 }
      return false
    }, undefined, { timeout: 20_000, polling: 300 })
  await page.waitForTimeout(300)
}

async function anyLeaf(page: Page) {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    if (!doc) return null
    const kids = (n: any) => (n?.children?.attached ?? [])
    let hit: any = null
    const walk = (n: any, parent: any) => {
      if (hit || !n) return
      const cs = kids(n)
      if (parent && parent.id !== doc.id && cs.length === 0) { hit = { id: n.id }; return }
      for (const c of cs) walk(c, n)
    }
    walk(doc, null)
    return hit
  })
}

/** 按 id 在 leafer 场景图拿屏幕坐标（s11 久经考验姿势：topic-title:<id> 父链累加 + 出画平移） */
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

  const waitEditFocus = (page: Page) => page.waitForFunction(() => {
    const el = document.querySelector('.tomind-hidden-editor')
    return el !== null && el === document.activeElement
  }, undefined, { timeout: 5_000, polling: 100 })

const topicAttrs = (page: Page, nodeId: string) =>
  page.evaluate((id) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === id) { hit = n.attrs; return }
      for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    return hit ?? null
  }, nodeId)

test('选中态 Cmd+B 直加粗；Cmd+Shift+B 才是外框', async ({ page }) => {
  await boot(page)
  const leaf = await anyLeaf(page)
  expect(leaf).toBeTruthy()
  const pos = await topicPos(page, leaf.id)
  await page.mouse.click(pos.x, pos.y)
  await page.waitForTimeout(150)

  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(200)
  let attrs = await topicAttrs(page, leaf.id)
  const unit = Array.isArray(attrs.attributeTitle) ? attrs.attributeTitle[0] : {}
  expect(unit?.['fo:font-weight']).toBe('bold')

  // 外框已迁 Cmd+Shift+B：先取基线，再按键验证增量
  const countBoundary = () => page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let c = 0
    const walk = (n: any) => {
      if (!n) return
      if (n.type === 'boundary') c++
      const slot = n?.children
      for (const key of ['attached', 'boundary', 'summary']) for (const x of slot?.[key] ?? []) walk(x)
    }
    walk(doc)
    return c
  })
  const b0 = await countBoundary()
  await page.keyboard.press('Meta+Shift+b')
  await page.waitForTimeout(400)
  expect(await countBoundary()).toBe(b0 + 1)
  // undo 只回外框：bold 安全无恙
  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await countBoundary()).toBe(b0)
  attrs = await topicAttrs(page, leaf.id)
  const unitAfter = (Array.isArray(attrs.attributeTitle) ? attrs.attributeTitle[0] : {}) as any
  expect(unitAfter?.['fo:font-weight']).toBe('bold')
})

test('编辑态 Cmd+Enter 换行 + Cmd+B 富文本，commit 后双保', async ({ page }) => {
  await boot(page)
  const leaf = await anyLeaf(page)
  const pos = await topicPos(page, leaf.id)
  await page.mouse.dblclick(pos.x, pos.y)
  await waitEditFocus(page)
  await page.keyboard.press('Meta+a')
  await page.keyboard.type('AAA')
  await page.keyboard.press('Meta+Enter')
  await page.keyboard.type('BBB')
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  let attrs = await topicAttrs(page, leaf.id)
  expect(String(attrs.title).replace(/\r/g, '')).toBe('AAA\nBBB')

  // 编辑态内 Cmd+B：全选加粗 → commit → attributeTitle 带 bold 且 title 保多行
  // commit 后布局会变，坐标必须重取（旧坐标曾赌中邻题）
  const pos2 = await topicPos(page, leaf.id)
  await page.mouse.dblclick(pos2.x, pos2.y)
  await page.keyboard.press('Meta+a')
  await page.keyboard.press('Meta+b')
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(300)
  attrs = await topicAttrs(page, leaf.id)
  expect(String(attrs.title).replace(/\r/g, '')).toBe('AAA\nBBB')
  const at = attrs.attributeTitle
  expect(Array.isArray(at)).toBe(true)
  expect((at as any[]).some(u => u?.['fo:font-weight'] === 'bold')).toBe(true)
})

test('字号键 Cmd+Shift+. 与预设 Shift+Alt+1/3', async ({ page }) => {
  await boot(page)
  const leaf = await anyLeaf(page)
  const pos = await topicPos(page, leaf.id)
  await page.mouse.click(pos.x, pos.y)
  await page.waitForTimeout(150)

  await page.keyboard.press('Meta+Shift+.')
  await page.waitForTimeout(200)
  let attrs = await topicAttrs(page, leaf.id)
  let unit = (Array.isArray(attrs.attributeTitle) ? attrs.attributeTitle[0] : {}) as any
  expect(Number(unit?.['fo:font-size'])).toBe(16)

  await page.keyboard.press('Alt+Shift+1')
  await page.waitForTimeout(200)
  attrs = await topicAttrs(page, leaf.id)
  unit = (Array.isArray(attrs.attributeTitle) ? attrs.attributeTitle[0] : {}) as any
  expect(unit?.['fo:color']).toBe('#F5222D')

  await page.keyboard.press('Alt+Shift+3')
  await page.waitForTimeout(200)
  attrs = await topicAttrs(page, leaf.id)
  unit = (Array.isArray(attrs.attributeTitle) ? attrs.attributeTitle[0] : {}) as any
  expect(unit?.['fo:text-decoration']).toBe('line-through')
})
