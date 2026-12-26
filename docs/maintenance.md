# Maintenance Boundaries and Audit Decisions

This document records which mechanisms are product contracts, which are compatibility layers,
and which review findings led to code changes. It exists to prevent future cleanup from silently
weakening Pending safety or reintroducing speculative complexity.

## Product center

The product has three deliberately different state domains:

```text
verified review baseline + current workspace -> authoritative Current Pending
observed-save activity log                     -> read-only File Timeline
saved workspace bytes + private Shadow Git     -> exact manual Workspace Checkpoints
```

Every review view consumes the first projection. Timeline evidence may explain a change but never
owns Keep/Reject, and approximate history cannot become restorable. Checkpoints capture exact saved
disk state independently of Pending, Timeline, and the project's Git repository. Actor attribution,
prompt-triggered checkpoints, checkpoint Restore, and a daemon remain future work rather than hidden
assumptions in the current implementation. Git remains the durable, shareable project history.

## Current module boundaries

| Module | Responsibility |
| --- | --- |
| `Second Glance` | baseline membership, file observation, Pending projection, Keep/Reject coordination |
| `diffSimilarity` | pure deleted/added line pairing used by production hunk display and direct tests |
| `WebviewDiffPanel` | VS Code host lifecycle, CSP, messages, and snapshot delivery |
| `webview/review-entry` | typed browser UI, rendering, navigation, and review actions |
| view/providers | tree, virtual documents, decorations, hover, CodeLens, and status presentation |
| `uiLocalization` | one English/Chinese catalog and language resolution for extension-owned runtime UI surfaces |
| `SettingsTreeDataProvider` | categorized, searchable projection of registered settings |
| `WatchExcludePanel` | Tracking Scope editor for positive include and custom exclude patterns |
| `activityTimeline` | bounded, append-only observed-save log (changed lines plus a hash), projected as a read-only Timeline/CLI source |
| `ShadowGitCheckpointStore` | exact manual saved-disk capture and comparison outside project Git |
| Timeline/checkpoint tree providers | chronological evidence and exact-checkpoint presentation only |

The generated `webview/review-bundle.js` is ignored by Git and rebuilt for compile/package. The
TypeScript source is the reviewable artifact; Webview code no longer lives inside an unchecked
HTML template and CSP scripts use a nonce.

## Audit decisions

| Finding | Decision | Reason |
| --- | --- | --- |
| CodeLens speculative prewarming | Removed | No benchmark justified eagerly invoking our own provider; VS Code's pull model is sufficient until measured otherwise. |
| Similarity algorithm buried in the main class | Extracted | The behavior improves modified-line presentation, but tests must call production code. |
| Unsaved editor tracking and automation sessions | Removed | Pending now has one portable current-state rule: saved disk bytes. VS Code retains dirty-editor safety, but unsaved text and tagged editor sessions do not enter Pending before save. |
| Webview application embedded in a template string | Extracted and typed | This was the highest maintenance risk: no normal type checking, linting, or secure external script policy. |
| Six opening modes | Retained | They are user-visible presentations over one Pending model, not six state machines. Native Inline and Side-by-Side share VS Code's Diff Editor; Split and Original directly support edit-while-reviewing. |
| SHA-256 plus recoverable state files | Retained | The baseline is not a disposable cache. Losing it silently keeps every unreviewed change and removes safe Reject. Corruption recovery is tested. |
| Keep batch rollback after persistence failure | Retained | A successful Keep must mean the new baseline is durable. Reporting success only in memory would make Pending reappear after restart. |
| Bounded reconciliation beside the watcher | Retained | Individual watcher events can be missed without a watcher-level failure signal. The audit only revisits known members with fixed per-cycle budgets; full workspace discovery remains explicit. |
| VS Code exclude matcher | Retained for now | VS Code glob semantics are not Gitignore semantics. Replacing it with the existing `ignore` dependency would be a behavior change; replacement requires differential tests against VS Code patterns. |
| Webview overview ruler | Retained | Long, distant, multi-hunk review is a target workflow. The ruler and numbered hunk controls provide different navigation scales. |
| `Show Diffs` command | Removed | It only refreshed already reactive decorations and then claimed work had been applied. |
| Language-specific strings inside feature modules | Rejected | Runtime UI uses one typed catalog; Webviews/insets receive typed projections, while static VS Code contributions follow the host display locale. |
| Auto/manual Recording as ordinary toggles | Split by frequency | Start/Stop remains a prominent workflow action; only initial auto-start is a persisted setting. |
| Review-action history stack | Rejected | One in-memory correction slot covers accidental Keep/Reject without becoming Timeline or source control. |
| Overwrite rename for persisted state | Removed | Real Windows VS Code storage can lose the fixed temporary source during overwrite replacement; two non-overwrite moves preserve recoverable candidates. |

## Testing policy

Refactoring changes ownership, not coverage. Long files, repeated hunks, multi-round human/Agent
mixes, multiple files, external create/delete, rename degradation, dirty editors, stale operations,
watcher reconciliation, corrupted persistence, and partial batch failures remain protected.

Fast suites run per slice. Real Extension Host, Workbench, documentation capture, packaging, and
large-workspace benchmarks run when their corresponding boundary changes. See
[Testing Strategy](testing.md).

## Documentation images

All guide images must come from the current packaged extension and `fixtures/docs-workspace`.
Do not paste upstream screenshots into product documentation.

1. `npm run capture:docs` builds, packages, installs in an isolated profile, executes the scenario,
   asserts the current review controls, and writes raw 3441x1368 screenshots.
2. Visually inspect the newest timestamped directory under `.vscode-test-ui/resources/screenshots/`.
3. `npm run capture:docs:promote` performs only deterministic, lossless crops and updates
   `docs/images/`.
4. `npm run capture:docs:verify` decodes every guide image, rejects missing or duplicate references,
   and reports PNGs that are no longer used by the illustrated guide.

If the Workbench layout intentionally changes, update crop coordinates and inspect every promoted
image in the same commit.

The experimental editor-inset screenshot is maintained independently because it requires explicit
runtime authorization. Use `npm run capture:proposed`, inspect the raw
`ours-11-proposed-inline-review.png`, then use `npm run capture:proposed:promote`. The wrapper must
continue restoring any pre-existing isolated-profile `argv.json`; never add Proposed API
authorization to the ordinary packaged Workbench capture.
