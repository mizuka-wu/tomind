/**
 * 五区蓝图第二批行为锁：顶栏 menubar + 右侧样式 inspector
 * 1) 顶栏四菜单开/关/外点关，下拉行点击执行命令并关
 * 2) inspector 选主题→点填充色块→node.attrs.style 写入 + aria-pressed 回显 + undo 回退
 * 3) 未选中时 inspector 禁用（提示可见）
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

const selectFirstTopic = (page: Page) => page.evaluate(() => {
  const sheet = (window as any).__tomind.workbook.getActiveSheet()
  const id = (sheet.state.doc.children?.attached ?? [])[0]?.id
  sheet.executeCommand('selection.select', { nodeId: id })
  return id as string
})

test.describe('顶栏 menubar', () => {
  test('四菜单存在；点击开下拉；再点关；外点关', async ({ page }) => {
    await boot(page)
    const titles = await page.evaluate(() =>
      [...document.querySelectorAll('.tm-menubar-btn')].map(b => b.textContent))
    expect(titles).toEqual(['文件', '编辑', '插入', '视图'])

    await page.click('.tm-menubar-btn:has-text("插入")')
    await page.waitForSelector('.tm-menu-dropdown', { state: 'visible' })
    const expanded = await page.evaluate(() =>
      [...document.querySelectorAll('.tm-menubar-btn')].find(b => b.textContent === '插入')?.getAttribute('aria-expanded'))
    expect(expanded).toBe('true')

    // 再点同按钮 → 关
    await page.click('.tm-menubar-btn:has-text("插入")')
    await page.waitForSelector('.tm-menu-dropdown', { state: 'detached' })

    // 打开后点空白 → 关（关监听挂在 rAF 一帧后防自杀，等它就位再外点）
    await page.click('.tm-menubar-btn:has-text("插入")')
    await page.waitForSelector('.tm-menu-dropdown', { state: 'visible' })
    await page.waitForTimeout(150)
    await page.mouse.click(700, 450)
    await page.waitForSelector('.tm-menu-dropdown', { state: 'detached' })
  })

  test('下拉行执行命令：插入子主题使选中节点 children+1', async ({ page }) => {
    await boot(page)
    const id = await selectFirstTopic(page)
    const before = await page.evaluate((nid) => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      return (sheet.state._nodeMap.get(nid).children?.attached ?? []).length
    }, id)

    await page.click('.tm-menubar-btn:has-text("插入")')
    await page.waitForSelector('.tm-menu-dropdown', { state: 'visible' })
    await page.click('.tm-menu-dropdown .tm-menu-item:has-text("子主题")')
    await page.waitForSelector('.tm-menu-dropdown', { state: 'detached' })

    const after = await page.evaluate((nid) => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      return (sheet.state._nodeMap.get(nid).children?.attached ?? []).length
    }, id)
    expect(after).toBe(before + 1)
  })
})

test.describe('样式 inspector', () => {
  test('未选中 → 禁用提示', async ({ page }) => {
    await boot(page)
    const hint = await page.evaluate(() =>
      document.querySelector('#tomind-inspector .tm-field-label')?.textContent)
    expect(hint).toContain('未选中')
    const pe = await page.evaluate(() =>
      (document.querySelector('#tomind-inspector') as HTMLElement).style.pointerEvents)
    expect(pe).toBe('none')
  })

  test('选主题→点蓝块→attrs 写入+回显高亮+undo 回退', async ({ page }) => {
    await boot(page)
    const id = await selectFirstTopic(page)
    await page.waitForFunction(() =>
      (document.querySelector('#tomind-inspector') as HTMLElement).style.pointerEvents === 'auto')

    await page.click('#tomind-inspector .tm-swatch[data-style-key="fillColor"]:nth-child(7)') // 蓝
    const res = await page.evaluate((nid) => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      const fill = sheet.state._nodeMap.get(nid)?.attrs?.style?.fillColor
      const pressed = [...document.querySelectorAll<HTMLElement>('#tomind-inspector .tm-swatch[aria-pressed="true"]')].map(s => s.title)
      sheet.executeCommand('history.undo')
      const afterUndo = sheet.state._nodeMap.get(nid)?.attrs?.style?.fillColor ?? null
      return { fill, pressed, afterUndo }
    }, id)
    expect(res.fill).toBe('#2196f3')
    expect(res.pressed).toContain('蓝')
    expect(res.afterUndo).not.toBe('#2196f3')
  })

  test('形状 select 写入 shapeClass，默认项删键', async ({ page }) => {
    await boot(page)
    const id = await selectFirstTopic(page)
    await page.selectOption('#tomind-inspector .tm-select', 'ellipse')
    const written = await page.evaluate((nid) => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      return sheet.state._nodeMap.get(nid)?.attrs?.style?.shapeClass
    }, id)
    expect(written).toBe('ellipse')

    await page.selectOption('#tomind-inspector .tm-select', '')
    const cleared = await page.evaluate((nid) => {
      const sheet = (window as any).__tomind.workbook.getActiveSheet()
      return sheet.state._nodeMap.get(nid)?.attrs?.style?.shapeClass ?? null
    }, id)
    expect(cleared).toBeNull()
  })
})
