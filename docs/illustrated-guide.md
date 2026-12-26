# Second Glance 图解使用手册

[English](./illustrated-guide.en.md)

## 它解决什么问题

Agent 改完一轮，你自己又补了几句，另一个 Agent 接着改。等你想提交时，往往已经说不清“相对我上次确认过的样子，现在到底还剩哪些改动”。

Second Glance 在 Git 之外维护一份**私有的滚动审阅基线**。此后所有落盘的文本修改都会变成 **Pending（待审）**，你逐块或逐文件决定：

- **Keep（保留）**：把这段内容收进基线，**不改动文件本身**；
- **Reject（拒绝）**：把基线里的旧内容写回文件，**不推进基线**。

```mermaid
flowchart LR
    B["审阅基线<br/>上次确认过的内容"] --> D{"比较"}
    W["当前工作区<br/>已保存到磁盘的内容"] --> D
    D --> P["Pending<br/>仍待审阅的净差异"]
    P -->|"Keep：推进基线，不动文件"| B
    P -->|"Reject：恢复文件，不动基线"| W
```

两条规则贯穿全文：

1. **只看内容，不看作者。** 人、Claude、Codex、格式化工具、来历不明的脚本，写进来的改动一视同仁。
2. **只认已保存的磁盘内容。** 编辑器里没保存的字不会提前变成 Pending；保存之后才进入审阅。

Git 仍然是项目的长期历史。Keep 不会执行 `git add`，Reject 也不会改写提交。

## 三种审阅模式

`secondGlance.reviewMode` 决定改动长什么样。三种模式互不混用，换一种就是整套换掉，默认是 **Git 式**。

### Git 式：单独开一个审阅标签

![有待审改动的文件打开成 VS Code 原生对比，标签叫 proposed-review.md (Review)，槽位里是撤销和保留按钮](./images/review-tab-git-style.png)

*Git 式：审阅标签里左边是基线、右边是真实文件，每一块改动旁边都有 ↶ 和 ✓。*

从任何地方打开一个有待审改动的文件，它都会开成 VS Code 自带的单栏对比，标签页写着 `文件名 (审阅)`。下面那一侧就是磁盘上的真实文件，可以直接继续编辑。

每一块改动左侧的槽位里有两个按钮：VS Code 自带的 **↶**（撤销这一块，等价于 Reject）和本扩展加的 **✓ 保留这一块**。和看 Git 的 Working Tree 对比是同一套肌肉记忆。

想回到普通标签，用标题栏的**打开原文件**按钮。普通标签里 Git 式只在行号槽位标出改过的行，不铺满颜色。两个相关设置：`secondGlance.openPendingFilesAsDiff`（默认开）控制是否自动开成对比；`secondGlance.gitDiffCodeLens`（默认关）可以在改动上方再加一行 `拒绝 | 保留` 文字按钮。

### Cursor 式：红绿块直接长在原文件里

![原文件里旧文本显示为红色行，排在绿色新文本上方，右上角有浮动的 1 of 4 导航和拒绝、保留按钮](./images/in-file-cursor-style.png)

*Cursor 式：旧文本以红色行嵌在原文件里，浮动工具条管当前这一块。*

这一模式不另开标签。你打开的就是那个文件，旧文本被插在新文本上方显示成红色行，新增和改写的词用绿色标出，变化精确到字符——`optimised → optimized` 只标那个 `s`/`z`，整词替换才整词高亮。

右上角跟着当前改动走的是一条浮动工具条：`↑ 1 of 4 ↓`（在改动之间跳）加 **拒绝** / **保留**。`secondGlance.blocksButtonStyle` 可以把它换成改动上方的文字按钮（CodeLens），或者两者都显示。

红色行用的是 VS Code 的 `editorInsets` 提案 API，需要显式授权才能出现：先运行 **Second Glance: Configure In-File Blocks API**，按提示把扩展 ID 合并进 `argv.json`，完全退出再重开 VS Code。没授权时扩展自动退回文字按钮，记录和判定都不受影响。详见 [Experimental Inline Review](./proposed-inline-review.md)。

### Word 式：删掉的字划线留在原地

![原文件里 open 被划掉、unlock 跟在后面，每处改动上方是 × 拒绝 | ✓ 保留和 1 of 4 导航](./images/in-file-word-style.png)

*Word 式：删掉的词原地划线，新内容绿底，文字按钮在改动上方。*

和 Word 的修订模式一样：删掉的文字不挪走，就地加删除线，新内容紧跟其后用绿底标出。每处改动上方是一行文字按钮 `× 拒绝 | ✓ 保留`，后面跟着 `1 of 4` 和上下箭头。

整行删除仍然显示 `- N lines deleted` 徽标。不想看到原地划线时关掉 `secondGlance.showRemovedTextInline` 即可。

## 没保存的时候：实时草稿预览

