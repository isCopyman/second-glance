# Testing Strategy

The test suite is layered so failures identify the broken contract instead of merely
reporting that “the UI failed.” Slow layers are not part of every edit-test loop.

## Fast suite

`npm test` compiles once and runs the deterministic Node suites:

- core baseline, watcher, persistence, mutation, and race regressions;
- one-step review correction after Keep/Reject, including a newer human edit, created/deleted
  files, newest-decision ownership, Recording boundaries, batch invalidation, and persistence
  failure;
- mocked extension activation and command workflows;
- package contribution contracts: every public command is registered, internal-only commands are
  explicit, menu/keybinding/activation references resolve, and editor undo/redo keys stay free;
- Pending-panel statistics, latest-first sorting, folder grouping, and browser-renderable view data;
- Webview anchors, line similarity, and VS Code exclude matching.
- inline-review inset models, including deletion placement, counters, escaping, and conservative
  Unknown-baseline actions.
- the activity log behind Second Glance History and `second-glance history`: entries hold only the
  changed lines, a restored baseline is not logged as a change, editor saves are told apart from
  outside writes, backward replay is verified by hash and stops at an unobserved change, saves are
  placed in paragraphs of the current text, every save is its own step, and the `history` log,
  `-p`, `-n`, `--until`, `--net`, and `show <id>` queries return the expected saves and changes
  (`test/activity-history.test.mjs` and the regression suite). A VS Code Local History snapshot
  with the recorded hash bridges a gap, and one with a different hash does not. Retention
  trimming is not tested.
- in the Extension Host, two editor saves and one outside write show as three Second Glance History
  entries whose comparison texts match the file before and after each save.
- independent Shadow Git checkpoint capture, stable tree verification, ignored/untracked/create/
  delete/modify behavior, historical byte reads, restart metadata, current comparison, and proof
  that the project Git status is unchanged. The same suite serializes same-host captures, forces a
  two-window compare-and-swap conflict, rebuilds stale/corrupt JSON metadata from the verified Git
  commit chain, and confirms no successful checkpoint disappears.

Every public targeted command such as `npm run test:diff-tracker-regressions` compiles
first. The `:compiled` variants are internal building blocks for `npm test`; do not call
them after changing TypeScript unless a compile already succeeded.

The large core corpus can also be selected by behavioral contract without deleting or copying
cases: `npm run test:core:observation`, `:baseline`, `:persistence`, `:scope`, `:safety`, and
`:review`. Use the smallest affected contract during development, then run `npm test` before a
completed behavior commit. These selectors are execution layers over one shared harness; they are
not weaker substitutes for the complete suite.

## Extension Development Host

`npm run test:integration` uses Microsoft's `@vscode/test-cli` and
`@vscode/test-electron` to launch an isolated stable VS Code. It currently verifies:

- an explicitly authorized `editorInsets` host creates deletion and hunk surfaces for a real
  Pending edit, suppresses duplicate CodeLens, and removes the surfaces after Keep;
- a wrapped long-line block reports measured inset heights and falls back to CodeLens when its
  anchor would split a wrapped line;
- the side-by-side diff opens the real, editable working file on the right;
- legacy `virtushda.diff-tracker` storage is migrated into the renamed extension's empty storage;
- an externally rewritten file opens with exactly the disk content;
- Timeline replays observed saves and opens read-only comparisons without altering Pending;
- a real external disk edit, CodeLens discovery, hunk Keep, a second disk edit, hunk
  Reject, disk persistence, and Pending cleanup;
- a mixed workflow of external Agent edit, Keep, human editor save, Keep, then another
  external Agent edit with selective Reject and Keep;
- a 220-line edit with distant additions, modifications, deletion, insertion, and two
  identical-looking hunks, including selective review and final convergence.
- a three-file mixed workflow with same-name files in different directories, partial first-
  round review, a real human editor save, a second external Agent-style round, accumulated
  Pending changes, and independent baseline probes for every file.
- a three-file workflow where Agent, human, and Agent edit the same Pending region without an
  intermediate Keep, while other distant edits accumulate; selective Reject must still restore
  that region from the original rolling baseline without contaminating the other files.
- a real external create/delete lifecycle and a Windows external rename whose missing old-path
  watcher event is recovered by the explicit Pending-scope Rescan command.
- a real VS Code storage round trip that reconstructs simultaneous Modified, Created, and Deleted
  Pending files from the persisted rolling baseline.

The long mixed scenarios are lifecycle tests, not size benchmarks. They protect rolling
baseline ownership, repeated-hunk identity, and the rule that clean cached documents do
not override newer on-disk content when a recording round starts.

The fixture explicitly stops recording, clears restored extension state, writes its
declared baseline, and starts a new recording. This makes reruns deterministic even when
the previous run failed after persisting a session. The fixture uses the Default Light
Modern theme so later visual automation has consistent contrast.

