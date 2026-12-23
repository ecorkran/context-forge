import { join, relative } from 'node:path';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import type { ProjectData } from '../types/project.js';
import type { WorktreeInfo } from '../types/git.js';
import { validateFrontmatter } from '../schema/frontmatterSchema.js';
import { discoverAllDocuments } from '../schema/frontmatterFileValidator.js';
import type { IArtifactIntrospector } from './interfaces.js';
import { STATUS } from './types.js';
import { normalizeStatus } from './parsers/statusNormalizer.js';
import { isDeclaredInactive } from './statusDerivation.js';
import type {
  ConsistencyFinding,
  ConsistencyCheckResult,
  ConsistencyFixResult,
  SlicePlanEntry,
  SlicePlanResult,
  TaskFileResult,
  FrontmatterResult,
} from './types.js';
import { resolveArtifactPath } from '../schema/resolveFileByIndex.js';
import { updateCheckbox, updateFrontmatterField, updateLineStatus } from './writers/markdownWriter.js';
import { ruleInitiativeEntryStatusVsPlan, startedButNotStartedFinding } from './startedStatusRules.js';
import { formatDateProject } from '../project-defaults.js';
import { applyArchiveDevlogFix } from './archiveDevlogFix.js';
import { ARCHIVE_DEVLOG_ACTION, devlogSizeFindings } from './devlogSizeFinding.js';
import { resolveInitiativePlanPath } from './ArtifactIntrospector.js';
import type { ConfigManager } from '../config/ConfigManager.js';
import { isDecisionGateEnabled, readDesignDecisions } from '../schema/decisionGate.js';
import type { PendingDecision } from '../schema/pendingDecisions.js';
import { CONFIG_KEYS, ConfigScope } from '../config/ConfigKeys.js';
import { getProjectConfigPath, getProjectPersonalConfigPath } from '../config/configPaths.js';
import {
  resolveGateConfig,
  evaluateReviewGate,
  evaluateEntryGate,
  positionToReviewType,
  type Boundary,
  type GateEvaluation,
  type GateResult,
  type ExemptReason,
  type WeakPart,
  type AcceptedPart,
  PM_ACCEPTED_KEY,
  isBlockingGate,
  EXEMPT_NOTE,
  EXEMPT_REASON,
  WEAK_PASS_KEY,
  type ResolvedGate,
} from './reviewGate.js';
import { retroactiveSkipFindings, ruleRetroactiveEntries } from './retroactiveRules.js';

/**
 * Extract numeric slice index from a fileSlice value like "165-slice.workflow-navigator".
 */
function extractSliceIndex(fileSlice: string | undefined): number | null {
  if (!fileSlice) return null;
  const match = /^(\d+)-/.exec(fileSlice);
  return match ? parseInt(match[1], 10) : null;
}

/** Rule id of the pending-PM-decision finding. */
const PENDING_DECISION_RULE = 'pending-decision';
const UNDECIDED_ITEM_RULE = 'undecided-item';

/**
 * Compares related artifact states within a project and flags mismatches.
 * Optionally applies non-destructive corrections to fixable findings.
 */
export class ConsistencyChecker {
  constructor(
    private readonly introspector: IArtifactIntrospector,
    private readonly config?: ConfigManager,
  ) {}

  /**
   * Run detection rules against the active slice and return structured findings.
   */
  async check(project: ProjectData): Promise<ConsistencyCheckResult> {
    const projectPath = project.projectPath;
    if (!projectPath) {
      return this.emptyResult('');
    }

    const sliceIndex = extractSliceIndex(project.fileSlice);
    if (sliceIndex === null) {
      return this.emptyResult(projectPath);
    }

    const slicePlanResult = await this.safeParseSlicePlan(project, projectPath);
    const slicePlanPath = this.resolveSlicePlanPath(project, projectPath);
    const resolvedGate = this.config ? await resolveGateConfig(this.config) : null;

    const findings = await this.checkSlice(
      projectPath, sliceIndex, slicePlanResult, slicePlanPath, resolvedGate,
    );

    return this.buildResult(projectPath, findings);
  }

  /**
   * Run detection rules against all slices in the plan and return aggregated findings.
   */
  async checkAll(project: ProjectData): Promise<ConsistencyCheckResult> {
    const projectPath = project.projectPath;
    if (!projectPath) {
      return this.emptyResult('');
    }

    // Discover all slice plans in the project (not just the configured one)
    const discoveredPlans = await this.discoverAllSlicePlans(projectPath);
    const configuredPlanPath = this.resolveSlicePlanPath(project, projectPath);

    // Merge configured plan with discovered plans (deduplicated)
    const allPlanPaths = new Set(discoveredPlans);
    if (configuredPlanPath) allPlanPaths.add(configuredPlanPath);

    // Parse all plans and collect unique entries (first occurrence wins by index)
    const parsedPlans = new Map<string, SlicePlanResult>();
    const uniqueEntries = new Map<number, { entry: SlicePlanEntry; planPath: string; planResult: SlicePlanResult }>();

    for (const planPath of allPlanPaths) {
      try {
        const planResult = await this.introspector.parseSlicePlan(planPath);
        parsedPlans.set(planPath, planResult);
        for (const entry of planResult.entries) {
          // Fallback (unindexed-format) indices are per-file sequential counters,
          // not real project-wide slice indices — they must never enter the
          // cross-plan index space, or they collide with real indices from other
          // plans (see slice 913 TD-1).
          if (entry.indexSource === 'fallback') continue;
          if (!uniqueEntries.has(entry.index)) {
            uniqueEntries.set(entry.index, { entry, planPath, planResult });
          }
        }
      } catch {
        continue;
      }
    }

    const allFindings: ConsistencyFinding[] = [];
    const resolvedGate = this.config ? await resolveGateConfig(this.config) : null;

    // Run rules 1-5 for each unique slice entry across all plans
    for (const [, { entry, planPath, planResult }] of uniqueEntries) {
      const sliceFindings = await this.checkSlice(
        projectPath, entry.index, planResult, planPath, resolvedGate,
      );
      // Prefix each finding's description with [sliceIndex] for attribution
      for (const finding of sliceFindings) {
        finding.description = `[${entry.index}] ${finding.description}`;
      }
      allFindings.push(...sliceFindings);
    }

    // Retroactive entries are skipped by the gate; say so once per plan (D3)
    const plansParsed = [...parsedPlans.values()];
    if (resolvedGate !== null) {
      allFindings.push(...retroactiveSkipFindings(plansParsed));
    }
    // The marker's structural rules apply whether or not gating is on (D4)
    allFindings.push(...await ruleRetroactiveEntries(projectPath, plansParsed));

    // Run aggregate rules (6-9) across all discovered slice plans
    for (const [planPath, planResult] of parsedPlans) {
      allFindings.push(
        ...this.ruleDuplicateIndex(planResult.entries, planPath),
      );
      allFindings.push(
        ...await this.rulePlanStatusVsEntries(planPath, planResult),
      );
    }

    // Rule 8: arch status vs plan — for all discovered arch-plan pairs
    const archPlanPairs = await this.discoverArchPlanPairs(project, projectPath, allPlanPaths);
    for (const { archPath, planResult } of archPlanPairs) {
      allFindings.push(
        ...await this.ruleArchStatusVsPlans(archPath, planResult),
      );
    }

    // Rule 9: pre-slice-plan (arch) review gate — every discovered arch file, not just paired ones
    allFindings.push(
      ...await this.ruleArchReviewGate(project, projectPath, resolvedGate),
    );

    // Rule 10: stale worktree paths
    allFindings.push(
      ...await this.ruleStaleWorktreePath(project, projectPath),
    );

    // Rules 13 & 14: initiative plan checks
    const initiativePlanPath = await this.findInitiativePlan(projectPath);
    if (initiativePlanPath) {
      try {
        const initiativePlanResult = await this.introspector.parseSlicePlan(initiativePlanPath);
        allFindings.push(
          ...await this.ruleInitiativePlanStatusVsEntries(initiativePlanPath, initiativePlanResult),
        );
        allFindings.push(
          ...await this.ruleInitiativeEntryVsArch(initiativePlanPath, initiativePlanResult, projectPath),
        );
        allFindings.push(
          ...ruleInitiativeEntryStatusVsPlan(initiativePlanResult, ConsistencyChecker.plansByFileIndex(parsedPlans)),
        );
      } catch {
        // Skip if initiative plan is unparseable
      }
    }

    // Rule 12: frontmatter schema validation across all documents
    allFindings.push(
      ...await this.ruleFrontmatterSchema(projectPath, project.name),
    );

    // Rule 15: personal-scope config keys committed to the shared project file
    allFindings.push(
      ...await this.rulePersonalConfigInSharedFile(projectPath),
    );

    // Rule 16: DEVLOG.md over devlog.max_bytes (slice 936)
    allFindings.push(
      ...await this.ruleDevlogSize(projectPath, project.name),
    );

    return this.buildResult(projectPath, allFindings);
  }