![第 24 行新加的一条未保存批注显示为绿色新增，尚未计入待审](./images/draft-preview.png)

*草稿预览：第 24 行是刚敲进去还没保存的一行，侧栏计数纹丝不动。*

你一边打字，可见的编辑器就一边用同样的颜色预览“基线 ↔ 当前缓冲区”的差异。这只是显示：基线不动，Pending 列表和 `+N -N` 计数也不动，保存之后它才真正进入审阅。

对草稿做决定有明确的边界：**拒绝**只改编辑器缓冲区（一次可以 `Ctrl+Z` 撤销的编辑，不写盘），**保留**会先保存再从保存后的内容推进基线——基线永远只吃已保存的内容。如果草稿显示出来之后缓冲区又变了，两个操作都会拒绝执行，而不是猜。

`Ctrl+Z` / `Ctrl+Y` / `Ctrl+Shift+Z` 始终是 VS Code 自己的文本撤销，扩展不会抢这三个键。

## 编辑器标题栏

![标题栏右侧依次是打开审阅对比的图标、拒绝所有、保留所有](./images/editor-title-actions.png)

*标题栏只放整文件级别的操作。*

标题栏上只有**整个文件**的操作，不放逐块按钮。普通标签里是一个打开审阅对比的图标（**审阅改动**）；在审阅标签里同一个位置换成**打开文件**，点一下就回到普通标签。后面跟着**拒绝所有**和**保留所有**。审阅标签里 VS Code 自己还会补上“上一处 / 下一处改动”。

## 侧栏：待审清单

![侧栏列出 4 个文件，research-plan.md 展开成 6 个 hunk，新建文件绿色、删除文件带删除线](./images/pending-overview.png)

*待审清单：顶部是总计，新建文件用绿色文件名，整文件删除用红色删除线。*

Activity Bar 里的 **Second Glance** 第一栏就是待审清单。顶部给出文件总数和全局 `+N -N`；展开任意文件会按顺序列出 `L1 1/6` 这样的 hunk 位置和各自的增删数。hunk 只在展开时才计算，文件再多也不会为了画侧栏提前算完所有细粒度 diff。

文件状态只有四种：

| 状态 | 含义 | Reject 的行为 |
| --- | --- | --- |
| **Modified** | 基线里有，内容不同 | 恢复基线内容 |
| **Created** | 基线里没有这个路径 | 内容仍匹配时删掉这个新文件 |
| **Deleted** | 基线里有，路径已消失 | 路径仍不存在时重建 |
| **Unknown** | 确实变了，但旧状态不可信 | 可以 Keep 建立新基线；禁止破坏性恢复 |

重命名表现为“旧路径 Deleted + 新路径 Created”。扩展不做相似度猜测，这样 Keep/Reject 的目标始终明确。

标题栏可以在平铺列表和目录树之间切换，并直接执行全局的**拒绝所有 / 保留所有**；**上一个 / 下一个待审文件**和**重置审阅基线**收在 `…` 菜单里。

## 设置

![设置树：常规、审阅模式（选择模式、Git 式显示效果 使用中、Cursor 式显示效果、Word 式显示效果）、跟踪范围与忽略等](./images/settings-review-mode.png)

*设置树：审阅模式一栏直接显示当前用的是哪种，三种显示效果嵌在它下面。*

侧栏的**设置**按用途分组，不用去翻 JSON：

- **审阅模式**：这一栏的说明文字就是当前模式。展开后先是**选择模式**，再是 **Git 式显示效果** / **Cursor 式显示效果** / **Word 式显示效果**三组，正在用的那组标着“使用中”。
- **跟踪范围与忽略**：正向纳入规则、自定义忽略规则，以及 `.gitignore`、内置规则、Unity 目录、VS Code 的 `files.exclude` 等开关。
- **变更检测**、**审阅安全**（各类确认框）、**侧边栏列表**（排序、路径显示、目录分组）、**更多**（默认打开方式、Webview 位置）、**历史与检查点**、**工具**（搜索设置、重新扫描、打开全部设置）。
- **常规**里是界面语言：跟随 VS Code、English、简体中文，切换后运行时文案立刻刷新，不用重启。

工作区很大时，建议缩小正向范围、同时继续吃 `.gitignore`：

```json
{
  "secondGlance.trackInclude": ["**/*.{md,tex,bib,py,json,yaml,yml,txt,csv}"],
  "secondGlance.useGitIgnoreExcludes": true,
  "secondGlance.skipKnownBinaryFiles": true
}
```

## Second Glance 修改历程：这个文件的保存是怎么演化的

打开**资源管理器 → Timeline**，展开某个工作区文件。Second Glance 会提供一个叫**Second Glance 修改历程**的来源，和 VS Code 自带的**本地历史**、**Git 历史**并列显示（用 Timeline 面板上方的漏斗图标可以按来源筛选）。每次保存是一条，标题是这次改动的那个段落的开头；铅笔图标表示保存来自 VS Code 编辑器，终端图标表示写入没经过 VS Code 编辑器（终端里的 agent、脚本、Git 等）。点开一条记录，是 VS Code 原生只读对比，显示这次保存前后的文本。

