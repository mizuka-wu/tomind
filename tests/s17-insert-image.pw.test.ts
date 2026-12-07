/**
 * S17 插入图片 e2e（Vana insertImage）：topic.setImage 落库+动态挂渲染 / undo / 清除
 * / image.openPicker 走真实 file chooser 出 dataURL
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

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

const firstLeaf = (page: Page) =>
  page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().state.doc.children.attached[0].id)

const setImageCmd = (page: Page, id: string, url: string) =>
  page.evaluate(([nid, u]) => {
    ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('topic.setImage', { nodeId: nid, url: u })
  }, [id, url])

const imageOf = (page: Page, id: string) =>
  page.evaluate((nid) => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    let hit: any = null
    const walk = (n: any) => {
      if (hit || !n) return
      if (n.id === nid) { hit = n.attrs?.image ?? null; return }
      for (const k of ['attached', 'detached', 'callout', 'summary']) for (const c of (n.children?.[k] ?? [])) walk(c)
    }
    walk(doc)
    return hit
  }, id)

/** leafer 树中 Image 元素总数（验动态挂载链路） */
const imageCount = (page: Page) =>
  page.evaluate(() => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    let count = 0
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    const walk = (n: any, d = 0) => {
      if (d > 60) return
      if (String(n?.tag ?? '') === 'Image') count++
      for (const c of kids(n)) walk(c, d + 1)
    }
    walk(app.tree)
    return count
  })

test.describe.configure({ mode: 'serial' }) // CPU 争用 flake：文件链+坐标轮询在满 workers 下超时（全量 2/3 次红，单跑全绿）

test('setImage 落库→动态上屏→undo→清除；openPicker 真实文件链', async ({ page }) => {
  await boot(page)
  const id = await firstLeaf(page)
  const url = 'data:image/png;base64,' + PNG_1PX.toString('base64')

  const before = await imageCount(page)
  await setImageCmd(page, id, url)
  await page.waitForTimeout(400)
  expect((await imageOf(page, id))?.url).toBe(url)
  expect(await imageCount(page)).toBe(before + 1) // 后挂图动态创建（P0-5 接线后恢复）
  // part 元素命名与挂载验证
  expect(await page.evaluate((nid) => {
    const app = (window as any).__tomind.workbook.getActiveSheet().app
    let hit = false
    const kids = (n: any) => (n?.children?.length ? n.children : n?.list ?? [])
    const walk = (n: any, d = 0) => { if (hit || d > 60) return; if (String(n?.name ?? '') === 'part-image:' + nid) hit = true; for (const c of kids(n)) walk(c, d + 1) }
    walk(app.tree)
    return hit
  }, id)).toBe(true)

  await page.keyboard.press('Meta+z')
  await page.waitForTimeout(300)
  expect(await imageOf(page, id)).toBeNull()

  await setImageCmd(page, id, url)
  await page.waitForTimeout(200)
  await setImageCmd(page, id, '') // 空 url 清除
  await page.waitForTimeout(300)
  expect(await imageOf(page, id)).toBeNull()

  // 真实 file chooser：clickTopic 选靶子 → openPicker → setFiles → dataURL 落库
  const tid = await page.evaluate((nid) => {
    const ws = (window as any).__tomind.workbook.getActiveSheet()
    const doc = ws.state.doc
    let parent: any = null
    const walk = (n: any) => { if (parent || !n) return; if (n.id === nid) { parent = n; return } for (const k of ['attached','detached','callout','summary']) for (const c of (n.children?.[k] ?? [])) walk(c) }
    walk(doc)
    ws.executeCommand('topic.addChild', { nodeId: nid, title: '插图靶子' })
    // 新子在重放后的 doc 里重新定位：按 title 找最后一个
    let hit: string = ''
    const find = (n: any) => { if (hit || !n) return; if (String(n.attrs?.title) === '插图靶子') hit = n.id; for (const k of ['attached','detached','callout','summary']) for (const c of (n.children?.[k] ?? [])) find(c) }
    find(ws.state.doc)
    return hit
  }, id)
  expect(tid).toBeTruthy()
  await page.waitForTimeout(400)
  await clickTopic(page, tid)
  const chooser = page.waitForEvent('filechooser', { timeout: 5000 })
  const ok = await page.evaluate(() => (window as any).__tomind.workbook.getActiveSheet().executeCommand('image.openPicker'))
  expect((ok as any)?.success ?? ok).toBe(true)
  const fc = await chooser
  await fc.setFiles({ name: 'shot.png', mimeType: 'image/png', buffer: PNG_1PX })
  await expect.poll(() => imageOf(page, tid), { timeout: 15_000 }).toMatchObject({ url: expect.stringContaining('data:image/png') })
})
