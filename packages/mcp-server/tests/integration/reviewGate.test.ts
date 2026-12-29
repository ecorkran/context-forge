/**
 * squadron #405: context_build and template_preview return the same prompt as `cf build`,
 * so they refuse Phase 5 and 6 under the same review gate.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { REVIEW_GATE_BLOCKED } from '@context-forge/core/node';
import { createIntegrationClient, setupFixtureEnv, type FixtureEnv, type IntegrationClient } from '../helpers/integrationSetup.js';

const FIXTURE_DIR = path.resolve(import.meta.dirname, '../fixtures/integration-project');
const PROJECT_ID = 'project_integration_001';
const SLICE = '191-slice.feature';
const DESIGN = 'Phase 4: Slice Design';
const TASKS = 'Phase 5: Task Breakdown';
const IMPLEMENTATION = 'Phase 6: Implementation';

let env: FixtureEnv;
let ctx: IntegrationClient;
let root: string;

beforeEach(async () => {
  env = await setupFixtureEnv();
  ctx = await createIntegrationClient();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-mcp-gate-'));
  fs.cpSync(path.join(FIXTURE_DIR, 'integration-project'), root, { recursive: true });
  writeDoc(`slices/${SLICE}.md`, 'slice: feature\nstatus: in-progress\ndateCreated: 20261229');
  setReviewsEnabled(true);
  const registry = fs.readFileSync(path.join(FIXTURE_DIR, 'projects.json'), 'utf-8').replace('__FIXTURE_PROJECT_PATH__', root);
  fs.writeFileSync(path.join(env.tempDir, 'projects.json'), registry);
});

afterEach(async () => {
  await ctx.cleanup();
  await env.cleanup();
  fs.rmSync(root, { recursive: true, force: true });
});

function writeDoc(relative: string, frontmatter: string, checkout = root): void {
  const file = path.join(checkout, 'project-documents/user', relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\n${frontmatter}\n---\n\n# Doc\n`);
}

function setReviewsEnabled(enabled: boolean): void {
  fs.writeFileSync(path.join(root, '.context-forge.toml'), `[workflow]\nreview_enabled = ${enabled}\n`);
}

async function build(tool: string, args: Record<string, string>): Promise<{ blocked: boolean; text: string }> {
  const result = await ctx.client.callTool({ name: tool, arguments: { projectId: PROJECT_ID, fileSlice: SLICE, ...args } });
  return { blocked: result.isError === true, text: (result.content as { text: string }[])[0].text };
}

describe.each(['context_build', 'template_preview'])('%s review gate (squadron #405)', (tool) => {
  it('refuses Phase 5 with no design review, and says what to do', async () => {
    const { blocked, text } = await build(tool, { developmentPhase: TASKS, instruction: TASKS });
    expect(blocked).toBe(true);
    expect(text).toContain(REVIEW_GATE_BLOCKED);
    expect(text).toContain('Slice 191 requires a slice review');
    expect(text).toContain('Only the Project Manager can waive it.');
  });

  it('refuses Phase 6 with no tasks review', async () => {
    const { blocked, text } = await build(tool, { developmentPhase: IMPLEMENTATION, instruction: IMPLEMENTATION });
    expect(blocked).toBe(true);
    expect(text).toContain('tasks review');
  });

  it.each(['instruction', 'instructionType'])('refuses a gated prompt chosen by %s alone', async (field) => {
    const { blocked } = await build(tool, { developmentPhase: DESIGN, [field]: 'implementation' });
    expect(blocked).toBe(true);
  });

  it('uses the slice, phase and reviews of the selected worktree', async () => {
    const worktreePath = path.join(root, 'wt');
    fs.cpSync(path.join(FIXTURE_DIR, 'integration-project'), worktreePath, { recursive: true });
    fs.copyFileSync(path.join(root, '.context-forge.toml'), path.join(worktreePath, '.context-forge.toml'));
    const registry = path.join(env.tempDir, 'projects.json');
    const projects = JSON.parse(fs.readFileSync(registry, 'utf-8')) as Record<string, unknown>[];
    Object.assign(projects[0], {
      developmentPhase: DESIGN,
      instruction: DESIGN,
      worktrees: [
        { id: 'wt_1', name: 'feature', indexRange: [190, 199], worktreePath, activeSlice: SLICE, developmentPhase: TASKS, instruction: TASKS },
      ],
    });
    fs.writeFileSync(registry, JSON.stringify(projects));
    const buildWorktree = async (): Promise<boolean> =>
      (await ctx.client.callTool({ name: tool, arguments: { projectId: PROJECT_ID, worktree: 'wt_1' } })).isError === true;

    // A review in the main checkout does not clear the worktree's gate.
    const review = 'docType: review\nverdict: PASS\nverdictSource: stated';
    writeDoc('reviews/191-review.slice.feature.md', review);
    expect(await buildWorktree()).toBe(true);
    writeDoc('reviews/191-review.slice.feature.md', review, worktreePath);
    expect(await buildWorktree()).toBe(false);
  });

  it('builds Phase 5 once the design review passes', async () => {
    writeDoc('reviews/191-review.slice.feature.md', 'docType: review\nverdict: PASS\nverdictSource: stated');
    expect((await build(tool, { developmentPhase: TASKS, instruction: TASKS })).blocked).toBe(false);
  });

  it('builds Phase 4, and any phase when reviews are off', async () => {
    expect((await build(tool, { developmentPhase: DESIGN, instruction: DESIGN })).blocked).toBe(false);
    setReviewsEnabled(false);
    expect((await build(tool, { developmentPhase: TASKS, instruction: TASKS })).blocked).toBe(false);
  });
});
