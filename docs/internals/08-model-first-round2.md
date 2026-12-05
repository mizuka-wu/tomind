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

## 同轮追加（第二轮续）
7. **map 分侧保护**：`exchangeSibling` 加 `guard.sideBoundary`——
   右半区 [0,b-1]/左半区 [b,n-1] 禁跨侧（SB ExchangeSiblingTopicAction 同款）。
   unbalanced 的 b 与 `MapLayout.calcUnbalancedNumRight` 同源
   （root.attrs.numRight 优先，缺省 children>0→1）。
8. **e2e 装配层测试**：`playwright.config.ts` + `tests/editor.pw.test.ts`
   （`pnpm test:e2e`）——真实 demo（StarterKit 全装配 + vite）里断言
   addChild/undo/exchangeSibling/add_floating_topic/Tab 键盘链路的**模型**结果。
   历史上死事件、docs 投毒这类 bug 全死在装配层，unit 测试看不见。

9. **undo/redo 装配断链**（e2e 首跑抓出的大鱼）：HistoryExtension 只注册
   命令、从不挂 state field —— `state.field(historyPluginKey)` 恒
   undefined，undo/redo 在真实装配下从未生效。现 onCreate 自注册
   `createHistoryPluginWithKey(100)`（registerPlugin 幂等，装配方
   显式传 plugins 也不冲突）。
10. **e2e 基建踩坑记**：pnpm run 的 `--` 透传会破坏 vite 参数解析，
    webServer 用 `pnpm --filter <pkg> exec vite --port N --strictPort`；
    @playwright/test 与 ms-playwright 缓存需主版本匹配（本机缓存
    chromium-1234 ↔ playwright 1.62，钉 1.62.1 零下载）。

11. **viewport 双向同步逐键验证（遗留清零）**：架构核实——相机写入唯一点
    `applyViewport`（state.viewport 单源），renderer 各 group.x 是节点局部
    坐标不算旁路；wheel 经命令进模型、leafer 无独立相机交互 = 无分叉。
    e2e 补 4 例：命令组/Mod 快捷键/wheel 平移+Ctrl 缩放/历史保护。
12. **viewport 污染 undo 栈**（语义 bug，验证时坐实）：history apply 此前
    无条件压栈——滚轮滚 N 次埋 N 条，Ctrl+Z 先撤视野再撤编辑；纯 selection
    tr 同样入栈。修复：入栈准入 `meta history:false` 豁免 + steps 空不入库
    （门卫置于 undo/redo 分支之后，初版放前面误拦栈搬移被单测抓出）；
    viewport 9 命令 tr 统一 `setMeta('history', false)`。

## 遗留（明确记账）
- **map 系（权重 calcNumRight）** 的动态 rightNumber 不在模型层，
  exchange 跨侧保护只对 unbalanced（attrs.numRight 显式）生效；
  正解是 LayoutResult 暴露 nodeLayout.numRight 供命令层查询。
- SB unbalanced 左半区的视觉方向语义（isUpToDown=false 时代的
  DOWN=target-1）与 tomind 非反转布局不同源——tomind 以自身布局
  （左半 index 向下递增）自洽，不抄 SB 反转分支。

## 验证
vitest 435/435；`pnpm test:e2e` 7/7（真实 demo 装配，断言全落模型）；
turbo typecheck 全绿。e2e 不进 CI（CI 无浏览器缓存，本地门禁）。
