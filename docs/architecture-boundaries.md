# Architecture Boundaries and Service Decision

Status: **independent in-extension Checkpoint core approved; no daemon approved**.

This document answers whether Second Glance should become a frontend/backend application. The short
answer is: separate responsibilities inside the extension now, but do not create a background
service until a demonstrated workflow requires one.

## 1. The product boundary

Current Pending is an editor-hosted review loop:

```mermaid
flowchart LR
    F["Workspace files"] --> H["VS Code host adapter"]
    B["Dirty editor status"] -->|"Reject safety only"| H
    H --> C["Review core"]
    C --> P["Pending projection"]
    P --> U["Tree, editor, and WebView UI"]
    U -->|"Keep decision"| C
    U -->|"Reject plan"| C
    C -->|"preconditioned write"| H
```

VS Code is not merely a frontend here. It owns presentation and write-safety facts that a generic
daemon cannot infer safely:

- whether an editor is dirty and a Reject must be blocked;
- the text-document save lifecycle that turns editor text into authoritative disk state;
- editor undo/redo, active-file, and visible-editor behavior;
- workspace folders, configuration, exclusions, and extension storage;
- decorations, CodeLens, commands, trees, diff editors, and WebViews.

Moving those responsibilities out of process would not make the implementation more portable. It
would reproduce VS Code semantics over IPC and add another source of races.

## 2. The useful separation

The long-term shape should be **core / host / UI**, not immediately **frontend / daemon**.

| Layer | Owns | Must not own |
| --- | --- | --- |
| Review core | baseline records, text states, diff/hunk identity, stale-operation preconditions, Keep/Reject plans, persistence DTOs | `vscode.*`, editors, WebViews, process lifecycle |
| VS Code host | disk snapshots, dirty-status safety checks, guarded writes, watchers, workspace scope, settings, storage | review policy duplicated in event handlers |
| UI projections | Pending tree, editor markers, CodeLens, WebView, commands and messages | authoritative baseline mutation |
| Optional history core | the observed-save activity log and its Timeline/CLI projections | current Pending or exact workspace state |
| Checkpoint core | private Shadow Git capture, verified records, read-only tree comparison | Pending baseline, Timeline evidence, project Git, workspace restore |

The repository already has pure seams for similarity, tree projection, file identity, review
annotation placement, and the typed host/Webview protocol (`diffSimilarity.ts`,
`diffTreeModel.ts`, `fileIdentity.ts`, `reviewAnnotations.ts`, and
`reviewWebviewProtocol.ts`). The review Webview compiles under TypeScript strict mode and its
anchor tests execute the production annotation module instead of a copied implementation.
`diffTracker.ts` still combines core state, persistence, watchers, VS Code documents, scope
discovery, reconciliation, and review mutations. This is a maintenance pressure, not permission
for a wholesale rewrite.

Extraction rule:

1. Extract a responsibility only when a Pending behavior slice or test needs that seam.
2. Preserve the existing public commands and lifecycle semantics.
3. Put deterministic logic under fast tests before moving orchestration.
4. Keep VS Code-specific correctness in the host adapter.
5. Do not move Timeline or Checkpoint state into Current Pending.

The next safe extractions, when their behavior is touched, are persisted-session encoding,
scope/ignore discovery policy, and Keep/Reject planning. Watcher ownership, dirty-status safety,
and serialized file mutation stay together in the VS Code host because splitting those state
transitions would obscure rather than reduce concurrency risk.

## 3. Why a daemon is deferred

A local service would add:

- installation, upgrade, startup, shutdown, and orphan-process behavior;
- IPC authentication, protocol versioning, cancellation, and reconnect behavior;
- cross-process locks for Keep, Reject, capture, restore, and retention;
- ownership rules when VS Code and the daemon both observe the same write;
- Windows background-process and path/permission support;
- a second crash-recovery boundary and more difficult Extension Host tests.

None of those costs improves today's active-VS-Code Pending workflow.

Create a service decision record only when at least one of these becomes a committed requirement:

1. capture exact states while every VS Code window is closed;
2. share one live history store across VS Code, another IDE, and a standalone browser;
3. expose a supported external CLI/API that queries or restores the same ledger;
4. coordinate multiple editor processes against one workspace;
5. isolate a measured history-import or retention workload that harms the Extension Host.

Even then, the service may own saved-disk Pending contracts. The VS Code extension remains the
authority for editor presentation and for refusing a local Reject while an editor has unsaved text.

## 4. Staged architecture plan

### Stage 0 - Current priority

- Keep Pending behavior and tests authoritative.
- Fix measured correctness or usability problems before history infrastructure.
- Do not restructure the runtime merely because `diffTracker.ts` is large.

### Stage 1 - Internal review seams

- Extract pure baseline/text-state records and persistence encoding when next touched.
- Extract Keep/Reject planning from VS Code execution, retaining current stale checks.
- Keep watcher, dirty-status safety, and file mutation in the VS Code host.

### Stage 2 - Read-only Second Glance History (observed-save log)

- **Implemented:** the extension appends one entry per save it observes while recording (changed
  lines plus a hash) to a bounded activity log capped at 30 days and 50 MB, independent of any
  Agent conversation history.
- The log is projected as a `Second Glance History` source in VS Code's own Timeline view and through
  the `second-glance history` CLI. Both reconstruct a before/after comparison by replaying the log
  backwards from the current saved file and verifying each step, so a coverage gap only removes a
  comparison rather than producing a wrong one.
- An earlier slice instead imported Claude Code/Codex JSONL conversation history (provider parsers,
  incremental byte cursors, a per-workspace evidence cache). It was removed: it added
  provider-specific parsing and cache-invalidation cost for a view most users never opened, and
  agent-session lookups are better served by an external transcript tool such as `deja blame`.
- Whole-file historical reconstruction and multi-root aggregation remain future read-only work.
- The measured in-process cost does not trigger a daemon or SQLite migration. Revisit only after a
  real workload demonstrates a problem.

### Stage 3 - Exact snapshot preview

- **Implemented first slice:** optional manual saved-disk checkpoint capture in an external private
  Shadow Git repository, verified records, centralized checkpoint list, current-workspace file
  comparison, and native read-only text diff.
- The slice has no automatic capture or write path and does not attach approximate Timeline nodes.
- Next measure storage, capture/compare latency, concurrent-writer refusal, and actual use before
  adding prompt-boundary adapters or Restore.

### Stage 4 - Service decision, if triggered

- Specify a versioned local protocol and single-writer ownership.
- Prove restart, concurrent-client, upgrade, and Windows behavior.
- Keep a direct in-extension mode unless the service is essential to the accepted workflow.

## 5. Reference lesson

Cline's newer SDK separates checkpoint hooks, diff, restore transactions, CLI/TUI, and VS Code
adapters, which is a useful modularity reference. It can do this because Cline owns the Agent run.
Roo Code, VS Code Chat Editing, Docker Agent, and Hermes Agent likewise receive privileged lifecycle
events from their own harnesses. Second Glance observes arbitrary editors and external Agents, so it
must retain a conservative Unknown path and cannot obtain the same guarantees merely by adopting a
backend process.

The decision is therefore deliberately asymmetric:

- make deterministic contracts portable;
- keep editor truth in the editor host;
- add an external service only for an external-service requirement.
