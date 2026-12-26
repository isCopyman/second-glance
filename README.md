# Second Glance

**Start here: [Illustrated guide](docs/illustrated-guide.en.md)** ([中文](docs/illustrated-guide.md)) —
the three review modes, draft previews, the sidebar and checkpoints, one real screenshot per section,
plus Second Glance History in the Timeline view.

Developer documentation: [development guide](docs/development.md), [user behavior model](docs/user-behavior-model.md), [Pending lifecycle](docs/pending-lifecycle.md), [Second Glance History](docs/file-timeline.md), [Workspace Checkpoints](docs/workspace-checkpoints.md), [experimental inline review](docs/proposed-inline-review.md), [architecture boundaries](docs/architecture-boundaries.md).

[中文说明](./README_CN.md)


Second Glance is a VS Code extension that records file changes and provides multiple review modes:
- Read-only Review Projection with per-hunk actions
- VS Code native inline and side-by-side Diff Editor layouts
- VS Code side-by-side diff
- Cursor-like WebView diff with floating Reject/Keep actions

## Screenshots

| Cursor like WebView Unified | Cursor like WebView Split |
|:---------------:|:--------------:|
| ![Word diff](./resources/webview1.png) | ![Settings](./resources/webview2.png) |

|               Editor Inline View                |    Editor Inline View (hover effect)    |
| :---------------------------------------------: | :-------------------------------------: |
| ![Editor highlighting](./resources/inline1.png) | ![Inline diff](./resources/inline2.png) |

| Inline View 2 | Side-by-side diff |
|:---------------:|:--------------:|
| ![Word diff](./resources/diff2.png) | ![Settings](./resources/diff3.png) |


## Features
- [New 🚀] Pending, not-yet-kept changes survive VS Code restarts and are restored from the saved baseline
- [Experimental] Independent manual Shadow Git workspace checkpoints with verified saved-disk capture and read-only comparison
- [New 🚀] Saved disk state is the single Pending source; unsaved typing joins review only after save
- [New 🚀] Block revert actions when unsaved editor content no longer matches the tracked diff
- [New 🚀] Hide stale CodeLens, hovers, and inline decorations until dirty editors are saved, discarded, or reloaded
- [New 🚀] Configurable WebView opening position (`current group` or `beside`)
- [New 🚀] WebView diff overview ruler with clickable change markers and a live viewport indicator
- [New 🚀] Automatically start recording file changes after the extension is activated
- [New 🚀] Show workspace-relative file paths in the Pending Changes view
- [New 🚀] Toggle folder grouping in the Pending Changes view
- Expand a Pending file to preview paragraphs and word counts, then open a change in your configured review view
- [New 🚀] Show aggregate Pending counts and global Keep/Reject actions in the Pending Changes title bar
- [New 🚀] Group Pending Changes row icons with clear gaps before Revert and Accept actions
- [New 🚀] Confirm whole-file revert actions before they run
- [New 🚀] Keep or reject all tracked changes under a folder from the Pending Changes view
- [New 🚀] Configure separate safety confirmations for folder accepts and folder reverts
- [New 🚀] Split VS Code exclude inheritance across `files.exclude`, `search.exclude`, and `files.watcherExclude`
- [New 🚀] Workspace-relative glob matching for inherited VS Code excludes
- Activity Bar **Pending Changes** view with optional file grouping
- Recording mode (start/stop) with workspace baseline snapshot
- Workspace-wide file watching (including external file changes)
- Inline readonly diff view with line and word-level highlights
- Side-by-side diff (`Original ↔ Current`) via built-in VS Code diff
- Cursor-like WebView diff (Split/Unified, Wrap, Expand, Keep All, Reject All, overview ruler)
- Block-wise actions: Reject/Keep per change block
- Previous/Next Pending File navigation following the current tree sort order
- File-level and folder-level actions: Reject file, Reject all files, Keep all changes in file, Keep/Reject folder changes, with separated tree row action icons
- Deleted-line badge, CodeLens actions, and hover details
- Optional Proposed API inline review inside editable files with deleted content, hunk/file counters, navigation, Keep, and Reject
- Second Glance History: a read-only source in VS Code's own Timeline view for saves the extension observed while recording, one entry per save marked by writer, with a before/after comparison; the `second-glance history` and `second-glance show` commands give the same evidence from a terminal, like `git log` and `git show`
- Settings panel + Watch Ignore editor (`.gitignore` style patterns)

