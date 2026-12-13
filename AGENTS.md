# AGENTS.md — tomind monorepo

> tomind 是 **Snowbrush（XMind 桌面版内部代号）渲染/编辑引擎的 TypeScript 重写**，
> 目标是行为对齐 XMind 桌面版。当前状态：22 包 monorepo、82K 行 TS、
> 41 个测试文件 / 402 用例全绿、CI（GitHub Actions, Node 20）绿。
> 架构主文读 [docs/architecture.md](docs/architecture.md)，深读件在 [docs/internals/](docs/internals/)。

## 铁律一：SB 对齐方法论（本项目最高优先级）

- **期望值唯一合法来源是 Snowbrush 实测读数**，禁止"看起来合理就算对"。锁值测试注释里必须写明来源
  （如 `SB view/branchview.ts:263-265`、`render-compare/scripts/style-parity-dump.mjs` 实测）。
- 样板范式：`tests/topic-style-parity.test.ts` —— 手工造极小 doc、用**刻意残缺的主题 fixture**
  （SB smart 色只在主题没给 fill 时派生）、逐键断言、含反向断言（"不是旧实现的错误值"）。
- 手动双实现互搏工具：`scripts/compare-layout.ts` / `debug-compare.ts` 引 `tests/snowbrush-layout-ref.ts`
  （SB 逻辑 TS 移植版），对比外部 render-compare 工程的 demo.xmind——该工程与 `test-callout-branch.xmind`
  等量尺 fixture **不在本仓**，代理改布局时只能靠仓内合成锁回归，勿假设有外部基准可跑。
- 动 `computeStyle` 层序 / `mergeThemeData` 规则前后，必须复查全部 parity 测试的期望值是否仍是 SB 实测口径。

## 铁律二：测宽确定性（CI 保命条款）

- `tests/setup.ts` 全局屏蔽 jsdom canvas 2d context，强制走 `measureText` 的 `charWidthFactor(0.8)`
  fallback（`packages/layout/src/layout-engine.ts:157-223`）。这是 commit e7370bc「三环境三值
  callout 锁（299.5/300/301.5）连红五轮」的根修，**不要动、不要引入 canvas mock**
  （vitest-canvas-mock 已实测与锁值体系不兼容而弃用）。
- 任何改变测宽链路的改动 = 全量锁值重排事故，动前先和人确认。

## 架构铁律：数据与渲染分离（服务端可运行）

**数据层（state/Transaction/Step/命令）必须可以在无浏览器环境运行**（用户拍板 2026-12-06：
要考虑服务端运行，外部通过 OpenAPI 更新文档）。落地约束：

- `packages/state` 保持零 DOM 依赖（已达成，不得回退）。
- **Transaction 是不可变链**：`tr.insertNode/deleteNode/setAttrs/setSelection` 全部
  **返回新实例**——`tr.insertNode(...)` 不接返回值 = 静默 no-op（copy-paste 曾因此
  粘贴自上线从未生效；cut 还调过不存在的 'selection.deleteSelected' 静默丢节点）。
  写命令遍历构建 tr 必须 `tr = tr.xxx(...)` 逐步接回，且给"计数增减"级 e2e 断言
  （返回 success:true ≠ 生效）。
- **禁手搓 Step**（用户拍板 2026-12-13，全仓 40 处已清零）：命令层构建变更只允许走
  `tr.setAttrs / insertNode / deleteNode / removeNodePromoteChildren / exchangeSibling`
  等 Transform/Transaction 门面方法，禁止 `new UpdateNodeStep/InsertNodeStep/RemoveNodeStep`。
  理由：手搓 UpdateNodeStep 要自拼 oldAttrs，拼错一步 undo 与 dirty 推断双坏；
  setAttrs 自动快照 oldAttrs 且只标变化键。新 step 类型先在 packages/state 定义
  并配门面方法，命令层再消费（RemoveNodePromoteChildrenStep 即范例）。
- **数据型命令**（增删改主题/外框/概要/样式等）只允许读 state + dispatch Transaction；
  禁止在数据命令处理器里摸 view/DOM/canvas（编辑器交互型命令除外，headless 下必须优雅 return false）。