  /**
   * Apply non-destructive corrections to a check result's fixable findings.
   * Writes in place with no worktree routing: callers with worktrees go
   * through planRoutedFixes + applyFixPlan (slice 213), which call this per view.
   */
  async applyFixes(
    checkResult: ConsistencyCheckResult,
    dateStamp: string = formatDateProject()
  ): Promise<ConsistencyFixResult> {
    const fixLog: ConsistencyFixResult['fixLog'] = [];
    const fixErrors: string[] = [];
    let fixed = 0;

    for (const finding of checkResult.findings) {
      if (!finding.fixable || !finding.fixAction) continue;

      try {
        if (finding.fixAction.type === 'update-checkbox') {
          const { lineIndex, checked } = finding.fixAction.detail as {
            lineIndex: number;
            checked: boolean;
          };
          const entry = await updateCheckbox(finding.fixAction.filePath, lineIndex, checked);
          entry.rule = finding.rule;
          fixLog.push(entry);
          fixed++;
        } else if (finding.fixAction.type === 'update-frontmatter') {
          const { key, value } = finding.fixAction.detail as { key: string; value: string };
          const entry = await updateFrontmatterField(finding.fixAction.filePath, key, value, dateStamp);
          entry.rule = finding.rule;
          fixLog.push(entry);
          fixed++;
        } else if (finding.fixAction.type === 'update-line-status') {
          const { lineIndex, value } = finding.fixAction.detail as { lineIndex: number; value: string };
          const entry = await updateLineStatus(finding.fixAction.filePath, lineIndex, value);
          entry.rule = finding.rule;
          fixLog.push(entry);
          fixed++;
        } else if (finding.fixAction.type === ARCHIVE_DEVLOG_ACTION) {
          const entry = await applyArchiveDevlogFix(this.config, finding, dateStamp);
          if (entry) {
            fixLog.push(entry);
            fixed++;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        fixErrors.push(`Fix failed for ${finding.rule}: ${msg}`);
      }
    }

    return { ...checkResult, fixed, fixLog, fixErrors, deferred: [], commits: [] };
  }

  // --- Per-slice check logic ---

  /** Run rules 1-5 against a single slice, returning raw findings (no prefix). */
  private async checkSlice(
    projectPath: string,
    sliceIndex: number,
    slicePlanResult: { entries: SlicePlanEntry[] } | null,
    slicePlanPath: string | null,
    resolvedGate: ResolvedGate | null,
  ): Promise<ConsistencyFinding[]> {
    const docs = await this.safeDetectDocuments(projectPath, sliceIndex);
    const taskResult = await this.safeParseTaskFile(docs?.taskFile, projectPath);
    const sliceFrontmatter = await this.safeParseFrontmatter(docs?.sliceDesign, projectPath);

    // Prefer an explicit (NNN) entry over an auto-numbered one sharing the index (#67),
    // so a real slice never resolves to a placeholder.
    const indexMatches = slicePlanResult?.entries.filter((e) => e.index === sliceIndex) ?? [];
    const planEntry =
      indexMatches.find((e) => e.indexSource === 'explicit') ??
      indexMatches.find((e) => e.indexSource === 'fallback') ??
      null;
    const sliceDesignRel = docs?.sliceDesign ?? null;

    const findings: ConsistencyFinding[] = [];

    // A deprecated or deferred declaration (plan line or design frontmatter) outranks task and
    // checkbox state, so the rules that compare those never propose overriding it (#148).
    const declaredInactive =
      isDeclaredInactive(planEntry?.status) ||
      isDeclaredInactive(sliceFrontmatter?.found ? normalizeStatus(sliceFrontmatter.data.status) : undefined);

    if (!declaredInactive) {
      findings.push(
        ...this.ruleTaskVsPlan(taskResult, planEntry, slicePlanPath, slicePlanResult, sliceIndex),
      );
    }
    findings.push(
      ...this.ruleFrontmatterVsComputed(sliceFrontmatter, taskResult, sliceDesignRel, projectPath, sliceIndex),
    );
    findings.push(
      ...this.ruleMissingArtifacts(docs, planEntry, sliceIndex),
    );
    if (!declaredInactive) {
      findings.push(
        ...this.rulePlanVsFrontmatter(planEntry, sliceFrontmatter, slicePlanPath, sliceDesignRel, projectPath, sliceIndex),
      );
    }

    const taskFileFrontmatter = await this.safeParseTaskFileFrontmatter(docs?.taskFile, projectPath);
    findings.push(
      ...this.ruleTaskFileStatus(taskResult, taskFileFrontmatter, sliceIndex),
    );

    findings.push(
      ...await this.ruleReviewGate(planEntry, sliceIndex, projectPath, slicePlanPath, resolvedGate, docs),
    );

    // Same scope as the navigator gate (D4): a slice whose tasks are all done is past the point of blocking.
    if (sliceDesignRel && taskResult?.inferredStatus !== STATUS.Complete) {
      findings.push(...await this.pendingDecisionFindings(projectPath, sliceDesignRel, sliceIndex));
    }

    return findings;
  }

  // --- Detection Rules ---

  /** Rule 1: Task completion vs. slice plan checkbox */
  private ruleTaskVsPlan(
    taskResult: TaskFileResult | null,
    planEntry: SlicePlanEntry | null,
    slicePlanPath: string | null,
    slicePlanResult: { entries: SlicePlanEntry[] } | null,
    sliceIndex: number,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];

    if (!taskResult || !planEntry || !slicePlanPath || !slicePlanResult) return findings;

    const tasksComplete = taskResult.inferredStatus === STATUS.Complete;
    const sliceChecked = planEntry.isChecked;

    if (tasksComplete && !sliceChecked) {
      findings.push({
        rule: 'task-vs-plan',
        severity: 'warning',
        location: slicePlanPath,
        description: `Tasks complete (${taskResult.completedTasks}/${taskResult.totalTasks}) but slice ${sliceIndex} is unchecked in plan`,
        suggestedFix: `Check the slice plan entry for (${sliceIndex})`,
        fixable: true,
        fixAction: {
          type: 'update-checkbox',
          filePath: slicePlanPath,
          detail: { lineIndex: planEntry.lineIndex, checked: true, entryIndex: sliceIndex },
          subjectIndex: sliceIndex,
        },
      });
    }

    if (sliceChecked && !tasksComplete) {
      findings.push({
        rule: 'task-vs-plan',
        severity: 'error',
        location: slicePlanPath,
        description: `Slice ${sliceIndex} is checked in plan but tasks are incomplete (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: `Uncheck the slice plan entry for (${sliceIndex})`,
        fixable: true,
        fixAction: {
          type: 'update-checkbox',
          filePath: slicePlanPath,
          detail: { lineIndex: planEntry.lineIndex, checked: false, entryIndex: sliceIndex },
          subjectIndex: sliceIndex,
        },
      });
    }

    // Not-started boundary (TD-4): tasks have started (any checked, not all) but
    // the plan entry is still unchecked. Not fixable — there is no single correct
    // auto-fix for "in progress" (don't check the box; there's no in-progress
    // checkbox state to write).
    if (taskResult.inferredStatus === STATUS.InProgress && !sliceChecked) {
      findings.push({
        rule: 'task-vs-plan',
        severity: 'warning',
        location: slicePlanPath,
        description: `Tasks in progress (${taskResult.completedTasks}/${taskResult.totalTasks}) but slice ${sliceIndex} is unchecked in plan`,
        suggestedFix: `No single auto-fix for in_progress — leave the slice plan entry for (${sliceIndex}) unchecked until tasks complete`,
        fixable: false,
      });
    }

    return findings;
  }

  /** Rule 2: Frontmatter status vs. computed state */
  private ruleFrontmatterVsComputed(
    frontmatter: FrontmatterResult | null,
    taskResult: TaskFileResult | null,
    sliceDesignRelPath: string | null,
    projectPath: string,
    sliceIndex: number,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];

    if (!frontmatter?.found || !frontmatter.data.status) return findings;
    if (!taskResult) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const fmStatus = normalizeStatus(frontmatter.data.status);
    const tasksComplete = taskResult.inferredStatus === STATUS.Complete;
    const sliceDesignFullPath = sliceDesignRelPath
      ? join(projectPath, sliceDesignRelPath)
      : frontmatter.filePath;

    if (fmStatus === STATUS.Complete && !tasksComplete) {
      findings.push({
        rule: 'frontmatter-vs-computed',
        severity: 'error',
        location: sliceDesignFullPath,
        description: `Frontmatter status is "complete" but tasks are incomplete (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: 'Update frontmatter status to "in_progress"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: sliceDesignFullPath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: sliceIndex,
        },
      });
    }

    if ((fmStatus === STATUS.InProgress || fmStatus === STATUS.NotStarted) && tasksComplete) {
      findings.push({
        rule: 'frontmatter-vs-computed',
        severity: 'warning',
        location: sliceDesignFullPath,
        description: `Frontmatter status is "${frontmatter.data.status}" but all tasks are complete (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: 'Update frontmatter status to "complete"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: sliceDesignFullPath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: sliceIndex,
        },
      });
    }

    // Not-started boundary (TD-4): tasks have started but design frontmatter
    // still says not-started. Mirrors the branch above — same fix-action shape,
    // different target value.
    if (fmStatus === STATUS.NotStarted && taskResult.inferredStatus === STATUS.InProgress) {
      findings.push({
        rule: 'frontmatter-vs-computed',
        severity: 'warning',
        location: sliceDesignFullPath,
        description: `Frontmatter status is "not_started" but tasks are in progress (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: 'Update frontmatter status to "in_progress"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: sliceDesignFullPath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: sliceIndex,
        },
      });
    }

    return findings;
  }

  /** Rule 3: Missing artifact cross-references */
  private ruleMissingArtifacts(
    docs: { taskFile: string[] | null; sliceDesign: string | null } | null,
    planEntry: SlicePlanEntry | null,
    sliceIndex: number,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];

    const hasTaskFile = docs?.taskFile !== null && docs?.taskFile !== undefined;
    const hasSliceDesign = docs?.sliceDesign !== null && docs?.sliceDesign !== undefined;
    const hasPlanEntry = planEntry !== null;

    if (hasTaskFile && !hasPlanEntry) {
      findings.push({
        rule: 'missing-artifact',
        severity: 'info',
        location: docs.taskFile![0],
        description: `Task file exists for slice ${sliceIndex} but no matching slice plan entry found`,
        suggestedFix: 'Add an entry for this slice to the slice plan',
        fixable: false,
      });
    }

    // Only flag missing task file when a slice design exists — otherwise the
    // slice is in normal pre-work state (planned but not yet designed), which
    // generates noise on every project with a long backlog.
    if (hasPlanEntry && hasSliceDesign && !hasTaskFile) {
      findings.push({
        rule: 'missing-artifact',
        severity: 'info',
        location: `slice plan entry ${sliceIndex}`,
        description: `Slice ${sliceIndex} (${planEntry.name}) has a design but no task file`,
        suggestedFix: 'Create a task file to begin implementation',
        fixable: false,
      });
    }

    return findings;
  }

