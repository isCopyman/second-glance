# Development and Debugging Guide

This guide is the executable entry point for maintaining Second Glance. Product semantics live
in [Pending Lifecycle](pending-lifecycle.md); user motivations and workflows live in
[User Behavior Model](user-behavior-model.md). The observed-save log contract lives in
[Second Glance History](file-timeline.md).

## Local setup

```text
npm install
npm run compile
```

Open this repository in VS Code and press `F5` to launch an Extension Development Host. The
checked-in `.vscode/launch.json` is the normal interactive debugging path. Set breakpoints in
`src/` for the extension host and in `src/webview/` for review-page behavior. The generated
`webview/review-bundle.js` is a build artifact, not a source file to edit.

Use an isolated test workspace. Starting Recording establishes a real private baseline, so a
normal development workspace can otherwise accumulate unrelated Pending entries.

## Fast development loop

| Change | Minimum verification |
| --- | --- |
| Pure core or refactor | `npm test` |
| Commands, views, configuration, Extension Host events | `npm test` and `npm run test:integration` |
| Proposed inline rendering | `npm test`, then `npm run test:integration` with its explicit API authorization |
| Packaged Workbench or Webview behavior | `npm run test:ui` |
| Screenshot/documentation layout | `npm run capture:docs`, inspect, then `npm run capture:docs:promote` |
| Discovery or filtering performance | `npm run test:rescan-performance` |

The large-workspace benchmark is intentionally separate. Do not run it for unrelated wording,
layout, or review-action changes.

## What each test layer proves

```mermaid
flowchart LR
    A["Fast Node regressions"] --> B["Real Extension Host"]
    B --> C["Packaged Workbench UI"]
    C --> D["Isolated VSIX smoke test"]
    A -. "baseline, hunk identity, persistence" .-> A
    B -. "real files, editors, saves, multiple rounds" .-> B
    C -. "tree, Webview, buttons, notifications" .-> C
```

- Fast regressions inject file, editor, persistence, and race conditions deterministically.
- Extension Host tests use real VS Code document and file APIs in `.vscode-test/`.
- Workbench tests package and install the VSIX into `.vscode-test-ui/`; they never install it in
  the user's normal VS Code profile.
- Documentation capture drives the packaged extension and produces only project-owned images.

See [Testing Strategy](testing.md) for the complete scenario inventory and known VS Code test-host
warnings.

The Proposed API review surface has a separate contract in
[Experimental Inline Review](proposed-inline-review.md). The packaged ExTester profile is
deliberately unauthorized and keeps `experimentalInlineReview` disabled: it proves that an
installed VSIX still activates and provides the Webview/CodeLens fallback when VS Code withholds
`editorInsets`. The Extension Host launch explicitly passes
`--enable-proposed-api=highbro.second-glance` and separately asserts the real inset lifecycle.

## Debugging by symptom

| Symptom | First boundary to inspect |
| --- | --- |
| Missing or stale Pending file | watcher/document event, then bounded reconciliation and manual Rescan |
| Wrong Created/Modified/Deleted state | baseline membership and unknown provenance in `Second Glance` |
| Keep succeeds but returns after restart | durable state write and baseline rollback-on-failure path |
| Reject targets the wrong text | hunk identity/context precondition; do not weaken stale rejection |
| Tree and editor disagree | Pending event projection and provider refresh |
| Webview says “Loading diff…” | Webview snapshot delivery, CSP bundle loading, and panel message binding |
| Settings change is invisible | `package.json` contribution, localized settings definition, configuration refresh |
| Second Glance History entry is missing or stale | whether recording was on when the save happened, the activity log's 30-day/50 MB retention, then the backwards replay from disk |

Persistent session state is stored under the Extension Host's workspace storage, not in the
repository. The verified state is `session-state.json`; `.previous` and `.tmp` are recovery
candidates. Never diagnose a restore problem by silently deleting these files first—capture the
warning and corrupt candidate so the recovery contract can be reproduced.

## Settings development

The native setting schema remains in `package.json`. The sidebar projection and search catalog
live in `src/settingsTreeView.ts`; bilingual copy lives in `src/uiLocalization.ts`. Every sidebar
boolean must correspond to a registered `secondGlance.*` property. Range/list settings should be
represented as explicit actions rather than pretending to be toggles.

Runtime extension-owned copy belongs in `src/uiLocalization.ts`. Host views read it directly;
Webviews and proposed editor insets receive a typed plain-string projection so browser bundles and
pure rendering models do not import `vscode`. A language change must refresh cached CodeLens and
inset projections as well as TreeView/Webview titles and content. Do not duplicate Chinese/English
conditionals inside feature modules.

Static `package.json` contributions cannot react to `secondGlance.uiLanguage` at runtime. Command
Palette labels and VS Code-owned menu tooltips therefore follow the VS Code display locale; do not
pretend the extension setting can rewrite them after activation.

## Change discipline

Implement one behavior slice, add the smallest regression that proves it, run its required test
layer, and commit it with a Conventional Commit subject. Stage explicit files. Preserve the
behavioral invariants in `AGENTS.md`, especially that Keep changes only the review baseline and
Reject writes only after a current-state precondition succeeds.

## Review invariants

- Compare the rolling private baseline with saved files regardless of who made the edits.
- Install watchers before collecting the initial scope and replay changes observed during discovery.
- Apply includes and exclusions before reading file contents and limit background reconciliation to known paths.
- Discard scans when recording stops, a new generation starts or tracking settings change.
- Compare Windows paths by normalized case while preserving the original spelling for display.
- Treat inaccessible files and first sightings during a rescan as unknown until their baseline is established.
- Represent a rename as separate old and new paths and never infer permission to delete from a missing watcher event.
- Match a review action to the current block and stop on ambiguous identity, changed content or an unexpected editor version.
- Keep advances the saved baseline without rewriting the working file.
- Report batch Keep success only after persistence succeeds and retain the prior baseline on failure.
- Batch Reject checks each file independently and reports successful, skipped and failed paths.
- Restore a deleted file only while its path is still absent.
- Keep draft counts out of Pending and verify the draft version before either decision.
- Draft Keep saves first and draft Reject makes one undoable buffer edit.
- Reserve the editor's undo and redo shortcuts for text history.
- Use Keep and Reject consistently and expose review decision reversal separately.
- Keep comment text and anchors outside the document and skip malformed threads independently.
- Show old text in full or offer an explicit way to reveal it.
- Limit red insets to twelve per editor and rotate them on navigation or explicit reveal while leaving ordinary scrolling stable.
- Use text controls for wrapped anchors that cannot safely host an inset.
- Keep expensive workspace discovery off the typing path and benchmark long lines using synthetic text.
- Write baseline objects before rotating the verified index and retain the previous index for recovery.
- Keep the CLI baseline reader read-only and apply the extension's recorded scope.
- Record individual saves as read-only Timeline evidence and stop replay at gaps unless a verified snapshot bridges them.
- Keep transcript attribution optional and independent of review eligibility.
- Capture checkpoints from saved disk state in a separate repository outside the workspace without touching project Git state.
- Keep checkpoints read-only until all [restore prerequisites](workspace-checkpoints.md) are met.
- Keep probes, local reports and test profiles out of the distributable package.
