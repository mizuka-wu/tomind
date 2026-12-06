# @tomind/api — OpenAPI 更新服务（运行壳）

实现已迁至 **`@tomind/starter-api`**（startkits/api）：本壳只读 env 调 `startApi()`。
「数据与渲染分离」铁律的服务端落地（AGENTS.md）：headless workbook 直接执行
编辑器同款命令，前端与服务端共享同一条 `executeCommand(name, args)` 契约。

## 运行

```bash
pnpm --filter @tomind/api build
PORT=8790 DATA_DIR=/path/to/data node apps/api/dist/server.js
API_LOG=1 …  # 打开 api.http:route 请求日志（@tomind/log sink 注入）
```

零运行时依赖（node:http）。bundle 里 leafer/DOM 已被摇光（306KB）。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/openapi.json` | OpenAPI 3.0.3 描述，命令目录动态枚举（38 条） |
| GET | `/healthz` | 存活 + 命令数 |
| GET | `/sheets/{id}` | 读文档（NodeDesc） |
| PUT | `/sheets/{id}` | 创建 / 整文档覆盖 |
| POST | `/sheets/{id}/commands` | `{ name, args?, wantDoc? }` → `{ ok, doc? }`；未知命令 422 |
| POST | `/sheets/{id}/commands/batch` | `{ commands: [{name, args}], ifRev?, wantDoc? }` 锁内顺序执行、一次落盘 rev+1；history 逐步（undo 逐条回退）；单条失败不中断 |
| POST | `/sheets/{id}/undo` / `redo` | history 栈在内存实例上（进程重启后 history 清空，doc 保留） |

CORS 全开（局域网自服务定位；来源收紧归网关层）。

存储：`DATA_DIR/<id>.json`（`{ rev, doc }`），tmp+rename 原子落盘。

## 写保护（认证归网关，这里只管一致性）

- **per-sheet 串行锁**：读 body→校验 rev→执行命令→落盘 整块互斥，不同 sheet 互不阻塞
- **乐观锁 `ifRev`**：所有写请求（PUT/commands/undo/redo）可带 `ifRev`；与服务端当前 `rev`
  不符返回 `409 rev-conflict {expected, current}`。每次成功写 `rev+1`，GET 响应携带 `rev`
- **body 限额**：默认 2MB（`MAX_BODY_BYTES` 可调），超限 413

## demo 服务端模式（铁律闭环演示）

编辑器 URL 加 `?server=http://api:8790&sheet=demo`：文档从服务端加载，
所有数据命令经 `command:executed` 事件实时重放到服务端（白名单过滤 +
ifRev 乐观锁 + 串行队列；undo/redo 同步）。见 `apps/demo/src/server-sync.ts`
与 `tests/server-sync.pw.test.ts`（双向闭环锁）。

## 底线锁

- `tests/host-headless.test.ts`：`@vitest-environment node`——无 jsdom 跑通命令 = 铁律回归锁
- 数据扩展的 `onCreate` 禁止浏览器 API（DOM 接线归 `onDOMMount`），违者 headless 测试立红
