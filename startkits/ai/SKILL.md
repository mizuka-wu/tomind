---
name: tomind-sheet-api
description: Use when asked to read/edit a tomind mind-map sheet through its HTTP API — add/delete topics, boundaries, summaries, relationships, styles, undo.
---

# tomind 脑图 Sheet API（AI 操作手册）

服务端是一个 headless 脑图编辑器：所有编辑动作 = 执行一条编辑器同构命令。
零鉴权（局域网自服务，认证归网关），JSON in / JSON out。

## 第一步永远是发现

```bash
BASE=http://localhost:8790            # 服务地址，问用户或看部署
curl -s $BASE/healthz                 # {ok:true, commands:N} 确认活着
curl -s $BASE/openapi.json | jq '.["x-commands"]'   # 38 条命令全目录：中文名/参数/返回
```

`x-commands` 是命令的单一事实源（中文 desc + args 形状 + returns 语义）。
**动手前先读它**——命令集随扩展装配变化，别背命令名硬编码。

## 核心信封

| 操作 | 请求 | 成功响应 |
|---|---|---|
| 读文档 | `GET /sheets/{id}` | `{id, rev, doc}`（doc=NodeDesc 六槽树） |
| 建/覆盖 | `PUT /sheets/{id}` `{doc, ifRev?}` | `{id, ok, rev}` 201 |
| 执行命令 | `POST /sheets/{id}/commands` `{name, args?, wantDoc?, ifRev?}` | `{ok:true, rev, doc?}` |
| 批量 | `POST /sheets/{id}/commands/batch` `{commands:[{name,args}], ifRev?, wantDoc?}` | `{ok, results:[{name,ok}], rev}` |
| 撤销/重做 | `POST /sheets/{id}/undo` `/redo` `{ifRev?}` | `{ok, rev, doc}` |

错误码：`409 {error:"rev-conflict", expected, current}` 乐观锁冲突 →
重读文档再决策；`422 {ok:false}` 命令未知/参数不满足/前置条件不成立（如 undo 栈空）；
`413` body 超 2MB。**批量语义**：锁内顺序执行、单条失败不中断、整批只占一次 rev+1，
history 逐步——undo 会逐条回退。

## ifRev 纪律（并发写安全）

写操作都可选带 `ifRev` = 你上次读到的 rev。服务端不匹配就 409。
推荐流程：`GET → 记住 rev → 写(带 ifRev) → 用响应里的新 rev 继续`。
单人独占场景可省略，多人/AI 并发场景必带。

## 惯用配方

```bash
# 给根加个子主题并直接拿回新文档
curl -s -X PUT $BASE/sheets/s1 -H 'Content-Type: application/json' \
  -d '{"doc":{"id":"root","type":"topic","attrs":{"title":"中心主题"},"children":{}}}'
curl -s -X POST $BASE/sheets/s1/commands -H 'Content-Type: application/json' \
  -d '{"name":"topic.addChild","args":{"nodeId":"root","title":"分支一"},"wantDoc":true,"ifRev":1}'

# 一批改动打包（一次 rev，一次 undo 全回）
curl -s -X POST $BASE/sheets/s1/commands/batch -H 'Content-Type: application/json' \
  -d '{"commands":[{"name":"topic.addChild","args":{"nodeId":"A","title":"x"}},{"name":"boundary.add","args":{"parentId":"A","rangeStart":0,"rangeEnd":1}}],"ifRev":2,"wantDoc":true}'

# 查询类当断言用：canUndo 可撤=200，不可=422
curl -s -o /dev/null -w '%{http_code}' -X POST $BASE/sheets/s1/commands \
  -H 'Content-Type: application/json' -d '{"name":"history.canUndo"}'
```

## 注意

- 多数命令 `nodeId` 缺省回落到"当前选中节点"——HTTP 面无选中概念，**永远显式传 nodeId**。
- `navigation.*` / `selection.*` 在无 UI 语境基本无意义，别用。
- 主题标题存 `attrs.title`（富文本另见 `attributeTitle`）——建文档时别写 `text`。
- doc 的 children 按类型分槽：`attached`（普通子题）、`detached`（浮动）、`callout`、`summary`、`boundary` 等；
  改文档结构优先用命令，
  整树替换（PUT）只在初始化/导入时用——它会重置 history。
- history 存在内存实例里：进程重启后 undo 栈清空（doc 不丢）。
