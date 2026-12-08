import { test } from '@playwright/test'

// 临时：replacement 元字符语义（跑完删）
test('replacement-metachar', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 300 })
  await page.waitForTimeout(2000)
  const out = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const ed = sheet as any
    const p = sheet.state.doc.children.attached[2].id
    ed.executeCommand('topic.addChild', { nodeId: p, title: '特价焊接机' })
    // 替换串含 $& 与 $1：旧实现会把 $& 展开成整个匹配
    const r = ed.executeCommand('topic.replaceAll', { query: '焊接机', replacement: 'A$&B$1C' })
    let title = ''
    const w = (n: any) => { if (String(n.attrs?.title ?? '').startsWith('特价')) title = String(n.attrs.title); for (const k of ['attached', 'detached']) for (const c of (n.children?.[k] ?? [])) w(c) }
    w(sheet.state.doc)
    return { r: JSON.stringify(r), title, ok: title === '特价A$&B$1C' }
  })
  console.log('REPL-META:', JSON.stringify(out))
})
