# 06 — 实弹对拍基线 2026-12-03（首轮 17 发全记录）

> 环境：render-compare vite 双引擎同页 + Playwright headless（chromium 151），
> 弹药 = fixtures/F01–F17，SB 侧 = snowbrush-render 源码直跑（页面内加载成功，
> `[SB] snowbrush loaded: true`）。数据/报告存 Studio `~/.hermes/cache/scratch/parity-run/`。
> 归因编号对照 [05-sb-contrast.md](05-sb-contrast.md)。**本表是后续修复的对照基线**。

## 一、坐标 Δ 总表（px）

| 弹药 | match | ΔX均 | ΔY均 | ΔW均 | 峰值 | 归因（05 表编号） |
|---|---|---|---|---|---|---|
| F01 map 基础 | 13/13 | 7.0 | 6.5 | 5.5 | ΔY-12 | 背景噪声（测宽差传导） |
| F02 unbalanced | 11/11 | 5.2 | 8.5 | 4.5 | ΔY-18 | ✅ 分侧主公式对齐 |
| F03 callout 子树 | **8/10** | **124** | 46 | 5.5 | ΔX-175 | P0 callout bb 挂点 + 2 节点未匹配 |
| F04 detached 嵌套 | 5/5 | 3.4 | 5.1 | 3.6 | — | ✅ free 定位几乎平齐 |
| F05 boundary 嵌套 | 7/7 | **131** | 30 | 5.4 | ΔY-119 | boundary 帽/boundaryBounds 时序 |
| F06 summary 多级 | 6/6 | 5.4 | 7.6 | 4.5 | — | ✅ range 轻量节点对齐 |
| F07 关系线穿折叠 | **5/6** | **247** | 67 | 4.4 | ΔX-468 | 折叠摆放差异（最重） |
| F08 深链 tree | 20/20 | 22 | **48** | 6.8 | ΔY-91 | 每层 1-2px 高度差累积（行高 ceil 差，见 §3） |
| F09 宽扁 realign | 26/26 | 16.7 | 9.1 | 9.6 | ΔX-37 | realign 门槛/阈值（P0-6 候选） |
| F10 折叠混合 | **2/4** | **149** | 62 | 3.5 | ΔX-298 | 折叠胀框(P0-7) + 特殊槽未匹配×2 |
| F11 treetable 委派 | 7/7 | **65** | 0.5 | 4.7 | ΔX-94 | 宿主格内子树排布（ΔY≈0 → 行高对、列宽错） |
| F12 spreadsheet | 13/13 | 2.1 | **33** | 6.4 | ΔY-59 | 行高计算差（ΔX≈0 → 列宽对） |
| F13 鱼骨 | 11/11 | 23 | 3.1 | 7.3 | — | 骨间距样式缩放（P1-10 近亲） |
| F14 timeline-sided | 7/7 | 16.6 | 1.8 | 5.3 | — | ✅ 无锁区初验健康 |
| F15 timeline-through | 7/7 | 2.8 | **31.5** | 5.3 | ΔY-59 | 同 F12：纵向间距口径 |
| F16 测宽地狱 | 4/4 | **135** | 61 | **12.7** | ΔX-181 | P1-16 CJK 分词缺失（已知） |
| F17 六槽怪兽 | 10/10 | **121** | 31 | 4.7 | ΔY-111 | 特殊槽复合（F03+F05 同根） |

**健康线**：F01/F02/F04/F06/F14/F15（基础结构+分侧+free+range+timeline）坐标已基本追平。

## 二、聚类归因（修复队列按此排序）

1. **特殊槽几何族（F03/F05/F10/F17，ΔX 120+）**——callout/boundary 的挂点与胀框，
   与折叠摆放（F07 ΔX 468）同族。含 4 个 unmatched 节点（F03×2、F07×1、F10×2）：
   疑似 SB 渲染了特殊子节点而 tomind 视图未产出/未对齐 id，看 report-*.html 定位。
2. **折叠差异（F07/F10）**——P0-7 折叠按钮 22px 胀框为首要嫌疑（左翼分支负向 ΔX 与胀框方向一致）。
3. **纵向间距族（F08/F12/F15，ΔY 31-48）**——行高 ceil 差（tomind `height=ceil(行数×floor(1.34fs))`
   比 SB 每盒多 0~1px，10 层深链放大到 91）+ spreadsheet/timeline 行距口径。
4. **列宽族（F11 ΔX65/ΔY0.5）**——treetable 格内子树列推进量；与行高解耦，单独立案。
5. **测宽族（F16，ΔW 12.7）**——P1-16 CJK/标点分词缺失，已立案不重复。
6. **样式族（全图 8-10 类属性，F01 即 62 处）**——`shapeClass/lineClass/fontSize/borderWidth`
   各差满节点数 = **默认样式基线错位**（每节点同差一项）。首查：fixture 无主题时 SB 走
   自身 baked 默认 vs tomind `DEFAULT_STYLES` 是否同一张表；次查 P0-2/3/4 层序三反转。
   修这一条预计全图 styleDiff 减半以上。

## 三、行高 ceil 差证据（F08）

深链 10 层每层 ΔY 单调增长 → 累积型常数差；对照 internals/04 对照表「TM 多做一次整体 ceil」行。
候选修复：盒高不 ceil（对齐 SB `行数×floor(1.34fs)`），改动会重排全量锁值——按铁律二先确认。

## 四、复跑方法

```bash
# Studio；靶场两件套
cd ~/Projects/render-compare && pnpm dev -- --port 5176 --host 127.0.0.1 --force &
node run-compare.mjs ~/Projects/tomind/fixtures/F07-*.xmind   # 单发
# HTML 报告+JSON 落 ~/.hermes/cache/scratch/parity-run/
```
弹药变更后（重跑 fixture_forge.py）本基线作废，重打新基线。