如果文件在扩展没观察到的情况下变化过（比如 VS Code 关着的时候），那段之前的记录仍会显示，但没有前后对比，因为没法往回重放。

同样的记录也能在终端或 agent 里拿到：`second-glance history <路径> --since 6h` 会报告保存落在当前文本的哪些段落、跨越多长时间，以及整个时间段的净改动（文字类用字词级 diff，代码用 unified diff）。完整的能力边界和限制见 [Second Glance 修改历程](./file-timeline.md)。

Second Glance 修改历程永远是只读的：它不能 Keep、不能 Reject，也不改基线。它只知道保存了什么，不知道是哪个 Agent 提示词写的——想知道这个，用 `deja blame <文件>` 这类会话记录工具。

## Workspace Checkpoints：留一个精确的磁盘存档

![Workspace Checkpoints 展开“Before Agent edits”，列出 Added / Modified / Deleted 的四个文件](./images/workspace-checkpoints.png)

*检查点：一次手动存档，以及它相对当前磁盘的文件差异。*

这是可选的第三层，先在设置里打开**工作区检查点**。它只捕获**已经保存到磁盘**的文件；还有未保存的编辑器时会明确拒绝创建。展开一个检查点，文件按 `Added / Modified / Deleted` 列出，点进去是 `检查点 ↔ 当前已保存` 的原生只读对比，不会改写工作区。

内容存在项目之外的私有 Shadow Git 对象库里，**不会**切换、暂存或提交项目自己的 Git。当前只有**创建 / 列表 / 比较**，没有恢复——这是刻意划的安全边界，不是藏起来的入口。

三层的分工：Pending 回答“相对上次确认还剩什么”，Second Glance 修改历程回答“这部分文字最后是什么时候保存的、是谁类型的写入者”，Checkpoint 回答“某个明确时刻的磁盘字节是什么”。

## 其他查看器

![Webview 审阅器：左右分栏、每块都有 Reject/Keep、顶部有 1 of 6 跳转和右侧概览尺](./images/webview-review.png)

*Webview 审阅器现在只在命令面板里，适合一次性把整份文件的改动过一遍。*

除了三种模式，命令面板里还留着几个查看器：**Webview Diff**（上图，分栏/统一、折行、逐块按钮、概览尺）、**审阅投影**（只读投影加 CodeLens）、**并排 Diff**、**并排显示：当前文件 | Webview**。它们和三种模式共用同一份基线和 Pending，不会各存一套状态，只是不再占用标题栏。

## 和 Git 的分工

| Second Glance | Git |
| --- | --- |
| 回答“现在还有什么没审完” | 长期、可分享的项目历史 |
| VS Code 里逐块 Keep / Reject | stage、commit、branch、merge、rebase |
| 基线频繁滚动，不污染提交历史 | 提交应该表达可复现的里程碑 |
| 不需要为每轮 Agent 改动频繁 `git add` | 最终仍由 commit 固化可靠状态 |

建议的节奏：日常混合编辑时用 Pending 保持可见，完成一个有意义的工作单元后再正式 commit。

## 当前边界

- 不做逐字归属：不区分人、Claude、Codex 还是未知来源。
- Second Glance 修改历程的证据只读，不能把任意历史节点变成可恢复状态；检查点没有恢复功能。
- 重命名是 delete + create，不做语义推断。
- 跨文件的批量 Reject 是尽力而为，不是事务：dirty、过期、Unknown 或正在变化的文件会被跳过，完成提示里会分别报成功、跳过和失败数。
- 被忽略、二进制、过大或不在 `trackInclude` 里的文件不进入审阅。
- 扩展没运行时丢失的中间步骤无法重建，**重新扫描 Pending 范围**只能补回当前净差异。
- Cursor 式里，如果改动上一行是会自动折行的长段落，红色旧文本会落到改动**下方**而不是上方（VS Code 的 inset 锚在一行的第一个显示行之后）。Git 式没有这个限制。
- Word 式在缓冲区未保存时会先收起文字按钮，保存后恢复。

更严格的行为定义见 [Pending 生命周期](./pending-lifecycle.md)，测试层次见 [测试策略](./testing.md)。

> 本页所有界面图都由仓库当前的 VSIX、`fixtures/docs-workspace` 样例和隔离的 VS Code Workbench 自动生成（Light Modern 主题、界面放大一级、16px 字号），只做无损裁切。重新生成：`npm run capture:docs` 与 `npm run capture:proposed`，人工看过以后再跑 `npm run capture:docs:promote`、`npm run capture:proposed:promote`，最后用 `npm run capture:docs:verify` 校验。
