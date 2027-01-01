# AeoMark

English | [简体中文](README.zh-CN.md)

A minimal Markdown editor with live preview. The document is always the original Markdown text; the interface only changes how it is shown. Anything you did not edit is saved back byte for byte.

Built with Tauri 2 (Rust, for windows and files), TypeScript and CodeMirror 6.

AeoMark currently supports Windows only, and is developed and used on Windows 11. Download the installer from [Releases](https://github.com/arshcaria/AeoMark/releases). It is not code-signed, so Windows may show a warning. To build it yourself, see [Development](#development).

## Usage

- Markdown symbols appear when the cursor touches bold text, links and so on, and hide again when it leaves.
- The symbols of headings, lists and quotes are normally hidden. At the start of a line, press Backspace to remove the formatting, or the left arrow key to step into the symbols and edit them.
- Tables are edited right in their cells. Tab / Shift+Tab moves between cells, and Enter goes to the next row, adding one after the last. Shift+Enter breaks the line within a cell, and the arrow keys move in and out of the table. The small toolbar below a table adds and deletes rows and columns and sets the alignment.
- To make a table, press Ctrl+T, or type `| One | Two |` and press Enter. To see the source of a table, switch to source mode with Ctrl+/.
- Inline formulas go in `$…$`, and block formulas between two lines of `$$`, in LaTeX syntax. Mermaid diagrams go in a ` ```mermaid ` code block. Click a formula, or the Edit button at the top right of a diagram, to see the source above and the live result below; press Esc to leave. Diagrams can be enlarged.
- Each file has a tab: Ctrl+N makes one, Ctrl+W closes it, Ctrl+Tab or the mouse wheel over the tabs switches, and Ctrl+Shift+T reopens the one closed last, including unsaved content. Right-click a tab to close the others, those to the left or those to the right, or to open the containing folder. Double-clicking a file in File Explorer opens it as a new tab in the window that is already open.
- Show or hide the outline with Ctrl+Shift+1 or the button at the bottom left.
- Ctrl+click opens a link, and Ctrl+/ switches source mode. Other shortcuts are listed in the menus at the top left and bottom left.
- The menu at the top left (or a single press of Alt) has the file commands, recent files and settings (Ctrl+,). The interface is available in Simplified Chinese and US English.
- Each document remembers its own width. Drag the lines beside the text (double-click for the default), or click "chars per line" in the status bar. The width is counted in characters per line, so it stays the same when you change the font size. It is stored in AeoMark, not in the file, so a renamed or moved file goes back to the default width.
- On startup, AeoMark restores the last documents, the current tab and the reading position. It also does so when you start it by double-clicking a file, and then shows that file.
- When another program changes the current file, the new content is loaded within about a second. The cursor and the reading position stay, and you can undo it. If you have unsaved changes, nothing is loaded, and AeoMark asks when you come back to the window or save. When the file is deleted or moved, the tab name is struck through.
- You can quit without saving. Unsaved changes, including new documents that were never saved, come back the next time. AeoMark keeps them in its own data folder (`%LOCALAPPDATA%\dev.aeomark.editor\backup`) about a second after you type, so they also survive a crash; your files only change when you save. Undo history is not kept. To be asked before quitting instead, turn this off in the settings. Closing a single tab always asks.

## Development

You need Node.js 22.12+ or 24, Rust 1.96+, and the [Tauri prerequisites for Windows](https://v2.tauri.app/start/prerequisites/) (Visual Studio C++ Build Tools and WebView2).

```
npm install
npm run tauri dev      # run the desktop app
npm test               # front-end tests
npm run test:input     # random typing, IME input and deleting in a real Edge/Chrome, to check that no text is lost
npm run tauri build    # build the installer
```

For the Rust tests, run `cargo test` in `src-tauri`.

## Structure

| Location | Contents |
| --- | --- |
| `src/editor/structure.ts` | Analyzes the symbols at the start of lines and their nesting |
| `src/editor/livePreview.ts` | Hides and shows Markdown symbols |
| `src/editor/tables.ts` | Renders tables |
| `src/editor/tableModel.ts` | Reads table source and works out changes such as adding or deleting rows and columns |
| `src/editor/tableEditing.ts` | Editing in cells, cursor movement, and protection of the text around tables |
| `src/editor/math.ts` | Formula syntax and rendering (Temml, with the Cambria Math font that comes with Windows) |
| `src/editor/diagram.ts` | Renders Mermaid diagrams, loaded only when needed |
| `src/editor/blocks.ts` | Display and source editing of block formulas and diagrams |
| `src/editor/headings.ts` | Finds headings |
| `src/editor/nativeInput.ts` | Takes over input that the browser does not handle well |
| `src/editor/lineEndings.ts` | Keeps the line endings of the original file |
| `src/editor/commands.ts` | The actions behind the shortcuts |
| `src/main.ts` | Tabs, opening, saving, menus |
| `src/i18n.ts`, `src/locales/` | Interface text. To add a language, add a file to `locales` and register it in `i18n.ts` |
| `src/settings.ts`, `src/settingsPage.ts` | Settings and the settings page |
| `src/store.ts` | Recent files and the width of each document |
| `src/width.ts`, `src/fileMenu.ts` | Changing the document width, the file menu |
| `src/tabs.ts`, `src/outline.ts`, `src/zoom.ts` | Tab bar, outline, enlarged diagrams |
| `src-tauri/src/main.rs` | Window, single instance |
| `src-tauri/src/maximize_button.rs` | Lets the custom maximize button show the Windows 11 snap layouts |
| `src-tauri/src/backup.rs` | Stores unsaved changes until they are saved |
| `src-tauri/src/document.rs` | Reading and writing files, encodings, safe saving |

## Notes

- `@codemirror/view` is pinned to 6.43.15. Versions 6.44.0 to 6.44.5 lose the line break after a table, which `test/domInput.test.ts` detects. Run `npm test` and `npm run test:input` before upgrading.
- When automated tests run the packaged app, set the environment variable `AEOMARK_SEPARATE=1`. Otherwise files are sent to the window the user already has open.
- `scripts/install.ps1` installs a new build and restores the tabs. For versions before 0.4.0, which do not keep unsaved changes, it relies on the `●` at the start of the window title and stops if there are any.
- `scripts/release.ps1` builds the installer for publishing: it updates `src-tauri/THIRD_PARTY_LICENSES.txt` and keeps local folder names out of the program.
- Errors returned by Rust are codes such as `@not-found`; the text for them is in `src/locales/`.
- Blocks on the same line as a list or quote symbol: `> $$` is displayed normally, while `- $$` only shows the source. Put the formula on a line of its own instead.
- Known limitation: when voice or handwriting input replaces selected text and the selection ends in the middle of hidden symbols, the result may be wrong; it can be undone. When the whole document is a single table, block formula or diagram and everything is selected, this kind of input does nothing. Typing on a keyboard works normally.

## License

[MIT](LICENSE). Copyright (C) 2027 Jiaqi Liu.

For third-party code in this repository, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
