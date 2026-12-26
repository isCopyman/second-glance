# Pending Review User Guide

For a screenshot walkthrough of the review modes, drafts, Second Glance History, and checkpoints, see
the [Illustrated Guide](illustrated-guide.en.md) ([中文](illustrated-guide.md)).

Second Glance gives the current workspace a private rolling review baseline. It is useful when
several Agent and human edits accumulate before you are ready to stage or commit them in Git.

## Normal workflow

1. Open **Second Glance** in the Activity Bar and wait for **Recording · On**.
2. Let an Agent edit files, or edit and save them yourself. With the default settings, all
   observable text changes enter Pending regardless of who made them.
3. Review entries labelled **Created**, **Modified**, **Deleted**, or **Unknown**.
4. Click a filename to start at the first change. Expand a multi-block file to see paragraph
   previews and changed word counts. Click any preview to jump directly to that block.
5. Choose **Keep** to update the private baseline or **Reject** to restore the reviewed text.
   The cursor advances to the next block in the same file. After the last decision, the editor
   stays put and offers **Next Pending File** if another file is waiting.
6. Commit with Git whenever the project reaches a durable milestone. Second Glance does not
   replace commits, branches, staging, or remote history.

The Pending header shows the file and line counts, Undo (↶), Next File (↓), Reject All (✕)
and Keep All (✓). Use the `…` menu to rescan, open Settings or switch to the folder tree.
The tree always sorts by name. The flat list defaults to the latest changes first.
Previous and Next Pending File follow that order and wrap at either end.

## Review everything in one tab

Click the file count in Pending or run **Second Glance: Review All Pending Changes**.
The file list follows the sidebar. Unchanged lines are folded away and replaced words
are marked in place. Use the arrow beside a file path to open its single-file review.
Return to the overview tab or click the count again to resume.

With focus in the overview, J or ↓ moves forward and K or ↑ moves back. Enter keeps
the selected block and Backspace rejects it. Created and deleted files are reviewed
as whole files. A file with an unknown baseline can only be kept. After a decision,
review continues in the next block or file, wrapping to any remaining changes.
Ctrl+Z undoes the latest decision in this tab. No experimental API is required.

For review controls directly inside the editable file, the optional Proposed API mode adds deleted
old lines, file/hunk counters, navigation, Keep, and Reject. It is off by default and requires an
explicit VS Code runtime authorization; follow [Experimental Inline Review](proposed-inline-review.md).

In the editor title bar, **Review Changes** opens the review tab and **Open File** returns to
the plain tab. **Reject All** and **Keep All** apply to the current file. The review mode
(Git, Cursor, or Word style) is chosen in the sidebar Settings; the other viewers (Webview,
review projection, side-by-side) are in the Command Palette.

The side-by-side diff opens the real working file on the right, so you can keep editing inside the
comparison; saving it updates Pending like any other save. Deleted files still show a read-only
snapshot on the right.

In a native review diff, select changed words on the working side. Use the gutter checkmark
to keep only the edits that intersect the selection. VS Code supplies whole edit ranges, so
selecting part of a changed word may keep the whole change. Copy uses the same selection.
Keep and Reject at Cursor are also available from the Command Palette.

Cursor style uses the current theme and TextMate grammar for old text. When syntax highlighting
is unavailable or the saved baseline exceeds 524,288 UTF-16 code units, the old text keeps
the usual red highlights without syntax colors.

Removed words are shown inline as struck-through tracked changes before the inserted text;
turn this off with `secondGlance.showRemovedTextInline`.

Pending can span many Agent prompts and human edits. An unreviewed hunk therefore represents
the net difference from the last kept baseline, not a promise that one particular Agent turn
owns every character.

## File comments

Select text and click **Add Comment** in the bottom right or use the editor context menu.
With no selection, right-click where the note belongs and choose **Add Comment**. The gutter
**+** comments on the line when there is no selection. The floating button uses the proposed
`contribEditorContentMenu` API and can be hidden with `secondGlance.commentButton`.

Words have a dotted underline. Whole lines have a single left bar through the wrapped rows.
A ▾ marks a cursor position. Click the gutter bubble to open the discussion. You can reply,
edit your own entries, resolve, reopen or delete a thread. **Delete Comment** immediately
deletes the discussion including replies. Resolving dims the mark. A new reply reopens it.
The **Comments** view lists threads across the workspace.

