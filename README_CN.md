# Second Glance

**先看这个：[图解使用手册](docs/illustrated-guide.md)**（[English](docs/illustrated-guide.en.md)）——三种审阅模式、草稿预览、侧栏和检查点，每节一张真实截图；另有 Timeline 里的 Second Glance 修改历程说明。

开发入口：[调试与开发说明](docs/development.md)、[用户行为模型](docs/user-behavior-model.md)、[Pending 生命周期](docs/pending-lifecycle.md)、[Second Glance 修改历程](docs/file-timeline.md)和[实验性行内审阅](docs/proposed-inline-review.md)。

Second Glance 是一个 VS Code 扩展，用来实时记录工作区文件变化，并提供多种差异查看与变更处理方式，适合日常开发、代码审阅，以及 AI / 自动化工具改动后的快速验收。

项目当前支持三种主要查看模式：

- 行内只读 Diff 视图
- VS Code 原生左右对比视图
- 类 Cursor 风格的 WebView Diff 视图，支持块级 `Reject / Keep`

## 功能截图

| Cursor 风格 WebView（统一视图） | Cursor 风格 WebView（分栏视图） |
| :-----------------------------: | :----------------------------: |
| ![WebView Unified](./resources/webview1.png) | ![WebView Split](./resources/webview2.png) |

| 编辑器行内视图 | 编辑器行内视图（悬停效果） |
| :------------: | :-----------------------: |
| ![Inline 1](./resources/inline1.png) | ![Inline 2](./resources/inline2.png) |

| 行内视图示例 2 | 左右对比视图 |
| :------------: | :----------: |
| ![Diff 2](./resources/diff2.png) | ![Diff 3](./resources/diff3.png) |

## 核心特性

- [新增🚀] 自动在扩展激活后开始录制文件变化
- [新增🚀] 待处理、未接受的更改在VS Code重启后仍然保留，并从保存的基线中恢复
- [新增🚀] 默认平铺显示待审文件及父目录，也可切换目录树并保留折叠状态
- [新增🚀] 可配置的 WebView 打开位置（`当前组`或`旁边`）
- 支持工作区级别的文件监听，包括外部工具对磁盘文件的修改
- 支持工作区相对路径的平铺与目录树展示
- 支持编辑器行内高亮，区分新增、修改与词级变更
- 支持 VS Code 原生左右对比视图
- 支持类 Cursor 风格 WebView Diff，包含统一 / 分栏、换行、展开、整文件接受 / 拒绝等能力
- 支持块级操作：对单个变更块执行 `Reject` 或 `Keep`
- 支持文件级操作：`Reject File Changes`、`Reject All Changes`、`Keep All Changes`
- 支持删除行徽标、CodeLens 操作和悬停差异说明
- 可选的 Proposed API 行内审阅，可在可编辑文件内显示删除内容、hunk/文件计数与跳转、Keep 和 Reject
- Second Glance 修改历程：在 VS Code 自带的 Timeline 面板里只读展示录制期间观察到的保存，每次保存一条并标出写入者，点开能对比前后；命令行 `second-glance history`、`second-glance show` 给出同样的证据，用法类似 `git log`、`git show`
- 支持自定义忽略规则，使用 `.gitignore` 风格模式
- 以已保存的磁盘内容作为 Pending 唯一当前状态；未保存输入在保存后才进入审阅

## 使用方式

1. 在 VS Code 左侧 Activity Bar 中打开 **Second Glance**。
2. 新工作区默认自动开始监听。点状态栏可打开待审面板，从面板的「…」菜单可以停止监听。
3. 在工作区中编辑文件，或通过外部工具改动文件。
4. 在**待审变更**中点文件名，从第一处改动开始。保留或拒绝后自动定位到下一块。要撤销上一次决定，点侧栏的 ↶。
5. 也可以通过右键菜单或编辑器标题栏切换其他查看方式：
   - Inline Diff
   - Side-by-Side Diff
   - Webview Diff
   - Original File
   - Split: Original | Webview
