# 请 agent 安装 Second Glance

## 中文

请直接完成安装并验证。若用户指定了隔离环境，全程沿用它的主目录、PATH、`--user-data-dir` 和 `--extensions-dir`，不要改宿主配置。

1. 用 `code --version` 确认目标是 VS Code 桌面版 1.145.0 或以上。运行 `code --list-extensions --show-versions`。若有 `highbro.difftrackerplus` 或 `virtushda.diff-tracker`，**先问用户能否停用旧扩展**。同意后在扩展页停用，不卸载、不删数据。
2. 从 [最新正式版 API](https://api.github.com/repos/isCopyman/second-glance/releases/latest) 读取 `tag_name`，去掉开头的 v 得到版本号。按同一响应的 `browser_download_url` 下载 `second-glance-<版本号>.vsix` 和同名 `.vsix.sha256` 到临时目录。旧版若无校验文件，取该 VSIX 的 `digest`（去掉 `sha256:`）或该版说明中对应的 SHA256。用 `Get-FileHash -Algorithm SHA256`、`sha256sum` 或 `shasum -a 256` 对照，缺少或不匹配就停止。
3. 运行 `code --install-extension "<VSIX 绝对路径>"`。再查扩展列表，确认 `highbro.second-glance@<版本号>`。打开一个可信的本地文件夹，让扩展首次激活并生成命令行启动器。
4. 将 `~/.second-glance/bin` 加到用户 PATH 前面，保留已有项且不重复。Windows 修改用户级 PATH，不要把整份进程 PATH 写回；macOS/Linux 更新对应 shell 的启动文件。同步当前进程后，在打开的项目里运行 `second-glance status --json`（Windows 可用 `second-glance.cmd`），报告版本和结果。新终端或新 agent 会话才会继承持久化的 PATH。

首次验证请等状态栏显示「正在监听」。核对 JSON 的 `root` 是刚打开的项目且 `recording` 为 `true`。全新项目的 `files` 为空很正常。

**需要先问用户**。默认安装无需试验接口。若用户要 Cursor 式的红色旧文块和浮动工具条，先征得同意，再通过「首选项：配置运行时参数」把 `highbro.second-glance` 加入 `argv.json` 的 `enable-proposed-api` 数组，保留已有项、其他键和注释。若需要退出或重启，请用户保存工作后自行关闭和重开 VS Code，切勿代关。

日常用 `second-glance status`、`diff` 看待审，`comments`、`reply` 阅读和回复批注，`scope` 管追踪范围。见 [CLI 示例](../README_CN.md#给-agent-看-pending-和批注)和[项目规则](user-guide.md#tracking-scope-and-language)。

## English

Install and verify the extension. For a sandbox, use its home, PATH, `--user-data-dir` and `--extensions-dir` throughout. Leave the host profile alone.

1. Check for VS Code desktop 1.145.0 or newer with `code --version`. Run `code --list-extensions --show-versions`. If `highbro.difftrackerplus` or `virtushda.diff-tracker` is installed, **ask before disabling it** in Extensions. Keep its data and installation.
2. Read `tag_name` from the [latest stable release](https://api.github.com/repos/isCopyman/second-glance/releases/latest) and strip the leading v. Download `second-glance-<version>.vsix` and the matching `.vsix.sha256` to a temporary directory using the asset URLs from that response. For older releases without a checksum file, use the VSIX asset’s `digest` without `sha256:` or its SHA256 in the release notes. Compare with `Get-FileHash -Algorithm SHA256`, `sha256sum` or `shasum -a 256`. Stop on a mismatch or missing hash.
3. Run `code --install-extension "<absolute VSIX path>"`. Check the extension list for `highbro.second-glance@<version>`. Open a trusted local folder to activate the extension and create the CLI launchers.
4. Prepend `~/.second-glance/bin` to the user PATH once. Preserve existing entries. On Windows update only the user value, never copy the process PATH into it. On macOS/Linux use the appropriate shell startup file. Update the current process too, run `second-glance status --json` in the open project (`second-glance.cmd` on Windows), and report the version and result. New terminals and agent sessions inherit the change.

For the first check, wait for **Recording** in the status bar. Confirm that `root` matches the open project and `recording` is `true`. An empty `files` array is normal for a fresh project.

**Ask first** before editing `argv.json`. Only offer this for optional features such as Cursor-style red blocks and the floating toolbar. With permission, use **Preferences: Configure Runtime Arguments** to append `highbro.second-glance` to the `enable-proposed-api` array, preserving other entries, keys and comments. If a restart is needed, ask the user to save their work and close and reopen VS Code themselves. Never close it for them.

Use `second-glance status` and `diff` for Pending, `comments` and `reply` for discussion, and `scope` for tracking rules. See the [CLI examples](../README.md#pending-for-agents-the-second-glance-command) and [scope guide](user-guide.md#tracking-scope-and-language).
