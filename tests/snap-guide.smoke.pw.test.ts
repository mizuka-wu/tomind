/**
 * 拖拽磁吸辅助线 e2e（对拍 XMind Vana 2026-12）
 *
 * 现场真相（2026-12-09 probe）：topic group 无 draggable，leafer 死拖不改
 * group 位；拖动中世界位移从 DOM pointer 链换算（client→world）。
 * Fixture：WebMCP tomind_set_doc 把主画布换成 root+两子题（大 demo 场景
 * 邻居过密，可控距离断言需净场；新建画布路径因多 App 事件干扰另案）。
 * 行为锁：阈值内拖动 → 红色辅助线实时亮、松手清除；阈值外（双轴均 >10px）无线。
 * （落库通道 dragHandler 未 bind = 现状无 topic 拖拽落库，另案。）
 */
import { test, expect } from '@playwright/test'

async function load(page: import('@playwright/test').Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(800)
  const setRes = await page.evaluate(async () => {
    const mc: any = (document as any).modelContext ?? (navigator as any).modelContext
    const tools = await Promise.resolve(mc.getTools?.() ?? [])
    const tool = (Array.isArray(tools) ? tools : []).find((t: any) => t.name === 'tomind_set_doc')
    if (!tool) return { success: false, error: 'no-set-doc' }
    const res = await mc.executeTool(tool, {
      tree: { title: 'ROOT', children: [{ title: 'AAA topic' }, { title: 'BBB topic' }] },
    })
    const out = res?.content?.find?.((c: any) => c.type === 'result')?.result?.value ?? res
    return typeof out === 'string' ? JSON.parse(out) : out
  })
  expect(setRes.success, `set_doc fixture: ${setRes.error ?? 'ok'}`).toBe(true)
  await page.waitForTimeout(700)
}

interface Scene {
  ax: number
  ay: number
  aBox: { x: number; y: number; width: number; height: number }
  rootBox: { x: number; y: number; width: number; height: number }
  vpX: number
  vpY: number
}

async function scene(page: import('@playwright/test').Page): Promise<Scene | null> {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const layout = sheet.layoutEngine.getLayoutResult()
    const doc = sheet.state.doc
    const vp = sheet.viewport
    const rootBox = layout.nodes.get(doc.id)
    if (!rootBox) return null
    // A = 第一个屏幕可视子题（y>30 避开视口顶裁切）
    for (const c of doc.children?.attached ?? []) {
      const bx = layout.nodes.get(c.id)
      if (!bx || !Number.isFinite(bx.x) || bx.y < 30) continue
      const sx = vp.x + bx.x + bx.width / 2
      const sy = vp.y + bx.y + bx.height / 2
      if (sx < 40 || sy < 40 || sx > 1400 || sy > 860) continue
      return {
        ax: sx, ay: sy,
        aBox: { x: bx.x, y: bx.y, width: bx.width, height: bx.height },
        rootBox: { x: rootBox.x, y: rootBox.y, width: rootBox.width, height: rootBox.height },
        vpX: vp.x, vpY: vp.y,
      }
    }
    return null
  })
}

async function redLineCount(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const zl = sheet.app.tree.zoomLayer ?? sheet.app.tree
    return (zl.children ?? []).filter((c: any) => c.fill === '#ff0000').length
  })
}

test.describe('拖拽磁吸辅助线（Vana 对拍）', () => {
  test('阈值内拖动红色辅助线实时亮，松手清除', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 终点：A 左缘 = root 左缘 + 4px（阈值 10 内，纵向磁吸亮线）
    const endX = sc.ax - (sc.aBox.x - sc.rootBox.x - 4)
    await page.mouse.move(sc.ax, sc.ay)
    await page.mouse.down()
    await page.mouse.move((sc.ax + endX) / 2, sc.ay, { steps: 10 })
    await page.mouse.move(endX, sc.ay, { steps: 10 })
    await page.waitForTimeout(100)
    expect(await redLineCount(page)).toBeGreaterThan(0)
    await page.mouse.up()
    await page.waitForTimeout(150)
    expect(await redLineCount(page)).toBe(0)
  })

  test('阈值外（双轴均 >10px）无线', async ({ page }) => {
    await load(page)
    const s = await scene(page)
    expect(s).toBeTruthy()
    const sc = s as Scene
    // 终点：A 摆到 root 右下空区——左缘距 root 左缘 200px，顶边距 root 底边 40px
    const targetWorldX = sc.rootBox.x + 200
    const targetWorldY = sc.rootBox.y + sc.rootBox.height + 40
    const endX = sc.ax + (targetWorldX - sc.aBox.x)
    const endY = sc.ay + (targetWorldY - sc.aBox.y)
    await page.mouse.move(sc.ax, sc.ay)
    await page.mouse.down()
    await page.mouse.move((sc.ax + endX) / 2, (sc.ay + endY) / 2, { steps: 10 })
    await page.mouse.move(endX, endY, { steps: 10 })
    await page.waitForTimeout(100)
    expect(await redLineCount(page)).toBe(0)
    await page.mouse.up()
  })
})
