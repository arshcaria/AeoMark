# AeoMark

[English](README.md) | 简体中文

极简的即时渲染 Markdown 编辑器。文档始终是 Markdown 原文，界面只改变它的显示方式，没编辑过的内容保存后一个字节都不变。

技术栈：Tauri 2（Rust，负责窗口和文件）+ TypeScript + CodeMirror 6。

目前只支持 Windows，在 Windows 11 上开发和使用。安装包在 [Releases](https://github.com/arshcaria/AeoMark/releases) 下载。它没有代码签名，Windows 可能会弹出警告。想自己构建，见下面的“开发”。

## 使用

- 光标碰到粗体、链接等内容时显示 Markdown 符号，离开后隐藏。
- 标题、列表、引用的符号平时不显示。在行首按退格去掉格式，按左方向键进入并编辑符号。
- 表格直接在单元格里编辑。Tab / Shift+Tab 换格，Enter 到下一行，在最后一行按会加新行；Shift+Enter 在格内换行，方向键可以走进走出。表格下方的小工具条用来增删行列、设置对齐。
- 新建表格按 Ctrl+T，或者输入 `| 列一 | 列二 |` 后回车。要看表格源码，按 Ctrl+/ 切到源码模式。
- 行内公式写在 `$…$` 里，单独成块的写在两行 `$$` 之间，语法是 LaTeX。Mermaid 图表写在 ` ```mermaid ` 代码块里。点一下公式，或点图表右上角的“编辑”，上面显示源码，下面实时显示结果，按 Esc 离开。图表可以放大查看。
- 每个文件一个标签：Ctrl+N 新建，Ctrl+W 关闭，Ctrl+Tab 或在标签栏上滚动滚轮切换，Ctrl+Shift+T 恢复刚关闭的标签（连同没保存的内容）。右键标签可以关闭其他、左侧或右侧的标签，或打开所在文件夹。在资源管理器里双击文件，会在已打开的窗口里新开标签。
- 大纲用 Ctrl+Shift+1 或左下角的按钮开关。
- Ctrl + 点击打开链接，Ctrl + / 切换源码模式。其他快捷键见左上角和左下角的菜单。
- 左上角的菜单（或单独按一下 Alt）里是文件操作、最近打开的文件和设置（Ctrl+,）。界面有简体中文和美国英语。
- 每份文档记住自己的宽度：拖动正文两侧的边线（双击恢复默认），或点状态栏里的“每行 48 字”。宽度按每行字数计算，改字号后不变；它存在 AeoMark 里，不写进文件，所以文件改名或移动后会回到默认宽度。
- 启动时恢复上次的文档、当前标签和阅读位置。双击文件打开时也会恢复，并显示那个文件。
- 当前文件被其他程序修改后，约一秒内自动载入新内容，光标和阅读位置不变，可以撤销。如果你有未保存的修改，不会载入，等你回到窗口或保存时再问。文件被删除或移走时，标签名会加删除线。
- 退出前不用保存。没保存的修改，包括从没保存过的新文档，下次启动时会恢复。它们在打字后约一秒存进 AeoMark 自己的数据目录（`%LOCALAPPDATA%\dev.aeomark.editor\backup`），所以程序崩溃也能找回；你的文件只在保存时才会改变。撤销记录不保留。想在退出前询问，可以在设置里关掉。单独关闭一个标签时始终会询问。

## 开发

需要 Node.js 22.12+ 或 24、Rust 1.96+，以及 [Tauri 在 Windows 上的依赖](https://v2.tauri.app/start/prerequisites/)（Visual Studio C++ 生成工具、WebView2）。

```
npm install
npm run tauri dev      # 运行桌面程序
npm test               # 前端测试
npm run test:input     # 在真实的 Edge/Chrome 里随机打字、输入法组字、删除，检查有没有丢字
npm run tauri build    # 生成安装包
```

Rust 部分的测试：在 `src-tauri` 里运行 `cargo test`。

## 结构

| 位置 | 内容 |
| --- | --- |
| `src/editor/structure.ts` | 分析行首符号、嵌套层级 |
| `src/editor/livePreview.ts` | 隐藏和显示 Markdown 符号 |
| `src/editor/tables.ts` | 表格渲染 |
| `src/editor/tableModel.ts` | 读表格源码，计算增删行列等改动 |
| `src/editor/tableEditing.ts` | 单元格内编辑、光标移动、表格前后的保护 |
| `src/editor/math.ts` | 公式的语法和渲染（Temml，用系统自带的 Cambria Math 字体） |
| `src/editor/diagram.ts` | 渲染 Mermaid 图表，用到时才加载 |
| `src/editor/blocks.ts` | 公式块和图表的显示、源码编辑 |
| `src/editor/headings.ts` | 找出标题 |
| `src/editor/nativeInput.ts` | 接管浏览器处理不好的输入 |
| `src/editor/lineEndings.ts` | 保留原文件的换行符 |
| `src/editor/commands.ts` | 快捷键对应的操作 |
| `src/main.ts` | 标签、打开、保存、菜单 |
| `src/i18n.ts`、`src/locales/` | 界面文字。加一种语言：在 `locales` 里加一个文件，并在 `i18n.ts` 里登记 |
| `src/settings.ts`、`src/settingsPage.ts` | 设置和设置页 |
| `src/store.ts` | 最近打开的文件、每份文档的宽度 |
| `src/width.ts`、`src/fileMenu.ts` | 调整文档宽度、文件菜单 |
| `src/tabs.ts`、`src/outline.ts`、`src/zoom.ts` | 标签栏、大纲、图表放大 |
| `src-tauri/src/main.rs` | 窗口、单实例 |
| `src-tauri/src/maximize_button.rs` | 让自绘的最大化按钮也能弹出 Windows 11 的分屏菜单 |
| `src-tauri/src/backup.rs` | 存放还没保存的修改 |
| `src-tauri/src/document.rs` | 读写文件、编码、安全保存 |

## 注意

- `@codemirror/view` 锁定在 6.43.15。6.44.0 到 6.44.5 会丢掉表格后面的换行，`test/domInput.test.ts` 能检查出来。升级前先跑 `npm test` 和 `npm run test:input`。
- 自动测试运行打包好的程序时，要设环境变量 `AEOMARK_SEPARATE=1`，否则文件会被送到用户正开着的窗口里。
- `scripts/install.ps1` 安装新版并恢复标签。0.4.0 之前的版本不会保留未保存的内容，脚本靠窗口标题开头的 `●` 判断，有就停下。
- `scripts/release.ps1` 生成用来发布的安装包：更新 `src-tauri/THIRD_PARTY_LICENSES.txt`，并避免把本机文件夹名写进程序。
- Rust 返回的错误是 `@not-found` 这样的代号，文字在 `src/locales/` 里。
- 写在列表符号或引用符号同一行的情况：`> $$` 可以正常显示；`- $$` 只显示源码，公式另起一行就可以。
- 已知限制：用语音或手写输入替换选中的文字时，如果选区边缘切在隐藏的符号中间，结果可能不对，可以撤销。整篇只有一张表格、一个公式块或一张图表并且全选时，这类输入没有反应，用键盘打字正常。

## 许可证

[MIT](LICENSE)。Copyright (C) 2027 Jiaqi Liu。

仓库里包含的第三方代码见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
