1|# 06 — 实弹对拍基线（2026-12-03 round3 收敛版）
2|
3|> 环境：render-compare vite 双引擎同页 + Playwright headless（chromium 151）；
4|> 弹药 = fixtures/F01–F19（fixture_forge 锻造），SB 侧 = snowbrush-render 源码直跑。
5|> 数据/HTML 报告存 Studio `~/.hermes/cache/scratch/parity-run/`。归因编号对照 05-sb-contrast.md。
6|> 历史：round1（样式噪声+分侧 bug 时代，全记录见 git 685773c 版本文档）→ round2（样式族歼灭）
7|> → **round3（分侧修复后，本表）**。
8|
9|## 一、round3 坐标 Δ 总表（px avg，ΔX/ΔY 列 = round1→round3）
10|
11|| 弹药 | match | ΔX | ΔY | ΔW | 样式差 | 状态 |
12||---|---|---|---|---|---|---|
13|| F01 map 基础 | 13/13 | **0.0** | 6.3 | 0.0 | 1 | ✅（ΔY=背景 6 见 §3A） |
| F02 unbalanced | 11/11 | **0.0** | 8.1 | 0.0 | 1 | ✅ |
| F03 callout 子树 | 8/10 | **0.0** | 7.5 | 0.0 | 3 | ✅ X 全平；剩 2 未匹配 |
| F04 detached 嵌套 | 5/5 | **0.0** | 4.7 | 0.0 | 1 | ✅ |
| F05 boundary 嵌套 | 7/7 | **0.0** | 6.0 | 0.0 | 1 | ✅ |
| F06 summary 多级 | 6/6 | **0.0** | 7.2 | 0.0 | 1 | ✅ |
| F07 关系线穿折叠 | 5/6 | **0.0** | 6.5 | 0.0 | 1 | ✅ 剩 1 未匹配 |
| F08 深链 tree | 20/20 | **0.0** | **0.0** | 0.0 | 1 | ✅✅ tree 补 getTopicMargins+bw + 盒高 stroke 口径 |
| F09 wide realign | 26/26 | **0.0** | 9.0 | 0.0 | 1 | ✅ X 全平 |
| F10 折叠混合 | 2/4 | **0.0** | **0.0** | 0.0 | 1 | ✅ 剩 2 未匹配 |
| F11 treetable 委派 | 7/7 | **0.0** | **0.0** | 0.0 | 7 | ✅✅ 格内对齐=SB structureDescriptor 规则 |
| F12 spreadsheet | 13/13 | **0.0** | **0.0** | 0.0 | 1 | ✅ 行距问题随 underline top−bw/锚点闸门自愈 |
| F13 鱼骨 | 11/11 | **0.0** | **0.0** | 0.0 | 1 | ✅✅ 骨间距清零（hostIsMap 锚点闸门） |
| F14 timeline-sided | 7/7 | **0.0** | **0.0** | 0.0 | 1 | ✅ 全平 |
| F15 timeline-through | 7/7 | **0.0** | **0.0** | 0.0 | 1 | ✅✅ underline 单孩锚点（FOCUS_LINE） |
| F16 测宽地狱 | 4/4 | **0.0** | 5.3 | 0.0 | 1 | ✅ CJK 分词专项待复核 |
| F17 六槽怪兽 | 10/10 | **0.0** | 7.5 | 0.0 | 3 | ✅ X 全平 |
| F18 分侧小权重 | 11/11 | 0.8 | 5.0 | 2.9 | 1 | ✅ SB 同向 |
| F19 分侧 allType | 9/9 | **0.0** | 7.7 | 0.0 | 3 | ✅ X 全平 |
32|
33|## 二、战史（本轮歼灭的三大 root cause）
34|
35|1. **样式基线族**（commits 4808a27 / f3fceab）：mergeThemeData 缺 SB 动态键清洗 / preset-default
36|   按位挑错主题对（应显式 db4a5df4⊕f079c1b6）/ 臆造 Rainbow 6 色兜底（isInMultiLineColorsMode
37|   门缺失）/ BORDER←LINE 常驻推导链缺失 / attached mainTopic 不继承 central line-* /
38|   SB preset patch 层位错位。F01 styleDiff 62→1（残留 = central borderWidth0 不画边框的比对假阳性）。
39|2. **分侧算法族**（commit dd2c522）：calcNumRight 逐行复刻 SB basemap——权重索引域 = allType 拼接
40|   （attached⊕summary⊕detached⊕callout）/ boundary+summary range 跨切点不可拆 / 小权重硬规则
41|   return 2 / 尾项 return index。**F03/F05/F07/F10/F16/F17 六发 ΔX 从 120-250 直接归零——
42|   此前全部「特殊槽/折叠/测宽爆炸」都是分侧换边+样式漂移的复合投影。**
43|3. 对拍工具自身：pt/URI 短名归一；中位归零只在全节点同位移时可信（位移不均时掩盖换边事故——
44|   F07 round1 ΔX 247 就是这么骗过 match=5/6 的眼的）。
45|
46|## 三、残留战线（round5 更新，2026-12-03 晚）
47|
48|round5（bw 修复后全量重射）新增战果：F12 ΔW 2.8→**0**、F17 ΔX→**0**、F19 ΔX→**0**、F03 ΔX→1.5、
49|F11 ΔY 2.3→**0**（treetable fixed border + getTopicMargins bw 四方向，commits 66b8b33/43d2cfb）。
50|round5 曾现全弹样式 +13 虚警 = dump 观测键 figBorderWidth 混入比对，comparator 已 SKIP（靶场 e8de056+）。
51|
52|- **A. 纵向间距族（round6 大幅推平）**：
53|  **F12 ΔX/ΔY/ΔW 已全零**（1ec28bd：logic/fishbone 自带 getNodeSpacing 副本漏 getTopicMargins
54|  bw → matrix cell min 40 vs 44 全传导；matrix 的「列容器=竖堆 Σh、行高=row 容器需求」机制
55|  tomind 本已复刻对，错在 cell 输入高度）。
56|  剩余：**F15 through-vertical ΔY 23.1**——事件间距 SB 113 vs TM 104（每事件差 9）。
57|  ⚠️ 曾有一版"bb 顶扩 9=注扩展"结论作废——那份探针数据是 warm-cache 下 demo.xmind
58|  （传感器图）自动 run 的残留 dump 抢跑（探针等 __dumpNodes 即放行）。v2 探针修时序
59|  （setFiles 后 delete __dumpNodes + 等本轮 Done）复测 F15 真数据：事件 pitch=113、
60|  bb.y=−31 h53、注以 **callout 形式挂事件上方**（noteRelTop=−31=bb 顶）。
61|  根因升格：**tomind 的 logic 委派（logic-layout.ts）完全没有 callout 子处理**
62|  （grep callout=0），注当普通 attached 向下堆 → 事件 bb 不含上方注 → pitch 差 9×4。
63|  F03 ΔY 6.9 / F17 ΔY 7 疑同族（callout 位置+bb 参与）。入口：SB calloutTopic 在
64|  calAttachedChildrenPos 的挂位公式（上方位移+气泡 margin）→ logic 委派补 calloutCtx。
65|  map 系背景 ΔY 4-9.5：⚠️勿读 dump 裸坐标定罪——报表指标经 calculateSystemOffset
66|  仿射对齐（均值均值/方差缩放，constant 平移自动吸收），dump 是 raw 帧，
67|  dump 里 (中心w/2, h/2) 常量差是坐标系原点差不是误差（2026-12-03 曾据此误改
68|  map 根半宽，X 8.7→59.6 恶化后回滚）。真剩余 ΔY 4-9.5 是 realign/Y 堆叠族。
69|- **B. 盒高测量口径专题（round6 新立，F15/F08/F11/ΔH 同族）**：
70|  F15 注盒 SB 32 vs TM 34（同 titleHeight 18、同 margin 6、同 resolvedBorderWidth 2）。
71|  SB 有效 pad=7（=margin6+1），TM pad=8（=margin6+resolved 2）——**bw 修那轮用的
72|  style.borderWidth 是 theme fig border（注=2/事件=0），SB padding 加的是另一个 1pt
73|  （疑 class 骨架 border-line-width 或 line-width）**；另 SB 盒可能用字形实高
74|  （16pt 中文 BBox 22-24 vs line-height floor 18.76=18，事件 44=title24+2×10、
75|  注 32=title16?+2×8 两套口径未一统）。下轮入口：活体读注/事件 titleView 的
76|  **glyph BBox（txt.el.getBBox()）+ topicShape 实际 stroke-width**，别再从 dump 反推。
77|  ✅ **underline 修正已落地**（本 commit）：SB underlinetopicshape.getTopicMargins=
78|  非 onTop 时 top margin 再减 bw——四副本（spacing-utils/logic/fishbone/map getNodePadding）
79|  同补。TM 注盒 34→32 对齐、F14 ΔY 0.4→**0**、422 全绿。
80|  ⚠️ 但 SB 侧 dump 的 padTop 键仍显 8（dump 读的是 figure margin+bw 合成值，非实际
81|  margin 分配——比对高度用 height 列勿用 padTop）。
82|  ✅ **F15 全零攻克**（本 commit）：SB logic 堆叠按 **endAnchor 锚点行**对称，
83|  underline 锚点=下划线底边 y=shapeH/2−bw/2（underlinetopicshape.getBasePoint+
84|  utils.calcUnderline:459）。computePlacement 的 childrenY 起点减单孩 2×endY
85|  （posY 式逐字不动=SB 105 行，endY 全折进起点；endYOf 用 shapeClass+bw+盒高）
86|  → 注 rp 上移 15、事件 bb −31..22、pitch 113 精确。**多孩 underline 起点未折
87|  topEndY/bottomEndY（罕见场景，遗留记账）**；tree/timeline/fishbone 副本同款锚点
88|  未铺（F08 若因此不动则是盒高问题非锚点问题）。
89|- **C. tree 系**：F08 ΔX 11.8——SB subTopic 盒 h32 疑**上下不对称**（underline shape，18+2×8≠32），
90|  dump-F08 有 padTop 但缺 padBottom，下轮 dump 补 padBottom×2 引擎可锁。
91|- **C. treetable**：F11 ΔX 29.5（格内子树列推进，样式已全平只剩坐标）。
92|- **D. unmatched 节点**：F03×2 / F07×1 / F10×2——report-*.html 逐名定罪。
93|- **E. 鱼骨**：F13 ΔX 10.3（骨间距）。
94|- F16 CJK 分词：ΔW 0 疑似已被分词 fallback 抹平，专项复核销案。
95|- 全图残留样式项 = central borderColor '-' vs '#141414'（SB borderWidth0 不画框的比对假阳性，
96|  修 comparator normalize：borderWidth0 时跳过 borderColor）。
97|
98|## 四、dump 解剖工作流（新武器）
99|
100|`dump-<name>.json`（run-compare 自动生成，parity-run 目录）= 两侧逐节点
101|{height,titleHeight,pad*,fontSize,margin*,figBorderWidth(TMBW),spacing*}——
102|纵向/盒高类问题先 dump 对质再读源码，禁止纯猜（本轮多次猜错教训入账）。
103|⚠️ 改 adapter/entry 后 vite HMR 自动生效，但改 ts 类型偶需重启 dev server。
104|
105|## 五、复跑方法
106|
107|```bash
108|cd ~/Projects/render-compare && pnpm exec vite --port 5176 --host 127.0.0.1 &
109|cd ~/.hermes/cache/scratch/parity-run
110|ls ~/Projects/tomind/fixtures/F*.xmind | while read f; do
111|  n=$(basename "$f" .xmind)
112|  node ~/Projects/render-compare/run-compare.mjs "$f" > "roundN-$n.json" 2>"roundN-$n.err"
113|done
114|```
115|⚠️ zsh 裸 glob 无匹配会整行阵亡（`rm round2-*.json` 惨案）——批量重跑用 `ls | while read`。
116|⚠️ 改 vite.config alias 必须重启 dev server；`pnpm dev --` 传参会把端口吞进 script 名（用 `pnpm exec vite`）。
117|⚠️ 靶场 SB 侧采集 = styleManager.getStyleValue 逐键（figure 全链解析值）；`'none'/''` 不入表 →
118|diff 里 `-` = SB 无值（null 或 none）。

