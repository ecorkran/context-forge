import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { PROMPT_FILE_RELATIVE_PATH } from '@context-forge/core';
import { registerPromptCommand } from '../../src/commands/prompt.js';
import { clearPhaseShorthandCache } from '../../src/utils/phaseShorthand.js';

/** `cf prompt get` runs the review gate `cf build` runs (squadron #405). Only the project store is stubbed. */

const mockGetAll = vi.fn();
const mockGetById = vi.fn();

vi.mock('@context-forge/core/node', async () => ({
  ...(await vi.importActual<typeof import('@context-forge/core/node')>('@context-forge/core/node')),
  FileProjectStore: class {
    getAll = mockGetAll;
    getById = mockGetById;
  },
}));

const GUIDE = [
  '# Prompts',
  '##### Slice Design (Phase 4)\nDesign {slice}.',
  '##### Task Breakdown (Phase 5)\nBreak down {slice}.',
  '##### Implementation (Phase 6)\nImplement {slice}.',
].join('\n\n');

let root: string;

function write(checkout: string, relative: string, content: string): void {
  const file = join(checkout, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function seedCheckout(checkout: string, slice: string): void {
  write(checkout, PROMPT_FILE_RELATIVE_PATH, GUIDE);
  write(checkout, '.context-forge.toml', '[workflow]\nreview_enabled = true\n');
  write(checkout, `project-documents/user/slices/${slice}.md`, '---\nslice: feature\ndateCreated: 20261229\n---\n\n# Slice\n');
}

function passReview(checkout: string, index: number): void {
  write(
    checkout,
    `project-documents/user/reviews/${index}-review.slice.feature.md`,
    '---\ndocType: review\nverdict: PASS\nverdictSource: stated\n---\n\n# Review\n',
  );
}

function register(extra: Record<string, unknown> = {}): void {
  const project = {
    id: 'proj_001',
    name: 'gated',
    projectPath: root,
    fileSlice: '191-slice.feature',
    developmentPhase: 'Phase 6: Implementation',
    instruction: 'Phase 6: Implementation',
    ...extra,
  };
  mockGetAll.mockResolvedValue([project]);
  mockGetById.mockResolvedValue(project);
}

beforeEach(() => {
  clearPhaseShorthandCache();
  root = mkdtempSync(join(tmpdir(), 'cf-prompt-gate-'));
  seedCheckout(root, '191-slice.feature');
  register();
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function promptGet(...args: string[]): Promise<{ out: string; err: string }> {
  const program = new Command();
  program.exitOverride();
  registerPromptCommand(program);
  await program.parseAsync(['node', 'cf', 'prompt', 'get', ...args]);
  return {
    out: vi.mocked(process.stdout.write).mock.calls.map((c) => String(c[0])).join(''),
    err: vi.mocked(console.error).mock.calls.flat().join('\n'),
  };
}

describe('cf prompt get review gate (squadron #405)', () => {
  it.each(['P5', 'task-breakdown', 'breakdown'])('refuses %s with no design review and prints no prompt', async (input) => {
    const { out, err } = await promptGet(input, '--project', 'proj_001');
    expect(out).toBe('');
    expect(err).toContain('Slice 191 requires a slice review');
    expect(err).toContain('Only the Project Manager can waive it.');
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it('prints P5 once the design review passes, whatever the project phase', async () => {
    passReview(root, 191);
    expect((await promptGet('P5', '--project', 'proj_001')).out).toContain('Break down 191-slice.feature.');
  });

  it('does not gate P4 while the project is in Phase 6', async () => {
    expect((await promptGet('P4', '--project', 'proj_001')).out).toContain('Design 191-slice.feature.');
  });

  it('does not gate --raw, which is the blank template', async () => {
    expect((await promptGet('P5', '--project', 'proj_001', '--raw')).out).toContain('Break down {slice}.');
  });

  it('checks the slice and reviews of the worktree it runs for', async () => {
    const worktreePath = join(root, 'wt');
    seedCheckout(worktreePath, '192-slice.feature');
    register({
      worktrees: [{ id: 'wt_1', name: 'feature', indexRange: [192, 199], worktreePath, activeSlice: '192-slice.feature' }],
    });
    passReview(root, 191);
    expect((await promptGet('P5', '--path', worktreePath)).err).toContain('Slice 192 requires a slice review');
    passReview(worktreePath, 192);
    expect((await promptGet('P5', '--path', worktreePath)).out).toContain('Break down 192-slice.feature.');
  });
});
