import { STATUS } from './types.js';
import { declaredLineStatus } from './parsers/slicePlanParser.js';
import type { ConsistencyFinding, NormalizedStatus, SlicePlanResult } from './types.js';

/** Rule id for an initiative-plan entry whose `Status:` lags its slice plan (#150). */
export const INITIATIVE_ENTRY_STATUS_RULE = 'initiative-entry-status-vs-plan';

/**
 * Work has begun but not finished: at least one entry is checked and not every entry
 * is done. A deprecated entry counts toward done but never as a start.
 */
export function isStartedUnfinished(plan: SlicePlanResult): boolean {
  return plan.entries.some((e) => e.isChecked) && plan.completedSlices < plan.totalSlices;
}

interface StartedFrontmatterInput {
  rule: string;
  filePath: string;
  label: string;
  declared: NormalizedStatus | undefined;
  plan: SlicePlanResult;
  subjectIndex: number | null;
}

/**
 * A frontmatter `status: not_started` on a document whose plan has started (#150).
 * Only `not_started` triggers it, so deprecated and deferred are never overridden.
 */
export function startedButNotStartedFinding(input: StartedFrontmatterInput): ConsistencyFinding | null {
  if (input.declared !== STATUS.NotStarted || !isStartedUnfinished(input.plan)) return null;
  return {
    rule: input.rule,
    severity: 'warning',
    location: input.filePath,
    description: `${input.label} status is "not_started" but ${input.plan.completedSlices}/${input.plan.totalSlices} entries are done`,
    suggestedFix: `Update ${input.label} frontmatter status to "in_progress"`,
    fixable: true,
    fixAction: {
      type: 'update-frontmatter',
      filePath: input.filePath,
      detail: { key: 'status', value: STATUS.InProgress },
      subjectIndex: input.subjectIndex,
    },
  };
}

/**
 * An unchecked initiative-plan entry that declares `Status: not_started` while its
 * slice plan has started. `--fix` rewrites the declared value to `in_progress`.
 */
export function ruleInitiativeEntryStatusVsPlan(
  initiativePlan: SlicePlanResult,
  slicePlansByIndex: ReadonlyMap<number, SlicePlanResult>,
): ConsistencyFinding[] {
  const findings: ConsistencyFinding[] = [];
  for (const entry of initiativePlan.entries) {
    if (entry.isChecked || declaredLineStatus(entry.description) !== STATUS.NotStarted) continue;
    const slicePlan = slicePlansByIndex.get(entry.index);
    if (!slicePlan || !isStartedUnfinished(slicePlan)) continue;
    findings.push({
      rule: INITIATIVE_ENTRY_STATUS_RULE,
      severity: 'warning',
      location: initiativePlan.filePath,
      description: `Initiative plan entry "${entry.name}" (${entry.index}) says "not_started" but its slice plan has ${slicePlan.completedSlices}/${slicePlan.totalSlices} entries done`,
      suggestedFix: `Set the entry's Status to "in_progress"`,
      fixable: true,
      fixAction: {
        type: 'update-line-status',
        filePath: initiativePlan.filePath,
        detail: { lineIndex: entry.lineIndex, value: STATUS.InProgress },
        subjectIndex: entry.index,
      },
    });
  }
  return findings;
}
