# Review Decision Correction and Editor Undo

Status: **implemented for the most recent hunk or single-file decision**.

## Fixed vocabulary

One term has one user-facing meaning. Legacy command IDs and internal method names may still use
`revert` or `accept` to avoid breaking integrations, but the review UI uses only these terms:

| Term | Exact effect | Writes workspace text? | Moves baseline? |
| --- | --- | ---: | ---: |
| **Keep** | Accept a Pending change into the review baseline | No | Yes, forward |
| **Reject** | Remove a Pending change by restoring baseline content | Yes | No |
| **Undo Keep** | Reverse the most recent Keep so its content is Pending again | No | Yes, backward |
| **Restore** | Put back content removed by the most recent Reject | Yes | No |
| **Editor Undo/Redo** | `Ctrl+Z`, `Ctrl+Y`, or `Ctrl+Shift+Z` changes editor text history | Usually | No |

`Undo` alone is never a synonym for Reject. `Revert` is reserved for source-control/history
language and legacy identifiers, not the review surface.

## Problem

The existing content actions are irreversible from Second Glance's UI:

- Keep advances the private baseline.
- Reject rewrites workspace content toward that baseline.

Users sometimes click either action accidentally and expect a short-lived way back. Git can
recover some cases, but requiring a commit/stage boundary defeats the local review workflow.

## Product decision

Provide one reversible **most recent review decision**, similar to a toast action, rather than a
stack, timeline, or checkpoint tree.

```mermaid
flowchart LR
    A["Baseline S / workspace B"] -->|"Keep"| B["Baseline B / workspace B"]
    B -->|"Undo Keep"| A
    A -->|"Reject"| C["Baseline S / workspace S"]
    C -->|"Restore"| A
```

The correction action appears only after a successful hunk or single-file review action:

- `Change kept · Undo Keep`
- `Change rejected · Restore`

Folder and workspace-wide actions are excluded from the first slice because partial success,
dirty files, and multiple persistence targets make a single correction label misleading.

The notification action is the fastest route. **Second Glance: Undo Last Review Decision** is
also available in the Command Palette if the notification was dismissed.

## Exact semantics

### Undo Keep

Store the file baseline immediately before and after Keep. Undo Keep is allowed only while:

- the authoritative baseline still equals the recorded post-Keep baseline;
- the file identity still refers to the same path state; and
- no newer review decision has replaced the correction slot.

It restores only the earlier baseline and persists it before reporting success. Workspace bytes
are unchanged, so the previously kept content becomes Pending again.

### Restore rejected change

Store the exact workspace state immediately before and after Reject, plus the unchanged baseline
identity. Restore is allowed only while:

- the authoritative baseline still equals the recorded baseline;
- current editor/disk content still equals the recorded post-Reject state; and
- the file is not dirty with a different human edit.

It restores the exact pre-Reject workspace state and saves it. The restored difference becomes
Pending again.

## Linear invalidation rules

- A new Keep or Reject replaces the prior correction slot.
- Starting, stopping, or resetting Recording clears the slot.
- Restart does not persist the slot in the first version.
- An unrelated external edit does not need eager bookkeeping; the correction preflight will fail
  safely and explain that the file changed afterward.
- Undoing Keep and then performing a new Reject creates a new linear history. There is no Redo of
  the old Keep.

## Editor Undo and Redo stay editor-owned

Second Glance does not register or intercept `Ctrl+Z`, `Ctrl+Y`, or `Ctrl+Shift+Z`. Those shortcuts
always operate on the focused editor's text transaction history. After an editor undo or redo,
Second Glance simply observes the resulting text and recomputes `baseline -> current text`:

- if the editor state equals the baseline, there is no Pending change;
- if it differs, the resulting forward or reverse difference is Pending;
- Keep cannot be reversed by editor undo because Keep does not edit workspace text;
- Reject may be present in an open editor's undo stack, but file creation/deletion, closed files,
  and external Agent writes do not provide one uniform editor transaction contract.

This is why **Undo Keep** and **Restore** are explicit review corrections rather than keyboard
aliases. They never replace ordinary editor undo/redo.

## Multi-round example

Let `S` be the last kept baseline. An unreviewed state `A` later becomes `B` before the user keeps
anything. The only Pending state is `S -> B`; `A` is not a durable decision.

1. Keep `B`: baseline becomes `B`.
2. Undo Keep: baseline returns to `S`, workspace remains `B`, so `S -> B` is Pending.
3. Reject: workspace returns to `S`, baseline remains `S`.

The extension must not resurrect `A`, because the user never kept it and Second Glance is not a
turn timeline. Any earlier, unrelated Keep already represented inside `S` remains preserved.

## Iteration matrix

| Sequence | Required result |
| --- | --- |
| Keep -> Undo Keep | workspace stays unchanged; the pre-Keep baseline returns |
| Keep -> human edit -> Undo Keep | the human edit stays; all latest text is compared with the earlier baseline |
| Keep A -> Keep B -> Undo Keep | only B is undone; A remains kept |
| Reject -> Restore | exact pre-Reject content returns as Pending |
| Reject -> human/external edit -> Restore | refuse as stale; never overwrite the newer edit |
| Keep -> editor Undo | baseline stays kept; the editor's previous text becomes a new Pending difference |
| Keep -> editor Undo -> Undo Keep | if both states now match, Pending naturally disappears |
| Reject -> editor Undo | if VS Code retained that transaction, rejected content returns as Pending |
| created file Reject -> Restore | Reject deletes it; Restore recreates its exact content |
| deleted file Reject -> Restore | Reject recreates baseline content; Restore deletes it again |
| folder/workspace batch action | clear the correction slot; partial success has no single safe correction |
| stop/start/reset/restart | clear the correction slot at the baseline boundary |

## Safety and implementation constraints

- Capture whole-file snapshots for the single correction slot; simplicity is safer than storing
  another patch coordinate system.
- Reuse the existing per-file mutation serialization and dirty/stale checks.
- Undo Keep reports success only after durable baseline persistence succeeds.
- Restore reports success only after the edited document or verified disk fallback is saved.
- A failed precondition leaves both baseline and workspace untouched.
- No SQLite, Git shadow repository, or persistent history is introduced.

## Verified tests

The core suite verifies baseline-only Undo Keep, workspace-only Restore, newer human edits after
Keep, stale human edits after Reject, created/deleted files, batch and Recording invalidation,
linear newest-decision ownership, earlier kept content, and persistence failure behavior. The
packaged Workbench suite performs Keep -> Undo Keep -> Keep and Reject -> Restore -> Reject while
checking WebView counts, disk content, CodeLens, and Pending convergence.

Restart exposes no correction action because this convenience slot is deliberately not persisted.