## §6 underline 锚点终章（2026-12-03，F13/F15/F12 清零）

- SB logicleftandright childrenY 单孩（top=bottom）时 topEndPosY 折两遍：
  underline 的 getEndAnchorPosition=box/2−bw/2（getBasePoint+calcUnderline）。
- **闸门=SB getLineFocusType（utils.ts:189）**：isMapStructure 仅 indexOf("map")，
  fishbone/timeline 是 FOCUS 候选；但 underline+{roundedElbow|curve|elbow}=DIVER_LINE
  （UNDERLINE_DIVERGENCE:125）→ 非 FOCUS → getBasePoint 不加偏移。
- TM 落地：LogicSubtreeOptions.hostIsMap（map/fishbone/treetable/org-chart/callout/
  detached 六处调用点传 true），logic/timeline 主轴默认 false=锚点开。
- 实证：F15 axis 注（straight）锚点开 0/0；F13 子因（elbow）关 0/0；
  F12 spreadsheet 行距同闸门自愈 21.4→0。422 全绿。
- 遗留（下轮）：~~F08 tree 深链 X 11.8、F11 treetable 列宽 X 29.5~~ → 已于同日清零，见 §7。


## §7 X 轴收官（2026-12-03 下午，F08/F11 清零）

- **tree 系**（commit 8f49d68）：tree-layout `getNodeSpacing` 漏 `getTopicMargins`
  四方向 +borderWidth（盒宽少 4 逐层漂移）；SB 盒高口径 = title + 2×(margin+bw) − bw
  （stroke 占位不对称，w 侧不扣）。F08 X11.8/Y20.9 → 0/0。
