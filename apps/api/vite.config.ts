import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    ssr: 'src/server.ts',
    outDir: 'dist',
    target: 'node22',
    minify: false,
    rollupOptions: {
      // headless 铁律：数据图不触达 leafer/DOM。barrel 与 core facade 会带进
      // view 模块的顶层环境探测（CanvasRenderingContext2D 等），按无副作用摇掉。
      treeshake: { moduleSideEffects: false },
    },
  },
})
