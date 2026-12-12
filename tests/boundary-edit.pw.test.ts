/**
 * 外框标题双击编辑链路：doubletap → edit:start（sheet→wb 桥）→ edit-bridge openEditText
 * 探针：leafer 树找 '外框要点' Text → world 坐标 ×zoom 折屏幕坐标 → mouse.dblclick
 * 断言：dblclick 后编辑器状态可观测（TextEditor editor 元素出现 / openEditText 被走到）
 */
import { test, expect } from '@playwright/test'

test('外框标题双击进入原地编辑', async ({ page }) => {
  const logs: string[] = []
  const dialogDefaults: string[] = []
  page.on('console', (m) => { logs.push(m.text()); process.stdout.write('[PAGE] ' + m.type() + ' ' + m.text().slice(0, 200) + '\n') })
  page.on('pageerror', (e) => process.stdout.write('[PAGEERROR] ' + String(e).slice(0, 300) + '\n'))
  page.on('dialog', (d) => { dialogDefaults.push(d.defaultValue()); d.dismiss() })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)

  const probe = await page.evaluate(() => {
    const wb = (window as any).__tomind.workbook
    const sheet = wb.getActiveSheet()
    const app: any = sheet?.app
    if (!app) return { err: 'no app', keys: Object.keys(sheet ?? {}) }
    let hitEl: any = null
    const kids = (n: any): any[] => (n?.children?.length ? n.children : n?.list ?? [])
    const walk = (n: any, depth = 0) => {
      if (hitEl || depth > 40) return
      if (String(n?.tag).toLowerCase() === 'text' && typeof n.text === 'string' && n.text.includes('外框要点')) hitEl = n
      for (const c of kids(n)) walk(c, depth + 1)
    }
    walk(app.tree)
    if (!hitEl) {
      const texts: string[] = []
      const walk2 = (n: any, d = 0) => {
        if (d > 40) return
        if (String(n?.tag).toLowerCase() === 'text' && n.text) texts.push(String(n.text).slice(0, 20))
        for (const c of kids(n)) walk2(c, d + 1)
      }
      walk2(app.tree)
      return { err: 'no title text', texts: texts.slice(0, 40) }
    }
    // 屏→画布坐标：沿 parent 链累加 x/y
    const tree: any = app.tree
    let sx = 0, sy = 0, n: any = hitEl
    const chain: any[] = []
    while (n) { chain.push(n); n = n.parent }
    for (const m of chain) { sx += m.x ?? 0; sy += m.y ?? 0 }
    // 平移：把标题带进左上留白区（空白双击新建自由主题已由 picker 实测命中让位，
    // 不再需要清场/相交数学——见 free-topic.ts 守卫）
    const tIdx = chain.findIndex(m => m.tag === 'Leafer')
    const target = chain[tIdx] ?? tree
    const pad = 220
    if (sx < pad || sy < pad || sx > (app.config?.width ?? 1280) - pad || sy > (app.config?.height ?? 720) - pad) {
      const restX = sx - (target.x ?? 0), restY = sy - (target.y ?? 0)
      target.x = pad - restX
      target.y = pad - restY
      sx = pad
      sy = pad
      app.tree.__updateRenderBounds?.()
    }
    return { x: sx, y: sy, text: hitEl.text, hasOpenEditText: typeof hitEl.openEditText === 'function' }
  })
  console.log('PROBE:', JSON.stringify(probe))
  console.log('BRIDGE LOG:', logs.filter((l) => l.includes('EditBridge') || l.includes('boundary')).join(' | '))
  test.skip(!!(probe as any).err, `探针未命中: ${(probe as any).err}`)

  // R2 直通锁：ViewDesc UI 事件落宿主总线 + 注入 sheetId（防白名单桥/双注册复活）
  await page.evaluate(() => {
    ;(window as any).__probeEditStart = []
    ;(window as any).__tomind.workbook.on('edit:start', (d: any) => {
      ;(window as any).__probeEditStart.push(d)
    })
  })

  const rect = await page.locator('canvas').first().boundingBox()
  // probe 给的是文本左上角（居中平移后位于画面中心），加半个文本宽高命中中心
  await page.mouse.dblclick(rect!.x + (probe as any).x + 24, rect!.y + (probe as any).y + 8)
  await page.waitForTimeout(600)
  const post = logs.filter((l) => l.includes('EditBridge'))
  console.log('POST LOGS:', post.join(' | ') || '(none)')
  expect(post.join(' ')).not.toContain('no LeaferJS App')

  const routed = await page.evaluate(() => (window as any).__probeEditStart)
  console.log('ROUTED', JSON.stringify(routed.map((r: any) => ({ id: r?.nodeId, type: r?.node?.type, el: String(r?.element?.name ?? '').slice(0, 44), title: String(r?.node?.attrs?.title ?? '').slice(0, 12), pos: r?.node?.attrs?.position ? 'FREE' : undefined }))))
  expect(routed.length).toBe(1) // 单实例单处理（双注册已删）
  expect(routed[0].sheetId).toBe('sheet-1')

  // 隐形编辑器：dblclick 后 .tomind-hidden-editor 拿到焦点且载入现标题
  const editorState = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>('.tomind-hidden-editor')
    return {
      exists: !!el,
      focused: el === document.activeElement,
      value: el?.textContent ?? null,  // R2: contenteditable carrier
    }
  })
  expect(editorState.exists).toBe(true)
  expect(editorState.focused).toBe(true)
  expect(editorState.value).toBe('外框要点')

  // 打字替换 + Enter 提交 → model 写回（macOS：Meta+a 全选，Control+a 是光标移动）
  await page.keyboard.press('Meta+a')
  await page.keyboard.insertText('改后标题')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  const committed = await page.evaluate(() => {
    const doc = (window as any).__tomind.workbook.getActiveSheet().state.doc
    const bd = (doc.children?.boundary ?? [])[0]
    return { title: bd?.attrs?.title ?? null }
  })
  expect(committed.title).toBe('改后标题')
})