- **treetable 格内对齐**（commit b097f8e）：真凶不在列宽引擎（两边 cellWidth 表
  138/83.67/240.67/157/83/74 逐字一致），在 **SB beforeDefault 覆盖层**
  `modules/overridedstyle/structuredescriptor.ts:222-248`——非表头 treetable 格
  强制 textAlign：有子格=left、叶子/折叠格=right（表头 center）。
  主题链各层全是 center，right/left 只在 override 模块——考古时注意
  stylemanager 的 `getLayeredStyleValue`（OVERRIDE_STYLE 模块）层，
  探针姿势：`styleManager.getDataStyleValue` + fixedstyledescriptor/
  structuredescriptor 的 `style{type,value,test}` 声明式规则表。
- **战果**：19 fixture X 轴全平 ≤0.8；Y 轴只剩 §3A 靶场背景噪声系。

## §8 下午场：map 系 Y 族歼灭 + match 清零（commit e688d18 / render-compare 0a1d106）

- **闸门真身**：underline 锚点 = SB `getLineFocusType(该节点 eff)`（utils.ts:189 活体
  黄金数据 F03/F13）：eff 不含 map ⇒ FOCUS 恒开——map sheet 的 logic 子树 eff=
  logic.right 锚点照样开；旧 `hostIsMap` 宿主级一刀切是假解（F13 等效侥幸）。
  全式还需 `+ctlY`（父 underline 自身锚点行，与单孩两端 endY 相消 posY=0）。
  map-layout 非中央堆叠同款补 topEnd/botEnd/ctlY。
