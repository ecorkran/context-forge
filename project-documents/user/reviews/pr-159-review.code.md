---
docType: review
layer: project
reviewType: code
pr:
  host: github.com
  owner: ecorkran
  repository: context-forge
  number: 159
  url: https://github.com/ecorkran/context-forge/pull/159
targetKind: pr
rulesSource: project
projectRules: [general.md, testing.md, typescript.md]
project: context-forge
verdict: CONCERNS
verdictSource: derived
sourceDocument: https://github.com/ecorkran/context-forge/pull/159
aiModel: sonnet-high-behavior
aiRecipe: true
recipeComplete: true
status: complete
dateCreated: 20261229
dateUpdated: 20261229
reviewedSha: 8a530e443176c9ee614060fbef860c5cc4d78bde
injected: []
filesRead:
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/introspection/buildGate.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/mcp-server/src/tools/contextTools.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/services/SystemPromptParser.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/services/SectionBuilder.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/cli/src/commands/build.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/introspection/reviewGate.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/schema/projectSchema.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/services/ContextIntegrator.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/project-autoset.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/CHANGELOG.md"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/mcp-server/src/tools/projectTools.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/utils/worktree-overlay.ts"
searches:
  - "grep getPromptForInstruction|class SystemPromptParser in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
  - "grep generateContextFromProject|generateContext\\(|evaluateBuildGate|createContextPipeline in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
  - "grep resolvePhaseValue in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/schema/projectSchema.ts"
  - "list_files **/prompt.ai-project.system.md in ."
  - "grep instruction\\s*[:=]|\\.instruction\\b in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
  - "grep prompt_get|context_build|REVIEW_GATE|review gate in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f"
  - "grep ^#####  in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/project-documents/ai-project-guide/project-guides/prompt.ai-project.system.md"
  - "grep applyAutoSet|autoSet\\w*\\(|deriveAuto\\w* in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
  - "grep REVIEW_GATE|evaluateBuildGate|context_build|cf build|instruction in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/docs/REVIEW-GATING.md"
  - "grep computeAutoSetFields|computePhaseDefaults|applyPhaseDefaults|buildPhaseDefaults in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
  - "grep function resolvePromptFilePath|PROMPT_FILE_RELATIVE_PATH in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages/core/src/services"
  - "grep review gate|Review gate|REVIEW_GATE_BLOCKED|cf build in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-159-c56edc2f/packages"
turns: 27
promptTokens: 469287
cachedTokens: 381152
cacheWriteTokens: 88121
completionTokens: 13380
durationSeconds: 82.6
costUsd: 0.525884
squadronVersion: 0.26.12
findings:
  - id: F001
    severity: concern
    category: error-handling-observability
    summary: "A refusal caused by the instruction doesn't say so"
    location: "packages/core/src/introspection/buildGate.ts:87-88"
  - id: F002
    severity: note
    category: other
    summary: "A gated project phase also blocks prompts that start no gated work"
    location: "packages/core/src/introspection/buildGate.ts:67-70"
  - id: F003
    severity: note
    category: test-debt
    summary: "Two paths the change relies on have no test"
    location: "packages/mcp-server/tests/integration/reviewGate.test.ts:56-85"
  - id: F004
    severity: pass
    category: correctness
    summary: "Gate and build agree on which prompt is selected"
    location: "packages/core/src/introspection/buildGate.ts:47-70"
---

# Review: code — PR #159

**Verdict:** CONCERNS
**Model:** sonnet-high-behavior

## Recipe

Recipe `sonnet-high-behavior`; complete: yes.

| Stage | Kind | Alias | Answering model | Outcome | Findings | Cost |
|---|---|---|---|---|---|---|
| review sonnet-high | review | sonnet-high | claude-sonnet-5-6 | ok | 4 findings | $0.5259 |

## Findings

### [CONCERN] A refusal caused by the instruction doesn't say so

`evaluateBuildGate` checks two sources, `developmentPhase` and `instruction`, but the message and hint name only the phase that failed.

MCP `developmentPhase` overrides don't change the instruction, unlike CLI `--phase`. Take a stored instruction of `implementation`, which is the default for new projects (`FileProjectStore.ts:112`), and a caller who passes `developmentPhase: "Phase 4: Slice Design"`. The reply is `Cannot build Phase 6: Implementation: ... Run the tasks review first.`

Refusing is correct, because the prompt would be the Phase 6 one. But the caller asked for Phase 4, and the fix is to pass a matching `instruction`, not to run a tasks review.

The same omission affects the "no slice index" error at `buildGate.ts:78-80`. It can name Phase 6 to someone who never set that phase.

When the failing phase comes from the instruction, name the instruction value in both messages, and say that changing it is an option if that prompt wasn't intended.

Reviewer: sonnet-high

### [NOTE] A gated project phase also blocks prompts that start no gated work

With the project in Phase 5 or 6 and the review not cleared, `--it slice-design` or `--it "Session State Summary"` is refused. This includes reworking a design after its review failed.

The CLI already did this, and it is new for MCP. The way out is to override the phase as well: `--phase 4` in the CLI, or `developmentPhase` plus `instruction` in MCP. The PR states that both are checked on purpose, so no change is required.

Reviewer: sonnet-high

### [NOTE] Two paths the change relies on have no test

- **MCP `worktree` argument:** the gate should read reviews, slice and instruction from the worktree overlay. None of the new integration tests passes `worktree`.
- **CLI ordering:** `build.ts:97-102` now requires `ensureGuideReady` to run before the gate, since the gate may read the guide. No test in the shown changes asserts that order, so a later reorder could break fresh clones unnoticed.

Reviewer: sonnet-high

### [PASS] Gate and build agree on which prompt is selected

- **Same value:** `ContextIntegrator.ts:227` and the gate both fall back to `DEFAULT_INSTRUCTION`. The integrator does not re-apply worktree fields over the working copy.
- **Same lookup:** partial names go through `getPromptForInstruction`, as the build does.
- **Headings:** the installed guide's `(Phase 5)` and `(Phase 6)` headings match the regex.
- **Shortcut:** I checked the `resolvePhaseValue` shortcut against the guide's headings. None of its keys maps to an ungated phase while the build picks a gated prompt.

Reviewer: sonnet-high

### Run Digest

- Response length: 2961 chars
- Response is newline-free: no
- Tool calls made: not offered
- Tool calls failed: not computed
- Stop reason: not computed
- Output budget: backend default
- System prompt: not computed
- Settings sources: not computed
- Reasoning characters: not computed
- Effort: backend default
- Turns: 27
- Tokens — prompt / cached / cache write / completion / reasoning: 469287 / 381152 / 88121 / 13380 / not computed
- Duration: 82.6 s
- Cost: $0.53
- `## Summary` located: not computed
- `## Findings` located: not computed
- Finding-shaped matches — whole response: not computed
- Finding-shaped matches — inside fences: not computed
- Finding-shaped matches — in findings section: not computed
- Finding-shaped matches — surviving validation: not computed
