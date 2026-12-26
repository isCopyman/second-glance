# Experimental Inline Review

Second Glance can place Current Pending directly inside an editable file by using VS Code's
experimental `editorInsets` API. This is an optional presentation layer: the rolling baseline,
hunk identity, Keep, Reject, stale-content checks, and persistence remain the same mechanisms used
by the Change Recording tree, CodeLens, and Webview review.

## 中文快速开启（Windows 安装版）

1. 在 VS Code 中运行 **Second Glance: Configure Experimental Inline Review**，或打开
   **Second Glance → 设置 → 审阅与显示 → 配置行内审阅 API**。
2. 在 `%USERPROFILE%\.vscode\argv.json` 的顶层 JSON 对象中合并（普通 Windows 稳定版；便携版使用其 portable 目录中的 `argv.json`）。以 VS Code 的 **Preferences: Configure Runtime Arguments** 命令打开的位置为准，`%APPDATA%\Code\User\argv.json` 不是普通稳定版的运行参数入口：

   ```json
   "enable-proposed-api": ["highbro.second-glance"]
   ```

   如果数组里已有其他扩展 ID，保留它们，只追加 `highbro.second-glance`。
3. **完全退出所有 VS Code 窗口**，确认后台 VS Code 进程退出，再重新启动。
4. 打开 **Second Glance → 设置 → 审阅与显示**，启用 **实验性行内审阅**。
5. 让文件产生 Pending，然后打开真实文件：从资源管理器打开文件，或在编辑器右上角
   标题栏的**打开文件**（审阅标签里），或在设置里把审阅模式选成 **Cursor 式**。
   将默认打开方式设为 **原文件（original）** 后，点击 Pending 文件也会打开真实文件。
   文件顶部工具条、删除旧行和活动 hunk 的
   **Reject / Keep** 会自动出现；它不是需要单独打开的新面板。

看不到时，先检查文件是否确实有 Pending、当前编辑器是否为可编辑的
Original（而不是只读 Diff），再检查 `argv.json` 授权和“实验性行内审阅”开关。
Proposed API 失效时不会丢失 Pending，仍可用 Webview 和 CodeLens 审阅。
编辑器标题栏现在只保留一个“审阅方式”菜单；只读 Inline Diff、原生单栏、左右分栏和
Webview 都收在菜单里。只读 Inline Diff **不是**原文件上的 Proposed API 行内审阅。
菜单中的视图命令只打开当前文件，不自动更改默认方式；“默认打开方式”是单独的设置项。

## What it shows

![Proposed API places hunk review controls inside the editable VS Code editor](./images/in-file-cursor-style.png)

This image is captured from the current packaged VSIX in an isolated VS Code window started with
explicit `editorInsets` authorization. It is not the ordinary read-only Inline view and it is not
an upstream Cursor, Hunkwise, or VS Code screenshot.

For a visible Pending file, the editor can contain:

- the complete old lines deleted by each modified hunk, wrapped like the editor text, with only the
  changed words emphasized;
- one active-hunk toolbar placed above the block, with previous/next hunk, `X of N`, **Reject**,
  and **Keep**, merged with that block's old lines into a single inset.

File-level actions are not drawn inside the file. **Keep All Changes in File** and **Reject All
Changes in File** live in the editor title bar's `...` menu next to the block title actions.

Moving the text cursor changes the active hunk to the nearest Pending block. This keeps one local
decision surface visible without filling a long file with permanent button rows.

VS Code places an inset after the first display row of its anchor line. To avoid splitting a
wrapped paragraph, each inset measures its rendered rows and text columns and reports them to the
extension, which corrects the inset height and wrap prediction. A block whose anchor line would
wrap gets no inset; it falls back to a normal CodeLens above the block instead.

The inline colors follow VS Code diff semantics: removed baseline lines use the theme's red removed
line/text colors, while current added or modified lines use the theme's green inserted line color and
deeper inserted-text highlights. Because an editor inset cannot draw in VS Code's real line-number
gutter, removed and current rows use matching non-layout-shifting text-edge markers. Second Glance
does not add redundant `+`, `-`, `~`, or information glyphs to the native gutter; color remains the
primary change signal and old/current source text starts at the same column. The navigation controls
reuse the Webview review's grouped counter style.

The file count is the cumulative Current Pending list since the rolling review baseline. It is not
a count of one prompt, one Agent turn, or one chat session. Unknown-baseline files expose only the
safe **Keep All (Establish Baseline)** CodeLens and never fabricate a destructive Reject target.

When the inline surface is active, Second Glance suppresses duplicate CodeLens review buttons for
that editor, except for blocks that could not be anchored without splitting a wrapped line. Disabling the feature setting, losing Proposed API authorization, or opening a
read-only diff leaves the normal CodeLens and Webview paths available. A packaged installation can
activate without the authorization; VS Code withholds `editorInsets` and may emit a proposal warning.

## Enable it on Windows

1. Run **Second Glance: Configure Experimental Inline Review** from the Command Palette or
   **Settings → Review & display → Configure inline review API**. The helper copies the entry and
   opens VS Code's `argv.json`. You can instead run VS Code's built-in
   **Preferences: Configure Runtime Arguments** command.
2. Add or merge this entry:

   ```json
   "enable-proposed-api": ["highbro.second-glance"]
   ```

3. Merge the entry into the existing top-level JSON object. Preserve any other extension IDs
   already present in the array.
4. Fully close every VS Code window and start VS Code again.
5. Enable **Experimental inline review** in the Second Glance Settings view.

The inline presentation is off by default. Without authorization, Second Glance still provides
Current Pending, CodeLens, and Webview review; only the editor-embedded inset surface is unavailable.

## Failure and fallback behavior

If inset creation fails after opt-in, Second Glance stops creating more insets for that window,
shows the configuration action once, and retains Current Pending. No baseline or workspace content
is changed. Turn off **Experimental inline review** to return immediately to CodeLens and Webview
review.

## Test boundary

The feature is tested in three layers:

1. pure model tests verify safe HTML, deleted-line placement, counters, navigation, and Unknown
   baseline restrictions;
2. an isolated Extension Development Host starts with
   `--enable-proposed-api=highbro.second-glance` and verifies real inset counts and Keep cleanup;
3. packaged ExTester intentionally runs without proposal authorization and with the experiment
   disabled. It verifies that the installed VSIX activates and its Workbench/Webview fallback works.
   Proposed inset DOM is deliberately not treated as a stable Selenium API.

`npm run capture:proposed` is the separate visual contract. It temporarily authorizes the packaged
extension in the isolated test profile, verifies that the active hunk toolbar, deleted-line insets,
editor title actions, and `Reject / Keep` actions are present, that no in-file file toolbar remains,
and captures the real editor, including a tracked-changes and live-draft scenario. Run
`npm run capture:proposed:promote` only after inspecting the raw image; or use
`npm run capture:proposed:update` to run both steps.

Verify proposed APIs in
an explicitly authorized development host and verify the fallback in an unauthorized packaged host.
