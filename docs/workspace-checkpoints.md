# Workspace Checkpoints

Workspace Checkpoints are an optional, independent feature for bookmarking a verified saved-disk
state of one workspace folder. They are intentionally separate from Current Pending and File
Timeline.

## What the first slice does

1. Enable **Workspace checkpoints** in Second Glance Settings. The sidebar shows the
   Workspace Checkpoints view only while this setting is on.
2. Save or discard every dirty editor in the workspace.
3. Select **Create Workspace Checkpoint** and give the state a label.
4. Later, expand that checkpoint. Its children show files that differ from the current saved
   workspace, including added, modified, and deleted paths.
5. Select a text file to open a native VS Code diff between the checkpoint bytes and the current
   saved file.

![独立 Workspace Checkpoints 面板按检查点列出相对当前工作区的文件变化](./images/workspace-checkpoints.png)

上图由当前 VSIX 的隔离 Workbench 自动生成：`Before Agent edits` 是修改前的稳定磁盘
checkpoint，展开后显示它与当前工作区之间的新增、修改和删除路径及行数。绿色图标与
`🟢 +N` 表示新增，红色图标与 `🔴 -N` 表示删除，橙色图标表示修改，紫色书签表示保存的
checkpoint。该面板没有 Keep/Reject，也不会改变右侧 Pending。

This slice is read-only after capture. It deliberately has no Restore, Return, branch, automatic
prompt boundary, hook, daemon, or retention command yet.

Checkpoint contents remain authoritative even if their small `checkpoints.json` index is stale or
damaged. On refresh, Second Glance compares that index with the private checkpoint ref and
rebuilds missing metadata from the verified commit chain. Captures in one extension host are
serialized; if another VS Code window advances the same ref concurrently, compare-and-swap rejects
the stale writer with an explicit retry message instead of losing a successful checkpoint.

## Three independent state models

```mermaid
flowchart LR
    W["Current saved workspace"] --> P["Pending<br/>review baseline ↔ current"]
    H["Observed saves"] --> T["Timeline<br/>Second Glance History"]
    W --> C["Checkpoint<br/>verified saved-disk tree"]
    C -. "future optional reference" .-> T
    C --> D["Read-only compare"]
```

| Feature | Answers | Storage | Can change workspace now? |
| --- | --- | --- | :---: |
| Pending | What still differs from the last Keep? | rolling private text baseline | Reject only |
| Timeline | When was this file last saved, and by what kind of writer? | bounded observed-save log | No |
| Checkpoint | What did captured saved files contain at this bookmark? | private Shadow Git | No |

Keep does not create or move a checkpoint. Creating or comparing a checkpoint does not advance the
Pending baseline, clear Pending, or rewrite Timeline. That independence is the main correctness
boundary, not an implementation inconvenience.

## Why only Checkpoint uses Shadow Git

Shadow Git already supplies content-addressed blobs, trees, diffs, commit ancestry, and structural
sharing. Its repository lives under VS Code extension storage and uses a temporary private index.
It never stages files in the project repository, moves the project HEAD, creates a project branch,
or writes project files. A regression test initializes a normal project Git repository and verifies
that checkpoint capture/compare leave its status unchanged.

Pending should not move to Git because per-hunk Keep can create a synthetic rolling review baseline
that is not a real project commit. Timeline should not move to Git because the observed-save log is
metadata, not a file tree. Making all three use one storage engine would couple unrelated
lifecycles without improving their user behavior.

## Capture policy and exactness

The current policy is named `git-visible-disk-v1`:

- one workspace folder;
- saved disk bytes only;
- dirty VS Code buffers block capture;
- non-ignored workspace paths visible to the private Git scan, including untracked files;
- `.git` internals are never captured;
- two consecutive scans must produce the same tree, otherwise one final retry is made and capture
  fails if tools keep writing;
- the resulting commit is read back and its tree hash must match before it is marked verified.

“Workspace checkpoint” therefore means **the captured saved-disk scope**, not every process state,
unsaved buffer, project-external file, permission bit, ACL, or conversation context. The current
implementation does not import the project's `.git/info/exclude` explicitly, and multi-root,
remote, submodule, symlink, and large binary policies still need dedicated validation.

## Performance model

There is no watcher, daemon, or periodic checkpoint scan. Work occurs only when the user creates a
checkpoint or expands one to compare it with the current workspace. Capture uses two stable scans;
unchanged content is reused by Git's object store rather than copied per checkpoint. Compare uses a
temporary private index and writes no project state.

The full workspace benchmark remains separate from the normal fast suite. Before automatic prompt
checkpoints are considered, measure capture latency, files and bytes scanned, new object bytes,
compare latency, and concurrent-writer failure on the real workspace.

## Restore gate

Restore is not a matter of calling `git checkout`. Before it can be exposed, the implementation
must provide all of the following:

1. a durable and verified safety checkpoint of the pre-restore captured workspace;
2. a clear create/modify/delete plan constrained by the checkpoint's capture policy;
3. blocking of dirty buffers and detection of external writers;
4. a recovery journal for partial failure or extension crash;
5. temporary writes and safe per-file replacement rather than project-Git checkout;
6. a complete post-restore scan proving the captured scope equals the target;
7. a named **Restore to pre-operation state**, not an ambiguous “Return Latest”;
8. Pending recalculation against its unchanged review baseline, so restored bytes appear as ordinary
   Pending changes.

For the rules shared with Pending and Timeline, see [Development](development.md#review-invariants).