Each thread has a JSON file in `~/.second-glance/comments` (override with `SECOND_GLANCE_COMMENTS`).
This directory contains quoted text and surrounding context. Windows and agents using the
same directory share the discussion. Comment actions do not change source files, Pending,
History or Git. Positions follow edits, and saving updates the stored location. If the
passage changes or disappears, the label reports that. If the location is lost, check the
original quote before acting on the last known line.

Ask an agent to run `second-glance comments chapter.tex` to read open discussions in context.
The CLI sees the saved file, so save any edits to the passage first. Use `--all` for resolved
threads and `--json` for machine-readable ranges and entries. For example:

```sh
second-glance comment chapter.tex --quote "the inlet" -m "Name this site." --as codex
second-glance comment chapter.tex --line 8 -m "Check units." --as codex
second-glance reply 73ae123 -m "Added the site name." --as codex
second-glance resolve 73ae123 --as codex
```

Use the ID returned by the command. Line numbers start at 1. For repeated quotes, include
more text or supply `--line` to choose the nearest match. Use `-m -` for standard input.
An agent that reads only the source file sees none of these discussions.

## Handing inline annotations to an Agent

If you write comments, annotations, or direct corrections into a file and want to see how the
next Agent responds, use this handoff sequence:

1. Finish and save your annotations.
2. **Keep** the intended file or hunks so that annotated content becomes the reviewed baseline.
3. Ask the Agent to read the file and implement the annotations.
4. Review the resulting Pending diff.

The diff now starts from the exact annotated state. It shows whether the Agent removed or changed
an annotation, what implementation appeared around it, and whether unrelated files or regions
also changed. This does not prove that the Agent understood the instruction, but it avoids
comparing the whole document from memory or staging it with Git before every prompt.

Use this workflow for notes deliberately typed into the source. Separate file comments
can be handed off with `second-glance comments` without keeping any changes first.

## Correcting the last review decision

Use **Undo Last Review Decision** (↶) in Pending or the Command Palette. After a block or
file Keep this restores the previous baseline without rewriting the file. After Reject it puts
back the removed content, leaving the baseline unchanged.

Only the newest review decision has this correction window. A newer Keep/Reject replaces it;
restart, Start/Reset Recording, and batch folder/workspace actions do not retain it. If the file or
baseline changed afterward, Second Glance refuses the stale correction.

In a text editor, `Ctrl+Z`, `Ctrl+Y`, and `Ctrl+Shift+Z` remain ordinary text undo/redo. Second Glance
does not bind or intercept them. It only observes the resulting text and recalculates Pending
against the current baseline. Consequently, an editor undo after Keep can appear as a new reverse
Pending change; it is not an Undo Keep.

## Multi-file review

**Keep All Changes** advances the baseline for every current Pending file without rewriting
workspace files. By default, workspace- and folder-wide Keep actions ask for confirmation because
they advance several review baselines at once. **Reject All Changes** checks files independently: safe files are restored,
while dirty, stale, unknown, or concurrently changing files remain Pending. Read the completion
notification for successful, skipped, and failed counts.

Pending uses saved disk bytes as its current state. While you type, visible editors show a live
draft preview of the baseline versus the unsaved buffer, with the same colors as saved changes and
no extra marker. The draft never changes the baseline, Pending list, or counts; it enters Pending
only after save. Keep and Reject are unavailable for a dirty file: the block actions ask you to save
first, and Second Glance will not overwrite a dirty editor that differs from the tracked disk state.

## Recovery tools

- **Rescan Pending Scope**: use after an external tool changed many paths, a rename shows only
  its new path, the extension was briefly unavailable, or the tree appears incomplete. It
  respects the configured tracking and ignore scope.
- **Reset Review Baseline**: while recording, this resets the entire review baseline to the current
  saved workspace. It is kept in the view overflow menu and asks for confirmation by default. Use
  it only when you intend to accept every current in-scope change.
- Restart VS Code normally: the checksummed baseline and simultaneous Created/Modified/Deleted
  Pending state are restored from extension workspace storage.

## Tracking scope and language