- **layoutCalloutSub 递归化**：嵌套 callout（无 position）物化 + bb 并集（SB
  calCalloutChildrenPos 递归）。SB 侧 hit-detect 修正量未移植=已知差记账
  （OldHitDetect：inflate5→getChildPosList→12 候选 gap=1→checkCoord 就地变异→
  sortByDis；脏中间帧参与，忠实复刻需逐轮迭代，X/Y 现值未受染）。
- **弹药修复**：F07 折叠键 `collapsed:true`→`branch:"folded"`（SB 只认后者，旧键
  SB 折叠从未生效=fixture bug）。**教训：forge 键必须 XMind 正典，双引擎都认才算数。**
- **靶场修复**：SB adapter walk 把折叠 root 整个剪掉是错的——shouldCollapse 只剪
  attached 孙，折叠 root 自身+callout 子照进 dump（calCallout 在折叠分支也跑）。
- **终验**：X 19/19=0.0；Y 13/19=0.0，残值 F16 4.2（CJK 分词族）/F05,F06 2.1/F01 1.6/
  F10 1.0；match：F07 5/5、F10 4/4、F03 8/10（差嵌套 callout 2 节点位）。422 全绿。

## §9 hit-detect 移植：19/19 位置全配对（F03 10/10 收官）

- `packages/layout/src/hitdetect.ts`：SB `OldHitDetect` 忠实移植——calPosition
  （inflate5→48 候选→sortByDis 首个无碰撞）、move 的 falsy 跳边脏语义（0 值边
  不设→非刚体形变）、0.0001 距离容差原样照抄。
