import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  resolve: {
    alias: {
      '@tomind/log': path.resolve(__dirname, 'packages/log/src'),
      '@tomind/starter-headless': path.resolve(__dirname, 'startkits/headless/src'),
      '@tomind/starter-api': path.resolve(__dirname, 'startkits/api/src'),
      '@tomind/schema': path.resolve(__dirname, 'packages/schema/src'),
      '@tomind/state': path.resolve(__dirname, 'packages/state/src'),
      '@tomind/view': path.resolve(__dirname, 'packages/view/src'),
      '@tomind/layout': path.resolve(__dirname, 'packages/layout/src'),
      '@tomind/style': path.resolve(__dirname, 'packages/style/src'),
      '@tomind/extension': path.resolve(__dirname, 'packages/extension/src'),
      '@tomind/assets': path.resolve(__dirname, 'packages/assets/src'),
      '@tomind/plugins': path.resolve(__dirname, 'packages/plugins/src'),
      '@tomind/commands': path.resolve(__dirname, 'packages/commands/src'),
      '@tomind/xap': path.resolve(__dirname, 'packages/xap/src'),
      '@tomind/editor': path.resolve(__dirname, 'packages/editor/src'),
      '@tomind/core': path.resolve(__dirname, 'packages/core/src'),
      '@tomind/extensions': path.resolve(__dirname, 'packages/extensions/src'),
      '@tomind/formats': path.resolve(__dirname, 'packages/formats/src'),
      '@tomind/formats/opml': path.resolve(__dirname, 'packages/formats/src/opml.ts'),
      '@tomind/formats/freemind': path.resolve(__dirname, 'packages/formats/src/freemind.ts'),
      '@tomind/formats/markdown': path.resolve(__dirname, 'packages/formats/src/markdown.ts'),
      '@tomind/formats/lighten': path.resolve(__dirname, 'packages/formats/src/lighten.ts'),
      '@tomind/formats/mindnode': path.resolve(__dirname, 'packages/formats/src/mindnode.ts'),
      '@tomind/formats/model-to-node': path.resolve(__dirname, 'packages/formats/src/model-to-node.ts'),
      // 纯 state/逻辑测试不需要真 leaf er 渲染（jsdom 无 Canvas，leafer-ui 模块顶层即炸）；
      // 需要真 leafer 的用 browser 端 playwright 测试（*.pw.test.ts）覆盖。
      'leafer-ui': path.resolve(__dirname, 'tests/leafer-stub.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/**/*.pw.test.ts'],
    environment: 'jsdom',
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30000,
  },
})
