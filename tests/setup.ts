/**
 * 测试设置文件
 */
// 统一文本测量为确定性路径：屏蔽 jsdom 的 canvas 测宽，强制 measureTextSize 走
// charWidthFactor(0.8) fallback —— jsdom 的 2d context 在不同平台/字体环境下时灵时不灵
// （callout 锁值曾在 MacBook=299.5 / Studio=301.5 / CI=300 三环境三值的惨案），
// 而全部布局锁值的原生语境就是 fallback（CI）路径，这里显式固化它。
const canvasProto = (globalThis as { HTMLCanvasElement?: { prototype: unknown } }).HTMLCanvasElement?.prototype as
  | { getContext?: (kind: string, ...args: unknown[]) => unknown }
  | undefined
if (canvasProto) {
  canvasProto.getContext = () => null
}

// leafer-ui（经 @tomind/extensions 间接引入）模块顶层引用全局 CanvasRenderingContext2D，
// jsdom 未提供该类 —— 纯 state 层测试只需模块能完成加载，给一个占位类即可。
const g = globalThis as Record<string, unknown>
for (const name of ['CanvasRenderingContext2D', 'Path2D', 'ImageData', 'OffscreenCanvas']) {
  if (typeof g[name] === 'undefined') {
    g[name] = class { }
  }
}
if (typeof g.Image === 'undefined') {
  g.Image = class { }
}
