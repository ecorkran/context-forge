import { dirname, join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, it, expect } from 'vitest';
import { evaluateBuildGate, evaluatePromptGate, type BuildGateTarget } from '../../src/introspection/buildGate.js';
import { evaluateReviewGate } from '../../src/introspection/reviewGate.js';
import { PROMPT_FILE_RELATIVE_PATH } from '../../src/services/constants.js';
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

/** Phase and instruction set together, as `cf set phase` and `cf build --phase` do. */
function target(root: string, phase: string, fileSlice: string = SLICE): BuildGateTarget {
  return { projectPath: root, developmentPhase: phase, instruction: phase, fileSlice };
}

function writeGuide(root: string): void {
  const file = join(root, PROMPT_FILE_RELATIVE_PATH);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    '# Prompts\n\n##### Slice Design (Phase 4)\nDesign it.\n\n##### Task Breakdown (Phase 5)\nBreak it down.\n\n##### Session State Summary\nSummarize.\n',
  );
}

describe('evaluateBuildGate', () => {
  it('blocks Phase 5 when the slice review is missing (the #405 case)', async () => {
    const root = makeRoot();
    const result = await evaluateBuildGate(target(root, '5'), makeStubConfig(GATE_ON));
    expect(result?.status).toBe('pending-review');
    expect(result?.reviewType).toBe('slice');
  });

  it('lets Phase 5 through when the slice review passes', async () => {
    const root = makeRoot();
    writeReview(root, 'slice', 'PASS');
    expect(await evaluateBuildGate(target(root, 'Phase 5: Task Breakdown'), makeStubConfig(GATE_ON))).toBeNull();
  });

  it('blocks Phase 6 when the tasks review failed', async () => {
    const root = makeRoot();
    writeReview(root, 'tasks', 'FAIL');
    const result = await evaluateBuildGate(target(root, 'P6'), makeStubConfig(GATE_ON));
    expect(result?.status).toBe('review-failed');
    expect(result?.reviewType).toBe('tasks');
  });

  it('never gates when reviews are off', async () => {
    const root = makeRoot();
    expect(await evaluateBuildGate(target(root, '5'), makeStubConfig(GATE_OFF))).toBeNull();
  });

  it('never gates phases other than 5 and 6', async () => {
    const root = makeRoot();
    expect(await evaluateBuildGate(target(root, '4'), makeStubConfig(GATE_ON))).toBeNull();
    expect(await evaluateBuildGate({ ...target(root, 'custom-instruction'), developmentPhase: undefined }, makeStubConfig(GATE_ON))).toBeNull();
  });

  it('accepts a slice given as a path', async () => {
    const root = makeRoot();
    writeReview(root, 'slice', 'PASS');
    const asPath = `project-documents/user/slices/${SLICE}.md`;
    expect(await evaluateBuildGate(target(root, '5', asPath), makeStubConfig(GATE_ON))).toBeNull();
  });

  it('throws when a gated phase has no readable slice index', async () => {
    const root = makeRoot();
    await expect(evaluateBuildGate({ ...target(root, '5'), fileSlice: undefined }, makeStubConfig(GATE_ON))).rejects.toThrow(/no slice index/);
  });

  it('names the phase, the review to run and who can waive it', async () => {
    const result = await evaluateBuildGate(target(makeRoot(), '5'), makeStubConfig(GATE_ON));
    expect(result?.message).toContain('Cannot build Phase 5: Task Breakdown: Slice 191 requires a slice review');
    expect(result?.hint).toBe('Run the slice review first. Only the Project Manager can waive it.');
  });

  describe('instruction selects the prompt, so it is gated too', () => {
    it.each(['task-breakdown', 'Phase 5: Task Breakdown', 'breakdown', 'phase 5'])(
      'blocks instruction "%s" while the project phase is 4',
      async (instruction) => {
        const root = makeRoot();
        writeGuide(root);
        const result = await evaluateBuildGate({ ...target(root, '4'), instruction }, makeStubConfig(GATE_ON));
        expect(result?.reviewType).toBe('slice');
      },
    );

    it('says the instruction caused the refusal, and that changing it is an option', async () => {
      const t = { ...target(makeRoot(), '4'), instruction: 'implementation' };
      const result = await evaluateBuildGate(t, makeStubConfig(GATE_ON));
      expect(result?.message).toContain("Phase 6: Implementation (selected by instruction 'implementation')");
      expect(result?.hint).toContain('set the instruction to match it');
      await expect(evaluateBuildGate({ ...t, fileSlice: undefined }, makeStubConfig(GATE_ON))).rejects.toThrow(
        /selected by instruction 'implementation'.*no slice index/,
      );
    });

    it.each([undefined, ''])('treats a missing instruction (%j) as the implementation prompt the build falls back to', async (instruction) => {
      const result = await evaluateBuildGate({ ...target(makeRoot(), '4'), instruction }, makeStubConfig(GATE_ON));
      expect(result?.reviewType).toBe('tasks');
    });

    it('checks both when phase and instruction name different gated phases', async () => {
      const root = makeRoot();
      writeReview(root, 'slice', 'PASS');
      const result = await evaluateBuildGate({ ...target(root, '5'), instruction: 'implementation' }, makeStubConfig(GATE_ON));
      expect(result?.reviewType).toBe('tasks');
    });

    it.each(['Session State Summary', 'no-such-prompt'])('does not gate "%s", which starts no gated phase', async (instruction) => {
      const root = makeRoot();
      writeGuide(root);
      expect(await evaluateBuildGate({ ...target(root, '4'), instruction }, makeStubConfig(GATE_ON))).toBeNull();
    });
  });

  describe('pmAccepted (squadron #404)', () => {
    it('lets Phase 6 through on a FAIL tasks review the PM accepted', async () => {
      const root = makeRoot();
      writeReview(root, 'tasks', 'FAIL', 'pmAccepted: 20261201\n');
      expect(await evaluateBuildGate(target(root, '6'), makeStubConfig(GATE_ON))).toBeNull();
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
      expect((await evaluateBuildGate(target(root, '6'), makeStubConfig(GATE_ON)))?.status).toBe('review-failed');
    });
  });
});

