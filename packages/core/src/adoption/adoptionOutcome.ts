// Type-only: sourceVolume.ts imports the threshold from this file, so a value import would cycle.
import type { HistoryFact } from '../detection/history.js';
import type { SourceVolume } from '../detection/sourceVolume.js';
import type { PlanningFacts } from './planningFacts.js';

/**
 * Brownfield iff the project folder holds at least this many non-blank source lines (D1).
 * The one place the threshold is written; deliberately not configurable (the
 * `adoption.state = "declined"` opt-out is the safety valve).
 */
export const BROWNFIELD_MIN_SOURCE_LINES = 2000;

/**
 * A repository with fewer commits than this, whose first commit is also newer than
 * YOUNG_REPO_MAX_DAYS, is a new project with a head start on code, never brownfield (#149).
 */
export const YOUNG_REPO_MAX_COMMITS = 10;
export const YOUNG_REPO_MAX_DAYS = 14;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * True when the history shows a new project: few commits, all recent. Pure. A shallow clone's
 * count and first date describe the clone, not the project, and unknown history says nothing,
 * so neither is young.
 */
export function isYoungHistory(history: HistoryFact, now: Date): boolean {
  if (history.kind !== 'known' || history.shallow || history.firstCommitAt === null) return false;
  if (history.commits >= YOUNG_REPO_MAX_COMMITS) return false;
  const firstCommitMs = Date.parse(history.firstCommitAt);
  if (Number.isNaN(firstCommitMs)) {
    throw new Error(`isYoungHistory: unparseable first commit date ${JSON.stringify(history.firstCommitAt)}`);
  }
  return now.getTime() - firstCommitMs < YOUNG_REPO_MAX_DAYS * MS_PER_DAY;
}

/** What the opt-out and the planning files decide, before any source walk (slice 269 D5). */
export type AdoptionStage =
  | { kind: 'opted-out' }
  | { kind: 'adoption-incomplete'; derivedArchitectures: string[] }
  | { kind: 'already-planned'; artifacts: string[]; existingStatePlan: string | null }
  | { kind: 'unplanned' };

export type AdoptionOutcome =
  | Exclude<AdoptionStage, { kind: 'unplanned' }>
  | { kind: 'brownfield'; source: SourceVolume }
  | { kind: 'greenfield'; source: SourceVolume };

export interface StageInput {
  optedOut: boolean;
  facts: PlanningFacts;
}

export interface OutcomeInput {
  stage: AdoptionStage;
  /** Source volume; read only when the stage is `unplanned`. */
  source?: SourceVolume;
  /** Whether the history is young (`isYoungHistory`); read only when the stage is `unplanned`. */
  youngHistory?: boolean;
}

/**
 * The stage order (D5): opted out → adoption incomplete → already planned → unplanned. Pure.
 * A derived architecture with no existing-state plan is mid-adoption; any other planning
 * artifact means the project is planned.
 */
export function decideStage({ optedOut, facts }: StageInput): AdoptionStage {
  if (optedOut) return { kind: 'opted-out' };
  if (facts.derivedArchitectures.length > 0 && facts.existingStatePlan === null) {
    return { kind: 'adoption-incomplete', derivedArchitectures: facts.derivedArchitectures };
  }
  if (facts.artifacts.length > 0) {
    return { kind: 'already-planned', artifacts: facts.artifacts, existingStatePlan: facts.existingStatePlan };
  }
  return { kind: 'unplanned' };
}

/**
 * The outcome (D5): a decided stage passes through; `unplanned` is brownfield when it has enough
 * source and its history is not young, else greenfield. Pure. The caller reads source volume and
 * history only for `unplanned`; leaving either out then is a programming error.
 */
export function decideOutcome({ stage, source, youngHistory }: OutcomeInput): AdoptionOutcome {
  if (stage.kind !== 'unplanned') return stage;
  if (source === undefined || youngHistory === undefined) {
    throw new Error('decideOutcome: the stage is unplanned, so `source` and `youngHistory` are required');
  }
  return source.lines >= BROWNFIELD_MIN_SOURCE_LINES && !youngHistory
    ? { kind: 'brownfield', source }
    : { kind: 'greenfield', source };
}
