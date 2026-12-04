# 08 — 模型层对齐第二轮（2026-12-04）

> 原则（用户拍板）：**模仿 ProseMirror——一切变更都是模型层变更**。
> view 层（幽灵视图、dropView、fakeView）只产参数，落地一律 Transaction/Step。

## 本轮歼灭

1. **docs 直通投毒**（10 处）：`new Transaction(doc, [step], [旧doc], new Map())`
   —— 第三参非空走直通分支，doc 永不前进。collapse×3 / boundary×3 /
   summary×3 / topic.addChild 的**文档变更全部静默失败**（折叠、外框、
   摘要、建题在真实装配下均为 no-op）。统一去掉伪 docs 参数。
2. **纯函数返回值丢弃**（20+ 处）：`tr.setSelection(...)` /
   `tr.append(SetViewportStep)` 不赋值直接 dispatch —— selection 与
   viewport 变更全丢。统一改为 `let tr` + `tr = tr.xxx()` 链式。
3. **add_floating_topic 断链**：pre-add-floating 幽灵视图 finish 时
   `executeCommand('add_floating_topic')` 全仓无人注册。新注册（topic.ts）：
   root 子级 + `attrs.position` 的模型节点，与 drag detached 落位同语义。
4. **drop.ts 六处死事件**：`emit('topic:addChild'/'topic:addFloating')`
   全仓无订阅者（只有类型声明）。改为 `executeCommand` 直连
   （addChild 新增 `extraAttrs` 参数承载 href/image，add_floating_topic
   支持 title/extraAttrs）。
5. **exchangeSibling index-shift**（state 层）：旧 4 步实现（删两节点按
   旧坐标插回）在 remove 后坐标系错位——down 不动、up 乱序，测试坐实。
   重写为「remove + 单 insert 移一格」（兄弟换位 ≡ 移动），与 moveNode
   同构、undo 单步正确。
6. **keymap Alt+方向**：SB 实证（exchange-sibling-topic.ts）四键全部是
   同组索引移动（LEFT/UP=组首，RIGHT/DOWN=组尾），非升降级。已接
   `topic.exchangeSibling`。

## 遗留（明确记账）
- map/unbalanced 的 rightNumber 分侧保护未接 exchange（SB 有）：
  跨侧移动语义需与 calcNumRight 权重联动。
- 命令集成路径（executeCommand→dispatch→渲染）缺浏览器端 e2e，
  本轮测试为 state 层等价语义 + 单 tr undo。
- viewport 的 LeaferJS 双向同步链路未逐键验证。

## 验证
434/434 测试绿（+6：tests/keymap-model.test.ts）；turbo typecheck 16/16。
