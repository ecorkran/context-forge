import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it, expect } from 'vitest';
import { evaluateBuildGate } from '../../src/introspection/buildGate.js';
import { evaluateReviewGate } from '../../src/introspection/reviewGate.js';
import { makeStubConfig } from '../helpers/stubConfig.js';

const GATE_ON = {
  'workflow.review_enabled': true,
  'workflow.review_threshold': 'concerns',
  'workflow.review_unknown_as': 'fail',
  'workflow.review_weak_pass_as': 'pass',
  'workflow.review_gates.arch.threshold': '',
  'workflow.review_gates.slice.threshold': '',
  'workflow.review_gates.tasks.threshold': '',
  'workflow.review_gates.code.threshold': '',
  'workflow.review_gate_effective_date': '',
};
const GATE_OFF = { ...GATE_ON, 'workflow.review_enabled': false };

const SLICE = '191-slice.feature';

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'cf-build-gate-'));
  mkdirSync(join(root, 'project-documents', 'user', 'slices'), { recursive: true });
  writeFileSync(
    join(root, 'project-documents', 'user', 'slices', `${SLICE}.md`),
    `---\nslice: feature\nstatus: in-progress\ndateCreated: 20261129\n---\n\n# Slice 191\n`,
  );
  return root;
}

function writeReview(root: string, type: string, verdict: string, extra = ''): void {
  mkdirSync(join(root, 'project-documents', 'user', 'reviews'), { recursive: true });
  writeFileSync(
    join(root, 'project-documents', 'user', 'reviews', `191-review.${type}.feature.md`),
    `---\ndocType: review\nverdict: ${verdict}\nverdictSource: stated\n${extra}---\n\n# Review\n`,
  );
}

describe('evaluateBuildGate', () => {
  it('blocks Phase 5 when the slice review is missing (the #405 case)', async () => {
    const root = makeRoot();
    const result = await evaluateBuildGate(root, '5', SLICE, makeStubConfig(GATE_ON));
    expect(result?.status).toBe('pending-review');
    expect(result?.reviewType).toBe('slice');
  });

  it('lets Phase 5 through when the slice review passes', async () => {
    const root = makeRoot();
    writeReview(root, 'slice', 'PASS');
    expect(await evaluateBuildGate(root, 'Phase 5: Task Breakdown', SLICE, makeStubConfig(GATE_ON))).toBeNull();
  });

  it('blocks Phase 6 when the tasks review failed', async () => {
    const root = makeRoot();
    writeReview(root, 'tasks', 'FAIL');
    const result = await evaluateBuildGate(root, 'P6', SLICE, makeStubConfig(GATE_ON));
    expect(result?.status).toBe('review-failed');
    expect(result?.reviewType).toBe('tasks');
  });

  it('never gates when reviews are off', async () => {
    const root = makeRoot();
    expect(await evaluateBuildGate(root, '5', SLICE, makeStubConfig(GATE_OFF))).toBeNull();
  });

  it('never gates phases other than 5 and 6', async () => {
    const root = makeRoot();
    expect(await evaluateBuildGate(root, '4', SLICE, makeStubConfig(GATE_ON))).toBeNull();
    expect(await evaluateBuildGate(root, undefined, SLICE, makeStubConfig(GATE_ON))).toBeNull();
  });

  it('accepts a slice given as a path', async () => {
    const root = makeRoot();
    writeReview(root, 'slice', 'PASS');
    const asPath = `project-documents/user/slices/${SLICE}.md`;
    expect(await evaluateBuildGate(root, '5', asPath, makeStubConfig(GATE_ON))).toBeNull();
  });

  it('throws when a gated phase has no readable slice index', async () => {
    const root = makeRoot();
    await expect(evaluateBuildGate(root, '5', undefined, makeStubConfig(GATE_ON))).rejects.toThrow(/no slice index/);
  });

  describe('pmAccepted (squadron #404)', () => {
    it('lets Phase 6 through on a FAIL tasks review the PM accepted', async () => {
      const root = makeRoot();
      writeReview(root, 'tasks', 'FAIL', 'pmAccepted: 20261201\n');
      expect(await evaluateBuildGate(root, '6', SLICE, makeStubConfig(GATE_ON))).toBeNull();
    });

    it('reports the accepted part separately, never as a plain pass', async () => {
      const root = makeRoot();
      writeReview(root, 'tasks', 'FAIL', 'pmAccepted: 20261201\n');
      const result = await evaluateReviewGate(root, 191, 'preImplementation', makeStubConfig(GATE_ON));
      expect(result).toEqual({
        status: 'clears',
        weakParts: [],
        acceptedParts: [{ path: 'project-documents/user/reviews/191-review.tasks.feature.md', verdict: 'FAIL', acceptedOn: '20261201' }],
      });
    });

    it('still blocks a FAIL review with an empty pmAccepted', async () => {
      const root = makeRoot();
      writeReview(root, 'tasks', 'FAIL', 'pmAccepted: \n');
      expect((await evaluateBuildGate(root, '6', SLICE, makeStubConfig(GATE_ON)))?.status).toBe('review-failed');
    });
  });
});
