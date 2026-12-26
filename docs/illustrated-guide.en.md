# Second Glance Illustrated Guide

[中文](./illustrated-guide.md)

## What it is for

An Agent edits a few files, you add a paragraph yourself, a second Agent edits them again. By the
time you are ready to commit, it is hard to say what has actually changed *since the last state you
approved*.

Second Glance keeps a **private rolling review baseline** next to Git. Every later change that
reaches disk shows up as **Pending**, and you decide per hunk or per file:

- **Keep** moves that content into the baseline and **never rewrites the file**;
- **Reject** writes the baseline text back into the file and **leaves the baseline alone**.

```mermaid
flowchart LR
    B["Review baseline<br/>the state you last approved"] --> D{"compare"}
    W["Current workspace<br/>what is saved on disk"] --> D
    D --> P["Pending<br/>the net difference still to review"]
    P -->|"Keep: advance the baseline, leave the file"| B
    P -->|"Reject: restore the file, leave the baseline"| W
```

Two rules run through everything below:

1. **Content, not authorship.** Human, Claude, Codex, a formatter, an unidentified script — if the
   text changed, it is reviewable.
2. **Saved bytes only.** Unsaved typing does not become Pending early; it joins the review after you
   save.

Git remains the durable history. Keep does not run `git add`, and Reject does not rewrite commits.

## Three review modes

`secondGlance.reviewMode` decides what a change looks like. The three modes never mix their styles —
switching replaces the whole presentation. The default is **Git style**.

### Git style: a separate review tab

