/**
 * @tomind/ui 设计令牌与组件样式（shadcn 设计体系 vanilla 化）
 *
 * - 令牌 = HSL 通道变量（同 shadcn），hsl(var(--x) / alpha) 可叠透明度；
 *   .dark 类翻面，跟随宿主注入。
 * - 组件类全部 tm- 前缀；状态（hover/active/focus-visible/disabled）纯 CSS，
 *   组件里禁止再写 onmouseenter 换 background 的 JS 驱动。
 * - 注入幂等：injectUiStyles() 单例 <style>，重复调用零副作用。
 */

export const tokensCss = `
:root {
  --ui-background: 0 0% 100%;
  --ui-foreground: 240 10% 3.9%;
  --ui-popover: 0 0% 100%;
  --ui-primary: 221.2 83.2% 53.3%;
  --ui-primary-foreground: 0 0% 98%;
  --ui-muted: 240 4.8% 95.9%;
  --ui-muted-foreground: 240 3.8% 46.1%;
  --ui-accent: 240 4.8% 95.9%;
  --ui-accent-foreground: 240 5.9% 10%;
  --ui-destructive: 0 84.2% 60.2%;
  --ui-border: 240 5.9% 90%;
  --ui-ring: 221.2 83.2% 53.3%;
  --ui-radius: 8px;
}
.dark {
  --ui-background: 240 10% 3.9%;
  --ui-foreground: 0 0% 98%;
  --ui-popover: 240 5.9% 10%;
  --ui-primary: 217.2 91.2% 59.8%;
  --ui-primary-foreground: 222.2 47.4% 11.2%;
  --ui-muted: 240 3.7% 15.9%;
  --ui-muted-foreground: 240 5% 64.9%;
  --ui-accent: 240 3.7% 15.9%;
  --ui-accent-foreground: 0 0% 98%;
  --ui-destructive: 0 62.8% 30.6%;
  --ui-border: 240 3.7% 15.9%;
  --ui-ring: 217.2 91.2% 59.8%;
}
`