  /** Rule 4: Plan checkbox vs. slice frontmatter status */
  private rulePlanVsFrontmatter(
    planEntry: SlicePlanEntry | null,
    frontmatter: FrontmatterResult | null,
    slicePlanPath: string | null,
    sliceDesignRelPath: string | null,
    projectPath: string,
    sliceIndex: number,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];

    if (!planEntry || !frontmatter?.found || !frontmatter.data.status) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const fmStatus = normalizeStatus(frontmatter.data.status);
    const planChecked = planEntry.isChecked;
    const sliceDesignFullPath = sliceDesignRelPath
      ? join(projectPath, sliceDesignRelPath)
      : frontmatter.filePath;

    if (planChecked && fmStatus !== STATUS.Complete) {
      findings.push({
        rule: 'plan-vs-frontmatter',
        severity: 'warning',
        location: sliceDesignFullPath,
        description: `Slice plan entry is checked but frontmatter status is "${frontmatter.data.status}"`,
        suggestedFix: 'Update frontmatter status to "complete"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: sliceDesignFullPath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: sliceIndex,
        },
      });
    }

    if (!planChecked && fmStatus === STATUS.Complete && slicePlanPath) {
      findings.push({
        rule: 'plan-vs-frontmatter',
        severity: 'warning',
        location: slicePlanPath,
        description: `Frontmatter status is "complete" but slice plan entry is unchecked`,
        suggestedFix: 'Check the slice plan entry',
        fixable: true,
        fixAction: {
          type: 'update-checkbox',
          filePath: slicePlanPath,
          detail: { lineIndex: planEntry.lineIndex, checked: true },
          subjectIndex: sliceIndex,
        },
      });
    }

    return findings;
  }

  /** Rule 5: Task file frontmatter status vs. computed task completion */
  private ruleTaskFileStatus(
    taskResult: TaskFileResult | null,
    taskFrontmatter: FrontmatterResult | null,
    sliceIndex: number,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];

    if (!taskResult || !taskFrontmatter?.found || !taskFrontmatter.data.status) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const fmStatus = normalizeStatus(taskFrontmatter.data.status);
    const computed = taskResult.inferredStatus;
    const taskFilePath = taskFrontmatter.filePath;

    if (fmStatus === STATUS.Complete && computed !== STATUS.Complete) {
      findings.push({
        rule: 'task-file-status',
        severity: 'error',
        location: taskFilePath,
        description: `Task file status is "complete" but tasks are incomplete (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: 'Update task file status to "in_progress"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: taskFilePath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: sliceIndex,
        },
      });
    }

    if (fmStatus !== STATUS.Complete && computed === STATUS.Complete) {
      findings.push({
        rule: 'task-file-status',
        severity: 'warning',
        location: taskFilePath,
        description: `Task file status is "${taskFrontmatter.data.status}" but all tasks are complete (${taskResult.completedTasks}/${taskResult.totalTasks})`,
        suggestedFix: 'Update task file status to "complete"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: taskFilePath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: sliceIndex,
        },
      });
    }

    return findings;
  }

  /**
   * Rules: slice design has decisions pending PM confirmation, or items left for the agent
   * to decide. Reported only (warning); the navigator, not the checker, blocks, and only on
   * the former. No config means the gate is off.
   */
  private async pendingDecisionFindings(
    projectPath: string,
    sliceDesignRel: string,
    sliceIndex: number,
  ): Promise<ConsistencyFinding[]> {
    if (!this.config || !(await isDecisionGateEnabled(this.config))) return [];
    try {
      const { pending, undecided } = await readDesignDecisions(join(projectPath, sliceDesignRel));
      const findings: ConsistencyFinding[] = [];
      const warn = (rule: string, items: PendingDecision[], what: string, suggestedFix: string) => {
        if (items.length === 0) return;
        const listed = items.map((d) => `${d.heading} (line ${d.line})`).join('; ');
        findings.push({
          rule,
          severity: 'warning',
          location: sliceDesignRel,
          description: `Slice ${sliceIndex} design has ${items.length} ${what}: ${listed}`,
          suggestedFix,
          fixable: false,
        });
      };
      warn(
        PENDING_DECISION_RULE,
        pending,
        `decision${pending.length !== 1 ? 's' : ''} pending PM confirmation`,
        `Decide in-slice items yourself, ask the PM only for one of the BLOCKED reasons, and set each status line to decided in ${sliceDesignRel}`,
      );
      warn(
        UNDECIDED_ITEM_RULE,
        undecided,
        `undecided item${undecided.length !== 1 ? 's' : ''}`,
        `Decide each item yourself and set its status line to decided in ${sliceDesignRel}`,
      );
      return findings;
    } catch (err) {
      // Per-slice catch so one unreadable design degrades to a finding and the run continues;
      // the same reason safeEvaluateGate catches. The read error itself is reported, not dropped.
      const message = err instanceof Error ? err.message : String(err);
      return [{
        rule: PENDING_DECISION_RULE,
        severity: 'error',
        location: sliceDesignRel,
        description: `Failed to read ${sliceDesignRel} for pending decisions: ${message}`,
        suggestedFix: `Make ${sliceDesignRel} readable and re-run the check`,
        fixable: false,
      }];
    }
  }

  /**
   * Wraps a single evaluateReviewGate() call so a throw (e.g. malformed review-gate
   * frontmatter) degrades to one error-severity finding instead of aborting the whole
   * check/checkAll run. Follows the safe*() convention used elsewhere in this class.
   */
  private async safeEvaluateGate(
    projectPath: string,
    index: number,
    boundary: Boundary,
    resolvedGate: ResolvedGate,
    fallbackLocation: string,
    planEntry: SlicePlanEntry | null = null,
  ): Promise<{ gate: GateResult | null; errorFinding: ConsistencyFinding | null }> {
    try {
      // A plan entry may be retroactive (skipped, D3); an architecture has no entry.
      const gate = planEntry
        ? await evaluateEntryGate(projectPath, planEntry, boundary, this.config!, resolvedGate)
        : await evaluateReviewGate(projectPath, index, boundary, this.config!, resolvedGate);
      return { gate, errorFinding: null };
    } catch (err) {
      const reviewType = positionToReviewType(boundary);
      const message = err instanceof Error ? err.message : String(err);
      return {
        gate: null,
        errorFinding: {
          rule: 'review-gate',
          severity: 'error',
          location: fallbackLocation,
          description: `Failed to evaluate the ${reviewType} review gate for ${index}: ${message}`,
          suggestedFix: `Fix the frontmatter for ${index} and re-run the check`,
          fixable: false,
        },
      };
    }
  }

  /**
   * Builds the pending-review/review-failed finding for a resolved (non-null, non-error)
   * gate evaluation. Shared by ruleReviewGate (slice boundaries) and ruleArchReviewGate
   * (arch boundary) — they differ only in entity label and pending-review location.
   */
  private buildGateFinding(
    result: GateEvaluation,
    boundary: Boundary,
    entityLabel: string,
    index: number,
    projectPath: string,
    pendingLocation: string,
  ): ConsistencyFinding {
    const reviewType = positionToReviewType(boundary);
    if (result.status === 'pending-review') {
      return {
        rule: 'review-gate',
        severity: 'warning',
        location: pendingLocation,
        description: result.rationale,
        suggestedFix: `Run the ${reviewType} review for ${entityLabel} ${index}`,
        fixable: false,
      };
    }
    return {
      rule: 'review-gate',
      severity: 'error',
      location: join(projectPath, result.artifactPath!),
      description: result.rationale,
      suggestedFix: `Resolve the review findings or rerun the ${reviewType} review for ${entityLabel} ${index}`,
      fixable: false,
    };
  }

  /** Rule: slice marked complete in the plan but its code review is absent or failing. */
  private async ruleReviewGate(
    planEntry: SlicePlanEntry | null,
    sliceIndex: number,
    projectPath: string,
    slicePlanPath: string | null,
    resolvedGate: ResolvedGate | null,
    docs: { taskFile: string[] | null; sliceDesign: string | null } | null,
  ): Promise<ConsistencyFinding[]> {
    if (!this.config || resolvedGate === null) return [];
    if (slicePlanPath === null) return [];

    const findings: ConsistencyFinding[] = [];
    // Exemptions and weak clears are reported only while the slice is in flight (TD-5).
    const inFlight = planEntry !== null && !planEntry.isChecked;
    let exemptReason: ExemptReason | null = null;

    const boundaries: { boundary: Boundary; guard: boolean }[] = [
      { boundary: 'preTasks', guard: docs?.sliceDesign !== null && docs?.sliceDesign !== undefined },
      { boundary: 'preImplementation', guard: !!docs?.taskFile && docs.taskFile.length > 0 },
      // Note: preAdvance runs only for a checked entry, so it never reaches the inFlight
      // weak-clear branch below. Code-review weak clears are deliberately not reported
      // (TD-5: incomplete plan entries only). Loosening this guard changes that.
      {
        boundary: 'preAdvance',
        guard: !!planEntry?.isChecked && docs?.sliceDesign !== null && docs?.sliceDesign !== undefined,
      },
    ];

    for (const { boundary, guard } of boundaries) {
      if (!guard) continue;

      const { gate: result, errorFinding } = await this.safeEvaluateGate(
        projectPath, sliceIndex, boundary, resolvedGate, slicePlanPath, planEntry,
      );
      if (errorFinding) {
        findings.push(errorFinding);
        continue;
      }
      if (result?.status === 'exempt' && result.reason === EXEMPT_REASON.ReviewNone) {
        exemptReason = result.reason;
      } else if (result?.status === 'clears' && inFlight) {
        findings.push(...this.buildWeakClearFindings(result.weakParts, projectPath));
        findings.push(...this.buildAcceptedFindings(result.acceptedParts, projectPath));
      }
      if (!isBlockingGate(result)) continue;

      findings.push(
        this.buildGateFinding(result, boundary, 'slice', sliceIndex, projectPath, slicePlanPath),
      );
    }

    // One finding per exempt slice, not per boundary: exemption is a property of the slice.
    if (exemptReason !== null && inFlight && docs?.sliceDesign) {
      findings.push({
        rule: 'review-gate',
        severity: 'info',
        location: join(projectPath, docs.sliceDesign),
        description: `Slice ${sliceIndex} is review-exempt (${EXEMPT_NOTE[exemptReason]}) — slice, tasks, and code review gates are skipped. Confirm this is intended.`,
        suggestedFix: 'If reviews are owed, remove review: none from the slice design frontmatter',
        fixable: false,
      });
    }

    return findings;
  }

  /**
   * One info finding per review part that cleared on weak provenance (TD-5). Uses the
   * evidence the gate already parsed, so no second read of the review.
   */
  private buildWeakClearFindings(weakParts: WeakPart[], projectPath: string): ConsistencyFinding[] {
    return weakParts.map((part) => ({
      rule: 'review-gate',
      severity: 'info',
      location: join(projectPath, part.path),
      description: `Review ${part.path} cleared on weak provenance (${part.evidence}). Set ${WEAK_PASS_KEY} to block such verdicts.`,
      suggestedFix: `Rerun the review for a stated verdict, or set ${WEAK_PASS_KEY} to concerns or fail`,
      fixable: false,
    }));
  }

  /** One info finding per review part that cleared only on the PM's acceptance, so it never reads as a pass. */
  private buildAcceptedFindings(acceptedParts: AcceptedPart[], projectPath: string): ConsistencyFinding[] {
    return acceptedParts.map((part) => ({
      rule: 'review-gate',
      severity: 'info',
      location: join(projectPath, part.path),
      description: `Review ${part.path} has verdict ${part.verdict} but was accepted by the PM on ${part.acceptedOn} (${PM_ACCEPTED_KEY}); the gate treats it as cleared.`,
      suggestedFix: `Remove ${PM_ACCEPTED_KEY} from the review to block on its verdict again`,
      fixable: false,
    }));
  }

  // --- Aggregate Rules (checkAll only) ---

  /** Rule 6: Duplicate slice index detection */
  private ruleDuplicateIndex(
    entries: SlicePlanEntry[],
    slicePlanPath: string,
  ): ConsistencyFinding[] {
    const findings: ConsistencyFinding[] = [];
    const indexMap = new Map<number, SlicePlanEntry[]>();

    for (const entry of entries) {
      const group = indexMap.get(entry.index) ?? [];
      group.push(entry);
      indexMap.set(entry.index, group);
    }

    for (const [index, group] of indexMap) {
      if (group.length < 2) continue;
      const explicit = group.filter((e) => e.indexSource === 'explicit').map((e) => e.name);
      const fallback = group.filter((e) => e.indexSource === 'fallback').map((e) => e.name);
      // Mixed sources (#67): an unindexed entry was auto-numbered into a real index.
      // All-fallback can't occur within one file (the fallback counter is monotonic).
      const mixed = explicit.length > 0 && fallback.length > 0;
      findings.push({
        rule: 'duplicate-index',
        severity: 'error',
        location: slicePlanPath,
        description: mixed
          ? `Slice index ${index}: '(${index}) ${explicit.join("' and '")}' collides with auto-numbered unindexed entry '${fallback.join("' and '")}'`
          : `Duplicate slice index ${index}: '${group.map((e) => e.name).join("' and '")}'`,
        suggestedFix: mixed ? 'Give the unindexed entry an explicit (NNN) index' : 'Renumber one of the entries',
        fixable: false,
      });
    }

    return findings;
  }

  /** Rule 7: Plan status vs. all-entries-complete */
  private async rulePlanStatusVsEntries(
    slicePlanPath: string,
    slicePlanResult: SlicePlanResult,
  ): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];

    let planFrontmatter: FrontmatterResult;
    try {
      planFrontmatter = await this.introspector.parseFrontmatter(slicePlanPath);
    } catch {
      return findings;
    }

    if (!planFrontmatter.found) return findings;

    const allComplete = slicePlanResult.completedSlices === slicePlanResult.totalSlices;
    const planIndex = ConsistencyChecker.extractFileIndex(slicePlanPath);

    // Missing status is now handled by Rule 12 (frontmatter-schema)
    if (!planFrontmatter.data.status) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const planStatus = normalizeStatus(planFrontmatter.data.status);

    if (planStatus === STATUS.Complete && !allComplete) {
      findings.push({
        rule: 'plan-status-vs-entries',
        severity: 'warning',
        location: slicePlanPath,
        description: `Plan status is "complete" but only ${slicePlanResult.completedSlices}/${slicePlanResult.totalSlices} entries are checked`,
        suggestedFix: 'Update plan frontmatter status to "in_progress"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: slicePlanPath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: planIndex,
        },
      });
    }

    const started = startedButNotStartedFinding({
      rule: 'plan-status-vs-entries',
      filePath: slicePlanPath,
      label: 'Plan',
      declared: planStatus,
      plan: slicePlanResult,
      subjectIndex: planIndex,
    });
    if (started) findings.push(started);

    if (planStatus !== STATUS.Complete && allComplete && slicePlanResult.totalSlices > 0) {
      findings.push({
        rule: 'plan-status-vs-entries',
        severity: 'warning',
        location: slicePlanPath,
        description: `All ${slicePlanResult.totalSlices} entries are checked but plan status is "${planFrontmatter.data.status}"`,
        suggestedFix: 'Update plan frontmatter status to "complete"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: slicePlanPath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: planIndex,
        },
      });
    }

    return findings;
  }

  /**
   * Rule 9: pre-slice-plan (arch) review gate — checkAll() only. The arch boundary
   * is keyed by arch index, not slice index, so it doesn't belong in per-slice
   * ruleReviewGate(); it audits every discovered architecture file the same way
   * ruleArchStatusVsPlans does.
   */
  private async ruleArchReviewGate(
    project: ProjectData,
    projectPath: string,
    resolvedGate: ResolvedGate | null,
  ): Promise<ConsistencyFinding[]> {
    if (!this.config || resolvedGate === null) return [];

    const archFiles = await this.discoverAllArchFiles(projectPath);
    const allArchPaths = new Set(archFiles);
    if (project.fileArch) {
      const configuredArchRel = resolveArtifactPath('fileArch', project.fileArch);
      if (configuredArchRel) allArchPaths.add(join(projectPath, configuredArchRel));
    }

    const findings: ConsistencyFinding[] = [];

    for (const archPath of allArchPaths) {
      const archIndex = ConsistencyChecker.extractFileIndex(archPath);
      if (archIndex === null) continue;

      const { gate: result, errorFinding } = await this.safeEvaluateGate(
        projectPath, archIndex, 'preSlicePlan', resolvedGate, archPath,
      );
      if (errorFinding) {
        findings.push(errorFinding);
        continue;
      }
      if (!isBlockingGate(result)) continue;

      findings.push(
        this.buildGateFinding(result, 'preSlicePlan', 'architecture', archIndex, projectPath, archPath),
      );
    }

    return findings;
  }

  /** Rule 8: Architecture status vs. all-plans-complete */
  private async ruleArchStatusVsPlans(
    archPath: string,
    slicePlanResult: SlicePlanResult,
  ): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];

    let archFrontmatter: FrontmatterResult;
    try {
      archFrontmatter = await this.introspector.parseFrontmatter(archPath);
    } catch {
      return findings;
    }

    if (!archFrontmatter.found || !archFrontmatter.data.status) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const archStatus = normalizeStatus(archFrontmatter.data.status);
    const allComplete = slicePlanResult.completedSlices === slicePlanResult.totalSlices;
    const archIndex = ConsistencyChecker.extractFileIndex(archPath);
    const archLabel = archIndex !== null ? `Architecture (${archIndex})` : `Architecture (${archPath.split('/').pop()})`;

    if (archStatus === STATUS.Complete && !allComplete) {
      findings.push({
        rule: 'arch-status-vs-plans',
        severity: 'warning',
        location: archPath,
        description: `${archLabel} status is "complete" but plan has unchecked entries (${slicePlanResult.completedSlices}/${slicePlanResult.totalSlices})`,
        suggestedFix: `Update ${archLabel} frontmatter status to "in_progress"`,
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: archPath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: archIndex,
        },
      });
    }

    const started = startedButNotStartedFinding({
      rule: 'arch-status-vs-plans',
      filePath: archPath,
      label: archLabel,
      declared: archStatus,
      plan: slicePlanResult,
      subjectIndex: archIndex,
    });
    if (started) findings.push(started);

    if (archStatus !== STATUS.Complete && allComplete && slicePlanResult.totalSlices > 0) {
      findings.push({
        rule: 'arch-status-vs-plans',
        severity: 'warning',
        location: archPath,
        description: `All ${slicePlanResult.totalSlices} plan entries are checked but ${archLabel} status is "${archFrontmatter.data.status}"`,
        suggestedFix: `Update ${archLabel} frontmatter status to "complete"`,
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: archPath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: archIndex,
        },
      });
    }

    return findings;
  }


  /** Find the initiative plan file for a project. Delegates to shared utility. */
  private async findInitiativePlan(projectPath: string): Promise<string | null> {
    return resolveInitiativePlanPath(projectPath);
  }

  /** Rule 13: Initiative plan entry checkbox vs. arch doc status */
  private async ruleInitiativeEntryVsArch(
    initiativePlanPath: string,
    initiativePlanResult: SlicePlanResult,
    projectPath: string,
  ): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];

    // Build index → arch file map
    const archFiles = await this.discoverAllArchFiles(projectPath);
    const archByIndex = new Map<number, string>();
    for (const archPath of archFiles) {
      const idx = ConsistencyChecker.extractFileIndex(archPath);
      if (idx !== null) archByIndex.set(idx, archPath);
    }

    for (const entry of initiativePlanResult.entries) {
      const archPath = archByIndex.get(entry.index);
      if (!archPath) continue;

      let archFrontmatter: FrontmatterResult;
      try {
        archFrontmatter = await this.introspector.parseFrontmatter(archPath);
      } catch {
        continue;
      }

      if (!archFrontmatter.found || !archFrontmatter.data.status) continue;

      // Lenient read: on-disk documents may carry any historical spelling
      const archStatus = normalizeStatus(archFrontmatter.data.status);
      const archComplete = archStatus === STATUS.Complete;

      if (archComplete && !entry.isChecked) {
        findings.push({
          rule: 'initiative-entry-vs-arch',
          severity: 'warning',
          location: initiativePlanPath,
          description: `Architecture (${entry.index}) is complete but initiative plan entry "${entry.name}" is unchecked`,
          suggestedFix: `Check the initiative plan entry for (${entry.index})`,
          fixable: true,
          fixAction: {
            type: 'update-checkbox',
            filePath: initiativePlanPath,
            detail: { lineIndex: entry.lineIndex, checked: true, entryIndex: entry.index },
            subjectIndex: entry.index,
          },
        });
      }

      if (entry.isChecked && !archComplete) {
        findings.push({
          rule: 'initiative-entry-vs-arch',
          severity: 'warning',
          location: archPath,
          description: `Initiative plan entry "${entry.name}" (${entry.index}) is checked but architecture status is "${archFrontmatter.data.status}"`,
          suggestedFix: 'Update architecture frontmatter status to "complete"',
          fixable: true,
          fixAction: {
            type: 'update-frontmatter',
            filePath: archPath,
            detail: { key: 'status', value: STATUS.Complete },
            subjectIndex: entry.index,
          },
        });
      }

      // Check that the associated slice plan is fully complete before the initiative entry is checked
      if (entry.isChecked) {
        const slicePlans = await this.discoverAllSlicePlans(projectPath);
        const slicePlanPath = slicePlans.find((p) => {
          const base = p.split('/').pop() ?? '';
          return new RegExp(`^${entry.index}-slices\\.`).test(base);
        });
        if (slicePlanPath) {
          const slicePlan = await this.introspector.parseSlicePlan(slicePlanPath);
          const incomplete = slicePlan.totalSlices - slicePlan.completedSlices;
          if (incomplete > 0) {
            findings.push({
              rule: 'initiative-entry-vs-arch',
              severity: 'warning',
              location: initiativePlanPath,
              description: `Initiative plan entry "${entry.name}" (${entry.index}) is checked but slice plan has ${incomplete} incomplete slice${incomplete !== 1 ? 's' : ''}`,
              suggestedFix: `Uncheck the initiative entry or complete the remaining ${incomplete} slice${incomplete !== 1 ? 's' : ''}`,
              fixable: false,
            });
          }
        }
      }
    }

    return findings;
  }

  /** Rule 14: Initiative plan frontmatter status vs. all entries checked */
  private async ruleInitiativePlanStatusVsEntries(
    initiativePlanPath: string,
    initiativePlanResult: SlicePlanResult,
  ): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];

    let planFrontmatter: FrontmatterResult;
    try {
      planFrontmatter = await this.introspector.parseFrontmatter(initiativePlanPath);
    } catch {
      return findings;
    }

    if (!planFrontmatter.found || !planFrontmatter.data.status) return findings;

    // Lenient read: on-disk documents may carry any historical spelling
    const planStatus = normalizeStatus(planFrontmatter.data.status);
    const initiativeIndex = ConsistencyChecker.extractFileIndex(initiativePlanPath);
    const allComplete =
      initiativePlanResult.totalSlices > 0 &&
      initiativePlanResult.completedSlices === initiativePlanResult.totalSlices;

    if (planStatus === STATUS.Complete && !allComplete) {
      findings.push({
        rule: 'initiative-plan-status-vs-entries',
        severity: 'warning',
        location: initiativePlanPath,
        description: `Initiative plan status is "complete" but only ${initiativePlanResult.completedSlices}/${initiativePlanResult.totalSlices} entries are checked`,
        suggestedFix: 'Update initiative plan frontmatter status to "in_progress"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: initiativePlanPath,
          detail: { key: 'status', value: STATUS.InProgress },
          subjectIndex: initiativeIndex,
        },
      });
    }

    const started = startedButNotStartedFinding({
      rule: 'initiative-plan-status-vs-entries',
      filePath: initiativePlanPath,
      label: 'Initiative plan',
      declared: planStatus,
      plan: initiativePlanResult,
      subjectIndex: initiativeIndex,
    });
    if (started) findings.push(started);

    if (planStatus !== STATUS.Complete && allComplete) {
      findings.push({
        rule: 'initiative-plan-status-vs-entries',
        severity: 'warning',
        location: initiativePlanPath,
        description: `All ${initiativePlanResult.totalSlices} initiative entries are checked but plan status is "${planFrontmatter.data.status}"`,
        suggestedFix: 'Update initiative plan frontmatter status to "complete"',
        fixable: true,
        fixAction: {
          type: 'update-frontmatter',
          filePath: initiativePlanPath,
          detail: { key: 'status', value: STATUS.Complete },
          subjectIndex: initiativeIndex,
        },
      });
    }

    return findings;
  }

  /** Rule 10: Stale worktree paths — worktree path missing or not a git worktree */
  private async ruleStaleWorktreePath(
    project: ProjectData,
    projectPath: string,
    listWorktreesFn?: (repoPath: string) => Promise<WorktreeInfo[]>,
    pathExistsFn: (p: string) => boolean = existsSync,
  ): Promise<ConsistencyFinding[]> {
    if (!project.worktrees || project.worktrees.length === 0) return [];

    let gitWorktrees: WorktreeInfo[];
    try {
      if (listWorktreesFn) {
        gitWorktrees = await listWorktreesFn(projectPath);
      } else {
        // Dynamic import to avoid hard dependency on GitWorktreeDiscovery at module level
        const { GitWorktreeDiscovery } = await import('../git/index.js');
        gitWorktrees = await new GitWorktreeDiscovery().listWorktrees(projectPath);
      }
    } catch {
      return [];
    }

    const gitPaths = new Set(gitWorktrees.map((wt) => wt.path));
    const findings: ConsistencyFinding[] = [];

    for (const wt of project.worktrees) {
      if (!wt.worktreePath) continue;

      if (!pathExistsFn(wt.worktreePath)) {
        findings.push({
          rule: 'stale-worktree-path',
          severity: 'warning',
          location: projectPath,
          description: `Worktree '${wt.name}' path '${wt.worktreePath}' no longer exists on disk`,
          suggestedFix: `Run 'cf worktree update "${wt.name}" --path <new-path>' or 'cf worktree rm "${wt.name}"'`,
          fixable: false,
        });
      } else if (!gitPaths.has(wt.worktreePath)) {
        findings.push({
          rule: 'stale-worktree-path',
          severity: 'warning',
          location: projectPath,
          description: `Worktree '${wt.name}' path '${wt.worktreePath}' is not a registered git worktree`,
          suggestedFix: `Run 'cf worktree update "${wt.name}" --path <new-path>' or 'cf worktree rm "${wt.name}"'`,
          fixable: false,
        });
      }
    }

    return findings;
  }

  /**
   * Rule 15: personal-scope config keys present in the shared project file.
   * Detects the pre-migration case (a personal key committed to
   * .context-forge.toml before this classification existed, or set there by
   * an older/buggy scope-resolution path). Not fixable here by design — the
   * fix is a cross-file move (`cf config migrate-personal`), which doesn't
   * fit the update-checkbox/update-frontmatter fixAction shape.
   */
  private async rulePersonalConfigInSharedFile(projectPath: string): Promise<ConsistencyFinding[]> {
    if (!this.config) return [];

    const findings: ConsistencyFinding[] = [];
    const sharedPath = getProjectConfigPath(projectPath);
    const personalPath = getProjectPersonalConfigPath(projectPath);

    for (const [key, def] of Object.entries(CONFIG_KEYS)) {
      if (def.scope !== ConfigScope.Personal) continue;

      const { shared } = await this.config.getRawProjectFileValues(key);
      if (shared === undefined) continue;

      findings.push({
        rule: 'personal-config-in-shared-file',
        severity: 'warning',
        location: sharedPath,
        description: `Personal-scope key "${key}" is present in the shared config file (${sharedPath}); it belongs in the personal config file (${personalPath})`,
        suggestedFix: 'Run cf config migrate-personal to move it to the personal config file',
        fixable: false,
      });
    }

    return findings;
  }

  /**
   * Rule 16: DEVLOG.md larger than devlog.max_bytes. A thin caller of the
   * finding builder; like Rule 15 it needs a ConfigManager for the limits.
   */
  private async ruleDevlogSize(projectPath: string, projectName: string): Promise<ConsistencyFinding[]> {
    return this.config ? devlogSizeFindings(this.config, projectPath, projectName) : [];
  }

  // --- Document-wide rules ---

  /**
   * Rule 12: Validate frontmatter against per-docType schema.
   *
   * Discovery (DOC_SCAN_DIRS / discoverAllDocuments) is shared with the
   * standalone `validateFrontmatterFiles` service (`cf validate frontmatter`).
   * Per-file parsing here goes through the injected `IArtifactIntrospector`
   * rather than calling into the service directly, so this rule stays
   * testable via dependency injection like every other rule in this class;
   * `ArtifactIntrospector.parseFrontmatter` is a pass-through to the same
   * underlying `frontmatterParser` the service uses, so results are
   * identical in production.
   */
  private async ruleFrontmatterSchema(projectPath: string, projectName?: string): Promise<ConsistencyFinding[]> {
    const findings: ConsistencyFinding[] = [];
    const documents = await discoverAllDocuments(projectPath);

    for (const docPath of documents) {
      let fm;
      try {
        fm = await this.introspector.parseFrontmatter(docPath);
      } catch {
        continue;
      }

      if (!fm.found) continue;

      const schemaFindings = validateFrontmatter(docPath, fm.data, { projectName });
      const relPath = relative(projectPath, docPath);

      for (const sf of schemaFindings) {
        const finding: ConsistencyFinding = {
          rule: sf.rule,
          severity: sf.severity,
          location: docPath,
          description: `${relPath}: ${sf.description}`,
          suggestedFix: sf.fixAction
            ? `Add ${sf.fixAction.field}: ${sf.fixAction.value} to frontmatter`
            : `Add the missing field to frontmatter`,
          fixable: !!sf.fixAction,
        };

        if (sf.fixAction) {
          finding.fixAction = {
            type: sf.fixAction.type as 'update-frontmatter',
            filePath: docPath,
            detail: { key: sf.fixAction.field, value: sf.fixAction.value },
            subjectIndex: ConsistencyChecker.extractFileIndex(docPath),
          };
        }

        findings.push(finding);
      }
    }

    return findings;
  }

  // --- Helper methods ---

  private emptyResult(projectPath: string): ConsistencyCheckResult {
    return {
      projectPath,
      findings: [],
      totalFindings: 0,
      errors: 0,
      warnings: 0,
      infos: 0,
      summary: 'No inconsistencies found',
    };
  }

  private buildResult(projectPath: string, findings: ConsistencyFinding[]): ConsistencyCheckResult {
    const errors = findings.filter((f) => f.severity === 'error').length;
    const warnings = findings.filter((f) => f.severity === 'warning').length;
    const infos = findings.filter((f) => f.severity === 'info').length;
    const total = findings.length;

    let summary: string;
    if (total === 0) {
      summary = 'No inconsistencies found';
    } else {
      const parts: string[] = [];
      if (errors > 0) parts.push(`${errors} error${errors !== 1 ? 's' : ''}`);
      if (warnings > 0) parts.push(`${warnings} warning${warnings !== 1 ? 's' : ''}`);
      if (infos > 0) parts.push(`${infos} info${infos !== 1 ? 's' : ''}`);
      summary = `${total} finding${total !== 1 ? 's' : ''}: ${parts.join(', ')}`;
    }

    return { projectPath, findings, totalFindings: total, errors, warnings, infos, summary };
  }

  /** Discover all slice plan files in the architecture directory. */
  private async discoverAllSlicePlans(projectPath: string): Promise<string[]> {
    const archDir = join(projectPath, 'project-documents/user/architecture');
    try {
      const files = await readdir(archDir);
      return files
        .filter((f) => /^\d+-slices\..*\.md$/i.test(f))
        .sort()
        .map((f) => join(archDir, f));
    } catch {
      return [];
    }
  }

  /** Discover all architecture files in the architecture directory. */
  private async discoverAllArchFiles(projectPath: string): Promise<string[]> {
    const archDir = join(projectPath, 'project-documents/user/architecture');
    try {
      const files = await readdir(archDir);
      return files
        .filter((f) => /^\d+-arch\..*\.md$/i.test(f))
        .sort()
        .map((f) => join(archDir, f));
    } catch {
      return [];
    }
  }

  /** Extract numeric index prefix from a filename like "140-arch.foo.md" → 140. */
  private static extractFileIndex(filePath: string): number | null {
    const basename = filePath.split('/').pop() ?? '';
    const match = /^(\d+)-/.exec(basename);
    return match ? parseInt(match[1], 10) : null;
  }

  /** Key parsed slice plans by their filename index ("400-slices.foo.md" → 400). */
  private static plansByFileIndex(parsedPlans: ReadonlyMap<string, SlicePlanResult>): Map<number, SlicePlanResult> {
    const byIndex = new Map<number, SlicePlanResult>();
    for (const [planPath, planResult] of parsedPlans) {
      const idx = ConsistencyChecker.extractFileIndex(planPath);
      if (idx !== null && !byIndex.has(idx)) byIndex.set(idx, planResult);
    }
    return byIndex;
  }

  /**
   * Match discovered arch files to their slice plans by shared index prefix.
   * Also includes the project's configured fileArch as fallback (for tests / minimal setups).
   */
  private async discoverArchPlanPairs(
    project: ProjectData,
    projectPath: string,
    knownPlanPaths: Set<string>,
  ): Promise<{ archPath: string; planResult: SlicePlanResult }[]> {
    const archFiles = await this.discoverAllArchFiles(projectPath);

    // Merge configured arch into discovered set (dedup by full path)
    const allArchPaths = new Set(archFiles);
    if (project.fileArch) {
      const configuredArchRel = resolveArtifactPath('fileArch', project.fileArch);
      if (configuredArchRel) allArchPaths.add(join(projectPath, configuredArchRel));
    }

    // Build index → plan path map from discovered + known plans
    const plansByIndex = new Map<number, string>();
    const allPlanFiles = await this.discoverAllSlicePlans(projectPath);
    for (const planPath of allPlanFiles) {
      const idx = ConsistencyChecker.extractFileIndex(planPath);
      if (idx !== null) plansByIndex.set(idx, planPath);
    }
    for (const pp of knownPlanPaths) {
      const idx = ConsistencyChecker.extractFileIndex(pp);
      if (idx !== null && !plansByIndex.has(idx)) plansByIndex.set(idx, pp);
    }

    const pairs: { archPath: string; planResult: SlicePlanResult }[] = [];

    for (const archPath of allArchPaths) {
      const archIdx = ConsistencyChecker.extractFileIndex(archPath);
      if (archIdx === null) continue;

      const planPath = plansByIndex.get(archIdx);
      if (!planPath) continue;

      try {
        const planResult = await this.introspector.parseSlicePlan(planPath);
        pairs.push({ archPath, planResult });
      } catch {
        // Skip unparseable plans
      }
    }

    return pairs;
  }

  private resolveSlicePlanPath(project: ProjectData, projectPath: string): string | null {
    if (!project.fileSlicePlan) return null;
    const relPath = resolveArtifactPath('fileSlicePlan', project.fileSlicePlan);
    return relPath ? join(projectPath, relPath) : null;
  }

  private async safeDetectDocuments(
    projectPath: string,
    sliceIndex: number,
  ): Promise<{ taskFile: string[] | null; sliceDesign: string | null } | null> {
    try {
      const docs = await this.introspector.detectDocuments(projectPath, sliceIndex);
      return { taskFile: docs.taskFile, sliceDesign: docs.sliceDesign };
    } catch {
      return null;
    }
  }

  private async safeParseSlicePlan(
    project: ProjectData,
    projectPath: string,
  ): Promise<SlicePlanResult | null> {
    const planPath = this.resolveSlicePlanPath(project, projectPath);
    if (!planPath) return null;
    try {
      return await this.introspector.parseSlicePlan(planPath);
    } catch {
      return null;
    }
  }

  private async safeParseTaskFile(
    taskFilePaths: string[] | null | undefined,
    projectPath: string,
  ): Promise<TaskFileResult | null> {
    if (!taskFilePaths || taskFilePaths.length === 0) return null;
    try {
      const fullPaths = taskFilePaths.map((p) => join(projectPath, p));
      return await this.introspector.parseTaskFile(fullPaths);
    } catch {
      return null;
    }
  }

  private async safeParseFrontmatter(
    sliceDesignRelPath: string | null | undefined,
    projectPath: string,
  ): Promise<FrontmatterResult | null> {
    if (!sliceDesignRelPath) return null;
    try {
      return await this.introspector.parseFrontmatter(join(projectPath, sliceDesignRelPath));
    } catch {
      return null;
    }
  }

  private async safeParseTaskFileFrontmatter(
    taskFilePaths: string[] | null | undefined,
    projectPath: string,
  ): Promise<FrontmatterResult | null> {
    if (!taskFilePaths || taskFilePaths.length === 0) return null;
    // Parse frontmatter from the first task file (primary file has the frontmatter)
    try {
      return await this.introspector.parseFrontmatter(join(projectPath, taskFilePaths[0]));
    } catch {
      return null;
    }
  }
}
