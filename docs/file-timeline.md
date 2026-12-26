# Second Glance History (Timeline)

**Second Glance History** answers one narrow question:

> When was each part of this file last saved, and what changed?

It is a read-only log of saves the extension observed while recording. It is not version control
and not a checkpoint restore system. Current Pending remains independent and authoritative for
Keep/Reject; this log is only evidence.

## What is recorded

While recording, every time the extension observes a save to a tracked file it appends one entry:
the changed lines plus a hash of the resulting content. It does not store prompts, tool calls, or
any Agent conversation data — only the text that actually landed in the file.

The log is kept in the window's workspace storage, under `activity/`, for 30 days and up to 50 MB
total; older or excess entries are trimmed. It cannot restore anything by itself: the command and
the Timeline view both reconstruct history by replaying the log backwards from the file's current
content on disk and verifying each step, so a gap in the log just means less coverage, never a
wrong answer.

If a file changed without the extension observing it (for example while VS Code was closed, or
before recording started), the replay looks in VS Code's own Local History (`<User>/History`,
read only) for a full snapshot whose text has exactly the hash the log recorded before the gap.
If one exists, the replay continues from it and the earlier entries keep their comparisons. If
not, the entries from before that gap are still shown, but without a before/after comparison.
Either way, lines from before a gap are given as they were at the time, since they no longer map
onto the current file.

## Where it shows: VS Code's Timeline view

In VS Code 1.145 or later, open the Explorer sidebar and expand **Timeline** for any tracked file.
On older versions, use `second-glance history` to read the same log. Second Glance contributes
a source named **Second Glance History**, listed next to VS Code's own **Local History** and
**Git History** sources. Use the funnel icon above the Timeline view to show or hide sources if you
only want one of them.

- **One entry per save**, like VS Code's own Local History. Nothing is merged: grouping saves is a
  query the reader makes (see `history --net` below), not something the log decides.
- **Label**: the beginning of the paragraph that save changed.
- **Description**: lines added and removed by that save.
- **Icon**: a pencil for saves made from a VS Code editor; a terminal icon for writes that did not
  go through a VS Code editor (an agent running in a terminal, a script, Git checking out a branch,
  and so on).
- **Selecting an entry** opens a read-only comparison of the file's text before and after that
  save, in VS Code's normal diff editor.

Entries built from saves before a coverage gap render without a comparison, as noted above.

![Explorer Timeline showing a saved revision of the book fair guide](./images/file-timeline.png)

Select a save to compare its recorded contents with the previous version.

![Read-only comparison for a change to the book fair opening time](./images/timeline-tool-diff.png)

## The `second-glance history` and `show` commands

The same log is available from a terminal or an agent. It follows Git: every save is a node, and
the commands are queries over the nodes.

```bash
second-glance history                      # every save in the last 24h, newest first (git log)
second-glance history chapters/intro.tex   # one file
second-glance history --since 6h           # also accepts 45m, 2d, 13:00, or a date
second-glance history --since 13:00 --until 15:00
second-glance history -p                   # with each save's change (git log -p)
second-glance history -n 20                # newest 20 saves
second-glance show 3f2a9c1                 # one save (git show)
second-glance history --net                # combined change per file over the window (git diff A B)
second-glance history --json
```

Each `history` line gives a short save id, the time, the writer (`VS Code` or `outside`), the
file, lines added and removed, the lines of the *current* file the save went into, and the
opening words of that paragraph. Changes are word diffs for prose (LaTeX, Markdown) and unified
diffs for code. With `--net`:

- the net change over the window, from the first save in it to the last;
- a file created as a copy of another is reported as "created as a copy of X" instead of repeating
  the same content;
- an identical net change shared by several files is shown once instead of once per file;
- how many saves happened inside a VS Code editor versus how many were written from outside VS
  Code.

See [the main README](../README.md#pending-for-agents-the-second-glance-command) for installation
details of the `second-glance` launcher.

## Limits

- Only changed lines and a hash are kept — not full file snapshots — so the log cannot answer
  "what did this file look like a month ago" once an entry ages out.
- 30 days and 50 MB are hard caps; older entries are trimmed first.
- A save made while the extension was not recording, or while VS Code was closed, is invisible to
  the log. Replay across that gap needs a matching Local History snapshot; without one, the
  earlier entries are shown without a comparison.
- This is evidence only. It never calls Keep, Reject, Undo Keep, Restore, or any filesystem write,
  and Pending never reads it.

## Agent sessions

Second Glance History only knows what was saved, not which prompt or tool call produced it. To find
which Agent conversation touched a file, use a transcript tool such as `deja blame <file>`, which
already covers Claude Code, Codex, and other CLIs more broadly than this extension could on its
own.
