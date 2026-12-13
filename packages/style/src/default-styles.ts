/**
 * 默认样式 — 对齐 snowbrush stableStyles
 *
 * 这是底层默认值，对应 snowbrush 的 stableStyles (defaultstyles.ts)
 * 布局模式（compact）会覆盖这些值
 *
 * 值保持 DOM 风格：带单位（"16pt"）、颜色（"#ff0000"）、类名（"roundedRect"）
 * "none" 表示无，null/undefined 表示继承父级
 */

import type { ResolvedStyle, NodeType, StyleValue } from './style-types'

/** 动态类名读口：未识别类名返回 undefined（4 个布局消费点的单点收窄） */
export function defaultStyleEntry(cls: string): Record<string, unknown> | undefined {
  return DEFAULT_STYLES[cls as keyof typeof DEFAULT_STYLES] as Record<string, unknown> | undefined
}

export const DEFAULT_STYLES: Record<NodeType, ResolvedStyle> = {
  centralTopic: {
    fontWeight: 'normal',
    fontColor: '#FFFFFF',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '28pt',
    textAlign: 'center', // SB preset 补丁（defaultstyles.ts:291-293）：中心主题居中
    textDecoration: 'none',
    textTransform: 'manual',
    shapeClass: 'roundedRect',
    fillColor: '#2A7AC2',
    fillPattern: 'solid',
    lineClass: 'curve',
    lineColor: '#333333',
    lineWidth: '2pt',
    borderColor: 'none',
    borderWidth: '0pt',
    borderPattern: 'solid',
    lineCorner: '16pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush stableStyles: centralTopic
    marginLeft: '29pt',
    marginRight: '29pt',
    marginTop: '15pt',
    marginBottom: '15pt',
    spacingMajor: '50pt',
    spacingMinor: '35pt',
  },
  mainTopic: {
    fontWeight: 'normal',
    fontColor: '#333333',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '16pt',
    textDecoration: 'none',
    textTransform: 'manual',
    shapeClass: 'roundedRect',
    fillColor: '#E8E8E8',
    fillPattern: 'solid',
    lineClass: 'roundedElbow',
    lineColor: '#333333',
    lineWidth: '1pt',
    borderColor: '#333333',
    borderWidth: '1pt',
    borderPattern: 'solid',
    shapeCorner: '5pt',
    lineCorner: '8pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush stableStyles: mainTopic
    marginLeft: '18pt',
    marginRight: '18pt',
    marginTop: '10pt',
    marginBottom: '10pt',
    spacingMajor: '26pt',
    spacingMinor: '6pt',
  },
  subTopic: {
    fontWeight: 'normal',
    fontColor: '#0A0E16',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '12pt',
    textDecoration: 'none',
    textTransform: 'manual',
    shapeClass: 'underline',
    fillColor: 'none',
    fillPattern: 'solid',
    lineClass: 'roundedElbow',
    lineColor: '#232323',
    lineWidth: '1pt',
    borderColor: '#232323',
    // SB 稳定表 subTopic 有 BORDER_LINE_COLOR(#232323)/BORDER_LINE_WIDTH(1pt)，但
    // defaultStyles 合成的 dynamicKeys 把 WIDTH 删了（defaultstyles.ts:301-304）
    // ⇒ default 层无 borderWidth，与 theme 层删除（preset-theme touch del）配对：
    // 两层都缺席才能走到「借 own line-width」分支（SB BORDER_LINE_WIDTH 交叉链）。
    borderPattern: 'solid',
    shapeCorner: '3pt',
    lineCorner: '8pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush stableStyles: subTopic
    marginLeft: '6pt',
    marginRight: '6pt',
    marginTop: '6pt',
    marginBottom: '6pt',
    spacingMajor: '26pt',
    spacingMinor: '8pt',
  },
  floatingTopic: {
    fontWeight: 'normal',
    fontColor: '#FFFFFF',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '14pt',
    textDecoration: 'none',
    textTransform: 'manual',
    shapeClass: 'roundedRect',
    shapeCorner: '8pt',
    fillColor: '#333333',
    fillPattern: 'solid',
    lineClass: 'roundedElbow',
    lineColor: '#333333',
    lineWidth: '1pt',
    // SB stableStyles FLOATING_TOPIC 的 BORDER_LINE_COLOR = #333333（BORDER_LINE_WIDTH 0pt → 不画边框）
    borderColor: '#333333',
    borderWidth: '0pt',
    borderPattern: 'solid',
    lineCorner: '8pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush stableStyles: floatingTopic
    // （旧值 9pt/9pt/9pt/9pt/24pt/5pt 是从 COMPACT_LAYOUT_PARAMS.floatingTopic 抄来的 ——
    //   那是紧凑布局的覆盖值，不是 stableStyles。实测 test-detached：主题盒窄 4px、
    //   detached 的子节点层间距少 2px、兄弟间距少 3px，9 个节点全错）
    marginLeft: '11pt',
    marginRight: '11pt',
    marginTop: '11pt',
    marginBottom: '11pt',
    spacingMajor: '26pt',
    spacingMinor: '8pt',
  },
  calloutTopic: {
    fontWeight: 'normal',
    fontColor: '#FFFFFF',
    fontFamily: '$system$',
    fontStyle: 'italic',
    fontSize: '14pt',
    textDecoration: 'none',
    textTransform: 'manual',
    // SB defaultstyles.CALLOUT_TOPIC：不定义 shape-class（读取时被改写成 callout-shape-class），
    // shape-corner 5pt、svg:fill #333333
    calloutShapeClass: 'org.xmind.calloutTopicShape.balloon.roundedRect',
    shapeCorner: '5pt',
    fillColor: '#333333',
    fillPattern: 'solid',
    lineClass: 'curve',
    lineColor: '#333333',
    lineWidth: '1pt',
    borderColor: 'none',
    borderWidth: '0pt',
    borderPattern: 'solid',
    lineCorner: '8pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush defaultStyles: calloutTopic（margin 6pt、spacing 26/8）
    marginLeft: '6pt',
    marginRight: '6pt',
    marginTop: '6pt',
    marginBottom: '6pt',
    spacingMajor: '26pt',
    spacingMinor: '8pt',
  },
  summaryTopic: {
    // DOM 活体 computed style：14px/400/normal（主题 weight 600 未落到 svg）
    fontWeight: 'normal',
    fontColor: '#091C34',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '14pt',
    textDecoration: 'none',
    textTransform: 'manual',
    shapeClass: 'summary',
    shapeCorner: '5pt',
    fillColor: '#EBEBEB',
    fillPattern: 'solid',
    lineClass: 'roundedElbow',
    lineColor: '#5E5E5E',
    lineWidth: '1pt',
    borderColor: '#5E5E5E',
    // 活体实锤 F20：box66 = ceil(39.27)+12+12+1+1（defaultstyles BORDER_LINE_WIDTH
    // 1pt 生效层，主题 0pt 未落）；h32 = 18+6+6+2
    borderWidth: '1pt',
    borderPattern: 'solid',
    lineCorner: '8pt',
    linePattern: 'solid',
    arrowEndClass: 'none',
    // 对齐 snowbrush 生效层：snowbrush.json 主题（字体/颜色）+ defaultstyles
    // SUMMARY_TOPIC margin（parseInt('12pt')=12px；活体实证 text39→box66、h32）。
    // 旧值 8/8/4/4 抄自 COMPACT_LAYOUT_PARAMS（紧凑模式层，fixture 不启用）。
    marginLeft: '12pt',
    marginRight: '12pt',
    marginTop: '6pt',
    marginBottom: '6pt',
    spacingMajor: '22pt',
    spacingMinor: '5pt',
  },
  map: {
    fontWeight: 'normal',
    fontColor: '#333333',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '12pt',
    textDecoration: 'none',
    shapeClass: 'roundedRect',
    fillColor: 'none',
    fillPattern: 'solid',
    lineClass: 'curve',
    lineColor: '#333333',
    lineWidth: '1pt',
    borderColor: 'none',
    borderWidth: '0pt',
    borderPattern: 'solid',
    linePattern: 'solid',
    arrowEndClass: 'none',
  },

  relationship: {
    fontWeight: 'normal',
    fontColor: '#333333',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '12pt',
    textDecoration: 'none',
    lineClass: 'curve',
    lineColor: '#333333',
    lineWidth: '1pt',
    linePattern: 'solid',
  },
  boundary: {
    fontWeight: 'normal',
    fontColor: '#333333',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '12pt',
    fillColor: 'none',
    borderColor: '#333333',
    borderWidth: '1pt',
    borderPattern: 'dash',
  },
  summary: {
    fontWeight: 'normal',
    fontColor: '#333333',
    fontFamily: '$system$',
    fontStyle: 'normal',
    fontSize: '12pt',
    lineClass: 'curve',
    lineColor: '#333333',
    lineWidth: '1pt',
    linePattern: 'solid',
  },
}