![A file with Pending changes opened as VS Code's native inline diff, tab titled proposed-review.md (Review), with revert and keep buttons in the gutter](./images/review-tab-git-style.png)

*Git style: the baseline on one side, the real file on the other, with ↶ and ✓ next to every hunk.*

Opening a file that has Pending changes — from anywhere — gives you VS Code's own single-column
diff in a tab titled `file (Review)`. The lower side is the real file on disk, and you can keep
typing in it.

Each hunk carries two gutter buttons: VS Code's built-in **↶** (revert this hunk, which is Reject)
and our **✓ Keep Change**. It is the same muscle memory as reviewing Git's working tree.

The **Open File** button in the editor title bar takes you back to a plain tab, where this mode only
marks the changed lines in the gutter instead of colouring the whole block. Two related settings:
`secondGlance.openPendingFilesAsDiff` (on by default) controls whether files open as the diff, and
`secondGlance.gitDiffCodeLens` (off by default) adds a `Reject | Keep` text row above each change.

### Cursor style: red and green blocks inside the file

![The plain file shows the old text as red rows above the green new text, with a floating 1 of 4 navigator plus Reject and Keep](./images/in-file-cursor-style.png)

*Cursor style: the old text is injected into the file as red rows, and one floating toolbar follows
the change you are on.*

This mode opens no second tab. You are looking at the file itself; the old text is inserted above
the new text as red rows, and added or rewritten words are marked in green. Word highlighting is as
precise as Git's: `optimised → optimized` marks only the `s`/`z`, while a replaced word stays whole.

A floating toolbar follows the active change: `↑ 1 of 4 ↓` to move between changes, then **Reject**
and **Keep**. `secondGlance.blocksButtonStyle` can replace it with text buttons above the change
(CodeLens), or show both.

The red rows use VS Code's proposed `editorInsets` API, which needs explicit authorization: run
**Second Glance: Configure In-File Blocks API**, merge the extension id into `argv.json` as it
describes, then quit and restart VS Code completely. Without that authorization the extension falls
back to text buttons; recording and review decisions are unaffected. See
[Experimental Inline Review](./proposed-inline-review.md).

### Word style: removed text struck through in place

![The file shows open struck through followed by unlock, with × Reject | ✓ Keep and 1 of 4 above each change](./images/in-file-word-style.png)

*Word style: removed words stay where they were with a line through them, new text on green.*

Exactly like tracked changes in a word processor: deleted text is not moved away, it is struck
through in place, and the replacement follows it on a green background. Above each change sits a
text row — `× Reject | ✓ Keep` followed by `1 of 4` and the up/down arrows.

Whole-line deletions still show the `- N lines deleted` badge. Turn the in-place strikethrough off
with `secondGlance.showRemovedTextInline`.

## While you type: the live draft preview

![An unsaved note typed on line 24 is shown as a green addition before saving](./images/draft-preview.png)

*Draft preview: line 24 was just typed and not saved, and the Pending counts have not moved.*

As you type, visible editors preview the difference between the baseline and your **unsaved buffer**
in the same colours. It is display only: the baseline does not move, and neither does the Pending
list or its `+N -N` counts. The change joins the review when you save.

Decisions on a draft have a clear boundary: **Reject** edits only the editor buffer (one `Ctrl+Z`-able
edit, nothing written to disk), and **Keep** saves the buffer first and then keeps from the saved
state — the baseline only ever takes saved content. If the buffer changed after the draft was shown,
both refuse instead of guessing.

`Ctrl+Z`, `Ctrl+Y`, and `Ctrl+Shift+Z` always stay VS Code's own text history; the extension never
binds them.

## The editor title bar

![The title bar shows the review-diff icon, then Reject All and Keep All](./images/editor-title-actions.png)

*The title bar carries file-level actions only.*

Only whole-file actions live there, never per-hunk ones. A plain tab shows an icon that opens the
review diff (**Review Changes**); inside a review tab the same slot becomes
**Open File**, which takes you back to the plain tab. Both are followed by **Reject All**
and **Keep All**. Inside the review tab VS Code adds its own previous/next change buttons.

## The sidebar: the Pending list

![The sidebar lists four files with research-plan.md expanded into six hunks; a created file is green and a deleted file is struck through](./images/pending-overview.png)

*The Pending list: totals on top, a created file in green, a deleted file struck through.*

**Second Glance** in the Activity Bar opens with the Pending list. The header shows the file count
and the workspace-wide `+N -N`. Expanding a file lists its hunks in order, as `L1 1/6` with their own
line counts. Hunks are only computed when a file is expanded, so a large Pending set never builds
every fine-grained diff just to draw the sidebar.

A file is in exactly one of four states:

| State | Meaning | What Reject does |
| --- | --- | --- |
| **Modified** | In the baseline, different now | Restores the baseline content |
| **Created** | Not in the baseline at all | Deletes the new file if it still matches |
| **Deleted** | In the baseline, path now gone | Recreates it if the path is still missing |
| **Unknown** | Something changed, old state not trustworthy | Can be kept to establish a baseline; destructive restore is refused |

A rename appears as one Deleted path plus one Created path. The extension does not guess at
similarity, which keeps the target of Keep and Reject unambiguous.

The header toggles between the flat list and a folder tree and runs **Reject All** / **Keep All** for
the whole workspace; **Previous / Next Pending File** and **Reset Review Baseline** live in the `…`
menu.

## Settings

![The settings tree: General, Review mode (Choose mode, Git style display in use, Cursor style display, Word style display), Tracking scope & ignores, and more](./images/settings-review-mode.png)

*The settings tree: Review mode shows which mode is in use and nests the three display groups.*

The **Settings** view groups the options by purpose so you do not have to edit JSON:

- **Review mode** — its description is the mode currently in use. It opens with **Choose mode**,
  then **Git style display**, **Cursor style display** and **Word style display**; the active one is
  marked *in use*.
- **Tracking scope & ignores** — positive include patterns, custom ignore rules, and the `.gitignore`,
  built-in, Unity and VS Code `files.exclude` switches.
- **Change detection**, **Review safety** (the confirmation prompts), **Pending list** (sorting, path
  display, folder grouping), **More** (default open mode, Webview placement), **History & checkpoints**,
  and **Tools** (search settings, rescan, open all settings).
- **General** holds the interface language — follow VS Code, English, or Simplified Chinese. Runtime
  text refreshes immediately, with no restart.

In a large workspace, narrow the positive scope and keep honouring `.gitignore`:

```json
{
  "secondGlance.trackInclude": ["**/*.{md,tex,bib,py,json,yaml,yml,txt,csv}"],
  "secondGlance.useGitIgnoreExcludes": true,
  "secondGlance.skipKnownBinaryFiles": true
}
```

## Second Glance History: how this file's saves evolved

Open **Explorer → Timeline** for a workspace file. Second Glance contributes a source named
**Second Glance History**, listed next to VS Code's own **Local History** and **Git History** (use
the funnel icon above the Timeline view to filter sources). Each save is its own entry, labelled
with the beginning of the paragraph it changed; a pencil icon marks saves made from a VS Code editor, and a
terminal icon marks writes that did not go through one (an agent in a terminal, a script, Git).
Selecting an entry opens a read-only before/after comparison in VS Code's native diff editor.