## Usage

1. Open **Second Glance** from the Activity Bar.
2. New workspaces start recording by default. The status bar opens Pending.
3. Edit files in your workspace.
4. Click a filename in **Pending Changes** to start at the first change. Keep or Reject moves to the next block. At the end, click **Next Pending File** when ready. Use ↶ in Pending to undo the last decision.
5. Use context menu or editor title buttons to open:
   - Inline Diff (active file)
   - Side-by-Side Diff
   - WebView Diff
6. In WebView Diff, use the overview ruler to jump between change blocks, then use block-level **Reject/Keep** or file-level **Keep All/Reject All**.
7. Use **Reject File Changes**, **Reject All Changes**, or folder-level **Keep/Reject** actions as needed.
8. If an external rename or tool appears to have escaped the watcher, run **Rescan Pending Scope**. Files first seen during a rescan or resume may have been ignored earlier. They appear as **Unknown** and can be kept, but Reject cannot delete them.
9. To see how a file's saves evolved, open **Explorer → Timeline** for that file; **Second Glance History** lists one entry per save (use the funnel icon to filter sources) and opens a read-only before/after comparison. From a terminal, use `second-glance history <path> --since 6h` instead.
10. To pause, use **Stop Recording** in the Pending `…` menu. **Resume from saved baseline** picks up saved edits made while paused. **Start fresh from now** accepts all saved changes.

## How It Works

When recording starts, Second Glance:
1. Captures baseline snapshots for workspace files (batched)
2. Tracks saved editor and external disk changes, then rebuilds line/block diffs
3. Serves virtual inline/original documents
4. Restores pending changes after restart until they are kept/rejected or the baseline is cleared
5. Keeps tree, decorations, CodeLens, and WebView in sync

## Installation

### From VSIX
1. Download the `.vsix` file.
2. Install it from **Extensions → … → Install from VSIX…**.
3. Restart if VS Code requests it.
4. Optional: to use controls embedded directly in editable files, follow
   [Experimental Inline Review](docs/proposed-inline-review.md) and explicitly authorize
   `editorInsets`. Current Pending, CodeLens, and Webview review do not require that opt-in.

### Development
1. Clone the repository
2. Run npm install
3. Run npm run compile
4. Press F5 to launch the Extension Development Host

Testing commands:

- `npm test` runs the fast deterministic suite and compiles once.
- `npm run test:integration` launches an isolated real VS Code Extension Development Host.
- `npm run test:ui` packages and exercises the real Workbench in an isolated light-theme profile.
- `npm run test:rescan-performance` runs the separate 2,000-file Rescan benchmark.
- `npm run test:all` runs the fast and Extension Host layers; UI remains an explicit release check.
- Targeted `npm run test:<suite>` commands compile first so they cannot read stale output.

See [docs/testing.md](docs/testing.md) for the test-layer boundaries and release checks.

Product documentation:

- [Illustrated guide: review modes, drafts, Second Glance History, and checkpoints](docs/illustrated-guide.en.md)
  ([中文图解手册](docs/illustrated-guide.md))
- [Pending review user guide](docs/user-guide.md)
- [Pending lifecycle and safety contract](docs/pending-lifecycle.md)
- [Second Glance History](docs/file-timeline.md)
- [Architecture boundaries and service decision](docs/architecture-boundaries.md)
- [Maintenance boundaries and audit decisions](docs/maintenance.md)

## Requirements

- VS Code ^1.80.0

## Extension Settings

Frequently used settings include:

| Setting | Default | Description |
|---------|---------|-------------|
| `secondGlance.uiLanguage` | `"auto"` | Follow VS Code, or select the extension's English / Simplified Chinese runtime UI |
| `secondGlance.showDeletedLinesBadge` | `true` | Show a badge indicating deleted lines |
| `secondGlance.showCodeLens` | `true` | Show CodeLens actions (Reject/Keep) above change blocks |
| `secondGlance.experimentalInlineReview` | `false` | After explicitly authorizing `editorInsets`, show Current Pending controls and deleted content inside editable files |
| `secondGlance.highlightAddedLines` | `true` | Highlight added lines with green background |
| `secondGlance.highlightModifiedLines` | `true` | Highlight modified lines with blue background |
| `secondGlance.highlightWordChanges` | `true` | Highlight word-level changes within modified lines |
| `secondGlance.defaultOpenMode` | `"webview"` | Choose the review surface opened when a Pending file is selected |
| `secondGlance.openWebviewBeside` | `false` | Open Webview diff in a side editor group instead of the current editor group |
| `secondGlance.webviewDefaultSplit` | `true` | Open newly created Webview diff panels in Split mode instead of Unified mode |
| `secondGlance.showFullFilePaths` | `false` | Show project-relative file paths in Pending Changes instead of only the file name |
| `secondGlance.showFolders` | `false` | Group Pending files into a folder tree instead of the default flat list |
| `secondGlance.checkpoints.enabled` | `false` | Enable independent manual saved-disk checkpoints stored in a private Shadow Git repository outside the project |
| `secondGlance.showFlatViewSubdirectories` | `true` | Show parent directories beside files when folder grouping is disabled |
| `secondGlance.sortOrder` | `"time"` | Sort the flat list by time or name. The folder tree always sorts by name. |
| `secondGlance.confirmReversions` | `true` | Show a confirmation dialog before reverting all changes or reverting all changes in a file |
| `secondGlance.confirmFileAccepts` | `true` | Show a confirmation dialog before keeping all changes in a file |
| `secondGlance.confirmFolderReversions` | `true` | Show a confirmation dialog before reverting all changes under a folder |
| `secondGlance.confirmFolderAccepts` | `true` | Show a confirmation dialog before accepting all changes under a folder |
| `secondGlance.confirmBaselineResets` | `true` | Confirm before moving the entire review baseline to the current saved workspace |
| `secondGlance.useGitIgnoreExcludes` | `true` | Apply rules from nested `.gitignore` files and `.git/info/exclude`. Enabling this performs a targeted `.gitignore` discovery during startup and can make startup slightly slower. |
| `secondGlance.useBuiltInExcludes` | `true` | Apply built-in ignore rules for common generated folders |
| `secondGlance.useUnityExcludes` | `true` | With built-in ignores enabled, exclude Unity-generated `Library`, `Temp`, `Logs`, `obj`, `UserSettings`, and `MemoryCaptures` folders at the workspace root. Same-named nested folders remain trackable. |
| `secondGlance.useLatexExcludes` | `true` | With built-in ignores enabled, skip LaTeX build outputs. A `.log` needs a same-stem `.tex`, `.aux` or `.fls` file in the same folder. |
| `secondGlance.useVSCodeExcludes` | `true` | Deprecated compatibility setting for VS Code exclude inheritance |
| `secondGlance.useVSCodeFilesExcludes` | `true` | Apply enabled boolean `files.exclude` rules during baseline enumeration and to baseline membership. Conditional object rules are inherited only when built-in excludes are disabled, every enabled boolean `files.exclude` rule is valid, and no enabled boolean search or watcher rules need to be combined. Otherwise conditional rules are ignored. When disabled, `files.exclude` is not applied. |
| `secondGlance.useVSCodeSearchExcludes` | `false` | Apply VS Code search exclude settings from `search.exclude`. Conditional object rules are ignored. |
| `secondGlance.useVSCodeWatcherExcludes` | `false` | Apply VS Code `files.watcherExclude` rules to Second Glance. Conditional object rules are ignored. When disabled, files excluded from VS Code recursive watcher events are tracked best-effort: changes made while the baseline is building can be missed or become part of the baseline. |
| `secondGlance.watchExclude` | `[]` | Additional watch ignore patterns (`.gitignore` style) |
| `secondGlance.trackInclude` | `[]` | Positive workspace-relative globs. Empty tracks every non-ignored file; a single brace glob gives the cheapest startup enumeration. |
| `secondGlance.skipKnownBinaryFiles` | `true` | Skip common binary formats by extension before reading their contents. |
| `secondGlance.autoStartRecording` | `true` | Start automatically only when the workspace has no saved Second Glance session |

You can toggle display/highlight/ignore settings in the sidebar **Settings** panel, and edit watch ignore patterns via **Edit Watch Ignores**.