/**
 * 紧凑布局参数 — 对齐 snowbrush COMPACT_LAYOUT_PARAMS
 *
 * 用于覆盖 DEFAULT_STYLES，实现紧凑布局
 * 参考：snowbrush-render/src/common/constants/styles.ts
 */
export const COMPACT_LAYOUT_PARAMS: Record<NodeType, Partial<ResolvedStyle>> = {
  centralTopic: {
    marginLeft: '22px',
    marginRight: '22px',
    marginTop: '12px',
    marginBottom: '12px',
    spacingMajor: '28px',
    spacingMinor: '10px',
  },
  mainTopic: {
    marginLeft: '12px',
    marginRight: '12px',
    marginTop: '6px',
    marginBottom: '6px',
    spacingMajor: '22px',
    spacingMinor: '5px',
  },
  subTopic: {
    marginLeft: '4px',
    marginRight: '4px',
    marginTop: '4px',
    marginBottom: '4px',
    spacingMajor: '22px',
    spacingMinor: '5px',
  },
  floatingTopic: {
    marginLeft: '9px',
    marginRight: '9px',
    marginTop: '9px',
    marginBottom: '9px',
    spacingMajor: '24px',
    spacingMinor: '5px',
  },
  calloutTopic: {
    marginLeft: '4px',
    marginRight: '4px',
    marginTop: '4px',
    marginBottom: '4px',
    spacingMajor: '22px',
    spacingMinor: '5px',
  },
  summaryTopic: {
    marginLeft: '12px',
    marginRight: '12px',
    marginTop: '6px',
    marginBottom: '6px',
    spacingMajor: '22px',
    spacingMinor: '5px',
  },
  map: {},
  relationship: {},
  boundary: {},
  summary: {},
}

/**
 * 获取节点类型的默认样式值
 */
export function getDefaultStyle(nodeType: NodeType, key: string): StyleValue | undefined {
  const style = DEFAULT_STYLES[nodeType]
  if (!style) return undefined
  return (style as Record<string, StyleValue>)[key]
}
