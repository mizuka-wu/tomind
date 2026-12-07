import { test } from '@playwright/test'

// 临时：root 标题 layout 分量（跑完即删）
test('root title layout parts', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
  await page.waitForTimeout(1000)
  const out = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet() as any
    const root = sheet.state.doc
    const le = sheet.layoutEngine
    const res = le.compute ? le.compute(sheet.state) : null
    const n = res?.nodes?.get(root.id)
    const kids = (x: any) => (x?.children?.length ? x.children : x?.list ?? [])
    let t: any = null
    const w = (e: any, d: number) => { if (t || d > 18) return; if (String(e?.name ?? '') === `topic-title:${root.id}`) { t = e; return } for (const c of kids(e)) w(c, d + 1) }
    w(sheet.app.tree, 0)
    const parts = n ? Object.fromEntries(Object.entries(n).filter(([k]) => /title|width|height|x$|y$|margin/i.test(k)).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v)?.slice(0, 90) : v])) : 'no-node'
    return { node: parts, textW: t?.width, textX: t?.x, textRealW: t?.__wrapWidth ?? 'n/a' }
  })
  console.log('PARTS =', JSON.stringify(out, null, 1))
})
