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
    // 每次验证强制冷启：杀残留服务 + vite --force 清模块缓存。
    // 教训：reuse 旧 server 曾让半旧半新模块混跑，矩阵实验整轮全是假数据。
    command: "sh -c 'lsof -ti:5199 | xargs kill 2>/dev/null; pnpm --filter @tomind/app-demo exec vite --port 5199 --strictPort --force'",
    url: 'http://localhost:5199',
    reuseExistingServer: false,
    timeout: 150_000,
  },
})
