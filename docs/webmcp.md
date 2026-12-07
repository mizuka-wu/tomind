# WebMCP — 在线 demo 的 agent 操控面

demo 页把 workbook 命令层注册成浏览器内 **WebMCP tools**（W3C WebMCP 草案，
`document.modelContext.registerTool`；原生缺失时官方 `@w3c/webmcp-polyfill` 兜底）。
代码在 `apps/demo/src/webmcp.ts`，e2e 锁行为于 `tests/s18-webmcp.pw.test.ts`。

## 工具面（稳定门面）

| tool | 作用 | 读写 |
|---|---|---|
| `tomind_get_state` | sheets / 活动画布 / selection / 主题树摘要(id,title,note,link,image,labels) | 只读 |
| `tomind_list_commands` | 当前全部编辑命令目录（name+描述+参数说明） | 只读 |
| `tomind_execute_command` | `{command, args}` 执行一条命令，回 `success`+新树 | 写 |
| `tomind_set_doc` | 整体换树（测试夹具注入）`{tree:{title,attrs?,children?[]}}` | 写 |
| `tomind_add_sheet` / `tomind_switch_sheet` | 多画布增切 | 写 |

命令参数别硬背：先 `tomind_list_commands`，目录描述来自各扩展 `registerCommand` 的
`meta.desc/args`（嵌入态 meta 留存是 2026-12-07 补的产品能力，
`extensionManager.getCommandCatalog()`）。

## 消费方式

**A. 原生浏览器 agent**（Chrome Origin Trial / MCP-B 扩展）：打开 Pages demo，agent 自动发现 tomind_* tools。

**B. 脚本/agent 驱动**（Playwright 等，本地或在线 Pages 均可）：

```js
const mc = document.modelContext ?? navigator.modelContext
const tools = await mc.getTools()
const tool = tools.find(t => t.name === 'tomind_execute_command')
const result = JSON.parse(await mc.executeTool(tool, {
  command: 'topic.addChild',
  args: { nodeId: '<rootId>', title: '来自 agent' },
}))
```

注意：`executeTool` 第二参必须传 `getTools()` 原样的 Tool 对象（polyfill 0.2 拒 spread 副本）；
返回值是 JSON 字符串需 parse。

## 与本地 Playwright 套件双轨

本地 `tests/*.pw.test.ts` 管回归；在线侧用同一套 tools 做真机同步测试（改完 push →
Pages 更新 → 浏览器 agent 直接 `tomind_set_doc` 注入夹具 + `tomind_execute_command` 走键位外的命令面）。