The **Settings** view is grouped by review display, tracking scope, change detection, safety, and
tools. Use its search button to find a setting without expanding every group.

The status bar opens Pending. Its dot indicates recording status. Select **Stop Recording**
from the Pending `…` menu to pause. The choice survives reopening the workspace.
**Resume from saved baseline** keeps the existing review and scans for changes saved during
the pause. **Start fresh from now** accepts all saved changes as the new baseline.
**Auto-start Recording** only applies when the workspace has no saved session.

Under **Tracking scope & ignores**, select a project, add one Git ignore pattern per line, or remove
an individual rule. **Global settings** opens VS Code separately. Project rules and the Explorer
exclusion action write only to `~/.second-glance/scope/`. They take priority over settings and
built-in exclusions. Size and binary limits still apply.

- `second-glance scope` lists rules and groups Pending file counts and observed saves over seven days
  by directory and extension. Add `--json` for scripts. VS Code supplies its most recently recorded
  settings. Without a session the command uses defaults and the current directory.
- `scope why <file>` explains the matching source. `scope ignore <patterns...>` excludes files.
  `scope only <patterns...>` replaces the allowlist and retains existing filters within it.
  Later matches win. Use `scope track <pattern>` to make an exception even for Git-ignored files.
- `scope gitignore on|off` overrides the Git setting. `scope remove gitignore` restores it.
  `scope remove <pattern>` removes an exact project pattern. Use `--as` and `--reason` when adding
  rules to explain who requested them and why.

Open **No longer tracking** below Pending to inspect excluded changes. Tracking again uses saved
disk contents when the extension applies the rule. **Tracking again** shows that time. Earlier
edits stay out of Pending. Existing History entries remain available.

**Interface language** supports Follow VS Code, English, and Simplified Chinese. Changing it
refreshes the extension-owned Pending, Settings, Second Glance History, Workspace Checkpoints,
Webview review, proposed inline review, CodeLens, hover, status-bar, prompt, and notification text
without restarting VS Code. Labels contributed statically to VS Code itself—most notably Command Palette
entries and a few title-bar command tooltips—follow VS Code's display language rather than this
extension-specific runtime setting.

## Important limitations

- Human and Agent edits are intentionally not attributed in the Pending MVP.
- Rename appears as one Deleted path and one Created path.
- Unknown-baseline content can be kept but cannot be safely undone.
- Batch Reject is best effort, not a cross-file transaction.
- Ignored, binary, oversized, and out-of-scope files are not reviewed.
- If the extension was absent, Rescan can recover the current net difference but not lost
  intermediate history.

For implementation-level behavior, see [Pending Lifecycle](pending-lifecycle.md). For test and
release boundaries, see [Testing Strategy](testing.md). Maintainers should start with
[Development and Debugging Guide](development.md) and [User Behavior Model](user-behavior-model.md).

## Historical questions

Current Pending answers what differs from the last state you kept. It does not preserve every
prompt boundary or save event. To ask when a part of the current file was last saved, and whether
that save came from a VS Code editor or from outside VS Code, use the separate read-only
**Second Glance History** (Explorer → Timeline, or the `second-glance history` command). It cannot
Keep, Reject, or restore content and never changes the Pending baseline. See
[the illustrated guide](illustrated-guide.en.md#second-glance-history-how-this-files-saves-evolved)
for a walkthrough, and [Second Glance History](file-timeline.md) for its workflow and coverage
limits. To ask which Claude Code or Codex prompt touched a file, use an external transcript tool
such as `deja blame <file>`.

## Exact saved-workspace bookmarks

The optional **Workspace Checkpoints** view is a third, independent tool. A manual checkpoint
captures a verified Shadow Git tree of saved disk files after refusing dirty VS Code editors.
Expand it later to compare its added, modified, and deleted paths with the current saved workspace;
selecting a text file opens a native read-only diff.

Checkpoint capture and comparison never Keep/Reject Pending, modify the project Git repository, or
turn approximate Timeline evidence into restorable history. Restore is intentionally unavailable
until safety-checkpoint, concurrent-writer, recovery-journal, and final-verification requirements are
implemented. See [Workspace Checkpoints](workspace-checkpoints.md) for the illustrated workflow and
exact capture-policy limits.
