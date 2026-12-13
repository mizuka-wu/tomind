/**
 * UI 壳层第一批行为锁（packages/ui 设计令牌 + 右键菜单键盘导航）：
 * 1) 右键菜单挂 tm-menu/tm-pop 类，frosted 浮层样式来自 CSS 类（backdrop-filter 生效）
 * 2) ↑↓ 循环移动 data-active，Enter 触发并关菜单，Esc 关闭
 * 3) hover 高亮是 CSS 驱动（:hover 伪类改 background，无 JS 换色）
 */
import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'

async function boot(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/')
  await page.waitForFunction(() => !!(window as any).__tomind?.workbook, undefined, { timeout: 60_000, polling: 500 })
  await page.waitForTimeout(600)
}

async function openMenu(page: Page) {
  const target = await page.evaluate(() => {
    const sheet = (window as any).__tomind.workbook.getActiveSheet()
    const id = (sheet.state.doc.children?.attached ?? [])[0]?.id
    sheet.executeCommand('contextMenu.show', { x: 300, y: 250, targetId: id })
    return id
  })
  expect(target).toBeTruthy()
  await page.waitForSelector('.tomind-context-menu', { state: 'visible' })
}

test('右键菜单：tm 类 + frosted 浮层来自 CSS', async ({ page }) => {
  await boot(page)
  await openMenu(page)
  const info = await page.evaluate(() => {
    const menu = document.querySelector('.tomind-context-menu')!
    const cs = getComputedStyle(menu)
    return {
      hasMenuClass: menu.classList.contains('tm-menu'),
      hasPopClass: menu.classList.contains('tm-pop'),
      backdrop: cs.backdropFilter || (cs as any).webkitBackdropFilter,
      radius: parseFloat(cs.borderRadius),
      rows: menu.querySelectorAll('.tm-menu-item').length,
    }
  })
  expect(info.hasMenuClass).toBe(true)
  expect(info.hasPopClass).toBe(true)
  expect(info.backdrop).toContain('blur')
  expect(info.radius).toBeGreaterThan(6)
  expect(info.rows).toBeGreaterThan(0)
})

test('键盘导航：↑↓ 高亮循环、Enter 触发关菜单、Esc 关闭', async ({ page }) => {
  await boot(page)
  await openMenu(page)

  await page.keyboard.press('ArrowDown')
  const first = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.tomind-context-menu .tm-menu-item')].findIndex(r => r.dataset.active === 'true'))
  expect(first).toBeGreaterThanOrEqual(0)

  await page.keyboard.press('ArrowDown')
  const second = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.tomind-context-menu .tm-menu-item')].findIndex(r => r.dataset.active === 'true'))
  expect(second).toBe(first + 1)

  // 循环回绕：连按到末尾再下一次回到 0
  const total = await page.evaluate(() => document.querySelectorAll('.tomind-context-menu .tm-menu-item').length)
  for (let i = second; i < total; i++) await page.keyboard.press('ArrowDown')
  const wrapped = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.tomind-context-menu .tm-menu-item')].findIndex(r => r.dataset.active === 'true'))
  expect(wrapped).toBe(0)

  // Enter：触发当前项 → 菜单关闭（item 顺序随 provider，不锁具体动作只锁关菜单）
  await page.keyboard.press('Enter')
  await page.waitForSelector('.tomind-context-menu', { state: 'detached', timeout: 3000 })

  // Esc 关闭（close 监听挂在一帧后防自杀设计，等监听就位）
  await openMenu(page)
  await page.waitForTimeout(150)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.tomind-context-menu', { state: 'detached', timeout: 3000 })
})

test('hover 高亮由 CSS :hover 驱动（鼠标真实悬停变色）', async ({ page }) => {
  await boot(page)
  await openMenu(page)
  const before = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.tomind-context-menu .tm-menu-item')!).backgroundColor)
  await page.hover('.tomind-context-menu .tm-menu-item')
  await page.waitForTimeout(250)
  const after = await page.evaluate(() =>
    getComputedStyle(document.querySelector('.tomind-context-menu .tm-menu-item')!).backgroundColor)
  expect(after).not.toBe(before)
})