See [Experimental Inline Review](docs/proposed-inline-review.md) for the required `argv.json`
authorization when enabling the optional editor-embedded surface. Without authorization VS Code
withholds `editorInsets` and may log a proposal warning; the extension continues with
CodeLens/Webview review.

The extension ID is `highbro.second-glance`. Use `secondGlance.*` for commands, custom keybindings and settings. The `second-glance` CLI also accepts the old name `difftracker` when `~/.second-glance/bin` is on your PATH.

VS Code exclude inheritance is split across `files.exclude`, `search.exclude`, and `files.watcherExclude`. Second Glance directly evaluates enabled boolean glob rules and folds safely composable enabled sources into the baseline enumeration exclusion. Patterns that cannot be represented safely in a combined exclusion remain enforced by Second Glance after enumeration and cannot suppress unrelated baseline files. Conditional objects such as `{ "when": "$(basename).ts" }` are inherited only when built-in excludes are disabled, every enabled boolean `files.exclude` rule is valid, and no enabled boolean search or watcher rules require an explicit combined exclusion. Disabling `secondGlance.useVSCodeFilesExcludes` prevents `files.exclude` from affecting baseline membership.

`secondGlance.trackInclude` is a positive scope applied to initial discovery and every later file event. For large mixed workspaces, prefer one brace pattern such as `**/*.{md,tex,bib,py,json,yaml,yml,txt,csv}` so VS Code can narrow the initial file search before Second Glance evaluates membership. Changing scope settings while recording refreshes future membership and removes newly out-of-scope Pending entries. Use **Rescan Pending Scope** to include files newly in scope.

When `secondGlance.useGitIgnoreExcludes` is enabled, Second Glance performs a targeted search for nested `.gitignore` files before baseline enumeration. That search uses only the early built-in generated-directory exclusions, so `files.exclude`, `search.exclude`, and watcher exclusions cannot hide ignore-definition files. The search is skipped entirely when `.gitignore` support is disabled and is repeated during session restoration so ignored definition files remain authoritative.

The baseline is an observed workspace state gathered during initialization, not an atomic point-in-time snapshot. Watcher events received while it is building are coalesced per file and replayed after Second Glance reports **Ready** instead of aborting startup. A change observed before that file's scan turn may become part of the baseline; a change after capture is recovered by the replay. After **Ready**, watcher and saved-editor events track observable disk changes normally. A bounded periodic audit checks only files that belong to the baseline or were later admitted by an actual create event; it never crawls the workspace to invent additional members. If a baseline member is temporarily unreadable or lacks a textual baseline, its first later readable text becomes conservative unknown observation state so future edits can be tracked without enabling Revert. If the first read after an actual create event is temporarily unavailable, Second Glance retains confirmed-new membership without displaying a diff and lets the known-file audit read it again. Unknown change, save, and open events establish conservative observation state from disk without displaying a fabricated whole-file addition, and Revert remains unavailable until provenance is known or Keep All establishes a baseline.

Pending always compares the private review baseline with the latest **saved disk bytes**. Unsaved typing does not enter Pending and never moves the baseline; it joins review after save. If a dirty editor differs from an already tracked disk change, Second Glance hides stale inline actions and blocks Reject until the editor is saved, discarded, or reloaded, so review cannot overwrite unsaved work.

With `secondGlance.useVSCodeWatcherExcludes` disabled, VS Code can suppress recursive watcher events for matching files. Changes while the baseline is building can be missed or absorbed into the baseline, and their earlier contents cannot be reconstructed. After **Ready**, the bounded known-file audit may recover missed edits and deletions for baseline members. **Rescan Pending Scope** is the explicit whole-scope recovery action for watcher-missed creates, deletes, and directory moves; it is never run periodically.

Baselines use the v6 object store. Existing v5 snapshots are read and upgraded automatically. Each update writes and validates a temporary file, preserves one verified previous state, and then replaces the primary state through the VS Code filesystem API. If the primary state is corrupt, Second Glance visibly restores the previous verified copy. If no verified copy exists, automatic recording remains stopped so the current workspace is not silently kept as a new baseline.

`secondGlance.useVSCodeExcludes` remains as a deprecated compatibility setting.

