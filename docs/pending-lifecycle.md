# Pending Lifecycle

This document defines the verified Pending model. It is the product contract for future
implementation and test changes.

## Core model

Pending is the difference between two states:

- **Review baseline**: the last state accepted by Second Glance.
- **Current workspace**: the latest saved state on disk.

The baseline rolls forward. Keep changes the baseline; Reject changes the workspace. Neither
operation creates a Git commit or changes the Git index.

Second Glance intentionally treats human, Agent, formatter, shell, and unknown writes alike.
Attribution and Timeline evidence may be added later, but they must never decide whether
current Pending content is safe to Keep or Reject.

## Recording lifecycle

1. Recording starts and captures the configured text-file scope as the review baseline.
2. File-system events and saved-editor events recompute Pending against that baseline.
3. Keep advances the affected baseline content and removes the accepted Pending difference.
4. Reject restores baseline content only after checking that the observed current state is
   still applicable.
5. Stop in the Pending menu preserves the last complete baseline. **Resume from saved baseline**
   restarts watchers and rescans the configured scope against it. Existing Pending stays pending
   and saved edits, creations and deletions made during the pause enter review. Start Recording
   uses this same path when a baseline exists. **Start fresh from now** explicitly replaces it
   with current saved files and clears Pending.
6. Reset Review Baseline performs the same global acceptance while recording and requires an
   explicit confirmation by default.

On a workspace with no saved Second Glance session, **Auto-start Recording** decides whether this
first baseline is established during activation. A restored session preserves its saved Running
or Stopped state. In particular, reopening a manually stopped session never builds a new baseline
or silently absorbs edits made while stopped.

The normal watcher path is incremental. Periodic reconciliation is deliberately bounded to
known paths. **Rescan Pending Scope** is the explicit whole-scope recovery operation for missed
creates, deletes, edits, and directory moves.

## File states

The Pending tree exposes four conservative states:

- **Created**: the path was confirmed missing from the baseline and exists now.
- **Modified**: the path existed in the baseline and its current text differs.
- **Deleted**: the path existed in the baseline and is currently absent.
- **Unknown**: a difference is observable but the previous path state is not trustworthy.

Unknown content can be kept to establish a baseline. It cannot be destructively undone.
Resume and manual rescan can discover paths that were previously ignored. Without a confirmed
creation, their text appears as Unknown. Reject File and Reject All leave those files on disk,
including after a restart.

## Keep and Reject

### Hunk and file operations

Hunk operations use stable identities and current context. If repeated text or intervening
edits make a hunk ambiguous or stale, the action is rejected instead of moving to a similar
location. File Keep accepts the current file state. File Reject restores the known baseline.

Unsaved editor text is never part of Pending. It enters Pending only after save. While an open
editor is dirty and no longer matches the tracked disk state, VS Code hides stale inline controls
and blocks Reject so the extension cannot overwrite unsaved human work. A clean editor may use a
checked disk fallback when the real Workbench cannot complete its edit/save path; the fallback
writes only while disk content still equals the expected current content.

Session restore, review-decision correction, watcher reconciliation, and future external clients
all use disk as the authoritative current state. Clean or dirty cached editor projections cannot
silently replace that state.

### Batch operations

Batch Keep computes the complete replacement baseline first and reports success only after it
is durably persisted. A persistence failure leaves the previous baseline authoritative.

Batch Reject is best effort per file. Conflicting, unknown, or busy files are skipped; safe files
continue. Successful, skipped, and failed counts are shown to the user. The product does not
promise cross-file all-or-nothing workspace rollback.

## Create, delete, and rename

- Reject Created removes the path only while it still represents the observed created file.
- Reject Deleted recreates baseline content only while the path remains absent.
- Create then delete converges to no Pending when it returns to the baseline state.
- Delete then recreate at the same path is compared with the original baseline.
- Rename is **Deleted old path + Created new path**. No fuzzy or semantic identity is inferred.

VS Code can omit one side of an external rename event. Rescan recovers a missing known path and
discovers the new in-scope path; the UI still presents two independent review operations.

## Persistence and recovery

The private state uses a checksummed schema and three files in extension workspace storage:

- authoritative `session-state.json`;
- replacement `session-state.json.tmp`;
- known-good `session-state.json.previous`.

Writes validate a complete temporary state, move the prior primary to `.previous`, and then
promote the temporary state without an overwrite rename. Restore tries the
authoritative state, then the previous state, then an interrupted temporary candidate. Recovery
is visible. If no verified state exists, recording does not silently accept the current
workspace as a new baseline.

## Scope and non-goals

Tracking respects the configured positive scope and ignore rules, including `.gitignore` when
enabled. Known binary and oversized files are filtered before content reads. Ignored files are
not Pending merely because Git tracks or ignores them differently.

The Pending MVP does not provide Agent/session attribution, prompt history, Timeline,
checkpoint navigation, semantic rename identity, a daemon, or a replacement for Git. Git
remains the durable history and collaboration layer.

The content actions in this document are **Keep** and **Reject**. **Undo Last Review Decision**
is available from the sidebar and Command Palette. Second Glance leaves editor undo/redo
shortcuts untouched. Reversing an accidental Keep or Reject is a
separate one-step review-decision correction described in
[Review Decision Undo Design](review-decision-undo-design.md). It applies only to the most recent
hunk or single-file decision; batch operations and restart do not retain a correction slot.