- **零帧 occupancy 真相**（F03 双黄金数据活体实证）：SB 单趟自下而上排版，跑到
  calCalloutChildrenPos 时子树尚未落位，getChildPosList 里 getRealPosition 全
  (0,0) ⇒ occupancy = 子树每个 topic box 都以 (0,0) 为中心；exclude 子树整体
  剔除（连子孙都不进）；collapsed 只留 self box。callout coord = modelPos+bb。
- **clamp 按宿主结构分派**：map 中央不覆写=无约束；logic.right=restrictCallout
  ToLeft（bb 左缘≥宿主 topic 左缘）、logic.left=ToRight 镜像；变异挪边照抄
  falsy 语义。timeline/tree 的 Top/Bottom 版未接（当前靶场无此场景）。
- **接线**：computeCalloutLocals（一级 callout，无 position 也放 (0,0) 起步）+
  layoutCalloutSub nested walk（F03 呼出上的呼出从 (0,0)→(53,-37)）。
- **终验**：19/19 全部节点 matched；X 全零、Y 13 零 + F16 4.2/F05,F06 2.1/F01 1.6/
  F10 1.0（亚像素/度量族）。422 全绿。SB 靶场恢复干净（探针全拔）。

## §10 晚间场：underline 锚点双修 — 残值族再砍（2026-12-05）

- **锚点高度真身**（F16 活体三连探针实锤）：SB `calcUnderline` 读
  `topicView.shapeBounds`（shape 盒），不是带 labels 的外挂盒高。mixed 节点盒 56、
  shape 32 ⇒ 锚 15.5，tomind 用盒高算出 27，把子树整棵顶偏 -11.5。
  修复：anchorYOf 用 `2·originY`（= shapeHeight）。logic-layout + map-layout 两处同修。
- **realign 排除**：SB `isNeedRedolayout` 要 n≥3，F16 每侧 2 孩永不触发——排除了
  一整条怀疑链；tomind 同闸门早已对齐。
- **eff 结构口径确认**：SB 活体 underline 子（eff=logic.right/left）lineClass
  roundedElbow 照样 FOCUS_LINE（getLineFocusType 首门 `!isMapStructure(eff)` 直放），
  tomind anchorY gate 语义一致，无需改。
- **vite 教训**：render-compare 的 5176 是常驻进程，改 @tomind 源码后若无新日志，
  先怀疑模块图缓存僵死——重启 vite 再下结论（本机曾因此白跑两轮）。
- **终验**：19 fixture 16 个 avgDY=0；残值族：F01/F05/F06 各 maxDY=-4（underline
  多孩堆叠族，SB 锚 15.5 vs tomind 15 的 0.5 级差不足以解释，待下轮活体逐节点对）、
  F16 max 1.5（行高 0.5px 度量尾差）、F10 内呼出 3。X 全零、match 19/19。
  pnpm test 423 全绿。

## §11 深夜场：realign 组合值口径 — F01/F05/F06 -4 族歼灭（2026-12-05 续）

- **真身**：SB `logicleftandright:127` `posYoffset = posY + endAnchorRelativePosition.y`
  ——选"离父锚点最近的孩子"及整树平移量都用 **posY+子锚点组合值**（underline 子
  锚点=15.5 相对自身原点）。tomind 用裸 centers，underline 4 孩堆叠整树偏 4。
- **修**：logic-layout + map-layout realign 循环逐子算 `centers[i] + endYOf(child)`
  取 |min| 组合值为 offset；不触发时 offset=0（SB clear 语义）。map-layout 的
  anchorY 提到 Step e 前共用（消灭 else 块内重复定义）。
- **顺带证伪**：`<unknown>` 主题 id 在 SB 是 no-op（stableStyles 即默认），
  无需 per-role 主题表。
