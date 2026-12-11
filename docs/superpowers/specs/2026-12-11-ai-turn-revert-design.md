# Revert an AI Turn — Design

## Intent

An AI turn can add parts, move them, wire them, and rewrite files. When the
result is wrong, the person should be able to put the project back without
manually undoing a dozen steps — and without discarding what the other
collaborator did while the AI was working.

## Decision

**Selective restore from a turn journal** (chosen over a full snapshot
restore). The agent records what each mutating tool changed; Revert restores an
item only when it still holds the value the turn left. Anything edited since is
kept and reported.

A full snapshot restore was rejected: it is simpler, but it would silently
discard concurrent human edits, which is the failure the shared workspace
exists to prevent.

## What is journaled

The agent snapshots the stores **around each mutating tool call**
(`PROJECT_MUTATION_TOOLS` plus `tidy_circuit`) and reduces the per-tool diffs to
one net change per item:

- **Files** in the turn's group: add, update, remove. The pre-turn content is
  kept; the post-turn content is kept only as a hash.
- **Components**: add, update, remove. Only authored fields (id, metadata,
  position, rotation, sanitised properties) are compared, so simulation-owned
  values cannot look like a human edit.
- **Wires**: add, update, remove.
- **Boards**: add (the agent only adds them). Board edits are not journaled.

Snapshots around `compile`, `run_simulation`, `read_*`, and searches are not
taken: those tools do not mutate, and a human edit during a long compile must
not be attributed to the AI.

## Conflict rule

Revert compares the current item with the journal's `after` value:

- Same → restore `before`.
- Different → keep the current value, skip the item, and report it
  (`Reverted 3 changes; kept 1 edited since: file sketch.ino.`).

Created items are removed only when their content still matches; deleted files
are recreated only when nothing has taken their place.

## UI

The **latest** answer with a journal offers `Revert turn` next to Copy/Retry.
A two-step confirm (`Revert this turn? Changes made since are kept.`) avoids an
accidental click. After a revert the answer shows `reverted`, its journal is
discarded (so storage shrinks), and Retry becomes available again because the
project is back to its pre-turn state. Older turns are not offered: their
changes may already have been built on by later turns.

## Limits

- A journal larger than 512 KB is not stored; a pre-turn file over 128 KB is
  marked `beforeOmitted` and skipped by Revert. The button simply is not shown
  when the journal is too large.
- Reverting an added board removes the board; its now-unused file group is left
  in place (it is empty and hidden).
- The journal is per turn, not per tool step. Reverting one tool call inside a
  turn is a non-goal.
- Revert does not touch chat tokens or history; the turn's spend was real.

## Verification

- Pure diff/merge/hash tests, including add-then-remove netting out.
- File revert against a real `Y.Doc`: update, create, delete, and conflict skip.
- Circuit revert with a mocked simulator store: added component removed,
  updated component restored, conflicted component skipped.
- Agent test: a `write_file` tool produces a journal with the pre-turn content.
- Playwright: a real `write_file` turn shows `Revert turn`; confirming restores
  the original sketch in Monaco and marks the answer reverted.
