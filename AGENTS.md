# Second Glance Development Instructions

## Product boundary

Second Glance is a VS Code review layer for workspace edits. Its primary job is:

1. capture a rolling review baseline;
2. show every later observable text change as Pending;
3. let the user Keep or Reject a file or hunk safely;
4. advance the private baseline when changes are kept.

Git remains the durable project history. Current Pending does not implement a second version-control
system. Workspace Checkpoints are a separate, optional feature domain backed by a private Shadow
Git repository outside the workspace; they must never reuse or move the project's Git index,
branches, or HEAD.

## Implementation priority

1. Protect and improve Current Pending correctness, review ergonomics, and real-workspace behavior.
2. Keep Timeline read-only. It is the log of saves the extension observed (shown as Second Glance
   History in VS Code's Timeline view and by `second-glance history`); it may explain a checkpoint
   but cannot make a historical state restorable. Agent transcripts are left to tools such as deja.
3. Build Checkpoint as independent read-only vertical slices: manual saved-disk capture, list,
   preview, and compare. Do not add Restore until safety capture, dirty-buffer blocking, concurrent
   writer detection, recovery journal, final verification, and retention are implemented and tested.
4. Do not introduce a daemon or network-style frontend/backend split merely to prepare for those
   optional features. First separate pure review/history contracts from the VS Code host and UI.

Pending and Timeline must not migrate to Shadow Git. Timeline and Checkpoint may share a
chronological UI through an optional exact checkpoint reference.
Approximate Timeline evidence must remain read-only and must never become restorable implicitly.

## Behavioral invariants

- Pending is actor-agnostic. Human, agent, formatter, and unknown external edits are
  reviewable by default.
- Pending compares the review baseline with saved disk state. Unsaved editor buffers do not
  become Pending or baseline content; they enter Pending only after save.
- Keep updates only the private review baseline. It must not rewrite the working file.
- Reject may write the working file only after checking that the action still applies to
  the current content. Ambiguous or stale operations stop without partial writes.
- Visible editors may render a live draft preview of baseline versus buffer while typing. It
  must not change the baseline, Pending tree, or counts. On a draft, Reject edits only the buffer
  (one undoable edit, no disk write) and Keep saves the buffer first, then keeps from the saved
  state, so the baseline only ever takes saved content (see `docs/development.md#review-invariants`). Both refuse if the buffer changed after the draft was shown.
- VS Code dirty-editor awareness is a host safety guard only. It may hide stale controls or block
  Reject, but must not make unsaved text authoritative Pending state.
- Unknown provenance must never make a pre-existing file destructively revertible.
- Startup discovery respects configured include rules, `.gitignore`, VS Code excludes,
  built-in excludes, and extension-specific excludes.
- After baseline initialization, normal processing is incremental. A bounded audit may
  revisit known baseline members, but it must not crawl the workspace to invent members.
- Agent/session/turn information is optional metadata. Missing attribution must not make
  Pending, Keep, or Reject unavailable.
- In text editors, `Ctrl+Z`, `Ctrl+Y`, and `Ctrl+Shift+Z` always belong to VS Code text history.
  Only the focused All Pending Changes webview handles `Ctrl+Z` locally to undo the last
  review decision. Never contribute a global or editor shortcut for it.

## Integration policy

- `virtushda/DiffTracker` is the implementation base and correctness reference.
- `philau2512/DiffTracker` is a UI reference. Port individual behavior with tests; do not
  merge its orchestrator wholesale.
- `bravos2k5/DiffTracker` is the public-extension-API reference.
- Keep review state local and incremental. Keep transcript attribution outside Pending.
- `molon/hunkwise` is an optional `editorInsets` experiment, not an MVP dependency.

## Development workflow

- Build one executable vertical slice at a time.
- Add the smallest relevant regression test before or with each behavior change.
- Run `npm test` before committing a behavior slice.
- Run UI or Extension Host tests when contributions, views, commands, or review actions
  change. Package and smoke-test the VSIX before a usable handoff.
- Commit every completed and tested slice with a Conventional Commit subject.
- Stage explicit paths. Do not use `git add .`.
- Use `apply_patch` for source and documentation edits.
- Do not push, publish, or install into the user's normal VS Code profile without an
  explicit request.
- Prefer readable code over speculative abstraction and defensive fallback chains.

## Performance testing

- Keep large-workspace benchmarks separate from the fast per-change suite.
- Run them for discovery/filtering changes and before releases, not for unrelated UI
  edits.
- Report file count, bytes read, baseline bytes retained, elapsed time, and peak memory
  when evaluating workspace discovery.