- **终验**：19 fixture **17 个 avgDY=0**；残值仅 F10 内呼出 3（折叠 callout 族）、
  F16 1.5（CJK 行高尾差）。X 全零、match 19/19。vitest 422 全绿。

## §12 callout 躲让位移进最终放置 — F10 归零，18/19 全零（2026-12-05 深夜）

- **结构缺陷**：一级 callout 的最终放置（layoutCallouts，top-down）一直用裸
  `modelPos`；OldHitDetect 修正值只在 computeCalloutLocals 里进了父 bb，没进位置。
  F03 各案例位移恰为 0 所以从未暴露；F10 内呼出 coord infl(bottom=-20) 压到宿主
  box(top=-22) 2px，SB 躲 -3 → tomind 丢位移现形。
- **修**：CalloutCtx 加 `posOf`（computeCalloutLocals 算好即存，layoutCallouts 取用，
  无数据回落裸 modelPos）。F10 4/4 全零、F03 10/10 保持全零。
- **顺带排雷**：SB 活体 `branch.boundaries` 在折叠宿主上为空数组（getChildPosList 的
  boundary occupancy 对本靶场无贡献）；occupancy 差异论证伪。
- **终验**：19 fixture **18 个 avgDY=0**，仅剩 F16 1.5（CJK 行高 0.5px 字体度量尾差，
  非排版逻辑）。X 全零、match 19/19。vitest 422 全绿。

## §13 vite watch 陷阱 + SB border 交叉链 + styleDiff 清账（2026-12-05）

- **工具坑（重罪级）**：render-compare 的 vite 默认不 watch linked 的 ../tomind 源码
  ⇒ 两次拿陈旧模块下错结论（F16 styleDiff 全绿假象、subTopic 宽度翻案均被污染）。
  已修 vite.config：server.watch.included 纳入 `../tomind/packages/**/src/**`。
  判别法：改 linked 包源码后 `curl :5176/@fs/.../file.ts | grep 新代码` 验 served 版本。
- **SB BORDER_LINE_\* 交叉链**（topicstyleselector.ts:120-178）：
  `theme || own line-*(ignDef) || parent-branch line-*(ignDef) || defaultB || defaultL`。
  `\|\|` 拼接 ⇒ **'0pt' 是 truthy 直传**（mainTopic 直传 0pt）；subTopic resolved=2pt
  的唯一成因是 **theme 层 + default 层双层删 borderWidth** 使借用分支生效，
  不是 0 值 falsy skip（两个中间假说都被实测推翻，教训：先实测再修）。
- **tomind 配对修**（commit e1163c5）：style-engine 583/715「default 表显式值（含
  'none'）让位」守卫（F16 中心 #141414 消）+ default-styles subTopic 删 borderWidth
  （配对 SB defaultstyles.ts:301-304 dynamicKeys）+ preset theme 层删键保留（复核注记）。
  复测：19 项 DY 除 F16=1.5 外全零（F08 -25→0），styleDiff 5→合计 1 个键。
- **尾巴 A ⇒ 已清零（同日）**：SB live probe 双例定罪（F03 无 theme→resolved 1pt=
  default；test-callout-branch 有 theme calloutTopic 2pt→resolved 2pt）：
  **SB callout line-width ≡ theme(calloutTopic) || default，父值不参与**——
  selector 内 target 恒被 protectedGetModel 折成 topicModel，`target.parent()` 返回
  topicModel，`isBranch(topicModel)=instanceof BranchView=false` 恒成立 ⇒ 该父分支
  是 SB 死代码。d81000b 的「SB=3pt」证据作废（疑为同期 vite 陈旧观察）。
  tomind 修：PARENT_PROTECTED_KEYS 删 lineWidth（lineColor 等其余键保护保留，
  422 全绿佐证）；callout-style-inherit.test.ts 两条 lineWidth 断言按 live 语义重写。
  **19 项终验：styleDiff 全零；DY 除 F16=1.5（§12 字体度量尾差，维持）外全零。**
