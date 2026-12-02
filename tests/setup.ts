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