The downloaded VS Code lives under `.vscode-test/` and is not installed into the user's
normal VS Code profile. VS Code 1.132 currently emits unrelated built-in AgentHost and
Mermaid proposal warnings on startup; the extension test still exits successfully.

## Workbench UI and packaging

`npm run test:ui` packages the current extension, installs it into an isolated light-theme
VS Code profile under `.vscode-test-ui/`, and drives the real Workbench with ExTester. It
currently verifies:

- one compact **Review Mode** editor-title entry instead of separate comparison buttons, and
  continued Webview command access. Contribution tests verify submenu membership/localization;
  native Electron popup menus are not queried as Selenium DOM elements;
- simultaneous Created, Modified, and Deleted labels in the centralized Activity Bar Pending panel;
- lazy file-to-hunk expansion in the Pending panel and opening the selected hunk in
  the packaged Webview review;
- opening, closing, and reopening the configured side-by-side diff;
- file-level Keep and Reject, including on-disk content and Pending-tree convergence;
- a partial batch Reject where an existing disk Pending is protected by a later unsaved human edit
  while a safe second file is restored; and
- the warning and completion notifications that explain that partial outcome;
- a packaged Split Original + WebView session that keeps one hunk, reverses that Keep, keeps it
  again, rejects another hunk, restores that rejected content, and rejects it again; WebView
  counts, editor CodeLens, disk content, and the Pending tree must converge throughout;
- the packaged toolbar exposes SVG icons, non-empty hover/accessibility labels, and mutually
  consistent Split/Unified pressed state.
- categorized Settings, separately exposed include and binary scope controls, all three language
  choices, Settings search, and the packaged Tracking Scope editor. Runtime language switching
  covers Settings, Pending, Checkpoints, CodeLens, Webview, and proposed-inline string
  projections. Full English/Chinese projections remain deterministic Extension Host coverage so
  one Workbench case cannot pollute the next by changing a global language setting. Workbench
  configuration-change checks write an ignored fixture-workspace setting instead of racing VS
  Code's asynchronous global-profile writer.
- an independent manual checkpoint capture, later saved-file modification, checkpoint-tree compare,
  and native read-only diff without rewriting the current file;

Failure screenshots and VS Code logs stay under `.vscode-test-ui/resources/`. This suite is
a slower UI/release layer and is not included in the normal `npm test` loop. It complements
rather than replaces Extension Host API tests. The packaged UI profile intentionally has no
Proposed API authorization and leaves `experimentalInlineReview` disabled. It verifies that the
installed VSIX still activates and provides its Webview/CodeLens fallback when VS Code withholds
`editorInsets`; the explicitly authorized Extension Host suite owns the real inset assertions.
ExTester invokes `vscode:prepublish` while packaging, so these commands intentionally do not run a
second redundant compile before `setup-and-run`.

2026-10-16 compact-menu validation: `npm test` passed and the VS Code 1.142.0 Extension Host
passed 11 scenarios. The packaged ExTester 1.131.0 run passed the new menu-entry/Webview case
and 8 other scenarios; its Split correction case timed out waiting for the “Keep undone”
notification (that case passed in the preceding two runs). The full UI suite is therefore not
claimed green. Earlier reruns also exposed stale editor-title elements and native-menu automation
limits; the menu test now checks the title entry and invokes the registered comparison command
without treating an Electron popup as browser DOM. Logs: `.vscode-test-ui/resources/screenshots/20261016T235505`.

VSIX packaging and an isolated install smoke run after the Workbench suite before a usable
artifact is handed off.

## Documentation capture

`npm run capture:docs` packages the current VSIX and runs a dedicated review scenario from
`fixtures/docs-workspace` in an isolated light-theme Workbench. The scenario creates six
distant hunks across a modified file, modifies a second file, creates one file, deletes one
file, and then exercises the dirty-editor conflict path.

The capture is also an executable UI check. It requires the packaged WebView to render all
six hunk action rows, verifies the `1 of 6` counter, clicks next and previous, and asserts
that the hunk buttons are exactly `Reject` and `Keep`. It then opens all six review modes:
Webview, Review Projection, Native Inline, Side-by-Side, Original, and Split Original+Webview. Split is invoked through
the same active-file command available from the Command Palette, so that command is tested as
well as photographed. It opens both native Diff Editor layouts, including the Git Working Tree-style
single-column inline form, and keeps the older read-only Review Projection as a distinct mode. It also creates a real manual Shadow Git checkpoint before the fixture edits,
expands its later file comparison, and captures the independent Workspace Checkpoints panel.

Raw screenshots are written under `.vscode-test-ui/resources/screenshots/<timestamp>/`.
`npm run capture:docs:promote` finds the newest run that holds every source it needs, validates each
crop against the source dimensions, and writes the fixed lossless crops under `docs/images/`. Only
the images the illustrated guides use are promoted; the capture still opens the other review
surfaces as an executable UI check.
Keeping capture and promotion as two commands leaves a visual-review gate before versioned
documentation changes. `npm run capture:docs:update` intentionally combines both steps when a
fully automatic refresh is wanted. Run this suite when review UI or documentation screenshots
change, not in the normal per-edit loop.

