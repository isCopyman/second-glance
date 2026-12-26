# Second Glance

[中文](README_CN.md) · [Illustrated guide](docs/illustrated-guide.en.md) · [Changelog](CHANGELOG.md#english)

Your agent just committed its changes. `git diff` is empty, and you haven’t read a single line.

Second Glance remembers where you left off. It puts everything that’s changed since then on one page, whether Claude Code, Codex, a script, or you made the edit. Keep or reject each change as you go. It works across commits and even in folders without Git.

![Git is clean after a commit. Second Glance still shows four files. The reviewer keeps three changes and rejects a broken time conversion.](docs/images/demo.webp)

## How is this different from Git?

Git remembers what you committed. Second Glance remembers what you reviewed.

- You can use `git add` to mark what you’ve checked. That works until your agent runs `git add` too.
- After several rounds of edits, `git diff` can still show them all together. Second Glance shows just what changed since your last review.
- In a paper or a README, a whole paragraph can be one line. Change two words and a line diff colors the whole paragraph. Word style marks the two words.

You still use Git to commit, manage branches, and push. Second Glance leaves those decisions to you.

## Install and try it

Copy this sentence into your agent.

> Please install Second Glance for me using https://github.com/isCopyman/second-glance/blob/main/docs/install-with-agent.md

To install manually, follow these steps.

1. Use **VS Code 1.145 or later**. In the download folder, run `code --install-extension second-glance-0.23.0.vsix`
   or select that file under **Extensions → … → Install from VSIX…**. To build a VSIX from source,
   run `npm ci` and then `npm run package` in the repository root.
2. Open a folder that already contains a text file. Wait for **Baseline ready** in the status bar.
   It changes to **Recording** after a few seconds. Edit a line in the file and save.
3. Click **Second Glance** in the Activity Bar. Wait for the file to appear in **Pending Changes**,
   then click the file count to open **All Pending Changes**. Click **Keep** beside the change.
   Your saved text stays in place.
4. Edit the same line again and save. Return to **All Pending Changes** and click **Reject** beside
   the change. The file returns to the version you just kept. These steps work without Git or proposed APIs.

Upgrading from DiffTrackerPlus? Disable the old extension and reload the window first.
[See what gets copied](CHANGELOG.md#english).

## Review several files together

Click the file count in the sidebar to see the login handler, rate limit, and tests together.
In the last change, the agent divided by 1,000 to convert seconds to milliseconds. Click **Reject** to restore the multiplication.

![All Pending Changes shows four files, including a change to the session expiry calculation.](docs/images/overview.png)

## Three ways to review a single file

Run **Second Glance: Select Review Mode** from the Command Palette to switch modes.

### Git style · Compare whole lines

The default mode opens VS Code’s built-in diff in a separate **Review** tab.
Read the old and new lines together and edit the current version right there.

Turn on `secondGlance.gitDiffCodeLens` and `diffEditor.codeLens` to see **Keep** above each change.

![Keeping the new session timeout jumps to the next change, a null check.](docs/images/git-style.webp)

### Cursor style · Work through a batch of edits

Stay in the file as you check an agent’s changes. The old text appears in red above the new
text. Use the floating arrows to move between changes or **Keep** and **Reject** to decide.

The red rows and floating controls need [one-time API authorization](docs/proposed-inline-review.md).
Without it, you can still review changes using text buttons above each block.

![Clicking Reject on the floating toolbar in rateLimit.ts restores the login limit from five to ten attempts per minute.](docs/images/cursor-style.webp)

### Word style · Read a paragraph in context

In Markdown or LaTeX, you can read deleted words alongside their replacements. In this design note, the cleanup job went from running every minute to running every hour.

![Keeping the two edits in the design note removes the crossed-out words and leaves the new hourly cleanup interval in place.](docs/images/word-style.webp)

## After your first review

- Click **Next Pending File** to move on. Use **↶** in Pending Changes to undo the last review decision.
- Unsaved edits can appear as a draft preview. They enter Pending only after you save.
- To see individual saves, open **Explorer → Timeline → Second Glance History**.
- If a tool moved files and the list looks incomplete, run **Rescan Pending Scope**. You can keep a file
  with an unknown baseline, but Reject won’t delete it.
- Read the [user guide](docs/user-guide.md) for pausing, resuming and starting a fresh baseline.
  See [workspace checkpoints](docs/workspace-checkpoints.md) for optional saved snapshots.

## Extension settings

<details>
<summary>Review modes, file filters and other settings</summary>

| Setting | Default | Description |
|---------|---------|-------------|
| `secondGlance.uiLanguage` | `"auto"` | Follow VS Code, or select the extension's English / Simplified Chinese runtime UI |
| `secondGlance.showDeletedLinesBadge` | `true` | Show a badge indicating deleted lines |
| `secondGlance.reviewMode` | `"gitDiff"` | Choose Git style, Cursor style (`blocks`) or Word style (`trackChanges`) |
| `secondGlance.gitDiffCodeLens` | `false` | Show text buttons above changes in Git style |
| `secondGlance.blocksButtonStyle` | `"floating"` | Use floating controls, text buttons or both in Cursor style |
| `secondGlance.highlightAddedLines` | `true` | Highlight added lines with green background |
| `secondGlance.highlightModifiedLines` | `true` | Highlight modified lines with blue background |
| `secondGlance.highlightWordChanges` | `true` | Highlight word-level changes within modified lines |
| `secondGlance.defaultOpenMode` | `"auto"` | Follow the review mode when opening a Pending file |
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

</details>

## Comments

Select words or a paragraph and click **Add Comment** in the lower right. You can also
right-click at the cursor or click **+** beside a line. A dotted underline marks words,
a continuous bar marks whole lines across soft wraps, and ▾ marks a position. Click the
gutter bubble to read, reply, resolve, reopen or delete the thread. Resolved marks fade.
Turn off `secondGlance.commentButton` to hide the floating button.

Threads live in `~/.second-glance/comments` and follow the quoted text and its surroundings.
They leave source files and Pending unchanged. Ask an agent to run `second-glance comments`
to see them. See the [user guide](docs/user-guide.md#file-comments) for details.

## Let an agent manage tracking

With `~/.second-glance/bin` on PATH, an agent can [inspect Pending counts and save activity](docs/user-guide.md#tracking-scope-and-language), exclude build output, or bring an ignored note back into review from the project root.

```bash
second-glance scope --json
second-glance scope ignore "/output/" --as codex --reason "Build output"
second-glance scope track "/notes/draft.md" --as codex
```

## Pending for agents (the second-glance command)

Add `~/.second-glance/bin` to your PATH. Coding agents and shell scripts can read what changed since the last review,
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

## Development

[Development guide](docs/development.md) · [User behavior model](docs/user-behavior-model.md) · [Workspace checkpoints](docs/workspace-checkpoints.md)

<details>
<summary>Build, test and integrate with Second Glance</summary>

From the repository root, run `npm ci` and `npm run compile`. Press **F5** in VS Code to launch the Extension Development Host.

### Tests

- `npm test` runs the fast deterministic suite and compiles once.
- `npm run test:integration` launches an isolated real VS Code Extension Development Host.
- `npm run test:ui` packages and exercises the real Workbench in an isolated light-theme profile.
- `npm run test:rescan-performance` runs the separate 2,000-file Rescan benchmark.
- `npm run test:all` runs the fast and Extension Host layers; UI remains an explicit release check.
- Targeted `npm run test:<suite>` commands compile first so they cannot read stale output.

See [docs/testing.md](docs/testing.md) for the test-layer boundaries and release checks.

### Documentation

- [Illustrated guide: review modes, drafts, Second Glance History, and checkpoints](docs/illustrated-guide.en.md)
  ([中文图解手册](docs/illustrated-guide.md))
- [Pending review user guide](docs/user-guide.md)
- [Pending lifecycle and safety contract](docs/pending-lifecycle.md)
- [Second Glance History](docs/file-timeline.md)
- [Architecture boundaries and service decision](docs/architecture-boundaries.md)
- [Maintenance boundaries and audit decisions](docs/maintenance.md)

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

</details>

## License and origins

Second Glance evolved from Wizyoung/diff-tracker through the subsequent forks by TinyTigerPan and virtushda.
It is released under the [MIT License](LICENSE). See [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) for bundled software and code adapted from VS Code.

Friends: [LINUX DO](https://linux.do)
