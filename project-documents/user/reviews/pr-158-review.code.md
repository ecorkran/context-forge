---
docType: review
layer: project
reviewType: code
pr:
  host: github.com
  owner: ecorkran
  repository: context-forge
  number: 158
  url: https://github.com/ecorkran/context-forge/pull/158
targetKind: pr
rulesSource: project
projectRules: [general.md, testing.md, typescript.md]
project: context-forge
verdict: PASS
verdictSource: derived
sourceDocument: https://github.com/ecorkran/context-forge/pull/158
aiModel: sonnet-high-behavior
aiRecipe: true
recipeComplete: true
status: complete
dateCreated: 20261226
dateUpdated: 20261226
reviewedSha: 244440c6ccd0ffd75c301228aa7a07e10a5a3d1c
injected: []
filesRead:
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/src/storage/FileProjectStore.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/src/storage/FileStorageService.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/src/services/WorktreeService.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/cli/src/commands/project.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/mcp-server/src/tools/projectTools.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/src/storage/backupService.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/cli/src/commands/worktree.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/mcp-server/src/tools/worktreeTools.ts"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/package.json"
  - "/Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/tests/storage/FileStorageService.test.ts"
searches:
  - "grep \\.update\\(|updateWith\\(|\\.create\\(|\\.delete\\(|PROJECTS_FILE|projects\\.json|IProjectStore|proper-lockfile in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages"
  - "grep restoreBackup|restoreFrom|addWorktree\\(|updateWorktree\\(|removeWorktree\\(|findOverlaps\\( in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages"
  - "list_files **/node_modules/proper-lockfile/lib/lockfile.js in ."
  - "list_files node_modules/.pnpm/proper-lockfile@*/node_modules/proper-lockfile/lib/lockfile.js in ."
  - "grep customData|\\.tmp in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages"
  - "grep isStale|removeLock|function acquireLock|ECOMPROMISED|onExit in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/node_modules"
  - "grep proper-lockfile in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/pnpm-lock.yaml"
  - "grep ensureInitialized|migrateFromLegacy|getLegacyElectronPath in /Users/manta/.config/squadron/worktrees/github.com-ecorkran-context-forge-158-8044cbcb/packages/core/src/storage"
turns: 20
promptTokens: 470279
cachedTokens: 391365
cacheWriteTokens: 78900
completionTokens: 10041
durationSeconds: 68.4
costUsd: 0.456722
squadronVersion: 0.26.5
findings:
  - id: F001
    severity: note
    category: correctness
    summary: "Two writes to `projects.json` still happen outside the lock"
    location: "packages/core/src/storage/FileProjectStore.ts:104"
  - id: F002
    severity: note
    category: performance-resource
    summary: "Interrupted writes can now pile up temp files"
    location: "packages/core/src/storage/FileStorageService.ts:89"
  - id: F003
    severity: note
    category: correctness
    summary: "Existing issue: `cf unset` of a custom field looks like it does nothing"
    location: "packages/cli/src/commands/project.ts:465"
  - id: F004
    severity: pass
    category: correctness
    summary: "Lock handling and read-modify-write conversion"
    location: "packages/core/src/storage/fileLock.ts:27-75"
---

# Review: code — PR #158

**Verdict:** PASS
**Model:** sonnet-high-behavior

## Recipe

Recipe `sonnet-high-behavior`; complete: yes.

| Stage | Kind | Alias | Answering model | Outcome | Findings | Cost |
|---|---|---|---|---|---|---|
| review sonnet-high | review | sonnet-high | claude-sonnet-5-6 | ok | 6 findings | $0.4567 |

### Not gating

| Reviewer | Category | Severity | Location | Title |
|---|---|---|---|---|
| sonnet-high | test-debt | CONCERN | packages/core/src/storage/FileStorageService.ts:89 | Temp-file change leaves an existing test unable to fail |
| sonnet-high | test-debt | CONCERN | packages/core/src/services/WorktreeService.ts:185 | Concurrent worktree add and remove have no regression test |

## Findings

### [NOTE] Two writes to `projects.json` still happen outside the lock

The comment at `FileProjectStore.ts:157` says `modify` is the only way the registry is written. Two paths bypass it:

- **Legacy migration:** `create` calls `ensureInitialized` before taking the lock, and so does every reader through `getAll`. On a first run with legacy Electron data, one process can pass the `existsSync` check at line 181, then copy the legacy file over a change another process has just saved.
- **Backup recovery:** `FileStorageService.read` copies the backup over the main file (`FileStorageService.ts:53`), including when an unlocked reader calls it.

Both windows are narrow: the first needs a first run, the second a missing or corrupt main file. Removing the call at line 104 covers `create`, since `modify` already initializes through `getAll` under the lock. Readers would still be able to migrate unlocked. At minimum, correct the comment.

Reviewer: sonnet-high

### [NOTE] Interrupted writes can now pile up temp files

A process killed between `writeFile` and `rename` leaves its uniquely named temp file behind. The old shared name was simply overwritten by the next write. The `catch` only handles thrown errors, not signals or `kill -9`. This is minor, but nothing ever removes these files. A sweep of old `projects.json.*.tmp` files while holding the lock would handle it.

Reviewer: sonnet-high

### [NOTE] Existing issue: `cf unset` of a custom field looks like it does nothing

This line isn't changed by the PR. For `customData.*` fields, `store.update(id, { [resolvedField]: undefined })` sets a top-level key literally named `customData.recentEvents`. The nested value stays, yet the command reports success. `updateWith`, which this PR adds, would fix it by removing the sub-key from `current.customData`.

Reviewer: sonnet-high

### [PASS] Lock handling and read-modify-write conversion

- A lock timeout produces an error that names the lock path.
- A lost lock is reported as an error instead of being thrown from a timer.
- A failed release doesn't hide the result of the write.
- If a `change` callback throws, such as "Worktree not found" or a range collision, nothing is saved.

The `customData` merges in `project.ts:404` and `stateTools.ts:56` now use the current record, and `proper-lockfile` is declared in `packages/core/package.json` and appears in `pnpm-lock.yaml`.

Reviewer: sonnet-high

### Run Digest

- Response length: 3096 chars
- Response is newline-free: no
- Tool calls made: not offered
- Tool calls failed: not computed
- Stop reason: not computed
- Output budget: backend default
- System prompt: not computed
- Settings sources: not computed
- Reasoning characters: not computed
- Effort: backend default
- Turns: 20
- Tokens — prompt / cached / cache write / completion / reasoning: 470279 / 391365 / 78900 / 10041 / not computed
- Duration: 68.4 s
- Cost: $0.46
- `## Summary` located: not computed
- `## Findings` located: not computed
- Finding-shaped matches — whole response: not computed
- Finding-shaped matches — inside fences: not computed
- Finding-shaped matches — in findings section: not computed
- Finding-shaped matches — surviving validation: not computed
