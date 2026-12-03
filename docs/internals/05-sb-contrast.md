# 05 — SB↔tomind 对照总图（对拍前传）

> 依据：Snowbrush 2.47 四路解剖笔记（**私有仓** mizuka-wu/snowbrush-render `notes/01~04`，
> 含全部 src/行号锚点；tomind 是公开仓，本文只写**行为级**结论，不引 SB 源码）。
> 用法：跑 render-compare 对拍前，先按本表把已知差异分层——**报告里的 Δ 要先归因到
> 「预期内差异」还是「真 bug」**，别拿 17 发弹药的 diff 直接当 bug 单。

## 一、三大认知重构（先改框架再对数值）

1. **SB 布局是单趟自底向上 + 全相对坐标**，绝对坐标只在布局后置阶段级联落位。
   tomind 的"临时帧/帧换算/shiftSubtree/两趟布局"是**绝对帧重写的自带补偿层**，
   在 SB 没有对应原型。对拍 diff 先归一化坐标系，再比相对位移。
2. **SB 的"六槽"其实是四槽 children + 独立子模型**：boundary/summary 是挂在 topic 上的
   独立子模型，range 用**索引区间**表达，靠增删钩子现场平移。tomind 把六槽做成了统一
   Record 槽位，但**没有任何 Step 能修改 boundary/summary/relationship 通道**——
   SB 靠可变钩子维持的 range 不变式，在 tomind 里目前没有维护者（最大语义坑）。
   SB 自身也有洞：moveChildTopic 不走 range 钩子，拖拽排序跨区间会错位——跟错原型时别把 bug 也抄来。
3. **SB 样式 = 白名单逐键回退 + 生成期烘焙**：父继承只有 line 族/border-line 族等少数键参与
   （非全量 spread）；颜色变量在主题**生成期**烘焙成 hex，运行期无 `$VAR$` 替换。
   tomind 的 `{...parentStyle}` 全量父铺 + `resolveColorVariables` 运行期替换都是自加层，
   对拍以烘焙后数值为准。

## 二、勘误（本文推翻此前文档）

- `getBoundaryBounds2` **在 2.47 _bundle 中不存在_**（grep=0），AGENTS.md 与 internals/01 的引用
  是历史误引。现行 boundary 几何=「setBoundaryPadding 就地折叠瞬时 padding → boundaryBounds」；
  outsidePadding 是只写一次的瞬时量，**必须在任何读 boundaryBounds 之前折叠完**。

## 三、对拍差异优先级表

### P0 —— 对拍必炸/数据正确性级

| # | 差异（SB 行为） | tomind 现状 | 弹药探针 |
|---|---|---|---|
| 1 | range 区间随增删平移（且有"切点不得切断 boundary/summary"约束） | Step 无法写特殊通道，range 无维护者 | F05/F06/F10/F17 |
| 2 | 父继承=白名单逐键（line/border-line/alignment 族） | 全量 `{...parentStyle}` spread，font/margin/shape 会错误吃父值 | topic-style-parity 全族 |
| 3 | smart 色隐含前提是 theme 未给该键（smart 优先级**低于** theme） | 层 4.7 排在 theme 之下方向反了（实为 smart 压 theme） | orphan-branch-smart-colors |
| 4 | compact 模式在 default 层之下（theme 给了 margin 就压紧凑值） | Layout Mode 排 theme 之上，方向反 | 紧凑主题 fixture |
| 5 | calcNumRight 有两个 `return 2` 特例 + `(log n+1)*200` 宽度阈值；构造期 unBalanced 恒 1 的时序 | 分侧公式已锁但特例未核销 | F02 + snowbrush-layout-ref 用例 |
| 6 | realign 有 `children≥3` 硬门槛（除阈值公式外） | 只有阈值公式，2 子场景必分叉 | F01（2 子分支） |
| 7 | 折叠态 bounds 含折叠按钮胀框（+22px，云形另加） | 折叠 bb=自身盒 → 左侧折叠分支系统性 ΔX≈22 | F10 |

### P1 —— 特定场景失配

| # | 差异 | 触发条件 |
|---|---|---|
| 8 | alignmentByLevel 按层等宽（同层强制等宽+定点重排） | 开启该设置的 SB 参考图；tomind 整层无对应物 |
| 9 | OldHitDetect/HitDetect：callout 防重叠、detached 防重叠（topicOverlapping 门控） | 密集 callout/detached（F03/F04 加压版） |
| 10 | realign childrenHeight 口径：logic 系每子累加 borderWidth；map 系 boundaryBounds 求和 | 粗边框逻辑图（1~3px 级累计差） |
| 11 | class 列表双语义：取值链**最后一个**有值类胜出、当前类判读用**第一个** | 多 class 节点 |
| 12 | font-family **并联合并**（各层值+CJK+默认栈去重），非逐键覆盖 | 任何字体对拍 |
| 13 | multiLineColors：祖先任一 user line-color → 整条子树脱离彩虹盘 | F09 多主干 |
| 14 | 换色主题时合并结果会**删动态键**（线宽/颜色交给 smart/default 再派生） | 主题切换对拍 |
| 15 | 色彩预设数量口径 285 vs tomind 235（过滤规则/版本差），对齐前先按 id 求差集 | 主题清单 |
| 16 | 断行分词：CJK 单字断/西文整词/标点随前词+1px 容差 | F16（tomind 无分词表，0.8 fallback 下断点系统性偏移） |
| 17 | shape 感知 margin（cloud/stack 等外扩 shape 覆写 margins） | 云形/特殊 shape |
| 18 | tapered 渐变线型族（crossPoint/pivot 几何）+ 16 线型策略；端点由 shape 锚点三件套即时派生 | 线型/关系线对拍（tomind 控制点入模型） |
| 19 | timeline-horizontal-up/down 兄弟高度跨阈值联动重排 | 增量布局化时必须补（现被全量重算掩盖） |
| 20 | 编号宽：SB 走 numberingView 实测并触发 layoutDeep | 编号图宽度对拍 |

### P2 —— 不必追平（tomind 实现更优/无害）

- treetable 非 stop 子树 SB 双份布局（以父级表为准，tomind 单表模型不复刻）
- fishbone structure 单例不可重入、matrix 挂 view 实例态（tomind 纯函数化是升级）
- SB undo 闭包握活引用/栈截断 bug（tomind invert 快照方向正确，但要抄：**宏任务分组、
  重放 blocking、undo 绑定选区恢复**三件套——修 redo 死代码时一并做）
- SB 无 headless 测宽分支（0.8 是 tomind 测试环境产物，不进产品语义）

## 四、下一步（实弹对拍回路）

1. render-compare `pnpm dev` + `node run-compare.mjs fixtures/F*.xmind` 逐发跑（17 发弹药）。
2. 每发 diff 先查本表归因：P0 预期差 → 建修复任务；表外 Δ → 真新 bug，进 AGENTS 坑表。
3. 修复顺序按表 P0 1→7（range 维护者是头号：需要先设计"特殊通道 Step"或"range 派生重算"方案）。