- view/DOM 只消费 state 产物（layout/style 解析），渲染层 bug 不允许倒逼数据层带浏览器依赖。
- 更新入口以命令为契约：任何编辑器 UI 能做的修改，必须存在等价 `executeCommand(name, args)`
  路径——这是未来 OpenAPI server（headless workbook + HTTP）的执行面。
- 新增交互功能时先落命令与单测（vitest 无浏览器跑通 = headless 可用的底线证明），UI 后接。

## 开发命令

```bash
pnpm typecheck    # 类型检查（turbo 并行）
pnpm test         # vitest（基线 41 files / 402 tests，改动后不得少于基线）
pnpm build        # 构建（turbo）
```

## 已知 bug / 缺口清单（改相关区域前必读）

| 位置 | 问题 |
|------|------|
| `packages/plugins/src/history.ts:52-54` | redo 栈永不填充（死代码），连续 undo 会来回震荡 |
| `packages/view/src/node-view-desc.ts:145-160` | DirtyFlag 六级中 SIZE/LAYOUT/CONNECTION/CHILDREN 无消费者，布局每次全量重算，"增量渲染"只对 STYLE/CONTENT 成立 |
| `packages/formats/src/xmind.ts:523-602` | 导出严重降保真：丢 style/主题/五个特殊槽/position/themeData；无调用方、无 round-trip 测试——**这是优化第一优先洞** |
| `packages/formats/src/xmind.ts:404-407` | 只支持新版 ZIP+content.json，XMind 8 content.xml 无兼容路径 |
| `packages/extension/src/extension-manager.ts:38-59` | setup 后 register 会重跑 onCreate，history 扩展 onCreate 清空 undo 历史 |
| `packages/state/src/step.ts:49-67` | Step 只能写 attached 通道；RemoveNodeStep 有直接改 children 的可变副作用 |
| `packages/formats`（freemind 等） | XML 解析依赖浏览器 DOMParser，Node 环境需 polyfill；OPML/Lighten id 随机化，往返不保 id |
| map 扩展 / timeline-vertical-sided | 只有实现没有测试锁（3891cc3 新增），是下一步补锁对象 |
| `docs/TODO.md` | P2：全仓 ~375 处 `as` 断言（大头 extensions ~270）；P3：布局对齐验证残留 12 项 |

## 包体命名规范

使用 npm scope `@tomind/`，命名规则：

| 位置 | 命名格式 | 示例 |
|------|----------|------|
| `packages/` 下 | `@tomind/<名称>` | `@tomind/state`, `@tomind/view` |
| `packages/extensions/` 下拆分时 | `@tomind/extension-<名称>` | `@tomind/extension-keymap` |
| `startkits/` 下 | `@tomind/starter-<名称>` | `@tomind/starter-vanilla` |
| `apps/` 下 | `@tomind/app-<名称>` | `@tomind/app-demo` |

**规则**：全小写连字符分隔；`@tomind/extension-xxx` 是从 extensions 合集拆出的单个扩展；
`@tomind/starter-xxx` 是预装包（core + extensions）。

## 包地图（按数据流排）

```
.xmind(ZIP) ─ parseXMind ─→ ModelTree ─ modelToNodeDesc ─→ NodeDesc(六槽 children)
                                                              │
              formats ────────────────────────────────────────┤
              schema    纯类型（NodeDesc/Selection/Viewport） │
              state     Step→Transform→Transaction→SheetState 四层不可变事务
              style     StyleEngine 十步级联 + COLOR/SKELETON 双色表
              layout    26 布局算法 + map 两趟 bottom-up(Step a–g) + 子树委派
              view      ViewDesc 树 + 脏驱动渲染（updateNodeRecursive）
              editor    SheetEditor / WorkbookEditor（多 sheet）
              extension createExtension/ExtensionManager（Tiptap 风格）
              extensions 51 扩展（7 布局目录经 addLayout 注册）+ theme-data(235+43)
              commands  CommandDef/CommandManager
              core      统一再导出
              xap/assets 资源接口契约 + 内置静态资源表
startkits/vanilla     默认预装包（浏览器全家桶）
startkits/headless    HeadlessEditor：零 DOM/零 leafer 的纯数据编辑实例
                      （命令执行面，服务端/AI/测试宿主共用同一命令契约）
startkits/api         createApiServer/startApi：HeadlessEditor 的 HTTP 面
                      （OpenAPI 文档 + per-sheet 锁 + ifRev 乐观锁；认证归网关；
                      openapi.json x-commands 从扩展注册 meta 运行时拼装）
startkits/ai          AI 接入套件（skill 形态，零代码）：SKILL.md agent 手册，
                      skills over mcp——API 自描述 + 手册即可，勿造 MCP 进程
apps/demo             宿主装配示例（XMind 主题加载三步曲在 main.ts:71-107）
apps/api              starter-api 运行壳（env: PORT/DATA_DIR；实现在 kit）
```

