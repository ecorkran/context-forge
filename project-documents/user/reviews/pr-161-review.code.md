---
docType: review
layer: project
reviewType: code
pr:
  host: github.com
  owner: ecorkran
  repository: context-forge
  number: 161
  url: https://github.com/ecorkran/context-forge/pull/161
targetKind: pr
rulesSource: project
projectRules: [general.md, testing.md, typescript.md]
project: context-forge
verdict: CONCERNS
verdictSource: derived
sourceDocument: https://github.com/ecorkran/context-forge/pull/161
aiModel: sonnet-high-behavior
aiRecipe: true
recipeComplete: true
status: complete
dateCreated: 20261229
dateUpdated: 20261229
reviewedSha: a95dd35211e471a8fc328448e2aadacb0cffdf02
injected: []
filesRead:
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src/introspection/reviewGate.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src/introspection/parsers/documentDetector.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src/services/taskFilesResolver.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/docs/REVIEW-GATING.md"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src/introspection/ConsistencyChecker.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src/introspection/buildGate.ts"
searches:
  - "grep detectDocuments|DocumentDetectionResult|reviewParts|wholeReview|\\.review\\b in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages"
  - "list_files project-documents/user/tasks/* in ."
  - "list_files project-documents/user/reviews/*review.tasks.* in ."
  - "grep taskFile(s)?\\b.*(filter|length|\\[0\\]|map)|-tasks\\.|\\.part- in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src"
  - "grep part-N|split (task|review|tasks)|tasks review in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc"
  - "grep pending-review|\\.rationale in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages"
  - "grep -tasks\\.|split.*task|task.*split|response\\.md in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/project-documents/ai-project-guide"
  - "grep response\\.md|review[- ]response in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/project-documents/ai-project-guide"
  - "grep ^docType: in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/project-documents/user/tasks"
  - "grep docType.*tasks|'tasks'\\)|filterByDocType in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-161-6a1e8bbc/packages/core/src"
turns: 17
promptTokens: 379696
cachedTokens: 325127
cacheWriteTokens: 54555
completionTokens: 7691
durationSeconds: 54.1
costUsd: 0.328324
squadronVersion: 0.26.13
findings:
  - id: F001
    severity: concern
    category: correctness
    summary: "Task-file count includes any `{index}-tasks.*.md` file"
    location: "packages/core/src/introspection/reviewGate.ts:332"
  - id: F002
    severity: note
    category: documentation-drift
    summary: "`artifactPath` comment is now out of date"
    location: "packages/core/src/introspection/reviewGate.ts:181-183"
  - id: F003
    severity: note
    category: architectural-decay
    summary: "`reviewGate.ts` is well past the size guideline"
    location: "packages/core/src/introspection/reviewGate.ts"
  - id: F004
    severity: pass
    category: correctness
    summary: "Review selection matches the described behavior and is tested"
    location: "packages/core/src/introspection/reviewGate.ts:329-348"
---

# Review: code — PR #161

**Verdict:** CONCERNS
**Model:** sonnet-high-behavior

## Recipe

Recipe `sonnet-high-behavior`; complete: yes.

| Stage | Kind | Alias | Answering model | Outcome | Findings | Cost |
|---|---|---|---|---|---|---|
| review sonnet-high | review | sonnet-high | claude-sonnet-5-6 | ok | 4 findings | $0.3283 |

## Findings

### [CONCERN] Task-file count includes any `{index}-tasks.*.md` file

`taskFileCount` is `docs.taskFile.length`. That list is built by filename prefix alone (`packages/core/src/introspection/parsers/documentDetector.ts:107-108`), with no `docType` check. Before this PR, the gate didn't depend on the count.

A sibling in `tasks/`, such as `950-tasks.big.response.md` or a notes file, now counts as a task file. With two real task files plus that sibling, and reviews `part-1` and `part-2` both passing, the gate returns `pending-review` for `part-3`. No review of a real task file would produce that part, so the build stays blocked until someone works out that the extra file is the cause.

Review files had this same sibling problem (#90), and `filterByDocType` was added to fix it. I found no such stray file in this repo's `tasks/` folder, so the risk is latent here.

**Fix:** count only the task files that pass `filterByDocType(projectPath, docs.taskFile, 'tasks')`. It keeps files with no `docType`, so older task files still count, though a stray file without frontmatter would too. Add a gate test with a non-task sibling.

Reviewer: sonnet-high

### [NOTE] `artifactPath` comment is now out of date

The comment says `artifactPath` is absent for `pending-review` because "no artifact exists yet". A `pending-review` result can now occur when some part reviews exist and others are missing. Reword it to say no single artifact is at fault.

Reviewer: sonnet-high

### [NOTE] `reviewGate.ts` is well past the size guideline

The file is now about 460 lines against a guideline of about 300, and this PR adds to it. `ReviewSelection` and `selectReviews` are pure and self-contained, so they could move to their own module.

Reviewer: sonnet-high

### [PASS] Review selection matches the described behavior and is tested

- **Matching by number:** missing parts are found by part number, not by how many review files exist, and higher parts are ignored.
- **Old-shape reviews:** they decide only when no review of the current shape exists.
- **Other boundaries:** they select the same files as before.
- **Tests:** the new ones in `packages/core/tests/introspection/reviewGate.test.ts` cover missing, leftover, old-shape and no-review cases through real files on disk.
- **Docs:** `docs/REVIEW-GATING.md` and `CHANGELOG.md` describe the change.

Reviewer: sonnet-high

### Run Digest

- Response length: 2664 chars
- Response is newline-free: no
- Tool calls made: not offered
- Tool calls failed: not computed
- Stop reason: not computed
- Output budget: backend default
- System prompt: not computed
- Settings sources: not computed
- Reasoning characters: not computed
- Effort: backend default
- Turns: 17
- Tokens — prompt / cached / cache write / completion / reasoning: 379696 / 325127 / 54555 / 7691 / not computed
- Duration: 54.1 s
- Cost: $0.33
- `## Summary` located: not computed
- `## Findings` located: not computed
- Finding-shaped matches — whole response: not computed
- Finding-shaped matches — inside fences: not computed
- Finding-shaped matches — in findings section: not computed
- Finding-shaped matches — surviving validation: not computed
