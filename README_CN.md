# Second Glance

[English](README.md) · [图解手册](docs/illustrated-guide.md) · [更新记录](CHANGELOG.md#中文)

agent 改完代码顺手就提交了，`git diff` 是空的，可你一行都还没看。

Second Glance 记着你看到哪儿。从那以后，不管是 Claude Code、Codex、脚本还是你自己改的，都列在一页里，一处一处保留或拒绝。提没提交都一样，没有 Git 的文件夹也能用。

![提交后 Git 没有改动，Second Glance 仍列出 4 个待审文件。保留前三处，拒绝把秒换算成毫秒时误用的除法。](docs/images/demo.webp)

## 和 Git 有什么不同

Git 记着你提交到哪儿，Second Glance 记着你看到哪儿。

- 看过的先 `git add` 当记号，也行，直到 agent 自己也跑了一次 `git add`。
- 一轮一轮地改，`git diff` 每次都从头列。这里只列你上次看过之后的。
- 论文和文档一段就是一行，改两个词，按行对比整段都变色。这里只标那两个词。

提交、分支、推送还是 Git 的事，它不替你做。

## 安装后试一次

把这句话复制给 agent 即可。

> 照着 https://github.com/isCopyman/second-glance/blob/main/docs/install-with-agent.md 帮我装好 Second Glance。

也可以手动安装。

1. 使用 **VS Code 1.145 或更高版本**。在下载目录运行 `code --install-extension second-glance-0.23.0.vsix`，也可以在「扩展 → … → 从 VSIX 安装」里选择这个文件。如果手头是源码，在仓库根目录依次运行 `npm ci` 和 `npm run package` 就能生成安装包。
2. 打开一个已有文本文件的文件夹。等状态栏短暂显示「基线已就绪」，随后变为「正在监听」。在原文件里改一行并保存。
3. 点活动栏的 **Second Glance**。等文件出现在「待审变更」中，点列表上方的文件数，打开「全部待审」。点改动旁的「保留」，刚才保存的文字会留在文件中。
4. 再改同一行并保存，回到「全部待审」点这处改动旁的「拒绝」。文件会恢复到上一步保留的版本。整个过程无需 Git 或试验接口。

从 DiffTrackerPlus 升级时，请先停用旧扩展并重新加载窗口。[查看旧数据迁移说明](CHANGELOG.md#中文)。

## 在一页里审完几个文件

点侧栏的文件数，就能一起看登录逻辑、限流和测试。最后一处把 `ttlSeconds * 1000` 改成了除法。点「拒绝」，就能把这一行改回来。

![全部待审列出四个文件。最后一处改动把会话过期时间的乘法换成了除法。](docs/images/overview.png)

## 单个文件的三种审法

在命令面板中运行 **Second Glance: 选择审阅模式** 即可切换。

### Git 式 · 逐行对照

默认的 Git 式会打开 VS Code 自带的对比编辑器。「审阅」标签里按行列出改动前后的内容，可以直接编辑新版。

打开 `secondGlance.gitDiffCodeLens` 和 `diffEditor.codeLens`，就能像图中这样在改动上方点「保留」。

![保留会话时长的改动后，审阅标签跳到下一处判空逻辑。](docs/images/git-style.webp)

### Cursor 式 · 在原文件里逐块审

AI 一次改了很多地方，想边看边改，就用 Cursor 式。红色旧文显示在新文上方。浮动工具条能跳到上一处或下一处，也能直接保留或拒绝当前改动。

红色旧文和浮动工具条需要[一次性授权](docs/proposed-inline-review.md)。暂时不授权，也能用每块上方的文字按钮审阅。

![在 rateLimit.ts 的浮动工具条上点「拒绝」，每分钟的登录次数上限从 5 恢复到 10。](docs/images/cursor-style.webp)

### Word 式 · 顺着原句读

写 Markdown 或 LaTeX 时，一段话常常只有一行。Word 式把删掉的词划掉，新词放在旁边。比如这份设计说明把清理频率从每分钟改成了每小时。

![在设计说明里点「保留」，划掉的「分钟」和「遍历」消失，留下「小时」和「扫描」。](docs/images/word-style.webp)

## 审完第一处以后

- 审完当前文件，点「下一个待审文件」继续。要撤销上一次审阅决定，点待审面板里的 **↶**。
- 没保存的修改可以先看草稿预览，保存后才进入待审列表。
- 要看每次保存改了什么，打开「资源管理器 → 时间线 → Second Glance 修改历程」。
- 如果外部工具移动了文件，待审列表里却没看到，可以运行「重新扫描待审范围」。来源未知的文件可以整份保留，拒绝操作不会删除它。
- 暂停、继续和重设基线的区别见[使用指南](docs/user-guide.md)。需要手动保存工作区快照时，参见[工作区检查点](docs/workspace-checkpoints.md)。

## 常用配置项

<details>
<summary>查看审阅模式、文件过滤和其他设置</summary>

| 配置项 | 默认值 | 说明 |
| ------ | ------ | ---- |
| `secondGlance.uiLanguage` | `auto` | 跟随 VS Code，或单独选择英文 / 简体中文运行时界面 |
| `secondGlance.showDeletedLinesBadge` | `true` | 是否显示删除行徽标 |
| `secondGlance.reviewMode` | `gitDiff` | 选择 Git 式、Cursor 式（`blocks`）或 Word 式（`trackChanges`） |
| `secondGlance.gitDiffCodeLens` | `false` | Git 式下在改动上方显示文字按钮 |
| `secondGlance.blocksButtonStyle` | `floating` | Cursor 式使用浮动工具条、文字按钮或两者 |
| `secondGlance.highlightAddedLines` | `true` | 是否用绿色背景高亮新增行 |
| `secondGlance.highlightModifiedLines` | `true` | 是否用蓝色背景高亮修改行 |
| `secondGlance.highlightWordChanges` | `true` | 是否高亮修改行中的词级差异 |
| `secondGlance.defaultOpenMode` | `auto` | 点击待审文件时，默认跟随审阅模式 |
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

### 默认打开模式

`secondGlance.defaultOpenMode` 支持以下取值：

- `auto` 跟随审阅模式，Git 式打开原生单栏对比，Cursor 式和 Word 式打开原文件
- `webview`：打开交互式 WebView Diff 面板
- `inline`：打开行内只读 Diff
- `nativeInline`：打开 VS Code 原生单栏 Diff Editor
- `sideBySide`：打开 VS Code 原生左右对比
- `original`：直接打开原始文件
- `splitOriginalWebview`：左侧原始文件，右侧 WebView Diff

当 `secondGlance.webviewDefaultSplit` 为 `false` 时，新创建的 WebView Diff 面板会默认使用统一视图。工具栏切换只影响当前已打开的面板。
WebView 顶部工具栏支持长行自动折行，但默认关闭；当前只在该面板保持打开期间记住 Wrap 状态。

</details>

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

## 让 agent 管追踪范围

把 `~/.second-glance/bin` 加到 PATH 后，agent 就能在项目根目录查看待审数和保存频率、排除生成物，或单独加回被忽略的笔记。

```bash
second-glance scope --json
second-glance scope ignore "/output/" --as codex --reason "构建产物"
second-glance scope track "/notes/draft.md" --as codex
```

## 给 agent 看 Pending 和批注

将 `~/.second-glance/bin` 加入 PATH 后，Claude Code、Codex 等编码 agent 可以直接读到上次审阅以来的改动，包括你自己的修改和直接写在正文里的批注。不需要 Git，也不需要 VS Code 开着。扩展在 `~/.second-glance/bin` 放两个启动脚本，Git Bash 等 shell 用 `second-glance`，Windows 命令行用 `second-glance.cmd`。它们用 VS Code 自带的运行时执行，不需要另装 Node.js。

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

## 本地开发

[调试与开发](docs/development.md) · [测试说明](docs/testing.md) · [用户行为模型](docs/user-behavior-model.md) · [待审变更的生命周期](docs/pending-lifecycle.md) · [修改历程](docs/file-timeline.md)

<details>
<summary>查看编译和调试命令</summary>

```bash
npm ci
npm run compile
```

然后在 VS Code 中按 `F5` 启动 Extension Development Host。

### 开发脚本

```bash
npm run compile
npm run build:webview
npm run watch
npm run lint
npm run test:webview-anchors
npm run test:similarity-pairing
npm run package
```

</details>

## 许可与来源

Second Glance 最早从 Wizyoung/diff-tracker 及其后续分支 TinyTigerPan、virtushda 演变而来，采用 [MIT 许可证](LICENSE)。随附依赖和改编自 VS Code 的代码见 [第三方声明](THIRD-PARTY-NOTICES)。

友情链接：[LINUX DO](https://linux.do)