**startkits 铁律**：kit 是宿主起手式而非内核——只做装配与代理，禁止在 kit 里写业务逻辑；
HeadlessEditor 实例经 getter 暴露的是代理语义，功能一律下沉到 packages/ 扩展层。
**命令文档同源铁律**：命令的中文说明（desc/args/returns）一手声明在 extension 注册处
（`registerCommand(name, fn, meta)` 第三参，类型 `CommandMeta` 在 @tomind/extension）；
headless `getCommandDocs()` 收集，api kit 只拼装进 x-commands——下游禁止另建中央命令目录。
回归锁：headless 测断言"注册即编目"（缺 meta 的名单必须为空）。

**关键规模文件**（慎改，全有深读件对应）：`map-layout.ts`(1140)、`layout-engine.ts`(421)、
`style-engine.ts`(1643)、`model-to-node.ts`(235)、`xmind.ts`(~600)、`theme-data.ts`(31786，自动生成勿手编)。

## 依赖方向

```
starter-vanilla → extensions → {extension, schema, state, view, layout, style, assets, leafer-ui}
starter-headless → {starter-vanilla 数据扩展子集(core/state/extensions), log}   # 不引 leafer
starter-api → starter-headless + {schema, extension, log}                        # 零三方运行时依赖(node:http)
editor → {state, view, extension, commands}    commands → state
```
原则：单向依赖，低层包不依赖上层。注意例外历史包袱：`model-to-node.ts` 因依赖方向不能 import style 包，
自带了一份 calloutLineClass 分派拷贝（改一边必须同步另一边）。

## TypeScript 规范

- 严格模式（`strict: true`）
- **禁止新增 `as` 类型断言**——用类型守卫、泛型或精确类型定义；存量 ~375 处按 TODO.md P2 逐步消化，
  不借机大规模清洗
- 核心类型错误必须真正修复，不绕过；TS6133（未使用变量）暂不处理

## 测试规范