6. 在 WebView Diff 中，可对每个变更块执行 `Reject / Keep`，或在文件级执行 `Keep All / Reject All`。
7. 如需明确把所有当前内容视为已接受，可从待审面板 `…` 使用 `Second Glance: Reset Review Baseline`；默认会先确认。
8. 如需查看某个文件的修改历程，打开**资源管理器 → Timeline**；**Second Glance 修改历程**里每次保存一条（可用漏斗图标筛选来源），点开是只读的前后对比。也可以在终端里用 `second-glance history <路径> --since 6h`。
9. 审完当前文件会停在原处。准备好后，点编辑器标题栏的「下一个待审文件」。

暂停后，选「接着原来的继续」会沿用原基线，已有待审和暂停期间保存的改动都可以继续审。选「从现在重新开始」会把当前磁盘内容当作已保留的新基线。

恢复监听或手动重扫时，首次发现的文件可能原先被忽略。无法确认是新建时，可以保留整个文件来建立基线，拒绝文件和全部拒绝都不会删除它。

## 工作原理

开始录制后，Second Glance 会：

1. 为工作区文件建立初始基线快照
2. 监听已保存的编辑和外部磁盘变化，并重新计算行级 / 块级差异
3. 提供虚拟文档，用于原始内容和行内 Diff 展示
4. 在树视图、编辑器装饰、CodeLens 与 WebView 之间同步状态
5. 将未接受 / 未回滚的录制结果持久化，在 VS Code 重启后恢复

## 安装

### 通过 VSIX 安装

1. 下载 `.vsix` 安装包
2. 在扩展页右上角 `...` 中选择 `Install from VSIX...`
3. 选中下载的 `.vsix`；如果 VS Code 提示，再完整重启一次
4. 只有需要“可编辑文件内嵌控件”时，才按[实验性行内审阅](docs/proposed-inline-review.md)
   授权 `editorInsets`。Current Pending、CodeLens 和 Webview 不依赖该授权。

### 本地开发

```bash
npm install
npm run compile
```

然后在 VS Code 中按 `F5` 启动 Extension Development Host。

## 开发脚本

```bash
npm run compile
npm run build:webview
npm run watch
npm run lint
npm run test:webview-anchors
npm run test:similarity-pairing
npm run package
```

## 环境要求

- VS Code `^1.80.0`
- Node.js 与 npm（用于本地开发和打包）

## 常用配置项

完整设置可在侧边栏的分类与搜索界面中查看；下面列出最常用和最影响工作流的项目。

