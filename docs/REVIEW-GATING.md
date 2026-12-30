---
docType: guide
scope: review-gating
audience: [project-managers, ai-agent-developers]
dateCreated: 20260709
dateUpdated: 20261229
---

# Review Gating

Deterministic, AI-free routing that lets a project require a review artifact to exist (and clear a verdict threshold) before Context Forge recommends advancing past a lifecycle boundary. **Off by default** (`workflow.review_enabled = false`). When off, there is **zero** behavior change — `cf next` and `cf check` behave exactly as they did before this feature existed.

Context Forge never advances a phase or mutates a status on its own. Gating changes what `cf next` suggests and what `cf check` flags, and it withholds the prompts that start gated work.

## Prompts the Gate Withholds

While gating is on, these refuse the Phase 5 prompt until the `slice` review clears, and the Phase 6 prompt until the `tasks` review clears. Each refuses with `REVIEW_GATE_BLOCKED`.

- **`cf build`**, and the MCP tools **`context_build`** and **`template_preview`**. They check both the project's phase and the phase of the prompt the instruction selects.
- **`cf prompt get`**. It checks only the prompt asked for, against the current slice.

`cf prompt get --raw` and MCP `prompt_get` return blank templates and are not gated. There is no command-line override; see [Escape Hatches](#escape-hatches).

## The Position-Derived Model

The review a slice or architecture doc owes is derived entirely from **where it sits in the lifecycle**, never from configuration:

| Boundary | Owed before | Review type |
|---|---|---|
| `preSlicePlan` | slice-plan creation | `arch` |
| `preTasks` | task breakdown | `slice` |
| `preImplementation` | implementation (Phase 6) | `tasks` |
| `preAdvance` | advancing past complete | `code` |

There is no `review_type` config key, and there never will be — review type is a function of lifecycle position, not a setting. (An earlier design considered a per-gate `review_type` override key; it shipped, then was **removed** in commit `92ead91` (#60) once the position-derived model proved sufficient. See the [CHANGELOG](../CHANGELOG.md) and history below.)

## Config Keys

All nine keys live under the `workflow.*` namespace. Read any of them with `cf config get <key>`; each one-liner below is quoted verbatim from that key's `description` in source, so the CLI's help text and this doc never diverge.

| Key | Type | Default | Allowed values |
|---|---|---|---|
| `workflow.review_enabled` | boolean | `false` | — |
| `workflow.review_threshold` | string | `concerns` | `pass`, `concerns` |
| `workflow.review_unknown_as` | string | `fail` | `fail`, `concerns`, `pass` |
| `workflow.review_weak_pass_as` | string | `pass` | `pass`, `concerns`, `fail` |
| `workflow.review_gates.code.threshold` | string | `''` | `''`, `pass`, `concerns` |
| `workflow.review_gates.arch.threshold` | string | `''` | `''`, `pass`, `concerns` |
| `workflow.review_gates.slice.threshold` | string | `''` | `''`, `pass`, `concerns` |
| `workflow.review_gates.tasks.threshold` | string | `''` | `''`, `pass`, `concerns` |
| `workflow.review_gate_effective_date` | string | `''` | `YYYYMMDD` or `''` |

- **`workflow.review_enabled`** — Enable review gating in the workflow navigator (off by default; no behavior change when false).
- **`workflow.review_threshold`** — Verdict floor that clears a review gate: "pass" requires PASS; "concerns" clears on PASS or CONCERNS.
- **`workflow.review_unknown_as`** — How to treat an UNKNOWN/absent/unparseable verdict: "fail" blocks, "concerns" treats as CONCERNS, "pass" clears.
- **`workflow.review_weak_pass_as`** — How to treat a PASS whose review artifact reports weak provenance (verdictSource other than "stated", or recoveryTurn: true): "pass" accepts it, "concerns" evaluates it as CONCERNS against the gate threshold, "fail" blocks.
- **`workflow.review_gates.code.threshold`** — Per-gate override: verdict floor for the code (pre-advance) review gate (empty = use `workflow.review_threshold`).
- **`workflow.review_gates.arch.threshold`** — Per-gate override: verdict floor for the arch (pre-slice-plan) review gate (empty = use `workflow.review_threshold`).
- **`workflow.review_gates.slice.threshold`** — Per-gate override: verdict floor for the slice (pre-tasks) review gate (empty = use `workflow.review_threshold`).
- **`workflow.review_gates.tasks.threshold`** — Per-gate override: verdict floor for the tasks (pre-implementation) review gate (empty = use `workflow.review_threshold`).
- **`workflow.review_gate_effective_date`** — Grandfathers slices/architecture designed before this date (`YYYYMMDD`, compared against the artifact's own `dateCreated`) out of every review gate boundary. Empty (default) applies no cutoff — every slice is subject to gating. Lets a project turn on `review_enabled` without retroactively demanding reviews for work completed before the gate existed.

The four `review_gates.*.threshold` keys default to `''` (empty), meaning "use the global `workflow.review_threshold`." Set one only when a specific boundary needs a stricter or looser floor than the project-wide default.

## The Decision Matrix

A present review artifact's frontmatter `verdict` is normalized to one of `PASS` / `CONCERNS` / `FAIL` / `UNKNOWN`, then evaluated against the resolved threshold (`pass` or `concerns`) for that boundary:

| Verdict | `threshold: pass` | `threshold: concerns` |
|---|---|---|
| `PASS` | clears | clears |
| `CONCERNS` | fails | clears |
| `FAIL` | fails | fails |
| `UNKNOWN` | substituted via `review_unknown_as`, then re-evaluated | substituted via `review_unknown_as`, then re-evaluated |

`review_unknown_as` substitutes a stand-in verdict before the matrix runs again: `fail` → treat as `FAIL`, `concerns` → treat as `CONCERNS`, `pass` → treat as `PASS`. An `UNKNOWN` verdict arises from a review file whose frontmatter `verdict` field is missing or unrecognized — it is never silently cleared without going through this substitution.

### Verdict provenance

Squadron records how it got a verdict in two optional review frontmatter fields:

- **`verdictSource`** — `stated` (the model stated the verdict) or `derived` (squadron rebuilt it from the finding severities).
- **`recoveryTurn: true`** — the verdict came only after squadron asked a second time.

A `PASS` is **weak** when `verdictSource` is `derived`, when `recoveryTurn` is `true`, or when either field holds a value Context Forge doesn't recognize. An absent field is no signal, so hand-written and older reviews are never weak. A weak `PASS` is evaluated as the `review_weak_pass_as` stand-in instead of `PASS`, then run through the matrix above. At the default `pass`, nothing changes. `concerns` blocks under a `pass` threshold and clears under `concerns`. `fail` always blocks. A declined weak PASS is `review-failed`, and its rationale names the provenance and the key. `CONCERNS`, `FAIL`, and `UNKNOWN` verdicts ignore provenance.

Split reviews (`*.part-N.md`) are judged part by part, so one derived part can block even when the other parts' PASS verdicts were stated.

### Split tasks reviews

A slice with several task files gets one tasks review per file, `part-1` to `part-N` in the order of the files. A single task file gets one review with no suffix. The `tasks` gate compares the reviews with the slice's current task files:

| Task files | Reviews that count |
|---|---|
| One | The unsuffixed review. Old parts are ignored. |
| N | Parts 1 to N. A missing part is `pending-review`, and the message names it. Higher parts are ignored. |

If the breakdown was split or merged after its review, and no review of the new shape exists, the old review still decides. Run the tasks review again to replace it.

**Absent vs. present matters:**
- No review artifact exists at all → **`pending-review`**.
- A review artifact exists but its verdict doesn't clear the threshold → **`review-failed`**.

## Workflow States

- **`pending-review`** — the boundary's review artifact doesn't exist yet. `cf next` recommends `review` (write the review before proceeding).
- **`review-failed`** — a review artifact exists but its verdict doesn't clear the configured threshold. `cf next` recommends `blocked`.

- **`pending-decision`** — the slice design still has a decision waiting on the PM. `cf next` recommends `Blocked: design has pending PM decisions` and lists each one. See [Decision Gate](#decision-gate).

All of these are recommendations only. Nothing in Context Forge prevents you from creating the next artifact anyway — the gate shapes guidance, not permission.

## Decision Gate

A slice design records each decision with a status line. The installed slice-design template defines it:

```
Status: decided
```

A line whose value is `pending-pm` (also `pending_pm` or `pending pm`) marks a decision the PM still owes an answer on, and it blocks. `pending`, `tbd`, `undecided` and `open` do not block: `cf check` reports them as `undecided-item` for the agent to decide. Any other value is ignored, because `Status:` is also ordinary prose in older designs. Case, bullets, bold and trailing punctuation do not matter. Frontmatter and fenced code blocks are skipped.

- **Key:** `workflow.decision_gate_enabled`, default `true`, shared. It is independent of `review_enabled`, `review: none`, and the effective date. When `false`, the parser never runs on any surface.
- **`cf validate design`** fails a design with a pending decision and prints `pending-pm: {heading} (line {n})` for each.
- **`pending-decision` status:** `cf next` and `cf status` report it while the slice is at Phase 5 or 6 (no task file, or tasks not all done). It does not fire on a slice whose tasks are all checked, and it takes precedence over every review gate, since answering a decision changes the design a review would cover.
- **`cf check` / `workflow_check`** reports a `pending-decision` **warning** per slice. It **does not block**; `cf next` does the blocking.
- **Squadron contract:** `cf validate design --json` has `files[].pending` (`{ heading, line }[]`) and `decisionGateEnabled`. `cf next --json` has `pendingDecisions`, the one additive field on `NextAction`. `cf status --json` has `activeSlice.status === 'pending-decision'`. Consumers key on these field names, never on `recommendation` text.

## `cf check` Findings

A slice design with a pending PM decision gets a **`pending-decision`** **warning** (see [Decision Gate](#decision-gate)). It is reported only and never blocks.

With gating on, `cf check` (no `--slice` flag — i.e. `checkAll()`) surfaces a `review-gate` finding at **all four boundaries**: `arch`, `slice`, `tasks`, and `code`. (`cf check --slice <n>` only evaluates the slice/tasks/code boundaries for that one slice — arch-boundary checking runs only in the full `cf check` sweep, since it applies across the architecture rather than to one slice.)

- Slice/artifact complete but review absent → **`warning`**.
- Review present but verdict fails the threshold → **`error`**.
- Slice still open (plan entry unchecked) and a review cleared on weak provenance → **`info`**, one per review part, naming the review and why its PASS is weak. This shows at the default `review_weak_pass_as: pass`, so you see a rebuilt or recovered PASS without having to block on it.
- Slice still open and declared `review: none` → one **`info`** per slice (see [Exemption visibility](#exemption-visibility)).
- Plan has retroactive entries (gating on) → one **`info`** per plan, for example `Slices 100–107 are retroactive: recorded history, not reviewed. The review gate skips them.` See [Retroactive Slices](#retroactive-slices).
- **Never auto-fixable.** `cf check --fix` cannot resolve a `review-gate` finding — a human has to actually write or complete the review. (Contrast with other checker rules like stale-checkbox findings, which `--fix` can correct automatically.)

A separate **`retroactive-entry`** rule (reported with gating on or off) puts an **`error`** on a retroactive entry that has a slice design or task file, is not checked, or is indexed after new work. It is never auto-fixable.

## Escape Hatches

Two independent ways to exempt work from gating, for different reasons.

### Effective-date grandfathering

Set `workflow.review_gate_effective_date` to a `YYYYMMDD` cutoff. Any slice or architecture doc whose frontmatter `dateCreated` is **before** the cutoff is exempt from **every** boundary — checked ahead of every other rule, so a grandfathered artifact needs no further declaration. Empty (default) applies no cutoff, so every slice is subject to gating once `review_enabled` is on.

**Purpose:** turn on gating for a project that already has history, without retroactively demanding reviews for work completed before the gate existed.

### Docs-only slices (`review: none`)

A slice-design frontmatter field. When a slice design declares `review: none`, every slice-scoped gate is cleared unconditionally for that slice — a docs, analysis, or minimal-doc slice produces no code and no design worth reviewing. Default (field absent) means reviews are still required.

Write it by hand, or run:

```bash
cf check --set-review-none <index>
```

This prints the slice design path and what the waiver skips, then asks `Proceed? [y/N]`. Declining writes nothing. Waiving reviews is a Project Manager decision, so in a non-interactive shell, or with `--json`, the command errors unless you pass `--yes`. With confirmation, it writes `review: none` to the slice's design frontmatter for you. (The field was called `codeReview` when it was introduced in slice 911; it was renamed to `review` in slice 914.)

**Scoped to the three slice-level boundaries** — `slice` (pre-tasks), `tasks` (pre-implementation), and `code` (pre-advance) are all skipped. The `arch` (pre-slice-plan) boundary is unaffected: it gates the architecture document, which is a different artifact that a slice's frontmatter has no authority over.

### Exemption visibility

A `review: none` slice is never silently waved through while gating is on:

- **`cf next`** (and MCP `workflow_next`) append `(review gate skipped: slice declares review: none)` to the rationale at every slice stage: design only, mid-implementation, and complete. `cf status --json` exposes the same thing as `activeSlice.gateExempt: "review-none"`.
- **`cf check`** reports one `info` finding per exempt slice while its plan entry is unchecked. Complete slices stay quiet, so history doesn't fill up with noise.

Grandfathered work isn't flagged in either place. The effective date is a deliberate, project-wide cutoff.

## Retroactive Slices

A project adopted from an existing codebase records the work that was already built as **retroactive** slice plan entries (the marker format is in the [brownfield adoption guide](https://github.com/ecorkran/ai-project-guide/blob/main/project-guides/guide.ai-project.brownfield-adoption.md), not repeated here). That work predates the process and was never reviewed, so the gate does not ask for reviews of it.

This is a **skip**, not an escape hatch. It does not clear the entry, does not report it as reviewed, and is not the Project Manager-only `review: none` waiver: the gate returns its own result, `skipped`, with the display text `retroactive: recorded history, not reviewed`. This amends the original gate rule, which had no skip outcome.

- **Where it applies:** the three slice-scoped boundaries (`slice`, `tasks`, `code`). A retroactive entry has no slice design and no task file, so the status of an active retroactive slice is `complete` regardless of whether gating is on, and `cf next` appends the display text to its rationale.
- **Where it does not apply:** the `arch` boundary. The derived architecture is ordinary process work, and its `arch` review gate applies unchanged.
- **What bounds it:** the marker cannot be used to skip review of new work. `cf check` reports an error for any retroactive entry that has a slice design or task file, is unchecked, or is indexed after new work (the `retroactive-entry` rule, under [`cf check` Findings](#cf-check-findings)).
- **Where you see it:** `cf check` reports one `info` finding per plan while gating is on, and the slice list marks the entries (see the [CLI reference](../packages/cli/README.md)).

## Worked Example

```bash
# 1. Turn gating on, at the default (concerns-or-better) threshold
cf config set workflow.review_enabled true

# 2. Hit a gate: a complete slice with no review artifact
cf next
# → pending-review: "Slice 12 requires a tasks review before proceeding — no review artifact found."

# 3. Clear it: write the review artifact with a PASS or CONCERNS verdict,
#    then re-check
cf next
# → gate clears, next action recommended normally

# 4. A docs-only slice with nothing to review
cf check --set-review-none 243        # prompts; add --yes in scripts
cf next
# → the slice, tasks, and code gates no longer apply to slice 243;
#   the rationale ends with "(review gate skipped: slice declares review: none)"

# 5. Grandfather pre-existing work
cf config set workflow.review_gate_effective_date 20260101
# → any slice/arch dated before 2026-01-01 is exempt from every boundary
```

## Related

- [CHANGELOG.md](../CHANGELOG.md) — `[Unreleased]` entries for this feature.
- `ConfigKeys.ts` (`packages/core/src/config/ConfigKeys.ts`) — source of truth for every key above.
