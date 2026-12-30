import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ConfigManager, evaluatePromptGate } from '@context-forge/core/node';
import { taskListAction } from '../../src/commands/task.js';

/**
 * Squadron writes one tasks review per file that `cf list tasks` gives for a slice, part-1 to
 * part-N. The gate must owe exactly those parts, whatever the files' docType (squadron #365).
 */

const mockGetAll = vi.fn();
const mockGetById = vi.fn();

vi.mock('@context-forge/core/node', async () => ({
  ...(await vi.importActual<typeof import('@context-forge/core/node')>('@context-forge/core/node')),
  FileProjectStore: class {
    getAll = mockGetAll;
    getById = mockGetById;
  },
}));

const SLICE = '191-slice.feature';
const PLAN = '190-slices.plan';
let root: string;

function write(relative: string, content: string): void {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function writeDoc(relative: string, frontmatter: string, body = '# Doc'): void {
  write(`project-documents/user/${relative}`, `---\n${frontmatter}\n---\n\n${body}\n`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cf-task-parity-'));
  write('.context-forge.toml', '[workflow]\nreview_enabled = true\n');
  writeDoc(`architecture/${PLAN}.md`, 'docType: slice-plan', '# Plan\n\n1. [ ] **(191) Feature** — A slice.');
  writeDoc(`slices/${SLICE}.md`, 'docType: slice-design\ndateCreated: 20261230');
  const project = { id: 'proj_001', name: 'parity', projectPath: root, fileSlice: SLICE, fileSlicePlan: PLAN };
  mockGetAll.mockResolvedValue([project]);
  mockGetById.mockResolvedValue(project);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function listedFiles(): Promise<string[]> {
  await taskListAction({ json: true, project: 'proj_001' });
  const printed = vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join('');
  return (JSON.parse(printed) as { index: number; files: string[] }[]).find((e) => e.index === 191)!.files;
}

const gate = () =>
  evaluatePromptGate({ projectPath: root, promptName: 'Implementation (Phase 6)', fileSlice: SLICE }, new ConfigManager(root));

describe('the tasks gate owes one part per file in `cf list tasks`', () => {
  it.each([
    ['two task files', { 'big-1': 'docType: tasks', 'big-2': 'docType: tasks' }],
    ['a file with no docType', { 'big-1': 'docType: tasks', 'big-2': 'slice: feature' }],
    ['a file with another docType', { 'big-1': 'docType: tasks', 'big-2': 'docType: tasks', 'big.response': 'docType: review-response' }],
  ])('%s', async (_name, files) => {
    for (const [stem, frontmatter] of Object.entries(files)) writeDoc(`tasks/191-tasks.${stem}.md`, frontmatter);
    const count = (await listedFiles()).length;
    expect(count).toBe(Object.keys(files).length);

    const review = (part: number) => writeDoc(`reviews/191-review.tasks.big.part-${part}.md`, 'docType: review\nverdict: PASS');
    for (let part = 1; part < count; part++) review(part);
    expect((await gate())?.message).toContain(`no tasks review for part ${count}.`);
    review(count);
    expect(await gate()).toBeNull();
  });
});