`npm run capture:docs:verify` is the fast documentation gate. It requires both illustrated guides to
reference images without repeating one, decodes every PNG referenced anywhere under `docs/`, and
rejects unreferenced PNGs in `docs/images/`. Run it after promotion and whenever a guide is
reorganized; it does not launch VS Code.

The review-mode images have a separate authorized capture boundary. `npm run capture:proposed`
temporarily merges `highbro.second-glance` into the isolated profile's `argv.json`, launches the
packaged VSIX so `editorInsets` is available, and walks one fixture file through all three review
modes. It asserts the Cursor style inset toolbar and deleted-line rows, the Word style
strikethrough decorations, a live draft preview over an unsaved edit, the Git style review tab's
`Keep Change` gutter action and `file (Review)` tab title, and the Settings tree's nested
`Git/Cursor/Word style display` groups. It restores the previous runtime arguments even if the run
fails. Inspect the raw `ours-11` … `ours-15` images, then run `npm run capture:proposed:promote`.
This does not weaken the normal Workbench suite's unauthorized fallback contract.

### Repeated editor text under ExTester

In an ExTester-launched VS Code every editor model is loaded with the file's text **twice**, while
disk, the extension and Pending all hold one copy. It was reproduced on 2026-10-17 with the
extension uninstalled, with a file opened by the VS Code CLI and no keystrokes at all, on VS Code
1.131.0 and 1.142.0, with ExTester's `--no-sandbox` flags and default settings removed, for files
inside and outside the opened workspace folder, and for a 10,319-line file that became exactly
20,637 lines. VS Code's own bundled Node runtime reads the same files correctly, and documents
served by a `TextDocumentContentProvider` (the review baseline side of the diff) are unaffected, so
it is the workbench's file-to-text-model path under this launcher, not the extension and not the
filesystem. Saving a repaired buffer does not help: VS Code re-reads the file as part of the save
and repeats it again.

The capture scripts therefore do two things. The fixture is long enough that the repeated copy stays
below the editor viewport, and `assertNoDuplicatedTextVisible` fails the capture if the highest
rendered line number ever reaches the on-disk line count. Where a screenshot needs a correct model
rather than a correct viewport — the review diff compares the whole document, and a draft preview
diffs the whole buffer — `removeRepeatedText` deletes the repeated tail and deliberately leaves the
buffer unsaved. Capture code must also avoid ExTester's `TextEditor.setText`/`getText`, which go
through the system clipboard and fail in this profile.

## Review latency benchmark

`npm run test:review-latency` runs `test/benchmarks/review-latency.bench.mjs` in the Extension Host
(label `latency`) against a synthetic guide with long paragraph lines. It prints one
`REVIEW-LATENCY` JSON line with external write → Pending, editor save → Pending, and draft preview
compute times (cold plus warm p50/p95/max) and Extension Host memory. It is not part of `npm test`.
A recent run measured external write → Pending p50 277 ms / p95 290 ms, save → Pending p50 22 ms /
p95 52 ms, and draft compute about 0.1 ms.

## Regression organization

The large regression corpus is intentionally not reduced during refactoring. Tests are grouped
by contract and execution cost rather than by deleting edge cases:

- pure modules directly test production similarity, exclude, and annotation functions;
- the core suite keeps persistence, unavailable-file, watcher, repeated-content, concurrency,
  partial-failure, rollback fault injection, and saved-disk-versus-unsaved-buffer boundary cases;
- Extension Host tests keep long, multi-round, human/Agent-mixed, multi-file, create/delete,
  rename-as-delete+create, rescan, and restart scenarios;
- Workbench tests keep user-visible commands, tree state, notifications, dirty protection, and
  packaged WebView behavior.

When a core responsibility is extracted from `Second Glance`, move its tests toward the production
module; do not replace lifecycle coverage with a few happy-path unit tests.

A larger scenario does not automatically replace a smaller one. Keep a small test when it owns a
distinct invariant, boundary, or failure message: CRLF normalization, a stale repeated hunk, one
failed persistence write, and one watcher race are easier to diagnose in isolation. Remove a small
test only when another test at the same layer asserts the same intermediate state and failure mode,
not merely because a long workflow happens to perform the same button click.

## Performance

`npm run test:rescan-performance` runs only the discovery benchmark, rather than first replaying
the complete core regression corpus. The current reference scenario enumerates and reads 2,000
small files; it completed
in 648 ms on the Windows development machine on 2026-08-07.

Run discovery benchmarks when
include/exclude discovery, binary prefiltering, or baseline storage changes, and before a
release. Record candidate count, content reads, retained baseline bytes, elapsed time, and
peak memory.
