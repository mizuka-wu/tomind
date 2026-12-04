/**
 * leafer-ui 测试替身（vitest alias 专用，见 vitest.config.ts）
 *
 * jsdom 没有 Canvas，leafer-ui 模块顶层初始化即抛错。
 * 纯 state/逻辑测试只需要「模块可加载」级别的存在感：
 * 覆盖仓库里全部值导入符号（type 导入编译期擦除，无需存在）。
 * 真渲染行为由 browser 端 playwright 测试（*.pw.test.ts）负责。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class App { [k: string]: any; tree: any; view: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Group { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Rect { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Ellipse { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Line { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Path { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Text { [k: string]: any }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export class Image { [k: string]: any }

export default { App, Group, Rect, Ellipse, Line, Path, Text, Image }
