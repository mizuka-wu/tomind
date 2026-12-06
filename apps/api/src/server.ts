/**
 * tomind api 运行壳 — 实现已迁至 @tomind/starter-api 套件。
 * 环境变量：PORT / DATA_DIR / MAX_BODY_BYTES / API_LOG
 */
import { startApi } from '@tomind/starter-api'
import { setLogSink, consoleSink } from '@tomind/log'

if (process.env.API_LOG) setLogSink(consoleSink)

startApi({
  port: Number(process.env.PORT ?? 8790),
  dataDir: process.env.DATA_DIR ?? new URL('../../data', import.meta.url).pathname,
  maxBodyBytes: process.env.MAX_BODY_BYTES ? Number(process.env.MAX_BODY_BYTES) : undefined,
})
