# Second Glance changelog

[English](#english) · [中文](#中文) · [README](README.md) · [中文说明](README_CN.md)

## English

### 0.23.0

- Manage tracking per project from the sidebar or `second-glance scope`. See who added each rule, check why a path is tracked, and compare Pending counts with seven days of save activity.
- Exclude generated files, limit review to selected patterns, or track individual Git-ignored notes. Changes apply without reloading or editing workspace settings. Git metadata always stays out of review.
- Expand **No longer tracking** below Pending to see excluded changes and start tracking a file again from its current disk contents. The sidebar shows when tracking resumed.

### 0.22.0

- Click the Pending file count or run **Second Glance: Review All Pending Changes**. Review files in sidebar order in one tab, with inline word changes and on-demand rendering. No proposed APIs are required.
- In that tab use J/K or the arrow keys to move, Enter to keep, Backspace to reject and Ctrl+Z to undo the last decision.
- A successful migration now cleans up temporary copies left by interrupted upgrades.

### 0.21.0

- DiffTrackerPlus is now **Second Glance**. Disable the previous extension and reload each workspace. While either previous extension is enabled, Second Glance waits before copying data or tracking changes.
- First activation copies Pending, history and checkpoints from `highbro.difftrackerplus` (or `virtushda.diff-tracker`), and comments from `~/.difftracker/comments`. Originals stay in place. If copying stops, reload to retry.
- Explicit `secondGlance.*` settings override the old `diffTracker.*` defaults. No settings file is rewritten during migration. Update custom keybindings to use the new command prefix.
- Put `~/.second-glance/bin` ahead of `~/.difftracker/bin` on PATH for both `second-glance` and its `difftracker` alias. For optional inline review, add `highbro.second-glance` to `enable-proposed-api` in `argv.json`.

### 0.20.0

- Moved tracking, review decisions and save history into a shared Node package. Existing baselines and Pending changes stay in the same location and format.

### 0.19.0

Requires VS Code 1.145 or later for the stable Timeline API.

- Review one change after another in the same file, then choose when to move to the next file. Undo the last decision from the sidebar.
- Resume a paused review with its saved baseline, including edits made while paused. Starting fresh is a separate choice.
- Preview paragraphs and word counts in Pending. The folder tree stays in name order, and Settings starts collapsed.
- Keep selected edits from the native diff gutter. Cursor style shows syntax colors in old text. History uses the stable Timeline API.

### 0.18.0

- Add comments to words, whole paragraphs or the cursor position. Read and manage discussions in VS Code or use the CLI to exchange feedback with agents. Review toolbars retain their measured height when lines move.

### 0.17.3

- Cursor style reuses old text when edits move it. Each editor shows up to 12 insets near the cursor. Scrolling keeps the layout still. Select **Show old text** above a distant change to bring it into view.
- LaTeX build outputs leave Pending automatically and stop generating save history by default. Existing history stays intact.
- Large rewrites appear as one block when the line diff exceeds 1,000 insertions and deletions combined.
- An inserted comment or removed label no longer takes a revised paragraph’s place. Nearby edits share a highlight, and inline formulas and `\ref{…}` stay whole in both editor styles and CLI word diffs.

### 0.17.2

- In Cursor style, the floating review buttons sit to the right of the last line of old text or on a separate row if space is tight. Showing or hiding the buttons leaves the text in place.

### 0.17.1

- The hover that shows a changed line's old and new text is off by default, since the review modes already show the old text; turn it back on with `secondGlance.showHover` (Settings → General → Old text on hover)

### 0.17.0

- Keep and Reject for the change at the cursor are now quick fixes: press `Ctrl+.` (or click the light bulb) on a pending block. This reaches blocks whose Keep button VS Code hides, such as a deleted first line in the review diff

### 0.16.2

- Word diffs (`second-glance diff --words`, `history -p`, `show`, and Copy Change) name a changed blank line or line break as `(blank line)` or `(line break)` instead of printing an empty `[--]` or `{++}`, and keep each marker on one line

### 0.16.1

- When a file changed while Second Glance was not watching (for example with VS Code closed), History now continues past that gap using VS Code's own Local History: a snapshot is used only if its text has exactly the hash Second Glance recorded, so earlier saves keep their comparisons instead of losing them. Local History is only read

### 0.16.0

- Second Glance History in the Timeline view now shows **one entry per save**, like VS Code's Local History, instead of merging saves within 20 minutes; selecting an entry compares that save's before and after
- `second-glance history` works like `git log`: one line per save with a short id, writer, line counts, and where it went in the current file, newest first; `-p` adds each change, `-n` limits the count, `--until` ends the window
- New `second-glance show <id>` prints one save, like `git show`; `second-glance history --net` gives each file's combined change over the window, like `git diff A B`

### 0.15.1

- Keeping a whole file now asks first, from the editor title, CodeLens, WebView, and Pending panel alike (`secondGlance.confirmFileAccepts`, on by default). On an unsaved draft the question comes before the save, so Cancel leaves the draft unsaved
- Reject All on an unsaved draft now asks first as well, like Reject All on a saved file

### 0.15.0

- **Second Glance History in VS Code's Timeline view** (Explorer → Timeline, next to Local History and Git History): one entry per run of saves by one writer, labelled with the paragraph it worked on; selecting it compares the text before and after. Saves from a VS Code editor and writes from outside VS Code (agents in a terminal, scripts, Git) are told apart and never merged into one entry
- `second-glance history` reports the same split per file
- Removed the separate File Timeline view that imported Claude Code and Codex transcripts, with its commands and settings; tools such as `deja blame` cover agent sessions

### 0.14.0

- `second-glance history` shows agents how files evolved, including your own edits: which paragraphs the saves went into, over what time, and the net change, from a new 30-day log of observed saves

### 0.13.13

- **Copy Change** in the review diff's gutter, next to Revert and Keep, copies just that block: a word diff (`[-removed-]{+added+}`) for prose such as LaTeX and Markdown, a unified diff for code, with line numbers of the current file. Handy for pasting a remark to an agent

### 0.13.12

- New read-only `second-glance` command for agents and terminals: `status`, `diff`, and `diff --words` show Pending without VS Code or Git (see "Pending for agents")

### 0.13.11

- **Stop Reviewing…** in the Explorer context menu (and the Command Palette for the active file) excludes one file or folder: either only in this workspace's Second Glance settings, or also in the folder's `.gitignore` so Git ignores it too
- A saved `.gitignore` now applies at once instead of after a restart

### 0.13.10

- Baseline storage keeps only the snapshots of the current and the previous index on disk, so a file changed many times in a row no longer leaves old copies behind until a periodic cleanup

### 0.13.9

- Saving the review baseline no longer rewrites every file's text: each snapshot is stored once as its own file behind a small index. On a 3000-file workspace a Keep or a change now persists in about 20 ms instead of about 1.5 s. The old format converts on its own the first time it loads

### 0.13.8

- In an unsaved draft, the ↑ ↓ lenses and Next / Previous Change move between the draft's blocks

### 0.13.7

- When another VS Code window tracks a parent or child folder of this one, a warning explains that both windows review the same edits, with **Pause Tracking in This Window**

### 0.13.6

- The editor title always shows **Review Changes** for a file, and **Open File** inside its review tab, even when nothing is Pending
- Word style shows the Reject / Keep text buttons while you type, before saving; Reject edits the buffer, Keep saves first
- The `.vscode/` folder is ignored by default

### 0.13.5

- The review modes are renamed **Git style**, **Cursor style**, and **Word style**, each with a one-line description
- Settings nest the display options of each mode in the Review mode group, after a Choose mode item

### 0.13.4

- Inline highlights are as precise as Git: an edited word marks only its changed characters (`aaaa` → `aa`, `optimised` → `optimized`), a replaced word stays whole
- The review modes are named after where you review: **Review tab** (formerly Git Diff), **In file · blocks** (formerly Cursor/Zed blocks), **In file · track changes** (formerly Track changes)

### 0.13.3

- The review diff tab no longer shows the Cursor/Zed blocks on top of its own red and green lines

### 0.13.2

- Settings put the review mode first; the display options of all three modes sit beside it, and the mode in use is marked
- The Cursor/Zed blocks reappear after switching to the review diff tab and back

### 0.13.1

- The review diff tab is named like Git's: `abstract.tex (Review)`
- The editor title bar only acts on the current file (Review Changes / Open File, Reject All, Keep All) and comes before other extensions' actions; settings live in the sidebar, other viewers in the Command Palette
- In the Cursor/Zed blocks mode, a change right after a wrapping paragraph shows its old text and buttons below the change instead of falling back to text buttons
- Clicking a hunk in the Pending list opens it on the current mode's review surface instead of the Webview panel

### 0.13.0

- One **Review mode** setting with three modes that never mix their styles:
  - **Git Diff** (default): a file with Pending changes opens in the native inline diff wherever you open it from, like Git's Working Tree. Open File still gives the plain tab
  - **Cursor/Zed blocks**: red old-text rows and floating Keep / Reject in the plain file
  - **Track changes**: removed words struck through in place, with Reject | Keep above each change
- Each mode has its own options, including Reject | Keep text buttons above changes in Git Diff and blocks mode
- Settings are regrouped: Review mode, Pending list, and More
- The title bar style button now cycles the three modes

### 0.12.0

- Review in VS Code's native inline diff by default: the gutter shows the built-in Revert next to a new **Keep**, and the title bar switches between the file and its review diff
- Keep and Reject unsaved drafts: Reject edits the buffer only (undoable); Keep saves first
- Switch live between the Cursor/Zed style and the minimal Reject | Keep style
- A removed or added final newline is now a visible change
- Review rows no longer draw an edge marker over the first character

### 0.11.0

- Float the block toolbar over the first removed row like Zed and Cursor; moving the cursor between blocks no longer rebuilds or flickers
- Wrap removed text with a port of VS Code's own soft-wrap algorithm so old and new rows line up exactly
- Show removed text while typing (read-only draft); Keep and Reject still need a save
- Editor-sized review buttons, and visible **Reject All / Keep All** title-bar buttons for the current file

### 0.10.0

- Rename the extension to `highbro.difftrackerplus` and migrate storage from `virtushda.diff-tracker` once
- Place the active-block toolbar above the block, wrap removed text completely, and fall back to CodeLens instead of splitting wrapped lines
- Move file and block review actions into the editor title bar; the side-by-side diff edits the real working file
- Show unsaved typing as a live draft preview and removed words inline as tracked changes

### 0.9.0

- Add optional Proposed API inline Pending controls with real Extension Host lifecycle coverage
- Add a read-only active-file Claude Code/Codex Timeline with prompt, tool-result, confidence, and related-file evidence
- Add incremental JSONL cursors, candidate-session discovery, cache recovery/clear, real multi-gigabyte benchmarks, and packaged Workbench Timeline coverage
- Keep Timeline independent from Current Pending and reserve exact Preview/Restore for a future checkpoint provider
- Make saved disk bytes the sole Pending current state, remove automation-only buffer tracking, and retain dirty-editor awareness only as a Reject safety guard

### 0.8.8

- Treat `^` as a literal inside VS Code glob character classes and retain `!` as the only class-negation marker

### 0.8.7

- Report deletions of recovered empty baseline members while keeping Revert unavailable when their original text is unknown
- Preserve leading, repeated, and trailing separators in VS Code exclusion globs so nonmatching rules cannot become broader active exclusions

### 0.8.6

- Preserve conservative unknown-text provenance across session persistence, including safe migration of version 3 sessions
- Keep recovered baseline members in the bounded known-file audit so watcher-missed later edits remain detectable
- Prevent rejected `files.exclude` globs from bypassing validation through VS Code's implicit exclusion mode
- Reject invalid backslash globs and correctly preserve character classes whose first member is `]`

### 0.8.5

- Recover temporarily unreadable and formerly non-text baseline members into conservative unknown tracking when readable text becomes available
- Prevent comma-containing VS Code exclusions from corrupting combined enumeration globs or suppressing unrelated files
- Preserve braces and commas inside glob character classes, support nested brace groups, and reject malformed unmatched groups
- Keep enabled boolean `search.exclude` and `files.watcherExclude` rules in the explicit baseline exclusion when built-in rules are disabled

### 0.8.4

- Keep one authoritative baseline enumeration and apply enabled, valid boolean VS Code exclusions before traversal
- Discover nested `.gitignore` files with a targeted startup search only when `.gitignore` support is enabled; other exclusion sources cannot hide those definition files
- Scope automatic Unity exclusions to generated folders at the workspace root, keep same-named nested folders trackable, and add the default-on `secondGlance.useUnityExcludes` opt-out
- Rediscover `.gitignore` definition files during session restoration instead of inferring them from tracked baseline membership
- Reject invalid configured VS Code globs before they reach baseline enumeration

### 0.8.3

- Continue baseline initialization when an enumerated file is temporarily unavailable, retaining it as a protected pre-existing file without a textual baseline
- Include the underlying cause in genuine baseline initialization failure notifications

### 0.8.2

- Supersede earlier 0.8.1 packages with a distinct upgrade version containing the corrected baseline startup behavior
- Complete baseline initialization during background filesystem activity by coalescing watcher events per file and replaying them after Ready
- Omit files that disappear between enumeration and capture instead of failing the entire baseline

### 0.8.1

- Allow baseline initialization to complete during background filesystem activity by coalescing watcher events per file and replaying them after Ready
- Restore deletions of conservatively observed unknown files that occur while Second Glance is inactive, while keeping Revert unavailable for those unknown baselines
- Document exactly when conditional `files.exclude` rules are inherited, without replacing bounded baseline enumeration with an unbounded directory scan

### 0.8.0

- Recover watcher-missed edits and deletions for authoritative baseline members through bounded rolling metadata and content audits; never enlarge membership through raw directory discovery
- Preserve tracked diffs across transient file-read failures, retain confirmed-new provenance until a failed create read can be audited again, and confirm watcher hints against current file state
- Track file existence independently from content, including empty-file creation, deletion, and clear-to-empty changes
- Abort and discard a baseline if an observable workspace change arrives or a file cannot be read while that baseline is being captured
- Never persist or restore an incomplete baseline
- Preserve the identity of pre-existing binary and oversized files so Revert cannot delete them as if they were new
- Give startup, reset, stop, and asynchronous disposal explicit ownership so stale work cannot recreate state, watchers, or obsolete persisted sessions
- Canonicalize all tracked file identities across Windows case and separator variants
- Make block Keep/Revert order-independent for additions, mixed hunk types, EOF changes, and full-file deletion
- Serialize watcher reads and block, file, folder, and global mutations per file; reject stale editor versions and overlapping baseline replacement
- Persist conservative baseline provenance so unknown or pre-existing non-text files cannot become destructively revertible after deletion, recreation, restore, or rollback
- Migrate production schema-1 sessions conservatively, but discard prerelease schema-2 sessions so obsolete directory-discovery entries cannot survive this fix
- Recreate deleted files without overwriting externally recreated content, and report Revert success only after editor apply/save succeeds
- Refresh ignore rules atomically, scope nested `.gitignore` rules correctly, abort a building baseline when tracking settings change, and prevent in-flight reads from republishing newly ignored files
- Await active mutations and the final persistence flush during extension shutdown
- Observe unknown paths without fabricating whole-file additions; if a later real delta appears, suppress unavailable Revert and hunk controls while retaining Keep All as the explicit baseline-establishment action
- Remove the redundant cross-segment hunk coalescing layer that could merge changes across unchanged lines
- Add deterministic regression coverage for baseline integrity, watcher recovery, lifecycle and persistence ownership, ignore-rule races, file provenance, non-overwriting restoration, and hunk order

### 0.6.10

- Bump extension version to `0.6.10`
- Refresh README release metadata and latest-version highlight

### 0.6.9
- Prevent whole-file, folder, and block revert actions from running when unsaved editor content no longer matches the tracked diff
- Hide stale CodeLens, hover details, and inline decorations for dirty out-of-sync editors
- Resolve folder-level accept/revert actions from the current tracked files under that folder

### 0.6.8
- Fix Vibe Coding Only missing saved Codex/VS Code agent edits by tracking saved editor changes without suppressing watcher events
- Preserve pre-save baselines for files first seen through saved editor changes
- Prevent baseline initialization from overwriting a snapshot captured during a concurrent save

### 0.6.7
- Add a WebView diff overview ruler beside the diff content
- Show clickable change markers for added, deleted, and modified blocks
- Track the visible scroll viewport in the overview ruler to speed up navigation through large diffs

### 0.6.6
- Group Change Recording tree row icons with icon-sized gaps before Revert and Accept actions
- Add hidden no-op spacer commands and a transparent spacer icon for VS Code tree inline actions

### 0.6.5
- Add `secondGlance.showFolders` to toggle folder grouping in the Change Recording tree

### 0.6.4
- Add Accept Folder Changes and Revert Folder Changes actions to folder rows in the Change Recording tree
- Add recursive folder accept/revert handling for all tracked files under the selected folder
- Add `secondGlance.confirmFolderReversions` and `secondGlance.confirmFolderAccepts` safety settings, both enabled by default

### 0.6.3
- Split VS Code exclude inheritance into separate settings for `files.exclude`, `search.exclude`, and `files.watcherExclude`
- Add workspace-relative glob matching for inherited VS Code excludes
- Update the settings UI and docs to reflect the new exclude settings and their conditional-rule limits

### 0.6.2
- Add `CompileToVSIX.bat` for packaging the extension
- Add `secondGlance.showFullFilePaths` for project-relative file paths in the changes tree
- Add `secondGlance.confirmReversions` to confirm whole-file revert actions
- Handle cancelled revert confirmations cleanly in the webview

### 0.6.0
- Persist recording session state and workspace baselines so pending diffs can be restored after restarting VS Code
- Add `secondGlance.onlyTrackAutomatedChanges` plus `secondGlance.beginAutomationSession` / `secondGlance.endAutomationSession` for automation-aware tracking workflows
- Add `secondGlance.openWebviewBeside`, expose the new recording/display toggles in the settings tree, and make WebView diff open behavior more configurable
- Start recording automatically after activation and restore decorations/tree state when a previous session is resumed

### 0.5.2
- Fix watch ignore rules not refreshing in some recording states
- Reuse snapshot filtering in watcher updates to avoid tracking binary/oversized files
- Clear pre-seeded empty baseline for non-trackable created files in watcher flow

### 0.5.1
- Improve recording controls in Change Recording with inline start entry, starting status, and title start/stop actions

### 0.5.0
- Add Explorer file context action for Second Glance while recording, with the final label: **Open with Second Glance**
- Add configurable default open mode for changed files (WebView / Inline / Side-by-side / Original / Split Original+WebView)
- Add `Open split view` mode (left original file + right WebView diff)
- Add global recording toggle shortcut: `Shift+Alt+D`
- Improve changes tree to workspace-relative nested directory grouping
- Use VS Code native file icons in the changes tree
- Show changed-file count badge on the Second Glance activity icon
- Add and streamline global file actions in changes view workflows (Keep All / Reject All)
- Add the baseline-reset command (originally named `Clear Diffs`; now `Reset Review Baseline`)
- lots of optimizations & fixes

### 0.4.1
- Refactor diff pipeline to use a unified logical-line model
- Stabilize block grouping for large paste/delete and EOF scenarios
- Fix WebView empty-file rendering fallback that could hide block actions after full deletion
- Unify inline virtual URI mapping and refresh flow to prevent stale inline readonly content
- Improve mixed newline handling (LF/CRLF/CR) in Keep/Revert block operations

### 0.4.0
- Cursor-like WebView diff: floating Reject/Keep, unified view default, wrap/expand, and Keep All/Reject All in the toolbar
- Offline WebView rendering (bundled @pierre/diffs)
- Workspace-wide file watching (no longer limited to open files)
- New Watch Ignore panel with `.gitignore` support
- Faster tracking in large workspaces (debounced changes + optimized watchers)
- Smoother recording start on big repos (baseline builds in batches, large files skipped)

### 0.3.3
- Add word-level diff highlighting for modified lines
- Add "Highlight Word Changes" setting to toggle word-level highlighting

### 0.3.2
- Tiny bug fix

### 0.3.1
- Add file-level "Reject All" / "Keep All" buttons (CodeLens at file top)
- Add settings panel in sidebar to toggle display options
- Fix block-wise keep/revert affecting all blocks instead of just one
- Fix hover showing "unknown" for deleted empty lines

### 0.3.0
- Add partial Reject/Keep buttons, just like Cursor
- Add go-to-original-file button in left panel

### 0.2.0
- Change from LCS-based diff to Patience Diff algorithm for more intuitive diff display

### 0.1.0

- Activity Bar entry
- Recording mode for change tracking
- Review Projection highlighting and native inline Diff
- Side-by-side diff
- Multi-file tracking with timestamps
- Reject file and reject all
- Clear diffs

## 中文

### 0.23.0

- 在侧栏或用 `second-glance scope` 按项目管理追踪范围。可查规则的添加人和时间、单个文件命中的规则，以及各目录和扩展名的待审数与近七天保存次数。
- 可排除生成物、只审指定范围，或单独加回 Git 忽略的笔记。改完立即生效，无需重载窗口或修改工作区设置。Git 元数据始终不进入审阅。
- 被排除的待审文件收在列表底部的「不再追踪」。展开后可查看原因，从当前磁盘内容重新追踪，侧栏会显示新的起点时间。

### 0.22.0

- 点侧栏的文件数，或运行「Second Glance: 查看全部待审」，在一个标签里按侧栏顺序连续审阅。只按需加载可见区域附近的改动，长段落在行内标出改词，无需试验接口。
- 总览内用 J/K 或上下键换块，Enter 保留，Backspace 拒绝，Ctrl+Z 撤销上一次决定。
- 搬家成功后会清理先前中断留下的临时副本。

### 0.21.0

- DiffTrackerPlus 改名为 **Second Glance**。请先停用旧扩展，再重新加载各工作区。旧扩展仍启用时，Second Glance 会暂停迁移和跟踪。
- 首次激活会从 `highbro.difftrackerplus`（或更早的 `virtushda.diff-tracker`）复制待审、历史与检查点，并从 `~/.difftracker/comments` 复制批注。旧数据保留，复制中断后重新加载即可重试。
- 没有显式设置的 `secondGlance.*` 项会沿用 `diffTracker.*` 的值，迁移不改写用户设置。自定义快捷键请改用新命令前缀。
- 在 PATH 中把 `~/.second-glance/bin` 放在 `~/.difftracker/bin` 之前，`second-glance` 和别名 `difftracker` 就都会调用新版。需要行内审阅时，请在 `argv.json` 的 `enable-proposed-api` 数组中加入 `highbro.second-glance`。

### 0.20.0

- 把监听、审阅决定和保存历史拆到独立的 Node 包。已有基线和待审改动沿用原来的存储位置与格式。

### 0.19.0

使用正式版 Timeline 接口，需要 VS Code 1.145 或更新版本。

- 点文件从第一处改动开始，保留或拒绝后到下一块。审完一份文件，自己决定何时打开下一份。侧栏常驻「撤销上一次决定」。
- 停止监听后可以接着原来的基线继续，暂停期间的改动也会进入待审。重新开始是单独的选择。
- 侧栏展示段首和改词数，树形按名字排，设置默认收起。
- 原生对比页可以只保留选中的改动。Cursor 式旧文跟随主题显示语法颜色。修改历程改用正式版 Timeline 接口。

### 0.18.0

- 新增独立的文件批注，支持字词、整段和光标位置，可在 VS Code 里讨论，也可用命令行和 agent 互相批注。上方插入新行时，审阅按钮沿用已测高度。

### 0.17.3

- Cursor 式复用随行移动的旧文，每个编辑器最多显示光标附近的 12 块。单纯滚动不换块，在远处的改动上点「看旧文」即可切换。
- LaTeX 编译产物默认自动退出待审，后续保存不再写入历程。已有历程保留。
- 整份重写时，增删合计超过 1000 行就按一整块审阅。
- 段前插入注释或移除标签后，旧文仍能配上修改后的段落。Cursor 式、Word 式和命令行逐词对比会合并密集改动，行内公式和 `\ref{…}` 整体标色。

### 0.17.2

- Cursor 式审阅的浮动按钮移到旧文末行右侧，放不下就单独占一行。按钮不再遮字，显示或隐藏时正文也不会上下跳动。

### 0.17.1

- 鼠标停在改动行上弹出的“旧/新”悬浮默认关闭，因为审阅模式里已经能看到旧文字；需要时用设置 `secondGlance.showHover` 打开（侧栏设置 → 常规 → 悬停显示旧文字）

### 0.17.0

- 光标所在待审块的“保留/拒绝”现在也是快速修复：在块上按 `Ctrl+.`（或点灯泡）即可。像审阅 diff 里删掉第一行这种 VS Code 不显示 ✓ 按钮的块，也能这样处理

### 0.16.2

- 字词级 diff（`second-glance diff --words`、`history -p`、`show` 和“复制这一块”）里，增删的空行和换行写成 `(blank line)`、`(line break)`，不再是看不出内容的 `[--]`、`{++}`；标记也不再跨行

### 0.16.1

- 文件在 Second Glance 没看到的时候被改过（比如 VS Code 关着时），修改历程会借 VS Code 自带的本地历史接上：只有快照内容的哈希和 Second Glance 记录的完全一致才用，所以之前的保存仍能显示前后对比。本地历史只读不写

### 0.16.0

- Timeline 里的 Second Glance 修改历程改为**每次保存一条**，和 VS Code 本地历史一样，不再把 20 分钟内的保存合成一条；点开对比这一次保存前后
- `second-glance history` 改成类似 `git log`：每次保存一行，带短 id、写入者、增删行数和落在当前文件的哪几行，最新在前；`-p` 带上每次的改动，`-n` 限制条数，`--until` 指定结束时间
- 新增 `second-glance show <id>` 查看某一次保存（类似 `git show`）；`second-glance history --net` 给出一段时间内每个文件的净改动（类似 `git diff A B`）

### 0.15.1

- 保留整个文件前先确认，编辑器标题栏、CodeLens、WebView 和待审面板都一样（`secondGlance.confirmFileAccepts`，默认开）。未保存的草稿会先问再保存，取消后草稿保持未保存
- 未保存草稿上的“拒绝所有”也先确认，和已保存文件一致

### 0.15.0

- **VS Code 自带的 Timeline 面板里新增 Second Glance 修改历程**（资源管理器 → Timeline，和本地历史、Git 历史并列）：同一来源连续的保存合成一条，标题是改动最多的那一段，点开对比前后。在 VS Code 编辑器里保存的和 VS Code 外写入的（终端里的 agent、脚本、Git）分开显示，不会合进同一条
- `second-glance history` 也按这两种来源分别统计
- 去掉了单独的“文件时间线”面板（导入 Claude Code/Codex 会话记录）及其命令和设置；agent 会话交给 `deja blame` 这类工具

### 0.14.0

- `second-glance history` 让 agent 看到文件的修改历程，包括你自己的修改：保存集中在哪几段、花了多长时间、净改动是什么。数据来自新增的保存记录（保留 30 天）

### 0.13.13

- 审阅 diff 的行号旁边（↺ 和 ✓ 旁）新增**复制这一块**，只复制这一处改动：LaTeX、Markdown 等文字类文件用字词级格式（`[-删掉的-]{+加上的+}`），代码用 unified diff，行号对应当前文件。方便把批注直接贴给 agent

### 0.13.12

- 新增只读命令 `second-glance`，给 agent 和终端用：`status`、`diff`、`diff --words` 不需要 VS Code 或 Git 就能查看 Pending（见“给 agent 看 Pending”）

### 0.13.11

- 资源管理器右键菜单新增**不再审阅…**（命令面板里对当前文件也能用），可以排除一个文件或文件夹，二选一：只写进本工作区的 Second Glance 设置，或者同时写进该文件夹的 `.gitignore`，让 Git 也忽略它
- 保存 `.gitignore` 后立即生效，不用再重启

### 0.13.10

- 基线存储在磁盘上只保留当前和上一份索引用到的快照。一个文件被连续改很多次，也不会再堆积旧快照、等定期清理才删掉

### 0.13.9

- 保存审阅基线时不再把所有文件的内容整个重写一遍：每个文件的快照单独存一份，外加一张小索引。在三千个文件的工作区里，点保留或文件变化后的保存从约 1.5 秒降到约 20 毫秒。旧格式在第一次加载时会自动转换

### 0.13.8

- 未保存时，CodeLens 的 ↑ ↓ 和"下一处 / 上一处改动"也能在改动块之间跳转

### 0.13.7

- 另一个 VS Code 窗口在跟踪本窗口的上级或下级文件夹时，会提醒两个窗口在重复审阅同一处改动，并提供**在本窗口暂停跟踪**

### 0.13.6

- 标题栏对文件一直显示**审阅改动**，在审阅标签里一直显示**打开文件**，没有待审改动时也不会消失
- Word 式在未保存时也显示"拒绝 / 保留"文字按钮：拒绝只改编辑器里的内容，保留会先保存
- 默认忽略 `.vscode/` 文件夹

### 0.13.5

- 审阅模式改名为 **Git 式**、**Cursor 式**、**Word 式**，每个都有一行说明
- 设置里各模式的显示效果收进"审阅模式"分组，排在"选择模式"下面

### 0.13.4

- 行内高亮和 Git 一样精准：一个词里只改了几个字母时只标这几个字母（`aaaa` → `aa`、`optimised` → `optimized`），整词替换时仍标整个词
- 审阅模式按"在哪审阅"改名：**审阅标签**（原 Git Diff）、**原文件内 · 红绿块**（原 Cursor/Zed 块）、**原文件内 · 修订划线**（原 Word 修订）

### 0.13.3

- 对比标签里不再叠加 Cursor/Zed 块的红行和按钮

### 0.13.2

- 设置最上面是审阅模式；三种模式的显示效果并列在下面，并标出正在使用的那种
- 切到对比标签再切回来，Cursor/Zed 块的红行和按钮会重新显示

### 0.13.1

- 对比标签像 Git 一样命名：`abstract.tex (审阅)`
- 编辑器标题栏只放当前文件的操作（审阅改动 / 打开文件、拒绝所有、保留所有），并排在其他扩展的按钮前面；设置都在侧边栏，其他查看器在命令面板
- Cursor/Zed 块模式下，紧跟在换行长段落后面的改动，把旧文本和按钮显示在改动下方，不再退回文字按钮
- 在侧边栏点击某一块时，按当前模式的审阅界面打开，不再弹出 Webview 面板

### 0.13.0

- 新增一个 **审阅模式** 设置，三种模式之间不再混用样式：
  - **Git Diff**（默认）：有待审阅改动的文件，不管从哪里打开，都用原生行内对比打开，和 Git 的 Working Tree 一样；“打开文件”按钮仍然打开普通标签
  - **Cursor/Zed 块**：在普通文件里显示红色旧文本行，带浮动的保留 / 拒绝按钮
  - **Word 修订**：删掉的字划线留在原位，每处改动上方显示 拒绝 | 保留
- 每种模式有自己的选项，例如 Git Diff 和块模式也可以在改动上方显示 拒绝 | 保留 文字按钮
- 设置重新分组为审阅模式、侧边栏列表、更多
- 标题栏的样式按钮改为在三种模式之间轮换

### 0.12.0

- 默认用 VS Code 原生行内对比审阅：左侧是自带的 ↶ 还原加上新的 **✓ 保留**，标题栏可以在文件和审阅对比之间一键切换
- 未保存的草稿也能保留 / 拒绝：拒绝只改编辑器里的文本（可撤销），保留会先保存
- 可以实时切换 Cursor/Zed 式和简约（拒绝 | 保留）两种审阅样式
- 删除或增加文件末尾换行，现在也会显示为变更
- 审阅行左侧不再画压住首字符的竖线

### 0.11.0

- 块工具条像 Zed / Cursor 一样浮在删除行第一行上，不再插入一行；在块之间移动光标不会重建、不会闪烁
- 删除的旧文本用移植自 VS Code 的软换行算法排版，新旧两行的换行位置完全对齐
- 打字时就显示被替换的旧文本（只读草稿）；保留和拒绝仍需先保存
- 按钮和编辑器字号一致；标题栏直接显示当前文件的 **拒绝所有 / 保留所有** 文字按钮

### 0.10.0

- 扩展 ID 改为 `highbro.difftrackerplus`，并一次性迁移 `virtushda.diff-tracker` 的存储
- 当前块的工具条移到块上方，删除的旧文本完整换行显示；会切断换行段落时改用 CodeLens
- 文件级和块级审阅操作移到编辑器标题栏；左右 diff 的右侧就是可编辑的工作文件
- 未保存的输入实时显示为草稿预览，删除的词以审阅模式（删除线）内联显示

### 0.9.0

- 待审面板默认使用平铺列表，保留用户选择的树状模式，并提供显式的上一个 / 下一个待审文件导航
- 录制恢复、全局 Keep 和重置基线采用明确确认；移除默认 `Shift+Alt+D`，不占用编辑器撤销/重做
- 新增可选 Proposed API 行内 Pending 控件，并通过真实 Extension Host 验证生命周期
- 新增只读 active-file Claude Code/Codex Timeline，展示提示词、工具结果、置信度和同轮其他文件
- 新增增量 JSONL 游标、候选会话筛选、缓存恢复/清理、真实多 GB 历史基准和打包版 Workbench Timeline 测试
- Timeline 与 Current Pending 保持独立；精确预览/恢复继续留给未来 checkpoint provider
- 将已保存磁盘内容设为 Pending 唯一当前状态，移除仅自动化缓冲区跟踪，并只保留 dirty editor 的 Reject 安全保护

### 0.8.8

- 在 VS Code glob 字符类中将 `^` 作为普通字符处理，并继续只使用 `!` 表示字符类取反

### 0.8.7

- 即使恢复后的空基线成员原始文本未知，也会报告其删除，同时继续禁用 `Revert`
- 保留 VS Code 排除 glob 中的前导、重复和尾随分隔符，防止原本不匹配的规则变成范围更广的有效排除项

### 0.8.6

- 在会话持久化后保留保守的“文本基线未知”来源状态，并安全迁移版本 3 会话
- 将恢复后的基线成员保留在有界的已知文件审计中，以继续发现监视器漏掉的后续修改
- 防止被拒绝的 `files.exclude` glob 通过 VS Code 隐式排除模式绕过验证
- 拒绝包含无效反斜杠的 glob，并正确保留首个成员为 `]` 的字符类

### 0.8.5

- 当暂时无法读取或原本非文本的基线成员后来可读取为文本时，将其恢复为保守的未知跟踪状态
- 防止包含逗号的 VS Code 排除模式破坏组合枚举 glob 或错误排除无关文件
- 保留字符类中的大括号和逗号，支持嵌套大括号组，并拒绝缺少配对符号的格式错误模式
- 禁用内置规则时，仍将已启用的布尔型 `search.exclude` 和 `files.watcherExclude` 规则加入显式基线排除项

### 0.8.4

- 保持一次权威基线枚举，并在遍历前应用已启用且有效的布尔型 VS Code 排除规则
- 仅在启用 `.gitignore` 支持时执行定向启动查找，且其他排除来源无法隐藏嵌套的 `.gitignore` 定义文件
- 将自动 Unity 排除项限制为工作区根目录中的生成目录，保留嵌套同名目录，并新增默认启用的 `secondGlance.useUnityExcludes` 关闭选项
- 恢复持久化会话时重新发现 `.gitignore` 定义文件，而不是从已跟踪的基线成员推断
- 在无效的 VS Code glob 到达基线枚举前将其拒绝

### 0.8.3

- 枚举到的文件暂时无法读取时继续初始化基线，将其保留为受保护、无文本基线的既有文件
- 真正的基线初始化失败通知现在会包含底层原因

### 0.8.2

- 以明确的升级版本取代之前的 0.8.1 包，并包含修正后的基线启动行为
- 在后台文件系统活动期间按文件合并监听事件，并在 **Ready** 后重放，使基线初始化能够完成
- 文件在枚举后、捕获前消失时将其从基线中省略，而不是使整个基线失败

### 0.8.1

- 在后台文件系统活动期间按文件合并基线监听事件，并在 **Ready** 后重放，使基线初始化能够可靠完成
- 恢复 Second Glance 未运行期间被删除的持久化未知文件差异，同时继续禁止对未知基线执行 `Revert`
- 明确说明何时会继承条件 `files.exclude` 规则，且不以无界目录扫描替代受限的基线枚举

### 0.8.0

- 通过限量滚动的元数据和内容审计恢复权威基线成员中漏掉的修改与删除，且不再通过原始目录扫描扩大成员集合
- 临时文件读取失败时保留已有 Diff；新文件首次读取失败时保留已确认的来源，等待已知文件审计再次读取；并根据文件真实状态确认监听器事件
- 独立跟踪文件是否存在，正确处理空文件创建、删除和清空
- 构建基线期间如工作区发生变化或文件无法读取，则中止并丢弃该基线
- 禁止持久化或恢复未完成的基线
- 保留基线中二进制及超大文件的既有身份，防止 `Revert` 将其误当成新文件删除
- 为启动、重置、停止与异步释放流程建立明确所有权，阻止过期任务恢复状态、监听器或旧持久化会话
- 在 Windows 上统一所有跟踪文件路径的大小写和分隔符身份
- 修复不同顺序下块级 `Keep / Revert` 失步，并覆盖文件首尾及整文件删除场景
- 按文件串行化监听读取及块级、文件级、文件夹级和全局操作，并拒绝过期编辑器版本及重叠基线替换
- 保守持久化基线来源，防止来源未知或既有非文本文件在删除、重建、恢复或回滚后被错误地允许破坏性还原
- 保守迁移生产版 schema 1 会话，但丢弃预发布 schema 2 会话，避免旧目录发现机制产生的污染在修复后继续存在
- 通过不可覆盖的新建操作恢复已删除文件，并仅在编辑应用与保存成功后报告 `Revert` 成功
- 原子刷新忽略规则，正确限定嵌套 `.gitignore` 的作用域；跟踪设置在基线构建中变更时中止基线；禁止进行中的读取重新发布已忽略文件
- 扩展关闭时等待进行中的修改操作及最终持久化写入完成
- 观察未知路径时不伪造整文件新增；若之后出现真实差异，则隐藏不可用的 `Revert` 与块级操作，同时保留 `Keep All` 作为明确建立基线的操作
- 删除会跨越未改动行错误合并变更块的冗余逻辑
- 增加针对基线完整性、监听恢复、生命周期与持久化所有权、忽略规则竞态、文件来源、不可覆盖恢复和块操作顺序的确定性回归测试

### 0.6.0

- 增加录制会话与工作区基线持久化，支持 VS Code 重启后恢复未处理改动
- 增加 `onlyTrackAutomatedChanges` 与自动化会话命令，便于 AI / 扩展联动
- 增加 `openWebviewBeside` 配置，并完善设置面板
- 扩展激活后自动开始录制，并自动恢复树视图与装饰状态

### 0.5.x

- 增加资源管理器右键入口 `Open with Second Glance`
- 支持默认打开模式配置
- 增加 `Original + WebView` 分屏模式
- 增加全局快捷键 `Shift + Alt + D`
- 优化变更树结构、文件图标、徽标和全局操作流

### 0.4.x 及更早

- 引入类 Cursor 风格 WebView Diff
- 增加强工作区文件监听与忽略规则面板
- 完善块级 `Keep / Revert`
- 增加词级高亮和设置面板
- 从基础变更录制逐步演进为多视图、多粒度的 Diff 审阅工具
