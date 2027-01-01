# AeoMark

极简的即时渲染 Markdown 编辑器。文档始终是 Markdown 原文，界面只改变它的显示方式，没编辑过的内容保存后一个字节都不变。

技术栈：Tauri 2（Rust，负责窗口和文件）+ TypeScript + CodeMirror 6。

## 使用

- 光标碰到粗体、链接等内容时显示 Markdown 符号，离开后隐藏。
- 标题、列表、引用的符号平时不显示。在行首按退格去掉格式，按左方向键进入并编辑符号。
- 表格直接在单元格里编辑。Tab / Shift+Tab 换格，Enter 到下一行，在最后一行按会加新行；Shift+Enter 在格内换行，方向键可以走进走出。表格下方的小工具条用来增删行列、设置对齐。
- 新建表格按 Ctrl+T，或者输入 `| 列一 | 列二 |` 后回车。要看表格源码，按 Ctrl+/ 切到源码模式。
- Ctrl + 点击打开链接，Ctrl + / 切换源码模式。其他快捷键见左下角菜单。

## 开发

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
| `src/editor/nativeInput.ts` | 接管浏览器处理不好的输入 |
| `src/editor/lineEndings.ts` | 保留原文件的换行符 |
| `src/editor/commands.ts` | 快捷键对应的操作 |
| `src/main.ts` | 打开、保存、菜单 |
| `src-tauri/src/document.rs` | 读写文件、编码、安全保存 |

## 注意

- `@codemirror/view` 锁定在 6.43.15。6.44.0 到 6.44.5 会丢掉表格后面的换行，`test/domInput.test.ts` 能检查出来。升级前先跑 `npm test` 和 `npm run test:input`。
- 已知限制：用语音或手写输入替换选中的文字时，如果选区边缘切在隐藏的符号中间，结果可能不对，可以撤销。整篇只有一张表格并且全选时，这类输入没有反应，用键盘打字正常。