export const uiCss = `
.tm-menu, .tm-toolbar, .tm-tabs {
  font: 13px/1.5 -apple-system, "PingFang SC", "Segoe UI", sans-serif;
  color: hsl(var(--ui-foreground));
  user-select: none;
}

/* ---------- 浮层基座（菜单/弹层共用：frosted + 双层影 + 弹出动效） ---------- */
.tm-pop {
  background: hsl(var(--ui-popover) / 0.96);
  backdrop-filter: blur(12px) saturate(1.4);
  -webkit-backdrop-filter: blur(12px) saturate(1.4);
  border: 1px solid hsl(var(--ui-border) / 0.7);
  box-shadow: 0 4px 20px rgb(0 0 0 / 0.14), 0 0 0 0.5px hsl(var(--ui-foreground) / 0.05);
  border-radius: calc(var(--ui-radius) + 2px);
  animation: tm-pop-in 0.12s ease-out;
}
@keyframes tm-pop-in {
  from { opacity: 0; transform: scale(0.96); }
  to   { opacity: 1; transform: scale(1); }
}

/* ---------- 菜单 ---------- */
.tm-menu { padding: 4px; min-width: 190px; max-width: 300px; }
.tm-menu-head {
  padding: 5px 10px 6px;
  color: hsl(var(--ui-muted-foreground));
  border-bottom: 1px solid hsl(var(--ui-border) / 0.7);
  margin-bottom: 4px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.tm-menu-item {
  display: flex; align-items: center; gap: 8px;
  padding: 6px 10px;
  border-radius: calc(var(--ui-radius) - 2px);
  cursor: pointer;
  transition: background 0.1s ease-out, color 0.1s ease-out;
  outline: none;
}
.tm-menu-item:hover:not([data-disabled]),
.tm-menu-item[data-active]:not([data-disabled]) {
  background: hsl(var(--ui-accent));
  color: hsl(var(--ui-accent-foreground));
}
.tm-menu-item:focus-visible { box-shadow: 0 0 0 2px hsl(var(--ui-ring) / 0.5); }
.tm-menu-item[data-destructive] { color: hsl(var(--ui-destructive)); }
.tm-menu-item[data-destructive]:hover:not([data-disabled]) { background: hsl(var(--ui-destructive) / 0.1); }
.tm-menu-item[data-disabled] { opacity: 0.45; cursor: default; }
.tm-menu-icon { width: 14px; text-align: center; opacity: 0.75; flex: none; }
.tm-menu-label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tm-menu-shortcut { color: hsl(var(--ui-muted-foreground)); font-size: 11px; flex: none; }
.tm-menu-sep { height: 1px; background: hsl(var(--ui-border)); margin: 4px 6px; }

/* ---------- 按钮 ---------- */
.tm-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 4px;
  border: none; background: transparent; cursor: pointer;
  border-radius: calc(var(--ui-radius) - 2px);
  padding: 5px 8px; min-height: 28px;
  font: inherit; color: hsl(var(--ui-foreground));
  transition: background 0.1s ease-out, color 0.1s ease-out, box-shadow 0.1s ease-out;
}
.tm-btn:hover { background: hsl(var(--ui-accent)); color: hsl(var(--ui-accent-foreground)); }
.tm-btn:active { background: hsl(var(--ui-muted)); transform: scale(0.97); }
.tm-btn:focus-visible { outline: 2px solid hsl(var(--ui-ring) / 0.6); outline-offset: -2px; }
.tm-btn[aria-pressed="true"] { background: hsl(var(--ui-primary) / 0.12); color: hsl(var(--ui-primary)); }
.tm-btn:disabled { opacity: 0.45; cursor: default; pointer-events: none; }

/* ---------- 悬浮工具条 ---------- */
.tm-toolbar {
  position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
  display: flex; align-items: center; gap: 6px;
  padding: 5px 8px; z-index: 20;
}
.tm-toolbar-sep { width: 1px; height: 18px; background: hsl(var(--ui-border)); margin: 0 2px; }
.tm-toolbar-text { color: hsl(var(--ui-muted-foreground)); font-size: 12px; padding: 0 4px; white-space: nowrap; }

/* ---------- 悬浮胶囊（选区上方/编辑态富文本） ---------- */
.tm-capsule {
  position: fixed; z-index: 999;
  display: flex; align-items: center; gap: 2px;
  padding: 3px 5px;
}
.tm-capsule .tm-btn { min-height: 24px; padding: 3px 7px; font-size: 12px; }

/* ---------- 顶栏 ---------- */
.tm-menubar {
  position: fixed; top: 0; left: 0; right: 0; height: 36px;
  display: flex; align-items: center; gap: 2px;
  padding: 0 10px;
  background: hsl(var(--ui-background) / 0.92);
  backdrop-filter: blur(12px) saturate(1.4);
  -webkit-backdrop-filter: blur(12px) saturate(1.4);
  border-bottom: 1px solid hsl(var(--ui-border) / 0.7);
  z-index: 1002;
}
.tm-menubar-title { font-weight: 600; font-size: 13px; margin-right: 8px; white-space: nowrap; }
.tm-menubar-btn {
  border: none; background: transparent; cursor: pointer;
  padding: 4px 10px; border-radius: calc(var(--ui-radius) - 2px);
  font: inherit; color: hsl(var(--ui-foreground));
  transition: background 0.1s ease-out;
}
.tm-menubar-btn:hover, .tm-menubar-btn[aria-expanded="true"] { background: hsl(var(--ui-accent)); }
.tm-menubar-btn:focus-visible { outline: 2px solid hsl(var(--ui-ring) / 0.6); outline-offset: -2px; }
.tm-menu-dropdown { position: fixed; z-index: 1003; }

/* ---------- 侧边 inspector ---------- */
.tm-inspector {
  position: fixed; top: 36px; right: 0; bottom: 0; width: 240px;
  background: hsl(var(--ui-background));
  border-left: 1px solid hsl(var(--ui-border));
  padding: 12px; overflow-y: auto;
  display: flex; flex-direction: column; gap: 10px;
  z-index: 1001;
}
.tm-inspector-title { font-weight: 600; font-size: 12px; color: hsl(var(--ui-muted-foreground)); }
.tm-field { display: flex; flex-direction: column; gap: 4px; }
.tm-field-label { font-size: 11px; color: hsl(var(--ui-muted-foreground)); }
.tm-swatches { display: flex; gap: 6px; align-items: center; }
.tm-swatch {
  width: 20px; height: 20px; border-radius: 6px; cursor: pointer;
  border: 1px solid hsl(var(--ui-border));
  transition: transform 0.1s ease-out, box-shadow 0.1s ease-out;
}
.tm-swatch:hover { transform: scale(1.12); }
.tm-swatch[aria-pressed="true"] { box-shadow: 0 0 0 2px hsl(var(--ui-primary)); }
.tm-swatch-custom {
  width: 20px; height: 20px; padding: 0; border: 1px solid hsl(var(--ui-border));
  border-radius: 6px; cursor: pointer; background: none;
}
.tm-select, .tm-input {
  font: inherit; font-size: 12px;
  padding: 4px 8px;
  border: 1px solid hsl(var(--ui-border));
  border-radius: calc(var(--ui-radius) - 2px);
  background: hsl(var(--ui-background)); color: hsl(var(--ui-foreground));
  transition: box-shadow 0.1s ease-out, border-color 0.1s ease-out;
}
.tm-select:focus, .tm-input:focus {
  outline: none; border-color: hsl(var(--ui-ring) / 0.5);
  box-shadow: 0 0 0 2px hsl(var(--ui-ring) / 0.25);
}
.tm-stepper { display: inline-flex; align-items: center; gap: 4px; }
.tm-stepper-value { min-width: 34px; text-align: center; font-size: 12px; }

/* ---------- 页签条（sheet tabs） ---------- */
.tm-tab {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 5px 10px;
  border-radius: var(--ui-radius);
  cursor: pointer;
  white-space: nowrap;
  color: hsl(var(--ui-muted-foreground));
  border-color: hsl(var(--ui-border) / 0.8);
  transition: background 0.1s ease-out, color 0.1s ease-out;
}
.tm-tab:hover { background: hsl(var(--ui-accent)); color: hsl(var(--ui-accent-foreground)); }
.tm-tab[aria-selected="true"] { background: hsl(var(--ui-background)); color: hsl(var(--ui-foreground)); border-color: hsl(var(--ui-background)); box-shadow: 0 1px 3px rgb(0 0 0 / 0.1); }
.tm-tab-close {
  padding: 0 3px; border-radius: 4px; color: hsl(var(--ui-muted-foreground)); font-size: 13px;
  transition: background 0.1s ease-out, color 0.1s ease-out;
}
.tm-tab-close:hover { background: hsl(var(--ui-destructive) / 0.12); color: hsl(var(--ui-destructive)); }
`

const STYLE_TAG_ID = 'tomind-ui-styles'

/** 幂等注入设计令牌与组件样式（单例 style 标签） */
export function injectUiStyles(doc: Document = document): void {
  if (doc.getElementById(STYLE_TAG_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_TAG_ID
  style.textContent = tokensCss + uiCss
  doc.head.appendChild(style)
}
