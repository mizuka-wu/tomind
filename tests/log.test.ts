import { describe, expect, it, vi, afterEach } from 'vitest'
import { createLogger, setLogSink, setLogLevel, isLogging, consoleSink, type LogLevel } from '@tomind/log'

afterEach(() => {
  setLogSink() // 恢复空实现
  setLogLevel('log')
})

describe('@tomind/log', () => {
  it('默认空实现：无 sink 时零调用', () => {
    const spy = vi.spyOn(console, 'log')
    const log = createLogger('view.boundary')
    log.warn('render.skip', { x: 1 })
    expect(isLogging()).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('scope:action 合成 + data 透传', () => {
    const calls: Array<[LogLevel, string, string, unknown]> = []
    setLogSink((lv: LogLevel, scope: string, action: string, data?: unknown) => calls.push([lv, scope, action, data]))
    const log = createLogger('view.boundary.render')
    log.log('apply', { fill: '#fff' })
    log.error('path.fail', 'boom')
    expect(calls).toEqual([
      ['log', 'view.boundary.render', 'apply', { fill: '#fff' }],
      ['error', 'view.boundary.render', 'path.fail', 'boom'],
    ])
  })

  it('child 派生作用域', () => {
    const seen: string[] = []
    setLogSink((_lv: LogLevel, scope: string, action: string) => seen.push(`${scope}:${action}`))
    createLogger('editor').child('boundary.style').warn('miss', 1)
    expect(seen).toEqual(['editor:boundary.style:miss'])
  })

  it('级别过滤：setLogLevel(error) 吞掉 log/warn', () => {
    const seen: LogLevel[] = []
    setLogSink((lv: LogLevel) => seen.push(lv))
    setLogLevel('error')
    const log = createLogger('x')
    log.log('a'); log.warn('b'); log.error('c')
    expect(seen).toEqual(['error'])
  })

  it('setLogSink 返回旧 sink 可复原', () => {
    const first: LogSpy = []
    const second: LogSpy = []
    const prev = setLogSink((lv: LogLevel, sc: string, ac: string, dt?: unknown) => first.push([lv, sc, ac, dt])) // prev = 原空实现
    setLogSink((lv: LogLevel, sc: string, ac: string, dt?: unknown) => second.push([lv, sc, ac, dt]))
    createLogger('s').log('z')
    setLogSink(prev) // 复原空实现
    createLogger('s').log('y')
    expect(second.map(c => c[2])).toEqual(['z']) // z 打在第二个 sink
    expect(first).toHaveLength(0) // 第一个 sink 装完就被换掉
  })

  it('consoleSink 按级别走 console 通道并合成头', () => {
    const spyL = vi.spyOn(console, 'log').mockImplementation(() => {})
    const spyW = vi.spyOn(console, 'warn').mockImplementation(() => {})
    consoleSink('warn', 'a.b', 'act', { k: 1 })
    consoleSink('log', 'a.b', 'head')
    expect(spyW).toHaveBeenCalledWith('a.b:act', { k: 1 })
    expect(spyL).toHaveBeenCalledWith('a.b:head')
    spyL.mockRestore(); spyW.mockRestore()
  })
})

type LogSpy = Array<[LogLevel, string, string, unknown]>