When `secondGlance.openWebviewBeside` is enabled, Webview diff opens in a side editor group. By default it opens in the current editor group.

When `secondGlance.webviewDefaultSplit` is disabled, newly created Webview diff panels open in Unified mode. Toolbar changes remain local to the currently open panel.
Long-line wrapping is available from the Webview toolbar but starts disabled and is currently remembered only while that panel remains open.

### Extension integration API

Other VS Code extensions can activate Second Glance and use its read-oriented API to start
or stop recording, observe baseline readiness, and inspect tracked files or hunks. Keep
and Reject are intentionally not exposed: review decisions remain user-controlled.

```ts
const extension = vscode.extensions.getExtension<DiffTrackerApi>('highbro.second-glance');
const api = await extension?.activate();

api?.startRecording();
api?.onDidChangeBaselineState(state => {
  if (state === 'ready') {
    console.log(api.getTrackedChanges());
  }
});
```

### Comments

Select words or a paragraph and click **Add Comment** in the lower right. You can also
right-click at the cursor or click **+** beside a line. A dotted underline marks words,
a continuous bar marks whole lines across soft wraps, and ▾ marks a position. Click the
gutter bubble to read, reply, resolve, reopen or delete the thread. Resolved marks fade.
Turn off `secondGlance.commentButton` to hide the floating button.

