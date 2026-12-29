---
docType: review
layer: project
reviewType: code
pr:
  host: github.com
  owner: ecorkran
  repository: context-forge
  number: 160
  url: https://github.com/ecorkran/context-forge/pull/160
targetKind: pr
rulesSource: project
projectRules: [general.md, testing.md, typescript.md]
project: context-forge
verdict: PASS
verdictSource: derived
sourceDocument: https://github.com/ecorkran/context-forge/pull/160
aiModel: sonnet-high-behavior
aiRecipe: true
recipeComplete: true
status: complete
dateCreated: 20261229
dateUpdated: 20261229
reviewedSha: 1213e0fd518745eb386bc86cd15aaf2317897428
injected: []
filesRead:
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/commands/prompt.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src/introspection/buildGate.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src/introspection/reviewGate.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src/services/SystemPromptParser.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/utils/phaseShorthand.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/utils/worktree-overlay.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src/utils/worktree-overlay.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/commands/build.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/docs/REVIEW-GATING.md"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/mcp-server/src/tools/contextTools.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/utils/errors.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/commands/cf/prompt.md"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/CHANGELOG.md"
searches:
  - "grep evaluateBuildGate|evaluatePromptGate|REVIEW_GATE_BLOCKED|prompt get|prompt_get|getPromptForInstruction in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc"
  - "grep evaluateBuildGate|evaluatePromptGate|REVIEW_GATE_BLOCKED|prompt get|prompt_get|getPromptForInstruction|skip-review-gate|skipReviewGate in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages"
  - "grep prompt get|review_enabled|REVIEW.GATE|review gate in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc"
  - "list_files **/{REVIEW-GATING.md,phaseShorthand.ts,SystemPromptParser.ts,worktree-overlay.ts,errors.ts,promptFilePath.ts} in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc"
  - "grep Phase \\d|^#{3,6}  in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/project-documents/ai-project-guide/project-guides"
  - "grep PHASE_MAP|resolvePhaseValue in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src/schema/projectSchema.ts"
  - "grep turn gating off|review_enabled false|no review artifact found in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc"
  - "grep export async function resolveProject\\b in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/core/src"
  - "grep workflow\\.review_enabled|turn gating off|config set workflow in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages"
  - "grep export async function (resolveProjectWorktree|findProjectByCwd) in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-160-744abcbc/packages/cli/src/utils/project.ts"
turns: 24
promptTokens: 419918
cachedTokens: 344045
cacheWriteTokens: 75859
completionTokens: 9095
durationSeconds: 57.6
costUsd: 0.429806
squadronVersion: 0.26.12
findings:
  - id: F001
    severity: pass
    category: correctness
    summary: "The gate on `cf prompt get` is applied to the right prompt, slice and checkout"
    location: "packages/cli/src/commands/prompt.ts:198-206"
  - id: F002
    severity: note
    category: test-debt
    summary: "The CLI test does not assert the error code"
    location: "packages/cli/tests/commands/prompt.reviewGate.test.ts:91-97"
  - id: F003
    severity: note
    category: other
    summary: "Capitalisation slip in the CLI README"
    location: "packages/cli/README.md:110"
---

# Review: code — PR #160

**Verdict:** PASS
**Model:** sonnet-high-behavior

## Recipe

Recipe `sonnet-high-behavior`; complete: yes.

| Stage | Kind | Alias | Answering model | Outcome | Findings | Cost |
|---|---|---|---|---|---|---|
| review sonnet-high | review | sonnet-high | claude-sonnet-5-6 | ok | 3 findings | $0.4298 |

## Findings

### [PASS] The gate on `cf prompt get` is applied to the right prompt, slice and checkout

- **Prompt:** the gate checks `prompt.name`, the prompt the parser actually selected. Shorthands, keys and fuzzy inputs such as `breakdown` therefore can't select a Phase 5 or 6 prompt and be checked as something else.
- **Slice and checkout:** `fileSlice` comes from the worktree-overlaid project, and the config and reviews are read from `opPath`. `cf build` resolves the same way.
- **Ungated paths:** `--raw` prints the unsubstituted template. MCP `prompt_get` also returns `match.content` without substitution (`packages/mcp-server/src/tools/contextTools.ts:331-351`).
- **Refactor:** `evaluatePhaseGate` in `packages/core/src/introspection/buildGate.ts:64-83` shares the boundary, slice-index and blocking logic between the two entry points. `evaluateBuildGate` keeps its labels and hints.
- **No slice set:** with gating on, a Phase 5 or 6 prompt now fails with an explicit error instead of printing an unfilled template. This matches `cf build`.

Reviewer: sonnet-high

### [NOTE] The CLI test does not assert the error code

The PR says `cf prompt get` refuses with the same error code as `cf build`. The refusal test checks the message, hint and exit status, but not `REVIEW_GATE_BLOCKED`. Running one case with `CF_JSON=1` and asserting `code` would cover it.

Reviewer: sonnet-high

### [NOTE] Capitalisation slip in the CLI README

The `cf prompt` row reads "uses the registered project at that directory; The Phase 5 and 6 prompts…". "The" should be lowercase, or the semicolon should be a period.

Reviewer: sonnet-high

### Run Digest

- Response length: 1910 chars
- Response is newline-free: no
- Tool calls made: not offered
- Tool calls failed: not computed
- Stop reason: not computed
- Output budget: backend default
- System prompt: not computed
- Settings sources: not computed
- Reasoning characters: not computed
- Effort: backend default
- Turns: 24
- Tokens — prompt / cached / cache write / completion / reasoning: 419918 / 344045 / 75859 / 9095 / not computed
- Duration: 57.6 s
- Cost: $0.43
- `## Summary` located: not computed
- `## Findings` located: not computed
- Finding-shaped matches — whole response: not computed
- Finding-shaped matches — inside fences: not computed
- Finding-shaped matches — in findings section: not computed
- Finding-shaped matches — surviving validation: not computed
