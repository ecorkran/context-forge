import { describe, it, expect } from 'vitest';
import {
  BROWNFIELD_MIN_SOURCE_LINES,
  YOUNG_REPO_MAX_COMMITS,
  YOUNG_REPO_MAX_DAYS,
  decideOutcome,
  decideStage,
  isYoungHistory,
  type AdoptionStage,
} from '../../src/adoption/adoptionOutcome.js';
import type { PlanningFacts } from '../../src/adoption/planningFacts.js';
import type { HistoryFact } from '../../src/detection/history.js';

const DERIVED_ARCH = '/x/100-arch.existing.md';
const OTHER_ARCH = '/x/200-arch.other.md';
const EXISTING_STATE_PLAN = '/x/100-slices.existing.md';
const MANY_LINES = 5000;

const source = (lines: number) => ({ files: 1, lines, capped: lines >= BROWNFIELD_MIN_SOURCE_LINES });

const facts = (overrides: Partial<PlanningFacts> = {}): PlanningFacts => ({
  artifacts: [],
  derivedArchitectures: [],
  existingStatePlan: null,
  ...overrides,
});

const DERIVED_ONLY = facts({ artifacts: [DERIVED_ARCH], derivedArchitectures: [DERIVED_ARCH] });
const ADOPTED = facts({
  artifacts: [DERIVED_ARCH, EXISTING_STATE_PLAN],
  derivedArchitectures: [DERIVED_ARCH],
  existingStatePlan: EXISTING_STATE_PLAN,
});

describe('decideStage', () => {
  it('opted out wins over a derived architecture', () => {
    expect(decideStage({ optedOut: true, facts: DERIVED_ONLY })).toEqual({ kind: 'opted-out' });
  });

  it('a derived architecture with no existing-state plan is adoption-incomplete', () => {
    expect(decideStage({ optedOut: false, facts: DERIVED_ONLY })).toEqual({
      kind: 'adoption-incomplete',
      derivedArchitectures: [DERIVED_ARCH],
    });
  });

  it('a derived architecture plus an existing-state plan is already-planned', () => {
    expect(decideStage({ optedOut: false, facts: ADOPTED })).toEqual({
      kind: 'already-planned',
      artifacts: ADOPTED.artifacts,
      existingStatePlan: EXISTING_STATE_PLAN,
    });
  });

  it('a non-derived architecture is already-planned', () => {
    expect(decideStage({ optedOut: false, facts: facts({ artifacts: [OTHER_ARCH] }) })).toEqual({
      kind: 'already-planned',
      artifacts: [OTHER_ARCH],
      existingStatePlan: null,
    });
  });

  it('no planning artifacts is unplanned', () => {
    expect(decideStage({ optedOut: false, facts: facts() })).toEqual({ kind: 'unplanned' });
  });
});

describe('decideOutcome', () => {
  const unplanned: AdoptionStage = { kind: 'unplanned' };

  it.each<AdoptionStage>([
    { kind: 'opted-out' },
    { kind: 'adoption-incomplete', derivedArchitectures: [DERIVED_ARCH] },
    { kind: 'already-planned', artifacts: [OTHER_ARCH], existingStatePlan: null },
  ])('passes the $kind stage through and ignores source', (stage) => {
    expect(decideOutcome({ stage, source: source(MANY_LINES), youngHistory: false })).toEqual(stage);
    expect(decideOutcome({ stage })).toEqual(stage);
  });

  it('exactly the threshold is brownfield', () => {
    expect(
      decideOutcome({ stage: unplanned, source: source(BROWNFIELD_MIN_SOURCE_LINES), youngHistory: false }).kind,
    ).toBe('brownfield');
  });

  it('one line under the threshold is greenfield', () => {
    expect(
      decideOutcome({ stage: unplanned, source: source(BROWNFIELD_MIN_SOURCE_LINES - 1), youngHistory: false }).kind,
    ).toBe('greenfield');
  });

  it('a young history keeps a large unplanned project greenfield (#149)', () => {
    expect(decideOutcome({ stage: unplanned, source: source(MANY_LINES), youngHistory: true }).kind).toBe('greenfield');
  });

  it('carries the source volume on brownfield', () => {
    const s = source(MANY_LINES);
    expect(decideOutcome({ stage: unplanned, source: s, youngHistory: false })).toEqual({ kind: 'brownfield', source: s });
  });

  it('throws naming `source` when the stage is unplanned and source is missing', () => {
    expect(() => decideOutcome({ stage: unplanned, youngHistory: false })).toThrow(/source/);
  });

  it('throws naming `youngHistory` when the stage is unplanned and it is missing', () => {
    expect(() => decideOutcome({ stage: unplanned, source: source(MANY_LINES) })).toThrow(/youngHistory/);
  });
});

describe('isYoungHistory', () => {
  const NOW = new Date('2026-12-13T12:00:00Z');
  const daysAgo = (days: number): string => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
  const known = (overrides: Partial<Extract<HistoryFact, { kind: 'known' }>> = {}): HistoryFact => ({
    kind: 'known',
    commits: 4,
    shallow: false,
    firstCommitAt: daysAgo(4),
    ...overrides,
  });

  it('is young with a few commits over a few days (#149: 4 commits, 4 days)', () => {
    expect(isYoungHistory(known(), NOW)).toBe(true);
  });

  it('is not young at YOUNG_REPO_MAX_COMMITS commits', () => {
    expect(isYoungHistory(known({ commits: YOUNG_REPO_MAX_COMMITS }), NOW)).toBe(false);
  });

  it('is not young once the first commit is YOUNG_REPO_MAX_DAYS old', () => {
    expect(isYoungHistory(known({ firstCommitAt: daysAgo(YOUNG_REPO_MAX_DAYS) }), NOW)).toBe(false);
  });

  it('is not young for a shallow clone, whose count and date describe the clone', () => {
    expect(isYoungHistory(known({ commits: 1, shallow: true, firstCommitAt: daysAgo(0) }), NOW)).toBe(false);
  });

  it('is not young with no commits touching the directory', () => {
    expect(isYoungHistory(known({ commits: 0, firstCommitAt: null }), NOW)).toBe(false);
  });

  it('is not young when the history is unknown', () => {
    expect(isYoungHistory({ kind: 'unknown', reason: 'not a git repository' }, NOW)).toBe(false);
  });

  it('throws on an unparseable first commit date', () => {
    expect(() => isYoungHistory(known({ firstCommitAt: 'yesterday' }), NOW)).toThrow(/yesterday/);
  });
});