- **尾巴 B**：F16 DY=1.5（§12 CJK 字体度量残差，维持不修）。
- **排雷复审（同日）**：实验性摘除整组 PARENT_PROTECTED_KEYS（lineColor/
  linePattern/arrowEndClass）⇒ 8 测红；live probe test-callout-children 实证
  SB callout 子树 line-color/border-color=#000229（中央主题值经父链流入）
  ⇒ **这三个键的父保护是真机制，非幻影，保留**。
  重要修正：selector 顶层 target 实为 **BranchView**（getMultiLineColor 用
  target.isCentralBranch()/getContext 等 view 方法），`isBranch(view.parent())`
  可 true——lineWidth 判死靠的是**双 fixture live 实测对表**（F03 无 theme⇒1pt
  default / BC theme⇒2pt，父值在两景均不参与 resolved），不是那句源码推断。


## §8 round7 全弹重射（2026-12-11，键盘坞退役提交 5d887c6 后回归确认）

环境注：靶场 dev server 若 5173 起不来用 `pnpm dev --port 5176`；run-compare 输出
混 console 行时解析用 raw_decode 扫 avgDeltaX 键对象（技能有条目）。

**结果：19/19 fixture 全节点配对（match 全 100%），样式差全 0，坐标残差仅两族——
round3 表里的 map 背景 ΔY 5-9、F08 ΔX 11.8、F11 ΔX 29.5、F13 ΔX 10.3、F03/F07/F10
unmatched、F15 ΔY 23.1 战线全部收平。**（本轮 run-compare 指标口径已换根盒左上 anchor
平移，map 背景噪声随口径一起退场。）

非零行全表（校正列，>0.4px）：
- F03 嵌套 callout：`呼出上的呼出`/`其子` 两行 **dx −53 / dy +37**（外层 callout 的
  子 tree 挂位公式差；同 fixture 其余 8 节点全零，形状=二级 callout 专属）。
- F16 CJK 分词：超长中文标题 dy +1.5/dh −2，中英混排 dy +0.5，对照短 dy −0.5——
  ±2px 换行/行高边缘噪声级，暂不立案。

旧 §3-D「unmatched F03×2/F07×1/F10×2」全部配对达成，销案；F15/F12/F11/F08/F13
战线状态以本节为零点。

### §8.1 F03 嵌套 callout 歼灭（同日，commit 7e76747）

-53/+37 残差两行→**全零**。根因不在公式（tomind 复刻 hit-detect 与 SB 现场
逐候选一致）而在**传递链**：layoutCalloutSub 嵌套层算出的修正没写 ctx.posOf，
placeAllCallouts 重放 `rawPos ?? posOf ?? {0,0}` 把修正清零。
SB 全零帧现场解剖法入账：patch `OldHitDetect.prototype.setNewPos/calPosition`
（vite 模块单例，run 前 import 即全局生效）录真实 I/O——比事后重放可靠一万倍
（事后重放三连灭：父 rp 已 loaded、coord/occ 全不是现场值）。
SB clamp 语义实锤：每候选先 restrictCalloutToLeft 右挪（l≥父 tb 左缘−5 膨胀带）
再入池，候选池 24/盒全量入池（map 无竖向约束）。

**全弹现役账本：19/19 match、样式差全 0、坐标残差仅剩 F16 ±2px 换行/行高噪声。**

### §8.2 F16 残烟歼灭（同日，commit 0f1292e）——**全弹 19/19 坐标差异清零**

真凶=cell 间距常量：SB `_createTopicShapeGroupCell` verticalSpacing=10、
`_createMiddleGroupCell` horizontalSpacing=10，tomind 误用 8（builder 头注释
同步过时）。盒高 +2 后一切自洽：`-H/2` 堆叠天然保 .5，三行 dy(1.5/0.5/−0.5)
不发一弹全数归零——**"装配层 round 丢 .5"假设证伪**。

排除的两条歧路（都曾是嫌疑人）：
- 垂直 margin 漏 border：padL/R dump=8 是 adapter 合成值（margin+bw），
  非 shape.getTopicMargins 口径；Mixed w/h Δ 本就 0。
- labels 行高差：Mixed 带 labels 且 h Δ=0，行高口径无差。

教训：**cell 树间距常量必须逐 group 对照 SB `_create*Cell` 工厂函数源码**，
注释里的结构图会过时，工厂函数不会骗人。


## §14 boundary 堆叠消费歼灭 — F20/F21/F22 归零，全弹 22/22（2026-12-12）

