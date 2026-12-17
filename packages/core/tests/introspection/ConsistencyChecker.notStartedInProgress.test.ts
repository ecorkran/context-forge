// #150: an architecture, slice plan or initiative entry still `not_started` once some of
// its slices are done must be reported, and `--fix` moves it to `in_progress`.
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { ConsistencyChecker } from '../../src/introspection/ConsistencyChecker.js';
import { ArtifactIntrospector } from '../../src/introspection/ArtifactIntrospector.js';
import type { ProjectData } from '../../src/types/project.js';
import { makeStubConfig } from '../helpers/stubConfig.js';

const RULES = [
  'arch-status-vs-plans',
  'plan-status-vs-entries',
  'initiative-plan-status-vs-entries',
  'initiative-entry-status-vs-plan',
];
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

function makeProject(root: string): ProjectData {
  return {
    id: 'scratch-1',
    name: 'scratch-project',
    template: 'default',
    instruction: 'implementation',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    projectPath: root,
  };
}

interface SeedOptions {
  archStatus?: string;
  checkedEntries: number;
  initiativeStatus?: string;
  initiativeEntries?: string;
}

interface Seeded {
  root: string;
  arch: string;
  plan: string;
  initiative: string;
}

/** Initiative 400 with a three-entry slice plan, the first `checkedEntries` of them checked. */
function seed(opts: SeedOptions): Seeded {
  const root = mkdtempSync(join(tmpdir(), 'cf-started-'));
  roots.push(root);
  const box = (i: number) => (i < opts.checkedEntries ? 'x' : ' ');
  const arch = write(
    root,
    'architecture/400-arch.watchlists.md',
    fm(`docType: architecture\nstatus: ${opts.archStatus ?? 'not_started'}`) + '\n# Watchlists\n',
  );
  const plan = write(
    root,
    'architecture/400-slices.watchlists.md',
    fm('docType: slice-plan\nstatus: not_started') +
      '\n# Plan\n\n' +
      `1. [${box(0)}] **(401) One** — first.\n` +
      `2. [${box(1)}] **(402) Two** — second.\n` +
      `3. [${box(2)}] **(403) Three** — third.\n`,
  );
  const initiative = write(
    root,
    'project-guides/001-initiative-plan.scratch.md',
    fm(`docType: initiative-plan\nstatus: ${opts.initiativeStatus ?? 'in_progress'}`) +
      '\n# Initiatives\n\n' +
      (opts.initiativeEntries ?? '1. [ ] **(400) Watchlists** — lists. Status: not_started\n'),
  );
  return { root, arch, plan, initiative };
}

const checker = () =>
  new ConsistencyChecker(new ArtifactIntrospector(), makeStubConfig({ 'workflow.review_enabled': false }));

async function findings(root: string) {
  const result = await checker().checkAll(makeProject(root));
  return result.findings.filter((f) => RULES.includes(f.rule));
}

function statusOf(file: string): string | undefined {
  return /^status:\s*(\S+)/m.exec(readFileSync(file, 'utf-8'))?.[1];
}

afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
});

describe('ConsistencyChecker: not_started with slices done (#150)', () => {
  it('reports one fixable finding each for the arch, the slice plan and the initiative entry', async () => {
    const { root, arch, plan, initiative } = seed({ checkedEntries: 1 });
    const found = await findings(root);
    expect(found.map((f) => [f.rule, f.fixAction?.filePath]).sort()).toEqual(
      [
        ['arch-status-vs-plans', arch],
        ['initiative-entry-status-vs-plan', initiative],
        ['plan-status-vs-entries', plan],
      ].sort(),
    );
    expect(found.every((f) => f.fixable)).toBe(true);
  });

  it('--fix sets each to in_progress and a second run is clean', async () => {
    const { root, arch, plan, initiative } = seed({ checkedEntries: 2 });
    const c = checker();
    const fix = await c.applyFixes(await c.checkAll(makeProject(root)));

    expect(fix.fixErrors).toEqual([]);
    expect(statusOf(arch)).toBe('in_progress');
    expect(statusOf(plan)).toBe('in_progress');
    expect(readFileSync(initiative, 'utf-8')).toContain('**(400) Watchlists** — lists. Status: in_progress\n');
    expect(await findings(root)).toEqual([]);
  });

  it('reports nothing when no entry is checked', async () => {
    const { root } = seed({ checkedEntries: 0 });
    expect(await findings(root)).toEqual([]);
  });

  it('never overrides a deferred architecture', async () => {
    const { root } = seed({ checkedEntries: 1, archStatus: 'deferred' });
    expect((await findings(root)).map((f) => f.rule)).not.toContain('arch-status-vs-plans');
  });

  it('moves a not_started initiative plan to in_progress once one initiative is checked', async () => {
    const { root, initiative } = seed({
      checkedEntries: 0,
      initiativeStatus: 'not_started',
      initiativeEntries:
        '1. [x] **(300) Done Already** — finished.\n' +
        '2. [ ] **(400) Watchlists** — lists.\n',
    });
    const c = checker();
    const result = await c.checkAll(makeProject(root));
    expect(result.findings.filter((f) => f.rule === 'initiative-plan-status-vs-entries')).toHaveLength(1);

    await c.applyFixes(result);
    expect(statusOf(initiative)).toBe('in_progress');
  });
});