describe('evaluatePromptGate', () => {
  const gate = (root: string, promptName: string, fileSlice: string | undefined = SLICE, config = GATE_ON) =>
    evaluatePromptGate({ projectPath: root, promptName, fileSlice }, makeStubConfig(config));

  it.each([
    ['Task Breakdown (Phase 5)', 'slice', 'Phase 5: Task Breakdown'],
    ['Implementation (Phase 6)', 'tasks', 'Phase 6: Implementation'],
  ])('refuses "%s" until the %s review clears', async (promptName, reviewType, phase) => {
    const root = makeRoot();
    const blocked = await gate(root, promptName);
    expect(blocked?.reviewType).toBe(reviewType);
    expect(blocked?.message).toContain(`Cannot give the prompt for ${phase}: Slice 191 requires`);
    expect(blocked?.hint).toBe(`Run the ${reviewType} review first. Only the Project Manager can waive it.`);
    writeReview(root, reviewType, 'PASS');
    expect(await gate(root, promptName)).toBeNull();
  });

  it('does not gate other prompts, or anything when reviews are off', async () => {
    const root = makeRoot();
    expect(await gate(root, 'Slice Design (Phase 4)')).toBeNull();
    expect(await gate(root, 'Session State Summary')).toBeNull();
    expect(await gate(root, 'Task Breakdown (Phase 5)', SLICE, GATE_OFF)).toBeNull();
  });

  it('honors review: none in the slice design', async () => {
    const root = makeRoot();
    writeFileSync(
      join(root, 'project-documents', 'user', 'slices', `${SLICE}.md`),
      '---\nslice: feature\nreview: none\ndateCreated: 20261129\n---\n\n# Slice 191\n',
    );
    expect(await gate(root, 'Task Breakdown (Phase 5)')).toBeNull();
  });

  it('throws when no slice is set', async () => {
    await expect(gate(makeRoot(), 'Task Breakdown (Phase 5)', '')).rejects.toThrow(/no slice index/);
  });
});
