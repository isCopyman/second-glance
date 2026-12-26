# User Behavior Model

This document explains why the product behaves as it does. It complements the implementation
contract in [Pending Lifecycle](pending-lifecycle.md) and should be the source for future user
manuals, onboarding copy, and review-action design.

## Primary user need

The target user alternates between Agent edits, close reading, direct human edits, and another
Agent pass without staging or committing every round. Their immediate question is not “who owns
each byte?” but:

> What is still different from the last state I consciously reviewed, and can I keep or reject
> each meaningful part without disturbing the rest?

Therefore Pending is actor-agnostic and cumulative. It includes saved human edits, Agent edits,
formatters, scripts, and unknown external writers. Attribution may explain a change later, but it
cannot be required for review correctness.

## Main workflow

```mermaid
stateDiagram-v2
    [*] --> Baseline: Recording starts
    Baseline --> Pending: Any observable in-scope edit
    Pending --> Pending: More human or Agent edits
    Pending --> Baseline: Keep all remaining differences
    Pending --> PartiallyReviewed: Keep or Reject one hunk
    PartiallyReviewed --> PartiallyReviewed: More review or new edits
    PartiallyReviewed --> Baseline: No Pending difference remains
```

The user can review immediately after every prompt or allow several rounds to accumulate. In the
second case, Second Glance shows the net difference from the last kept baseline; it does not
reconstruct a fictional sequence of turns.

## Annotation handoff workflow

When the user edits prose/code or adds inline annotations for the next Agent pass, the clearest
workflow is:

1. Finish the annotations or direct edits.
2. Keep the current file, selected hunks, or all intended handoff files.
3. Ask the Agent to inspect and implement those annotations.
4. Review the new Pending difference against that handoff baseline.

This makes annotation deletion, requested implementation changes, and unrelated edits visible in
one focused diff. It does not prove that the Agent semantically understood the annotation, but it
removes the need to compare the entire file from memory or stage it with Git first.

A separate VS Code comment thread is not equivalent. Unless an integration explicitly exports it,
an external Agent cannot see sidecar editor comments. Building that feature would require anchored
range persistence, resolved state, and an Agent delivery bridge, so it is deferred until direct
file annotations show a concrete limitation.

## Expected behaviors

| Situation | Product behavior | User value |
| --- | --- | --- |
| Agent changes several files | Every eligible text change enters Pending | Other files cannot be changed invisibly |
| Human edits an already Pending area | Recompute the net Pending difference | No competing “human” and “Agent” copies |
| Two rounds touch the same lines | Show the latest net result against baseline | Obsolete intermediate hunks are not actionable |
| User keeps one hunk | Advance only that part of the baseline | Remaining hunks stay reviewable |
| User rejects one hunk | Restore only that baseline content | Kept and unrelated work stays intact |
| Tool changes files while the extension is unavailable | Rescan recovers the current net state | Missing history does not corrupt current review |
| File moves | Show Deleted old path + Created new path | Safe, understandable operations without fuzzy identity |
| Current text no longer matches an action | Refuse the stale action | Never apply a plausible patch to the wrong place |

## Scope configuration behavior

Tracking is intentionally configurable because generated files, PDFs, archives, environments,
and large dependency trees should not become Pending. The user should be able to answer two
questions from the Settings sidebar:

1. Which positive file patterns are eligible?
2. Which ignore and binary filters can exclude them?

The Tracking Scope editor therefore separates positive `trackInclude` patterns from custom
`watchExclude` patterns. Enabled `.gitignore`, built-in, Unity, VS Code exclude, binary, and size
filters remain separately visible. “Watch ignore” is not the product concept; the scope applies
to baseline membership, observation, reconciliation, and Rescan.

Current Recording state is a high-frequency control, so Start/Stop stays in the main Pending
view. **Auto-start Recording** is a lower-frequency preference under Change Detection. It starts
only when a workspace has no saved Second Glance session; reopening a manually stopped session
does not silently build a new baseline and accept edits made while stopped.

## Review-decision correction and editor history

Review actions and editor history are separate. `Ctrl+Z`, `Ctrl+Y`, and `Ctrl+Shift+Z` always
belong to the focused editor and are never intercepted by Second Glance. Their resulting text is
simply compared with the current baseline like any other human edit.

A distinct need appears after the user clicks Keep or Reject by mistake: correct the most recent
review decision.

These operations must use distinct language:

- **Undo Keep**: move the review baseline back to immediately before that Keep; do not rewrite the
  workspace. The content becomes Pending again.
- **Restore Rejected Change**: put back the exact workspace content removed by the most recent
  Reject; do not move the baseline. The restored content becomes Pending again.

This is a short correction window, not Timeline or version history. The detailed requirements
and invalidation rules are in [Review Decision Undo Design](review-decision-undo-design.md).

## Non-goals derived from user behavior

- Do not require Git staging for every review round.
- Do not invent byte-level human/Agent attribution from timing alone.
- Do not preserve every obsolete hunk as an actionable Pending item.
- Do not turn one-step correction into a hidden source-control system.
- Do not let a convenience undo overwrite edits made after the reviewed decision.