| 配置项 | 默认值 | 说明 |
| ------ | ------ | ---- |
| `secondGlance.uiLanguage` | `auto` | 跟随 VS Code，或单独选择英文 / 简体中文运行时界面 |
| `secondGlance.showDeletedLinesBadge` | `true` | 是否显示删除行徽标 |
| `secondGlance.showCodeLens` | `true` | 是否在变更块上方显示 CodeLens 操作 |
| `secondGlance.experimentalInlineReview` | `false` | 授权 `editorInsets` 后，在可编辑文件中显示 Current Pending 控件和删除内容 |
| `secondGlance.highlightAddedLines` | `true` | 是否用绿色背景高亮新增行 |
| `secondGlance.highlightModifiedLines` | `true` | 是否用蓝色背景高亮修改行 |
| `secondGlance.highlightWordChanges` | `true` | 是否高亮修改行中的词级差异 |
| `secondGlance.defaultOpenMode` | `webview` | 点击变更文件时的默认打开方式 |
| `secondGlance.openWebviewBeside` | `false` | 是否将 WebView Diff 打开到旁边的编辑器分组 |
| `secondGlance.webviewDefaultSplit` | `true` | 是否将新创建的 WebView Diff 面板默认打开为分栏模式 |
| `secondGlance.showFullFilePaths` | `false` | 显示完整工作区相对路径，而不是只显示文件名 |
| `secondGlance.showFolders` | `false` | 按目录树显示 Pending；关闭时使用默认平铺列表 |
| `secondGlance.showFlatViewSubdirectories` | `true` | 平铺时在文件名旁显示工作区相对父目录 |
| `secondGlance.sortOrder` | `time` | 平铺默认按最近变更时间排列，也可按名称排列。树形固定按名称排列。 |
| `secondGlance.confirmReversions` | `true` | 整文件或全局 Reject 前显示确认 |
| `secondGlance.confirmFileAccepts` | `true` | 整文件 Keep 前显示确认 |
| `secondGlance.confirmFolderReversions` | `true` | 文件夹级 Reject 前显示确认 |
| `secondGlance.confirmFolderAccepts` | `true` | 文件夹级 Keep 前显示确认 |
| `secondGlance.confirmBaselineResets` | `true` | 重置整个审阅基线前显示确认 |
| `secondGlance.useGitIgnoreExcludes` | `true` | 应用嵌套 `.gitignore` 与 `.git/info/exclude` 的规则。启用后会在启动时执行一次定向 `.gitignore` 发现，因此启动可能稍慢。 |
| `secondGlance.useBuiltInExcludes` | `true` | 是否应用常见生成目录的内置忽略规则 |
| `secondGlance.useUnityExcludes` | `true` | 启用内置忽略项时，排除工作区根目录中的 Unity 生成目录 `Library`、`Temp`、`Logs`、`obj`、`UserSettings` 和 `MemoryCaptures`。嵌套的同名目录仍可跟踪。 |
| `secondGlance.useLatexExcludes` | `true` | 启用内置忽略时排除 LaTeX 编译产物。同目录有同名 `.tex`、`.aux` 或 `.fls` 文件时才排除 `.log`。 |
| `secondGlance.useVSCodeFilesExcludes` | `true` | 在基线枚举和成员筛选中应用值为 `true` 的 `files.exclude` 规则。只有禁用内置忽略项、所有已启用的布尔型 `files.exclude` 规则都有效且无需合并已启用的布尔型搜索或监听规则时，才继承条件对象规则；其他情况下忽略条件规则。禁用后完全不应用 `files.exclude`。 |
| `secondGlance.useVSCodeSearchExcludes` | `false` | 是否应用来自 `search.exclude` 的 VS Code 搜索排除设置 |
| `secondGlance.useVSCodeWatcherExcludes` | `false` | 将 VS Code 的 `files.watcherExclude` 规则应用于 Second Glance。忽略条件对象规则。禁用时，被 VS Code 递归监听排除的文件仅以尽力而为方式跟踪：构建基线期间发生的更改可能被漏掉或成为基线的一部分。 |
| `secondGlance.watchExclude` | `[]` | 额外的监听忽略规则，使用 `.gitignore` 风格 |
| `secondGlance.trackInclude` | `[]` | 可选的工作区相对正向匹配范围；为空时跟踪全部非忽略文本文件 |
| `secondGlance.skipKnownBinaryFiles` | `true` | 在读取内容前跳过常见二进制扩展名 |
| `secondGlance.autoStartRecording` | `true` | 仅在没有既有 Second Glance 会话的新工作区自动开始录制 |
| `secondGlance.checkpoints.enabled` | `false` | 启用独立的手动已保存磁盘检查点；默认关闭 |

你可以在侧边栏的 **Settings** 面板中直接切换显示类与忽略规则相关设置，也可以通过 `Edit Watch Ignores` 编辑忽略规则。

行内审阅的 Windows 启用步骤和 `argv.json` 授权见[实验性行内审阅](docs/proposed-inline-review.md)。未授权时 VS Code 不向扩展提供 `editorInsets`，并可能在日志中记录 proposal 警告；扩展仍会激活并使用 CodeLens/Webview。Second Glance 的扩展 ID 为 `highbro.second-glance`。命令、自定义快捷键和设置使用 `secondGlance.*`。将 `~/.second-glance/bin` 加入 PATH 后，`second-glance` 命令也可以用旧名 `difftracker` 调用。