- vitest，测试文件位于根目录 `tests/`（vitest.config.ts 配了 @tomind/* resolve alias）
- 修完 bug 跑两遍 review（先修明显问题，再深挖隐藏 bug）
- 新布局算法必须带委派/bb 契约锁：委派子树统一契约 = 接收节点 children 原点 `(0,0)`、
  返回 bb 与 SB boundaryBounds 同形（`getBoundaryBounds2` 复刻，见 internals/01 §4）

- **浏览器保留键（Cmd+K / Cmd+Shift+N/I 等）e2e 禁真按键**：headless 下 chrome 可能整层抢走 keydown（JS 收不到，表现为键位测试"无缘由红"）。用合成页面级事件走完整 keymap 链：`document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,bubbles:true,cancelable:true}))` 并断言 `defaultPrevented===true`（顺带锁住"页面已拦截抢键"这一产品行为）。非保留键（Cmd+Z 等）真按无恙。
- Part 图标显示管线（P0-5，2026-12-07 接线）：`TopicNodeViewDesc.syncParts` 每帧 updateStyle 按 `attrs[key] truthy ∩ partViewRegistry` 挂/销 PartViewDesc（元素名 `part-<key>:<nodeId>`，position right/top/center 摆放）。新增 part 类型只要 extension `registerPartView(key)` 且 attrs 用同名 key 即自动上屏，无需改 view。

## 主题系统速记

- `COLOR_KEYS`(28) / `SKELETON_KEYS`(15) 双色表驱动骨架/颜色主题合并：骨架只许 `fillColor:'none'`
  合入；color 主题只走 COLOR_KEYS 且不得覆盖 skeleton 的 none 填充；优先级 color > skeleton > base
- `$NAME$` 颜色变量经 `resolveColorVariables`，XMind URI 类名经 `normalizeClassName` 剥 5 前缀
- 宿主加载 XMind 主题三强制条件（demo main.ts:71-107）：`workbook.setup()` 之后、遍历 `properties`、
  随后 `refreshStyles()`——此段拆分逻辑待收编进引擎
- 细节全在 internals/03 §3

## 深读件索引（docs/internals/）

| 文件 | 内容 |
|------|------|
| [01-layout-internals.md](docs/internals/01-layout-internals.md) | 布局管线、map Step a–g、委派契约、脏路由、12 坑 |
| [02-pipeline-internals.md](docs/internals/02-pipeline-internals.md) | 六槽模型、四层事务、ViewDesc 渲染管线、8 坑 |
| [03-xmind-format-internals.md](docs/internals/03-xmind-format-internals.md) | XMind 全链路、8 格式表、主题十步级联、扩展机制 |
| [04-testing-methodology.md](docs/internals/04-testing-methodology.md) | 402 用例生态地图、测宽三环境事故、演进时间线 |
| [webmcp.md](docs/webmcp.md) | 在线 demo 的 agent 操控面：6 工具契约、消费方式、双轨测试 |
| [11-leafer-events-and-view-semantics.md](docs/internals/11-leafer-events-and-view-semantics.md) | leafer 死事件名表（double_tap）、view 宿主 vs 场景树根、双实例事件纪律、canvas E2E 探针姿势 |

## 工作流偏好

- 收到消息先回复「收到」+ 复述需求
- 小步增量改动，每次改完通过验证
- 保守渐进优于激进重写
- 发现 bug 直接修不问

## 当前工作线

1. **五区 UI 壳**（顶栏/底栏/侧栏/右键/悬浮胶囊）已竣工（2026-12-13，见 docs/ui-shell.md）；
   余项（多选批量菜单、part 级胶囊分派、Menubar 键盘导航）已开成 GitHub issues
2. **解析 XMind 实现细节 → 优化布局**（从导出保真度洞和 P3 对齐验证 12 项切入）
3. map 扩展与 timeline-vertical-sided 补测试锁
4. redo 死代码修复（history.ts）

## e2e 测试纪律（playwright，血泪账 2026-12-07）

- **点主题必须选区确认**：leafer 重绘竞态会瞬时清选区，`mouse.click` 后必须 `waitForFunction(selection contains id)` + 落定复检；掉选重试前先 `mouse.move` 移开——同点连击= dblclick= 进富文本编辑态，全局键位全被吃掉
- **视口平移走 `viewport.moveDelta` 命令**（args 是 `deltaX/deltaY`！错参名曾把 viewport 打成 NaN 全树坐标炸），不要手改 `tree.x/y`（绕过命中树更新，点击打偏）
- **`Cmd+Shift+N` 是 Chromium 菜单 accelerator**，键链验证过可用但偶发被吃；面板类行为测试用确认环（press→确认 attached→掉选补击重按）
- **playwright `reuseExistingServer:true`**：e2e 跑动期间改动 src 会污染 vite module graph 造成假红，改码与全量跑不要同时进行，可疑红先杀 5199 端口僵尸 server 复跑
- **画布状态事件桥**：sheet 的 `stateUpdate/viewportChange` 经 `setEventForward` 只转发**活动画布**到 workbook 总线（单 manager 架构下 workbook 层扩展选区跟随依赖它；缺桥= 静默失联不报错）

## 性能实测纪律（2026-12-07 拖拽 CPU 100% 事故复盘）
- 归因用 CDP `Profiler`（self-time 聚合）+ `longtask` PerformanceObserver，别靠计时点猜。
- Playwright `page.mouse.*` 坐标是**视口坐标**：目标是 leafer 树内元素时，先
  `viewport.moveDelta` 把目标摆到已知屏幕位再动鼠标，否则全程空挥（探针 0 事件 ≠ 无辜，是没打中）。
- 样式/布局树工具函数（classify.ts findById/getDepth/getParentId）必须走 WeakMap
  按不可变 doc 根记忆的索引，禁止裸递归全树扫描——样式管道沿父链调用会放大成 O(n²·depth)/帧。
- 基准图 = apps/demo/public/demo.xmind（235 题）；拖拽 12 步 CPU 预算参考：修复后 6.8s。
- 性能债现状（2026-12-08 CDP profile 实测）：memo 三层已落地——measureTextSize 全局
  memo、getClassStyle WeakMap(theme,class)、getLeaferStyle WeakMap(state) + freeze
  （state 是不可变 apply 产物，身份即版本；消费方要改返回值必须浅拷，boundary
  updateStyle 是先例）。加子题命令 420→273ms。剩余大头 = computeStyle 单轮全量
  （235 节点 × applySmartColors/normalizeStyleObject ~1.2ms/节点）；跨 state 增量
  （WeakMap<NodeDesc>）有级联投毒风险（父链 multiLineColors/branch 序变化不触碰
  子对象身份），做之前先设计 dirty 面，勿裸上。
  拖拽复测（同日）：memo 落地后 12 步拖拽非 idle CPU 仅 0.27s（~22ms/帧，
  leafer 内部矩阵/render 为主）——旧"每帧 style 全量重算"债已被 WeakMap(state)
  缓存顺路清偿（拖拽期间 state 身份不变 ⇒ 全命中）。
- 富文本 style 键是 camelCase（'fontWeight'）；DOM style.setProperty/getPropertyValue
  **只认 kebab-case**，从 style[camelKey] 索引迁到标准 API 必须过 kebab() 转换
  （edit-bridge kebab helper；曾因此 Mod+B 加粗写回丢样式）。
- as 断言纪律（2026-12 清理后 226→140 量级）：禁 as any；确需桥接用**单点窄接口**
  （#zoomLayer()/SheetOpsHost/LeaferAppHost 模式）并注释原因；剩余豁免=Proxy、
  DOM CustomEvent 收窄、泛型 invariant 注册桥。typecheck 必须 --force（turbo 缓存假绿）。

## 拖拽/视图双空间纪律（2026-12-10 attached 结构移动三连坑复盘）
- leafer drag 事件会发给祖先链**每个** draggable group（tree DOM 下父主题容器
  也收子拖拽的 drag.start/end）——view 侧 drag.start 必须按按下目标归属过滤
  （target.name 形如 `<kind>:<nodeId>`，`m[1] !== this.node.id` 即弃），否则
  祖先建幽灵会话 → 松手多发 UpdateNodeStep 入 history → undo 一步被幽灵吃掉。
- `getWorldBounds` 取 vd.element.getBounds = group bounds **含子孙子树**（有子
  主题时盒虚大、原点漂移 ~34px）。已改为 walk 找 `topic-shape:{id}` 元素盒；
  任何"主题自身盒"用途一律 shape 盒，勿回退 group。
- e2e 页面加载统一 `http://localhost:5199/`（playwright webServer=vite dev，
  alias 直指各包 src）。勿再 goto file://dist——index.html 的 `/assets` 绝对路径
  在 file:// 下解析成 `file:///assets`，加载源成谜、旧 bundle 幽灵难缠。
- webmcp set_doc 之后布局有二次刷新（viewport 归位）；测试取点击坐标前必须
  waitForFunction 采样 world 盒两次同值（布局稳定判定），否则坐标基于中间态。
- 结构移动 = RemoveNodeStep+InsertNodeStep **单 Transaction**（history 按 tr
  入栈=undo 一步整组回原）；拆两次 dispatch=两个撤销位，撤一步节点悬空消失。
  回归=tests/invert-multi.test.ts（模型层）+ tests/drag-attach.pw.test.ts（e2e）。
- attached 命中语义（对拍 Vana dropTargets）：body 盒命中=末位收子；body miss
  走**缝隙槽**（父右生长列，带界=相邻子盒边中点、两端外扩 24；无子题右扩 24
  收子槽；后序遍历深者先）。插位索引换算到"先删后插"坐标系（同父 rawIndex
  >oldIndex 则 −1）。e2e 缝点位勿取中线（骑带界命中前一带）。
- map 槽位**双侧切带**（layout 引擎本就 balanced 左右分布，混列切带=左右
  y 交织出错乱带）：右列 x=[父右缘, 末列右缘+24]、左列 x=[末列左缘−24,
  父左缘]，各列沿 y 独立切带；index 恒取视觉邻子的 doc 附列索引，与左列
  y 序方向无关（结构族 clockwise 有 reverse）。balanced 不写 numRight
  （Vana balanced 同样随权重再平衡，right-number 仅 unbalanced 手动面）。
- 冷启动 flaky 根治（三连败复盘）：demo.xmind 异步载入+viewport 归位=布局
  多段刷新，**初始空态两采样也同值**——稳定判定必须 ①布局节点数下限先挡空态
  （阈值别超 fixture 节点数，2 子 fixture=3 节点）②world 盒连续三采样同值。
  统一块在 tests/{drag-attach,keyboard-focus,s11,s12}。
- **帧 diff 重定位铁律**（f849350，像素停旧帧活体事故）：desc 落位公式吃 layout
  帧实时值，而 updateState 只按 tr 推理标脏——布局盒动了但节点没被 tr 改动时
  （boundary padding 膨胀、兄弟重排），像素停旧帧，引擎↔像素分家，一切世界坐标
  命中（自动滚动/range-drag）全被打偏。根治=compute 后与上一帧 diff，自身盒位移
  >0.5px 的 desc 补 STYLE 脏（子节点随父 element 移动，无需追父）。任何让布局
  位移的 layout 改动，先想这条消费链有没有断。
- 测试就绪门控用**像素收敛**（抽样 topic-shape world 盒==引擎盒，跳根节点映射
  特例），禁固定 sleep/rAF 数帧——首渲异步链+帧 diff 重定位完成时刻不定。
- playwright webServer 已配每次强制冷启（kill 5199 + vite --force + 不 reuse）：
  残留 server 混跑半旧半新模块曾让整轮矩阵实验全是假数据。别改回 reuseExistingServer。

## UI 壳层开发指南（五区蓝图 2026-12-13 三批复盘）

- **单 manager 总线真相**：sheet 是纯画布零扩展实例，所有扩展（含 StarterKit）挂
  workbook extensionManager；sheet 的 UI 事件经 `_routeUIToHost` 直打 workbook 总线。
  **sheet-editor 里 `registerQueryHandler` 注册的 query 对扩展不可见**——给扩展消费的
  画布级 query 必须在 workbook 层注册/转发（getLayout 先例：workbook 转
  `getActiveSheet()?.layoutEngine.getLayoutResult()`）。症状=query 静默返回 undefined。
- **屏幕坐标唯一真相 = leafer zoomLayer**：layout box → client 换算
  `canvasRect + zoomLayer.{x,y} + box × {scaleX,scaleY}`。**别用 viewport state**——
  它不含内容居中/contentBounds 偏移，照 `coordinate:viewportToMindMap` 逆推会飞到
  屏幕外（胶囊定位实测 y=-1218）。
- **菜单一套 provider 两处消费**：右键与胶囊共用 `contextMenu:items` query 通道 +
  `buildContextMenuConfig` 导出，胶囊只渲染前 N 项 + ⋯ 溢出调 `contextMenu.show`。
  禁在壳层双写菜单逻辑。
- **edit:start 只由真实标题命中双击发**（ViewDesc double_tap → _routeUIToHost）；
  `topic.edit` 命令通道**不发** UI 事件。edit:end 在 edit-bridge `resetOverlay` 收口
  发。事件白名单在 `packages/extension/src/event-map.ts` BaseEventMap，新跨层事件先登记。
- **编辑态浮层纪律**：胶囊/面板 `mousedown preventDefault` 不吃焦点，否则
  contenteditable 选区即丢（inspector/胶囊同款）。
- **双击进编辑的 e2e 正门**：leafer 树 walk 找 `topic-title:{id}` 元素、父链 x/y 求和
  得屏幕坐标、出安全区(220px)手动平移 Leafer 层（s12/s23 招式）；`page.mouse.dblclick`
  可用，**CDP 裸派 clickCount=2 leafer 完全不认**。首屏图不自动 fit 是产品现状，
  坐标类测试先 fitMap 或用招式平移。
- **活体定位法**：壳层不出现先别猜——place 兜底分支塞一次性 console.warn 探针
  （layoutKeys/probe 三连 query），浏览器装 warn 钩子一发拿运行时真相；
  定位后删探针再提交。模块是否热更：fetch `localhost:5199/@fs/<绝对src路径>` 查内容。