Threads live in `~/.second-glance/comments` and follow the quoted text and its surroundings.
They leave source files and Pending unchanged. Ask an agent to run `second-glance comments`
to see them. See the [user guide](docs/user-guide.md#file-comments) for details.

### Pending and comments for agents

Coding agents (Claude Code, Codex, any shell) can read what changed since the last review,
including your own edits and remarks typed into the text, without Git and without VS Code
running. The extension installs launchers in `~/.second-glance/bin` (`second-glance`
for POSIX shells and Git Bash, `second-glance.cmd` for Windows) that run on VS Code's own runtime.

```bash
second-glance status                   # files with Pending changes and +/- line counts
second-glance status --json
second-glance comments notes.md --all  # include resolved discussions
second-glance comment notes.md --quote "east bank" -m "Which station?" --as codex
second-glance reply 73ae123 -m "Added the station number." --as codex
second-glance resolve 73ae123 --as codex
second-glance diff chapters/intro.tex  # unified diff against the review baseline
second-glance diff --words notes.md    # only the changed text: [-removed-] {+added+}
second-glance history --since 6h       # every save, newest first, like git log (-p adds changes)
second-glance show 3f2a9c1            # one save and its change, like git show
second-glance history --net --since 13:00 --until 15:00   # combined change per file, like git diff A B
```

`history` reads a log of every save the extension observed while recording (your edits, agents',
formatters'), kept for 30 days and at most 50 MB in the window's storage. Each entry holds only
the changed lines. The command replays the log backwards from the file on disk and verifies every
step. Like Git, it keeps every save as its own node and leaves grouping to the query: `history`
lists the saves with an id, writer, line counts, and the lines of the current file each one went
into; `-p` adds each change; `show <id>` prints one save; `--net` gives each file's combined
change between `--since` and `--until`. A file created as a copy is reported as one, and an
identical net change in several files is shown once. The log is read-only evidence: it
cannot restore anything and Pending never uses it. Agent sessions behind a file are better
answered by a transcript tool such as `deja blame`.

It reads the window's stored baseline and the saved files, so it lists the same Pending as the
review UI, including the window's exclusions. It cannot Keep or Reject. With windows on nested
folders, the innermost folder containing the path wins.

## Known Issues

- Pure line-ending-style changes (CRLF/LF only) are currently treated as no logical content change.
- If you find a reproducible diff/render edge case, please open an issue with a minimal file sample.

## Release Notes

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

### 0.1.0

- Activity Bar entry
- Recording mode for change tracking
- Review Projection highlighting and native inline Diff
- Side-by-side diff
- Multi-file tracking with timestamps
- Reject file and reject all
- Clear diffs

### 0.2.0
- Change from LCS-based diff to Patience Diff algorithm for more intuitive diff display

### 0.3.0
- Add partial Reject/Keep buttons, just like Cursor
- Add go-to-original-file button in left panel

### 0.3.1
- Add file-level "Reject All" / "Keep All" buttons (CodeLens at file top)
- Add settings panel in sidebar to toggle display options
- Fix block-wise keep/revert affecting all blocks instead of just one
- Fix hover showing "unknown" for deleted empty lines

### 0.3.2
- Tiny bug fix

### 0.3.3
- Add word-level diff highlighting for modified lines
- Add "Highlight Word Changes" setting to toggle word-level highlighting

### 0.4.0
- Cursor-like WebView diff: floating Reject/Keep, unified view default, wrap/expand, and Keep All/Reject All in the toolbar
- Offline WebView rendering (bundled @pierre/diffs)
- Workspace-wide file watching (no longer limited to open files)
- New Watch Ignore panel with `.gitignore` support
- Faster tracking in large workspaces (debounced changes + optimized watchers)
- Smoother recording start on big repos (baseline builds in batches, large files skipped)

### 0.4.1
- Refactor diff pipeline to use a unified logical-line model
- Stabilize block grouping for large paste/delete and EOF scenarios
- Fix WebView empty-file rendering fallback that could hide block actions after full deletion
- Unify inline virtual URI mapping and refresh flow to prevent stale inline readonly content
- Improve mixed newline handling (LF/CRLF/CR) in Keep/Revert block operations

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

### 0.5.1
- Improve recording controls in Change Recording with inline start entry, starting status, and title start/stop actions

### 0.5.2
- Fix watch ignore rules not refreshing in some recording states
- Reuse snapshot filtering in watcher updates to avoid tracking binary/oversized files
- Clear pre-seeded empty baseline for non-trackable created files in watcher flow

### 0.6.0
- Persist recording session state and workspace baselines so pending diffs can be restored after restarting VS Code
- Add `secondGlance.onlyTrackAutomatedChanges` plus `secondGlance.beginAutomationSession` / `secondGlance.endAutomationSession` for automation-aware tracking workflows
- Add `secondGlance.openWebviewBeside`, expose the new recording/display toggles in the settings tree, and make WebView diff open behavior more configurable
- Start recording automatically after activation and restore decorations/tree state when a previous session is resumed

### 0.6.2
- Add `CompileToVSIX.bat` for packaging the extension
- Add `secondGlance.showFullFilePaths` for project-relative file paths in the changes tree
- Add `secondGlance.confirmReversions` to confirm whole-file revert actions
- Handle cancelled revert confirmations cleanly in the webview

### 0.6.3
- Split VS Code exclude inheritance into separate settings for `files.exclude`, `search.exclude`, and `files.watcherExclude`
- Add workspace-relative glob matching for inherited VS Code excludes
- Update the settings UI and docs to reflect the new exclude settings and their conditional-rule limits

### 0.6.4
- Add Accept Folder Changes and Revert Folder Changes actions to folder rows in the Change Recording tree
- Add recursive folder accept/revert handling for all tracked files under the selected folder
- Add `secondGlance.confirmFolderReversions` and `secondGlance.confirmFolderAccepts` safety settings, both enabled by default

### 0.6.5
- Add `secondGlance.showFolders` to toggle folder grouping in the Change Recording tree

### 0.6.6
- Group Change Recording tree row icons with icon-sized gaps before Revert and Accept actions
- Add hidden no-op spacer commands and a transparent spacer icon for VS Code tree inline actions

### 0.6.7
- Add a WebView diff overview ruler beside the diff content
- Show clickable change markers for added, deleted, and modified blocks
- Track the visible scroll viewport in the overview ruler to speed up navigation through large diffs

### 0.6.8
- Fix Vibe Coding Only missing saved Codex/VS Code agent edits by tracking saved editor changes without suppressing watcher events
- Preserve pre-save baselines for files first seen through saved editor changes
- Prevent baseline initialization from overwriting a snapshot captured during a concurrent save

### 0.6.9
- Prevent whole-file, folder, and block revert actions from running when unsaved editor content no longer matches the tracked diff
- Hide stale CodeLens, hover details, and inline decorations for dirty out-of-sync editors
- Resolve folder-level accept/revert actions from the current tracked files under that folder

## License and origins

Second Glance evolved from Wizyoung/diff-tracker through the subsequent forks by TinyTigerPan and virtushda.
It is released under the [MIT License](LICENSE). See [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for bundled software and code adapted from VS Code.