Second Glance 会直接应用值为 `true` 的 VS Code 忽略 glob，并将可安全组合的启用来源合并到基线枚举排除项中。无法在组合排除项中安全表示的模式仍会在枚举后由 Second Glance 精确应用，且不会错误排除无关的基线文件。只有禁用内置忽略项、所有已启用的布尔型 `files.exclude` 规则都有效且无需使用显式组合排除项来合并布尔型搜索或监听规则时，才继承 `{ "when": "$(basename).ts" }` 这类条件对象。禁用 `secondGlance.useVSCodeFilesExcludes` 后，`files.exclude` 不会影响基线成员。

启用 `secondGlance.useGitIgnoreExcludes` 时，Second Glance 会在基线枚举前定向查找嵌套的 `.gitignore` 文件。该查找只使用早期的内置生成目录排除项，因此 `files.exclude`、`search.exclude` 和监听器排除项无法隐藏忽略规则定义文件。禁用 `.gitignore` 支持时会完全跳过此查找；恢复持久化会话时会重新执行查找，确保被忽略的规则定义文件仍然有效。

基线是在初始化期间逐步观察到的工作区状态，并不是某个时刻的原子快照。构建期间收到的监听器事件会按文件合并，并在 Second Glance 显示 **Ready** 后重放，而不会中止启动。若更改发生在该文件被扫描之前，它可能成为基线的一部分；若发生在捕获之后，则会由事件重放恢复为 Diff。**Ready** 后，监听器和已保存编辑事件会正常跟踪可观察到的磁盘更改。限量周期审计只检查基线成员或之后由真实创建事件加入的文件，不再递归扫描目录并自行扩大成员集合。如果基线成员暂时无法读取或没有文本基线，其之后首次可读取的文本会成为保守的未知观察状态，从而能够跟踪后续修改，同时仍禁用 `Revert`。如果真实创建事件后的首次读取暂时不可用，Second Glance 不会显示 Diff，而会保留已确认的新文件成员身份，并由已知文件审计再次读取。对于基线外的未知 `change`、保存和打开事件，Second Glance 会从磁盘保守记录首次观察状态，不会伪造整文件新增；来源未知时仍禁用 `Revert`，直到 `Keep All` 明确建立基线。

Pending 始终比较私有审阅基线与最新的**已保存磁盘内容**。未保存输入不会进入 Pending，也不会推进基线；保存后才加入审阅。如果 dirty editor 与已跟踪的磁盘变化不一致，Second Glance 会隐藏过期的行内操作并阻止 Reject，直到用户保存、放弃或重新加载，避免覆盖未保存工作。

禁用 `secondGlance.useVSCodeWatcherExcludes` 时，VS Code 可能不发送匹配文件的递归监听事件。构建基线期间的更改可能被漏掉或吸收到基线中，而且无法重建更改前的内容。显示 **Ready** 后，已知成员的周期审计可能恢复漏掉的修改与删除，但不会通过目录扫描恢复监听器漏掉的新建文件。

## 默认打开模式

`secondGlance.defaultOpenMode` 支持以下取值：

- `webview`：打开交互式 WebView Diff 面板
- `inline`：打开行内只读 Diff
- `nativeInline`：打开 VS Code 原生单栏 Diff Editor
- `sideBySide`：打开 VS Code 原生左右对比
- `original`：直接打开原始文件
- `splitOriginalWebview`：左侧原始文件，右侧 WebView Diff

当 `secondGlance.webviewDefaultSplit` 为 `false` 时，新创建的 WebView Diff 面板会默认使用统一视图。工具栏切换只影响当前已打开的面板。
WebView 顶部工具栏支持长行自动折行，但默认关闭；当前只在该面板保持打开期间记住 Wrap 状态。

## 快捷键与常用命令