三发容器弹药（F20 boundary×summary 重叠 / F21 框中框+摘要 / F22 域溢出）从
avgΔ 31/11/46 → **0**，顺带全弹 22 发坐标全零。歼灭过程与三处真相：

### 14.1 SB `getDirection()` = **堆叠轴**，不是子树生长方向（活体实锤）

logic.right 分支的 `getDirection()` 返回 **'UD'**（子题竖着堆）。
`_setBoundaryPadding` 的 `direction==="UD"` 分支才是 map/logic 系走的形态：

- in-range 每一题：`left += GAP; right += GAP`（只加**横向侧** padding）
- `i === rangeStart`：`up += GAP + titleHeight`（标题只垫首题一题）
- `i === rangeEnd`：`down += GAP`

F20 活体读数：s1 up=38（GAP10+title28）/ s2 全零（只 l/r 10）/ s3 down=10；
堆叠 pitch s1→s2 = 38 = 裸盒 32+spacing 6——**标题 padding 被 posY=cur−bb.y
自然吸收**，不撑 pitch，只有 rangeEnd 的 down GAP 进 pitch。
tomind 旧 computeOutsidePadding 把 UD/LR 两分支形状**整体装反**（给竖堆宿主
每题加 top/bottom），本轮按活体形态重写。

### 14.2 boundary 标题占位高 = 28（fontSize 14 × 行高 2）

`boundaryView.getTitleSize().height` 活体 = 28（titleView.figure.fs=14）；
旧常量 `floor(12*1.34)=16` 字体与倍率双错。`BOUNDARY_TITLE_HEIGHT=28`。
多行标题 SB 按 calcBoundaryTitleMaxWidth 换行 ×N——forge 弹药均单行，留账。

### 14.3 消费链 = Step b2 膨胀 + 索引域修正（map-layout）

- **Step b2**：子分支布局完、堆叠开始前，`localBB = bounds ∪ outsidePadding`
  膨胀写回（SB setBoundaryPadding 同款时序）。此后 Step c/d 的 spans/bbYc、
  Step g 的 xOffset、父 mergeBounds、subtreeHeightMap（getWeight/outward）
  全部自动吃膨胀帧——与 SB 单一 boundaryBounds 同源。
- **索引域**：SB padding 索引 = attached **全列表**下标；layoutSide 拿的是分侧
  切片，layoutNode 用 `globalIndexOf` map 传全局下标（左列此前整体错位）。
- 递推同构核对：tomind `centers[i]=cum−bbYc[i]; cum+=spans[i]+ms` 与 SB
  `posY=currentChildY−boundaryBounds.y; currentChildY+=bb.h+ms+lw` 逐项等式。

### 14.4 假零弹药陷阱（重要，防回归误判）

`public/sb-fixtures/` 只有 F20-22 时，**F05/F06/F17 的 SB 侧一直吃 raw 文件
裸跑**——SB 模型不认 `children.boundary[].rangeStart` 数字形态，
`updateRange()` 只读 `range` 字符串 ⇒ 活体 `branch.boundaries = []`、
outsidePadding 全零。旧 19/19 基线里这三发是**双侧无框的假零**。
tomind 开始真消费 padding 后立刻"回归" 5.7/2.9 与 3/1——补跑
`fixture-xmind-to-sb.py` 生成 F05/F06/F17 的 SB 口径版后同秒归零，非引擎伤。
**纪律：凡带 boundary/summary 槽的 fixture，SB 侧必须先验
`branch.boundaries.length>0` 再信它的零。**

### 14.5 容器层残账（view 侧，另案）

节点坐标全零后容器 diff 剩三项（F20）：
- boundary 画盒宽度 59 vs SB 124：SB 盒含 range 子题**整子树** extent
  （s3a 孙列撑出），tomind boundary-renderer 只算主盒——与 summary 避让
  范围=整子树是同款语义，view 侧未接。
- 盒顶口径：SB 盒顶 = topic 顶 − GAP10（标题在盒内垫出的空间里画），
  tomind view 用 GAP+16 旧常数顶出 −26。
- summary brace x：SB 349 vs TM 369（+20），括号线列位规则差。
待解剖 boundarylayoutworker/boundariesview 渲染侧。
