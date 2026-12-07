import { defineConfig } from '@playwright/test'

/**
 * 端到端：真实浏览器里走「键盘/命令 → dispatch → state.doc」全链路。
 * vitest 的 unit 测试覆盖状态层，这里补的是装配层（extensions 注册、
 * 命令路由、selection）——历史 bug（死事件、docs 投毒）全死在装配层。
 */
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.pw.test.ts',
  timeout: 150_000,
  use: {
    baseURL: 'http://localhost:5199',
  },
  webServer: {
    command: 'pnpm --filter @tomind/app-demo exec vite --port 5199 --strictPort',
    url: 'http://localhost:5199',
    reuseExistingServer: !process.env.CI,
    timeout: 150_000,
  },
})
