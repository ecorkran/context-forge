// #148: `check --fix` must never turn a deprecated or deferred slice into a complete one.
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsistencyChecker } from '../../src/introspection/ConsistencyChecker.js';
import { ArtifactIntrospector } from '../../src/introspection/ArtifactIntrospector.js';
import type { ProjectData } from '../../src/types/project.js';
import { makeStubConfig } from '../helpers/stubConfig.js';

const PLAN_NAME = '800-slices.dropped';
const SLICE_RULES = ['task-vs-plan', 'plan-vs-frontmatter'];
const roots: string[] = [];

function fm(fields: string): string {
  return `---\n${fields}\nproject: scratch\ndateCreated: 20260101\ndateUpdated: 20260101\n---\n`;
}

function write(root: string, rel: string, content: string): string {
  const file = join(root, 'project-documents', 'user', rel);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** A slice with a design (frontmatter `designStatus`) and a task file whose items are all done. */
function writeSlice(root: string, index: number, designStatus: string): void {
  const name = `s${index}`;
  write(root, `slices/${index}-slice.${name}.md`, fm(`docType: slice-design\nslice: ${name}\nstatus: ${designStatus}`) + `\n# ${name}\n`);
  write(root, `tasks/${index}-tasks.${name}.md`, fm(`docType: tasks\nslice: ${name}\nstatus: complete`) + '\n- [x] one\n- [x] two\n');
}

function makeProject(root: string): ProjectData {
  return {
    id: 'scratch-1',
    name: 'scratch-project',
    template: 'default',
    fileSlicePlan: PLAN_NAME,
    instruction: 'implementation',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    projectPath: root,
  };
}

afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

describe('ConsistencyChecker: deprecated and deferred slices (#148)', () => {
  function seed(): { root: string; plan: string } {
    const root = mkdtempSync(join(tmpdir(), 'cf-inactive-'));
    roots.push(root);
    const plan = write(
      root,
      `architecture/${PLAN_NAME}.md`,
      fm('docType: slice-plan\nstatus: in_progress') +
        '\n# Plan\n\n' +
        '1. [ ] **(801) Dropped** — gone. Status: deprecated\n' +
        '2. [~] **(802) Struck** — gone.\n' +
        '3. [ ] **(803) Later** — not now. Status: deferred\n' +
        '4. [x] **(804) Marked In Design** — checked, design says deprecated.\n',
    );
    writeSlice(root, 801, 'not_started');
    writeSlice(root, 802, 'not_started');
    writeSlice(root, 803, 'not_started');
    writeSlice(root, 804, 'deprecated');
    return { root, plan };
  }

  const checker = () => new ConsistencyChecker(new ArtifactIntrospector(), makeStubConfig({ 'workflow.review_enabled': false }));

  it('reports no task-vs-plan or plan-vs-frontmatter finding for any of them', async () => {
    const { root } = seed();
    const result = await checker().checkAll(makeProject(root));
    expect(result.findings.filter((f) => SLICE_RULES.includes(f.rule))).toEqual([]);
  });

  it('--fix leaves the plan and the design files byte-identical', async () => {
    const { root, plan } = seed();
    const design804 = join(root, 'project-documents/user/slices/804-slice.s804.md');
    const before = [readFileSync(plan, 'utf-8'), readFileSync(design804, 'utf-8')];

    const c = checker();
    const fix = await c.applyFixes(await c.checkAll(makeProject(root)));

    expect(fix.fixErrors).toEqual([]);
    expect([readFileSync(plan, 'utf-8'), readFileSync(design804, 'utf-8')]).toEqual(before);
  });
});
