/**
 * S11 Vana A 批键位锁：Mod-/ 折叠 / Mod-3 优先级标记 / Mod-D 副本 / Shift+方向 扩展选
 * 命令语义在 vana-a-batch.test.ts 单测锁，本锁验键→命令联动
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

/** 找一个有 ≥2 子且有父的节点 */
async function nodeWithKids(page: Page) {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const doc = sheet.state.doc
    if (!doc) return null
    const kids = (n: any) => (n?.children?.attached ?? [])
    let hit: any = null
    const walk = (n: any, parent: any) => {
      if (hit || !n) return
      const cs = kids(n)
      if (parent && parent.id !== doc.id && cs.length >= 2) {
        hit = { id: n.id, kidCount: cs.length }
        return
      }
      for (const c of cs) walk(c, n)
    }
    walk(doc, null)
    return hit
  })
}

/** 找任一非根叶子主题 */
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

/** 按 id 定位并点击选中（必要时平移 tree 入画） */
async function clickTopicById(page: Page, nodeId: string) {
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
  await page.mouse.click(pos!.x, pos!.y)
  await page.waitForTimeout(250)
}

/** 全树节点总数 */
const docSize = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  let n = 0
  const walk = (x: any) => { n++; for (const c of (x?.children?.attached ?? [])) walk(c) }
  walk(doc)
  return n
})

const nodeAttrs = (page: Page, id: string) => page.evaluate((nid) => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  let hit: any = null
  const walk = (n: any) => {
    if (hit || !n) return
    if (n.id === nid) { hit = n; return }
    for (const c of (n.children?.attached ?? [])) walk(c)
  }
  walk(doc)
  return hit ? { collapsed: hit.attrs?.collapsed, markers: hit.attrs?.markers ?? [] } : null
}, id)

const selCount = (page: Page) => page.evaluate(() =>
  ((window as any).__tomind.workbook.getActiveSheet().state.selection?.elements ?? []).length)

test.describe('S11 Vana A 批键位', () => {
  test('Mod-/ 折叠 ⇄ 展开（toggle）', async ({ page }) => {
    await boot(page)
    const hit = await nodeWithKids(page)
    expect(hit).not.toBeNull()
    await clickTopicById(page, hit!.id)
    await page.keyboard.press('Meta+/')
    await page.waitForTimeout(250)
    expect((await nodeAttrs(page, hit!.id))?.collapsed).toBe(true)
    await page.keyboard.press('Meta+/')
    await page.waitForTimeout(250)
    expect((await nodeAttrs(page, hit!.id))?.collapsed).toBeFalsy()
  })

  test('Mod-3 打 priority-3 标记，Mod-5 同族替换', async ({ page }) => {
    await boot(page)
    const leaf = await anyLeaf(page)
    expect(leaf).not.toBeNull()
    await clickTopicById(page, leaf!.id)
    await page.keyboard.press('Meta+3')
    await page.waitForTimeout(250)
    expect((await nodeAttrs(page, leaf!.id))?.markers).toEqual([{ id: 'priority-3' }])
    await page.keyboard.press('Meta+5')
    await page.waitForTimeout(250)
    expect((await nodeAttrs(page, leaf!.id))?.markers).toEqual([{ id: 'priority-5' }])
  })

  test('Mod-D 副本紧随其后（undo 一步还原）', async ({ page }) => {
    await boot(page)
    const hit = await nodeWithKids(page)
    expect(hit).not.toBeNull()
    await clickTopicById(page, hit!.id)
    const before = await docSize(page)
    // 真实键组合：Cmd+D 书签属可 preventDefault 类加速键，keymap handled 后拦下（用户实证口径）
    await page.keyboard.press('Meta+d')
    await page.waitForTimeout(300)
    expect(await docSize(page)).toBeGreaterThan(before)
    await page.keyboard.press('Meta+z')
    await page.waitForTimeout(300)
    expect(await docSize(page)).toBe(before)
  })

  test('Shift+ArrowDown 扩展选区追加不替换', async ({ page }) => {
    await boot(page)
    const hit = await nodeWithKids(page)
    expect(hit).not.toBeNull()
    await clickTopicById(page, hit!.id)
    expect(await selCount(page)).toBe(1)
    await page.keyboard.press('Shift+ArrowDown')
    await page.waitForTimeout(250)
    expect(await selCount(page)).toBe(2)
  })

  test('Alt+↑/↓ map balanced 分侧保护：左列首题上移 no-op（不跨界翻右列）', async ({ page }) => {
    await boot(page)
    await page.evaluate(async () => {
      const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
      const tools = await Promise.resolve(mc.getTools?.() ?? [])
      const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
      await mc.executeTool(tool, { tree: { title: 'ROOT', children: [{ title: 'T1' }, { title: 'T2' }, { title: 'T3' }, { title: 'T4' }] } })
    })
    await page.waitForFunction(() => {
      const sheet = (window as any).__tomind?.workbook?.getActiveSheet()
      const doc = sheet?.state?.doc
      if (!doc || (doc.children?.attached?.length ?? 0) !== 4) return false
      if ((sheet.layoutEngine?.getLayoutResult?.().nodes?.size ?? 0) < 5) return false
      const b = sheet.getWorldBounds(doc.id)
      if (!b || !Number.isFinite(b.y)) return false
      const key = `${Math.round(b.x)}:${Math.round(b.y)}`
      const st = (window as any).__layoutStable as { key: string; n: number } | undefined
      if (st && st.key === key) { st.n += 1; return st.n >= 2 }
      ;(window as any).__layoutStable = { key, n: 0 }
      return false
    }, undefined, { timeout: 20_000, polling: 300 })
    await page.waitForTimeout(200)
    const info = await page.evaluate(() => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const doc = sheet.state.doc
      const vp = sheet.viewport
      const L = sheet.layoutEngine.getLayoutResult()
      const rc = L.nodes.get(String(doc.id))!
      const pcx = rc.x + rc.width / 2
      const kids = doc.children.attached
      const left = kids.filter((k: any) => {
        const b = L.nodes.get(String(k.id))!
        return b.x + b.width / 2 < pcx
      })
      if (left.length === 0) return null
      const firstLeft = left[0]
      const b = L.nodes.get(String(firstLeft.id))!
      return { x: vp.x + (b.x + b.width / 2) * vp.zoom, y: vp.y + (b.y + b.height / 2) * vp.zoom,
        order: kids.map((k: any) => String(k.attrs.title ?? '')) }
    })
    test.skip(info === null, '布局未出现左列')
    const p0 = info as { x: number; y: number; order: string[] }
    await page.mouse.click(p0.x, p0.y)
    await page.waitForTimeout(150)
    await page.keyboard.press('Alt+ArrowUp')
    await page.waitForTimeout(250)
    const after = await page.evaluate(() => {
      const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
      return doc.children.attached.map((k: any) => String(k.attrs.title ?? ''))
    })
    // 左列首题向上=列内已是头=保侧 no-op（旧病=与右列末题交换=跨界横跳）
    expect(after).toEqual(p0.order)
  })
})