- 插件默认不注册全局快捷键，也不会占用编辑器的 `Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z`
- `Second Glance: Start Recording`
- `Second Glance: Show Diffs`
- `Second Glance: Reset Review Baseline`
- `Second Glance: Reject All Changes`
- `Second Glance: Keep All Changes`
- `Second Glance: Previous Pending File` / `Next Pending File`（也在待审面板 `…` 中）
- `Second Glance: Select Default Open Mode`
- `Second Glance: Edit Watch Ignores`

## 文件批注

选中几个字或整段，点右下角的「添加批注」。也可以在光标处右键添加，或点行号旁的 **+** 给整行批注。字词下方有点状下划线，整行或整段左侧有一条连续竖线，自动换行也不会分成多个框。位置批注用 ▾ 标记。点行号旁的气泡可查看、回复、解决、重新打开或删除整条讨论。已解决的标记会变淡。浮动按钮可在设置里关闭（`secondGlance.commentButton`）。

批注单独保存在 `~/.second-glance/comments`，靠原文和前后文定位，既不写入正文，也不改变待审状态。让 agent 运行 `second-glance comments` 就能看到。详见[使用指南](docs/user-guide.md#file-comments)。

## 给 agent 看 Pending 和批注

Claude Code、Codex 等编码 agent 可以直接读到上次审阅以来的改动，包括你自己的修改和直接写在正文里的批注。不需要 Git，也不需要 VS Code 开着。扩展在 `~/.second-glance/bin` 放两个启动脚本，Git Bash 等 shell 用 `second-glance`，Windows 命令行用 `second-glance.cmd`。它们用 VS Code 自带的运行时执行，不需要另装 Node.js。

```bash
second-glance status                   # 有 Pending 的文件和增删行数
second-glance status --json
second-glance comments notes.md --all  # 包括已解决的讨论
second-glance comment notes.md --quote "东岸" -m "具体是哪个测站？" --as codex
second-glance reply 73ae123 -m "已补测站编号。" --as codex
second-glance resolve 73ae123 --as codex
second-glance diff chapters/intro.tex  # 相对审阅基线的 unified diff
second-glance diff --words notes.md    # 只标出改动的字词：[-删掉的-] {+加上的+}
second-glance history --since 6h       # 每次保存一行，最新在前，类似 git log（-p 带上改动）
second-glance show 3f2a9c1            # 某一次保存及其改动，类似 git show
second-glance history --net --since 13:00 --until 15:00   # 一段时间内每个文件的净改动，类似 git diff A B
```

`history` 读取扩展在录制期间记下的每一次保存（你的、agent 的、格式化工具的都算），保存在窗口的存储目录里，保留 30 天，最多 50 MB。每条只记改动的行。命令从磁盘上的文件出发往回重放，每一步都校验，然后按文件汇总：保存落在当前文本的哪些段落、跨越多长时间，以及整个时间段的净改动。复制出来的新文件会标成“复制自某文件”，几个文件里完全相同的净改动只显示一次。这份记录只作为参考证据，不能用来恢复文件，Pending 也不读它。想知道某个文件背后是哪些 agent 会话，用 `deja blame` 之类的会话记录工具更合适。

它读取窗口保存在磁盘上的基线和已保存的文件，所以结果和审阅界面里的 Pending 一样，也会跳过已排除的文件。它不能 Keep 或 Reject。如果多个窗口打开的是嵌套的文件夹，用离文件最近的那个。

## 已知问题

- 纯换行符风格变化（例如仅 `CRLF` / `LF` 切换）当前会被视为无实际内容变更
- 如果遇到可复现的 Diff 显示或渲染异常，建议提交最小复现样例以便排查

## 版本更新摘要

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

## 许可与来源

Second Glance 最早从 Wizyoung/diff-tracker 及其后续分支 TinyTigerPan、virtushda 演变而来，采用 [MIT 许可证](LICENSE)。随附依赖和改编自 VS Code 的代码见 [第三方声明](THIRD-PARTY-NOTICES)。
