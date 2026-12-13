/**
 * S19 富文本容器/总结锁（对拍 B 组增量）：
 * 1) boundary/summary 的 attributeTitle 走通 title.applyStyle → live doc 回写
 *    （units 分段 + title 同步 plain 字符串，节点类型同构不偏科）
 * 2) 大字号应用后画布像素重绘（截图 diff），样式不写死不刷的回归防线
 * 3) 普通 topic 对照组同锁（三态同一条命令路）
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

async function boot(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
  // 全图适应视口：boundary/summary/长 topic 分散在 map 各象限，
  // 不 fit 的话改动发生在 clip 屏幕区外，像素断言测的是空气
  await page.evaluate(() => {
    ;(window as any).__tomind.workbook.getActiveSheet().executeCommand('viewport.fitMap')
  })
  await page.waitForTimeout(500)
}

/** demo 启动注入的 boundary/summary（挂在首层主题上） */
const containerIds = (page: Page) => page.evaluate(() => {
  const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
  const found: Record<string, string | null> = { boundary: null, summary: null, topic: null }
  const titleOf = (n: any): string => typeof n?.attrs?.title === 'string' ? n.attrs.title : ''
  const walk = (n: any): void => {
    if (n.type === 'boundary' && !found.boundary) found.boundary = n.id
    if (n.type === 'summary' && !found.summary) found.summary = n.id
    // topic 对照组要长标题（>2 字才能切出多 run，验渲染分段）
    if (!found.topic && n.type === 'topic' && titleOf(n).length > 2) found.topic = n.id
    for (const arr of Object.values(n.children ?? {}) as any[][]) for (const c of arr) walk(c)
  }
  for (const child of doc.children?.attached ?? []) walk(child)
  return found
})

const titleState = (page: Page, id: string) => page.evaluate((nid) => {
  const attrs = (window as any).__tomind.workbook.getActiveSheet().state._nodeMap?.get(nid)?.attrs
  const at = attrs?.attributeTitle as Array<Record<string, unknown>> | undefined
  return {
    title: typeof attrs?.title === 'string' ? attrs.title : null,
    units: (Array.isArray(at) ? at : []).map(u => ({
      text: String(u.text ?? ''),
      size: (u['fo:font-size'] as string | undefined) ?? null,
    })),
  }
}, id)

async function applyBig(page: Page, id: string) {
  await page.evaluate((nid) => {
    ;(window as any).__tomind.workbook.getActiveSheet()
      .executeCommand('title.applyStyle', { nodeId: nid, range: [0, 2], style: { 'fo:font-size': '28' } })
  }, id)
  await page.waitForTimeout(400)
}

async function shot(page: Page, name: string): Promise<Buffer> {
  const buf = await page.screenshot({ clip: { x: 0, y: 0, width: 1200, height: 800 } })
  const file = path.join(import.meta.dirname, '.shots', `${name}.png`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buf)
  return buf
}

for (const kind of ['boundary', 'summary', 'topic'] as const) {
  test(`${kind}：title.applyStyle 富文本回写 + 画布重绘`, async ({ page }) => {
    await boot(page)
    const ids = await containerIds(page)
    const id = ids[kind]
    expect(id, `${kind} 节点应存在（demo 注入 boundary/summary）`).toBeTruthy()

    const before = await shot(page, `s19-${kind}-before`)
    await applyBig(page, id!)
    const after = await shot(page, `s19-${kind}-after`)

    // 数据回写：选中前缀成 28 号 unit，title 保持 plain 字符串
    const st = await titleState(page, id!)
    expect(typeof st.title, 'title 必须保持 plain 字符串（消费端零改动约定）').toBe('string')
    expect(st.units.length, 'units 应非空').toBeGreaterThanOrEqual(1)
    expect(st.units.map(u => u.text).join(''), 'units 拼接应与 plain title 等长').toBe(st.title)
    expect(st.units[0].size).toBe('28')
    expect((st.units[0].text ?? '').length).toBeLessThanOrEqual(2)
    if (st.title.length > 2) {
      expect(st.units.length, '标题长于选区应分段').toBeGreaterThanOrEqual(2)
      expect(st.units.some(u => u.size === null), '未选中区段应无字号覆盖').toBeTruthy()
    }

    // 渲染重绘：大字号改变行高/字距，画布截图编码字节必变（像素同则字节必同）
    expect(after.equals(before), `${kind} 应用字号后画布应重绘`).toBe(false)
  })
}