If the file changed without the extension observing it — for example while VS Code was closed —
entries from before that gap still show, but without a comparison, since there is nothing to
replay against.

The same evidence is available from a terminal or an agent: `second-glance history <path> --since 6h`
reports which paragraphs of the current text the saves went into, over what time, and the net
change (a word diff for prose, a unified diff for code). See
[Second Glance History](./file-timeline.md) for the full contract, limits, and retention.

Second Glance History is read-only by design: it cannot Keep, cannot Reject, and never touches the
baseline. It only knows what was saved, not which Agent prompt produced it — use a transcript tool
such as `deja blame <file>` for that.

## Workspace Checkpoints: an exact saved-disk bookmark

![Workspace Checkpoints expands "Before Agent edits" into four files marked Added, Modified and Deleted](./images/workspace-checkpoints.png)

*A checkpoint: one manual capture and how it differs from the current saved workspace.*

This optional third layer is enabled in Settings. It captures only files **already saved to disk**
and refuses outright while an editor still has unsaved changes. Expand a checkpoint to see its files
as `Added / Modified / Deleted`; selecting one opens a `Checkpoint ↔ Current Saved` native read-only
diff that never rewrites the workspace.

Content lives in a private Shadow Git object store outside the project. It never switches, stages or
commits the project's own Git. Only **Create / List / Compare** exist today — Restore is a deliberate
safety boundary, not a hidden entry point.

How the three layers divide the work: Pending answers "what is still unreviewed since the last
Keep", Second Glance History answers "when was this part of the file last saved, and by what kind of
writer", and Checkpoint answers "what exactly was on disk at that marked moment".

## Other viewers

![The Webview reviewer: split panes, Reject/Keep on every hunk, a 1 of 6 navigator and an overview ruler](./images/webview-review.png)

*The Webview reviewer now lives in the Command Palette, for going through a whole file in one pass.*

Besides the three modes, a few viewers remain in the Command Palette: **Show Webview Diff** (above —
split/unified, wrap, per-hunk buttons, overview ruler), **Show Review Projection** (a read-only
projection with CodeLens), **Show Side-by-Side Diff**, and **Show Split: Current File | Webview**.
They share the same baseline and Pending state as the three modes; they simply no longer take up
room in the title bar.

## How it divides work with Git

| Second Glance | Git |
| --- | --- |
| Answers "what is still unreviewed" | Durable, shareable project history |
| Per-hunk Keep / Reject inside VS Code | stage, commit, branch, merge, rebase |
| A baseline that rolls often, without polluting history | Commits that express reproducible milestones |
| No need to `git add` after every Agent turn | Commits still fix the reliable state |

A workable rhythm: keep Pending visible through day-to-day mixed editing, then make a real commit
once the work reaches a meaningful unit.

## Current limits

- No per-character attribution: human, Claude, Codex and unknown writers are not distinguished.
- Second Glance History evidence is read-only and cannot make a historical point restorable;
  checkpoints have no Restore.
- A rename is a delete plus a create; no semantic inference.
- Batch Reject across files is best effort, not a transaction: dirty, stale, Unknown or concurrently
  changing files are skipped, and the completion notice reports succeeded, skipped and failed counts.
- Ignored, binary, oversized and out-of-scope files are not reviewed.
- Steps lost while the extension was not running cannot be rebuilt; **Rescan Pending Scope** only
  recovers the current net difference.
- In Cursor style, when the line above a change is a soft-wrapping paragraph, the red old-text rows
  appear *below* the change instead of above it, because VS Code anchors an inset after a line's first
  display row. Git style has no such limit.
- Word style hides its text buttons while the buffer is unsaved and brings them back after a save.

For the strict behavioural contract see [Pending Lifecycle](./pending-lifecycle.md); for the test
layers see [Testing Strategy](./testing.md).

> Every screenshot on this page is generated from the repository's current VSIX, the
> `fixtures/docs-workspace` sample and an isolated VS Code Workbench (Light Modern, one zoom step,
> 16px editor font), and is only losslessly cropped. To regenerate: run
> `npm run capture:docs` and `npm run capture:proposed`, review the raw images, then
> `npm run capture:docs:promote` and `npm run capture:proposed:promote`, and finally
> `npm run capture:docs:verify`.
