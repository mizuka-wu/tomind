/**
 * @tomind/log — 统一日志底座
 *
 * 设计规则（2026-12-06 拍板）：
 * - 默认**空实现**：不注入 sink 时零输出、零开销（连字符串都不拼）。
 * - 调试期通过 `setLogSink(fn)` 注入打印函数；也可给 createLogger 单独传 sink。
 * - 日志合成格式 `scope:action`：
 *     scope  —— 模块.区域.目的（如 `view.boundary.render`）
 *     action —— 动作/参数/输出描述，data 携带结构化负载
 * - 结构化三通道：log / warn / error，与 console 级别对齐。
 */

export type LogLevel = 'log' | 'warn' | 'error'

/** sink：拿到已分级、已拆好段的日志条目。渲染/上报/断言各自实现。 */
export type LogSink = (level: LogLevel, scope: string, action: string, data?: unknown) => void

export interface Logger {
  /** 组装一条 `scope:action` 日志 */
  log(action: string, data?: unknown): void
  warn(action: string, data?: unknown): void
  error(action: string, data?: unknown): void
  /** 派生子作用域：createLogger('view').child('boundary.render') → scope 'view:boundary.render' */
  child(subScope: string): Logger
}

/** 默认 sink：空实现（吞掉一切） */
const noop: LogSink = () => {}

let globalSink: LogSink = noop
let minLevel: LogLevel = 'log'

const LEVEL_ORDER: Record<LogLevel, number> = { log: 0, warn: 1, error: 2 }

/**
 * 注入全局日志 sink（调试期入口）。传 undefined 恢复空实现。
 * 返回旧 sink，便于临时替换后复原。
 */
export function setLogSink(sink?: LogSink): LogSink {
  const prev = globalSink
  globalSink = sink ?? noop
  return prev
}

/** 低于该级别的日志被丢弃（默认 'log' 全放行；只想看错误可设 'error'） */
export function setLogLevel(level: LogLevel): void {
  minLevel = level
}

/** 当前是否有有效 sink（热路径可用它跳过 data 组装） */
export function isLogging(): boolean {
  return globalSink !== noop
}

/** 合成 `scope:action` 文本；data 存在时附在 action 后由 sink 决定怎么展示 */
export function createLogger(scope: string, sink?: LogSink): Logger {
  const emit = (level: LogLevel, action: string, data?: unknown): void => {
    const target = sink ?? globalSink
    if (target === noop) return
    if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return
    target(level, scope, action, data)
  }
  return {
    log: (action, data) => emit('log', action, data),
    warn: (action, data) => emit('warn', action, data),
    error: (action, data) => emit('error', action, data),
    child: (sub) => createLogger(`${scope}:${sub}`, sink),
  }
}

/** 缺省 sink：把 `scope:action` + data 打到对应 console 通道。调试点一下就有。 */
export const consoleSink: LogSink = (level, scope, action, data) => {
  const head = `${scope}:${action}`
  const fn = console[level] ?? console.log
  if (data === undefined) fn(head)
  else fn(head, data)
}
