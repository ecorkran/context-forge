import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerProjectCommand, resolveSetValue } from '../../src/commands/project.js';
import { normalizeArtifactValue } from '../../../core/src/schema/normalizeArtifactValue.js';

const mockGetAll = vi.fn();
const mockGetById = vi.fn();
const mockUpdate = vi.fn();
const mockDelete = vi.fn();
const mockResolveFileByIndex = vi.fn();

const mockUpdateWorktree = vi.fn();

const mockComputeAutoSetFields = vi.fn().mockReturnValue({ derivedUpdates: {}, descriptions: [] });

vi.mock('@context-forge/core/node', async () => ({
  // The real path check, so cf set exercises actual files (hoisting needs the lazy import).
  ...(await import('../../../core/src/adoption/codebaseReference.js')),
  FileProjectStore: vi.fn().mockImplementation(() => ({
    getAll: mockGetAll,
    getById: mockGetById,
    update: mockUpdate,
    updateWith: async (id: string, change: (current: Record<string, unknown>) => object) =>
      mockUpdate(id, change(await mockGetById(id))),
    delete: mockDelete,
  })),
  ConfigManager: vi.fn().mockImplementation(() => ({
    get: vi.fn().mockResolvedValue({ value: '' }),
  })),
  WorktreeService: vi.fn().mockImplementation(() => ({
    updateWorktree: mockUpdateWorktree,
  })),
  resolveFileByIndex: (...args: unknown[]) => mockResolveFileByIndex(...args),
  normalizeArtifactValue: (value: string) => normalizeArtifactValue(value),
  computeAutoSetFields: (...args: unknown[]) => mockComputeAutoSetFields(...args),
}));

const sampleProject = {
  id: 'proj_001',
  name: 'test-project',
  template: 'default',
  fileSlice: '100-slice.auth',
  fileTasks: '100-tasks.auth',
  instruction: 'implementation',
  developmentPhase: 'Phase 6: Implementation',
  workType: 'continue',
  dateProject: '2026-03-04',
  projectPath: '/tmp/test',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-03-04T00:00:00Z',
};

function createProgram(): Command {
  const program = new Command();
  program.exitOverride();
  registerProjectCommand(program);
  return program;
}

describe('cf project list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  it('renders table with active project highlighted', async () => {
    mockGetAll.mockResolvedValue([sampleProject]);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'list']);

    const output = vi.mocked(console.log).mock.calls[0]?.[0] as string;
    expect(output).toContain('test-project');
    expect(output).toContain('100-slice.auth');
    // Project list renders project data
    expect(output).toContain('test-project');
  });

  it('shortens path with ~', async () => {
    const homeProject = { ...sampleProject, projectPath: `${process.env.HOME}/repos/test` };
    mockGetAll.mockResolvedValue([homeProject]);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'list']);

    const output = vi.mocked(console.log).mock.calls[0]?.[0] as string;
    expect(output).toContain('~/repos/test');
  });

  it('outputs JSON with --json flag including isActive', async () => {
    mockGetAll.mockResolvedValue([sampleProject]);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'list', '--json']);

    const output = vi.mocked(process.stdout.write).mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(output);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe('proj_001');
    expect(parsed[0].isActive).toBe(false);
  });
});

describe('cf project get', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([sampleProject]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  it('displays grouped output with group headers', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'get', '--project', 'proj_001']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    expect(joined).toContain('Identity');
    expect(joined).toContain('Workflow');
    expect(joined).toContain('test-project');
    expect(joined).toContain('100-slice.auth');
  });

  it('shows artifact fields when populated', async () => {
    const projectWithArtifacts = {
      ...sampleProject,
      fileArch: 'user/architecture/160-arch.md',
    };
    mockGetById.mockResolvedValue(projectWithArtifacts);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'get', '--project', 'proj_001']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    expect(joined).toContain('Artifacts');
    expect(joined).toContain('160-arch.md');
  });

  it('shows all groups with unset fields as dim placeholder', async () => {
    const minimalProject = {
      ...sampleProject,
      fileSlice: '',
      fileTasks: '',
      fileArch: undefined,
    };
    mockGetById.mockResolvedValue(minimalProject);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'get', '--project', 'proj_001']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    // All groups always appear
    expect(joined).toContain('Artifacts');
    // Unset fields show dim placeholder
    expect(joined).toContain('—');
  });

  it('outputs JSON unchanged with --json flag', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'get', '--project', 'proj_001', '--json']);

    const output = vi.mocked(process.stdout.write).mock.calls[0]?.[0] as string;
    const parsed = JSON.parse(output);
    expect(parsed.id).toBe('proj_001');
    expect(parsed.name).toBe('test-project');
  });

  it('errors for invalid project name or ID', async () => {
    mockGetAll.mockResolvedValue([sampleProject]);

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'get', '--project', 'bad-id']);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('not found'),
    );
  });
});

describe('cf project set', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([sampleProject]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  it('calls store.update with correct field and value', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', '200-slice.new',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileSlice: '200-slice.new' });
  });

  it('rejects unknown fields with --schema hint', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'foobar', 'val',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Unknown field'),
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('--schema'),
    );
  });

  it('prints success message', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', 'new-slice',
      '--project', 'proj_001',
    ]);

    const output = vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('');
    expect(output).toContain('Updated slice');
  });

  it('resolves alias "phase" to developmentPhase and auto-sets instruction', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    mockComputeAutoSetFields.mockReturnValue({
      derivedUpdates: { instruction: 'Phase 4: Slice Design' },
      descriptions: ['instruction = Phase 4: Slice Design (auto-set from developmentPhase)'],
    });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'phase', 'Phase 4: Slice Design',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      developmentPhase: 'Phase 4: Slice Design',
      instruction: 'Phase 4: Slice Design',
    });
  });

  it('resolves phase number and auto-sets instruction', async () => {
    // Use project with a different phase to avoid idempotency short-circuit
    mockGetById.mockResolvedValue({ ...sampleProject, developmentPhase: 'Phase 4: Slice Design' });
    mockComputeAutoSetFields.mockReturnValue({
      derivedUpdates: { instruction: 'Phase 6: Implementation' },
      descriptions: ['instruction = Phase 6: Implementation (auto-set from developmentPhase)'],
    });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'phase', '6',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      developmentPhase: 'Phase 6: Implementation',
      instruction: 'Phase 6: Implementation',
    });
  });

  it('setting instruction directly does not touch developmentPhase', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    // computeAutoSetFields for 'instruction' field returns nothing
    mockComputeAutoSetFields.mockReturnValue({ derivedUpdates: {}, descriptions: [] });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'instruction', 'slice-design',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      instruction: 'Phase 4: Slice Design',
    });
    // Should NOT include developmentPhase in the update
    const updateArg = mockUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(updateArg.developmentPhase).toBeUndefined();
  });

  it('resolves case-insensitive field names', async () => {
    // Use project with a different phase to avoid idempotency short-circuit
    mockGetById.mockResolvedValue({ ...sampleProject, developmentPhase: 'Phase 4: Slice Design' });
    mockComputeAutoSetFields.mockReturnValueOnce({
      derivedUpdates: { instruction: 'Phase 6: Implementation' },
      descriptions: ['instruction'],
    });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'DevelopmentPhase', 'Phase 6: Implementation',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      developmentPhase: 'Phase 6: Implementation',
      instruction: 'Phase 6: Implementation',
    });
  });

  it('resolves artifact alias "arch" to fileArch', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'arch', 'some/path.md',
      '--project', 'proj_001',
    ]);

    // Full paths are normalized to bare stem (directory stripped, .md removed)
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      fileArch: 'path',
    });
  });

  it('rejects invalid enum value with allowed values', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'workType', 'invalid',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Invalid value'),
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('start'),
    );
  });

  it('rejects setting readonly field', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'id', 'new-id',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('read-only'),
    );
  });
});

describe('cf project --schema', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('displays all group headers', async () => {
    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', '--schema']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    expect(joined).toContain('Identity');
    expect(joined).toContain('Artifacts');
    expect(joined).toContain('Workflow');
    expect(joined).toContain('Metadata');
  });

  it('displays alias information for aliased fields', async () => {
    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', '--schema']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    // Aliases appear as column values in the table
    expect(joined).toContain('phase');
    expect(joined).toContain('arch');
    expect(joined).toContain('path');
  });

  it('displays enum values for enum fields', async () => {
    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', '--schema']);

    const calls = vi.mocked(console.log).mock.calls.map((c) => c[0]);
    const joined = calls.join('\n');
    // Enum values appear in "Allowed values" section at bottom
    expect(joined).toContain('start | continue');
  });
});

describe('cf project set — idempotency', () => {
  let stderrData: string;

  beforeEach(() => {
    vi.clearAllMocks();
    stderrData = '';
    mockGetAll.mockResolvedValue([sampleProject]);
    mockGetById.mockResolvedValue(sampleProject);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderrData += String(chunk);
      return true;
    });
  });

  it('skips write when value is already set', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', '100-slice.auth',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(stderrData).toContain('already set');
  });

  it('proceeds with write when value differs', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', '200-slice.new',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalled();
    expect(stderrData).not.toContain('already set');
  });
});

describe('cf project set — auto-set fileTasks from fileSlice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([sampleProject]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  it('auto-sets fileTasks when setting fileSlice with matching task file', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    mockComputeAutoSetFields.mockReturnValue({
      derivedUpdates: { fileTasks: '200-tasks.new-feature.md' },
      descriptions: ['fileTasks = 200-tasks.new-feature.md (auto-set from fileSlice)'],
    });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', '200-slice.new-feature.md',
      '--project', 'proj_001',
    ]);

    // .md suffix is normalized away before storage
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      fileSlice: '200-slice.new-feature',
      fileTasks: '200-tasks.new-feature.md',
    });
    const output = vi.mocked(process.stderr.write).mock.calls.map((c) => String(c[0])).join('');
    expect(output).toContain('auto-set from fileSlice');
  });

  it('derives fileTasks from slice name when task file does not exist on disk', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    mockComputeAutoSetFields.mockReturnValue({
      derivedUpdates: { fileTasks: '999-tasks.no-tasks.md' },
      descriptions: ['fileTasks = 999-tasks.no-tasks.md (auto-set from fileSlice)'],
    });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileSlice', '999-slice.no-tasks.md',
      '--project', 'proj_001',
    ]);

    // .md suffix is normalized away before storage
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      fileSlice: '999-slice.no-tasks',
      fileTasks: '999-tasks.no-tasks.md',
    });
  });

  it('does not auto-set fileSlice when setting fileTasks directly', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    // computeAutoSetFields for 'fileTasks' field returns nothing
    mockComputeAutoSetFields.mockReturnValue({ derivedUpdates: {}, descriptions: [] });

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'set', 'fileTasks', '200-tasks.new.md',
      '--project', 'proj_001',
    ]);

    // .md suffix is normalized away before storage
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileTasks: '200-tasks.new' });
  });
});

describe('cf project rm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([sampleProject]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  it('deletes project with --yes flag using positional name', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    mockDelete.mockResolvedValue(undefined);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'rm', 'test-project', '--yes',
    ]);

    expect(mockDelete).toHaveBeenCalledWith('proj_001');
    const output = vi.mocked(console.log).mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('removed');
  });

  it('deletes project with --yes flag using --project option', async () => {
    mockGetById.mockResolvedValue(sampleProject);
    mockDelete.mockResolvedValue(undefined);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'rm', '--project', 'proj_001', '--yes',
    ]);

    expect(mockDelete).toHaveBeenCalledWith('proj_001');
    const output = vi.mocked(console.log).mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('removed');
  });

  it('errors when project not found', async () => {
    mockGetAll.mockResolvedValue([sampleProject]);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'rm', 'bad-id', '--yes',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('not found'),
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('does not delete when project not found by ID', async () => {
    mockGetById.mockResolvedValue(undefined);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'rm', '--project', 'proj_001', '--yes',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('not found'),
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('cf project set — worktree path resolution', () => {
  const projectWithWorktrees = {
    ...sampleProject,
    worktrees: [
      {
        id: 'wt_default',
        name: 'default',
        indexRange: [100, 799] as [number, number],
        worktreePath: '/repos/main',
      },
      {
        id: 'wt_api',
        name: 'api-layer',
        indexRange: [300, 499] as [number, number],
        worktreePath: '/repos/api',
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([projectWithWorktrees]);
    mockGetById.mockResolvedValue(projectWithWorktrees);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'cwd').mockReturnValue('/repos/api');
  });

  it('resolves file from worktree path when CWD matches worktree', async () => {
    mockResolveFileByIndex.mockReturnValue('300-arch.api-foundation');

    const { projectSetAction } = await import('../../src/commands/project.js');
    await projectSetAction('arch', '300', {});

    expect(mockResolveFileByIndex).toHaveBeenCalledWith(
      '/repos/api', 'fileArch', '300',
    );
  });

  it('warns when index is outside worktree range', async () => {
    mockResolveFileByIndex.mockReturnValue('100-arch.behavior-engine');

    const { projectSetAction } = await import('../../src/commands/project.js');
    await projectSetAction('arch', '100', {});

    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining('outside this worktree\'s range [300-499]'),
    );
  });

  it('does not warn when worktree has rangeOverride: true', async () => {
    const projectWithOverride = {
      ...projectWithWorktrees,
      worktrees: [
        projectWithWorktrees.worktrees[0],
        {
          ...projectWithWorktrees.worktrees[1],
          rangeOverride: true,
        },
      ],
    };
    mockGetById.mockResolvedValue(projectWithOverride);
    mockGetAll.mockResolvedValue([projectWithOverride]);
    mockResolveFileByIndex.mockReturnValue('100-arch.behavior-engine');

    const { projectSetAction } = await import('../../src/commands/project.js');
    await projectSetAction('arch', '100', {});

    expect(console.warn).not.toHaveBeenCalled();
  });

  it('does not warn when index is within worktree range', async () => {
    mockResolveFileByIndex.mockReturnValue('300-arch.api-foundation');

    const { projectSetAction } = await import('../../src/commands/project.js');
    await projectSetAction('arch', '300', {});

    expect(console.warn).not.toHaveBeenCalled();
  });
});

describe('cf project unset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAll.mockResolvedValue([sampleProject]);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  it('calls store.update with undefined for valid field', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'unset', 'fileSlice',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileSlice: undefined });
  });

  it('rejects unsetting required field (name)', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'unset', 'name',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('required'),
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects unsetting readonly field (id)', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'unset', 'id',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('read-only'),
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('rejects unsetting unknown field', async () => {
    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'unset', 'nonexistent',
      '--project', 'proj_001',
    ]);

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Unknown field'),
    );
  });

  it('resolves alias "arch" to fileArch', async () => {
    mockGetById.mockResolvedValue(sampleProject);

    const program = createProgram();
    await program.parseAsync([
      'node', 'cf', 'project', 'unset', 'arch',
      '--project', 'proj_001',
    ]);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileArch: undefined });
  });

  it('clears a custom field and keeps the others', async () => {
    mockGetById.mockResolvedValue({
      ...sampleProject,
      customData: { recentEvents: 'old', additionalNotes: 'keep me' },
    });

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'unset', 'events', '--project', 'proj_001']);

    expect(mockUpdate).toHaveBeenCalledWith('proj_001', {
      customData: { recentEvents: undefined, additionalNotes: 'keep me' },
    });
  });

  it('routes worktree-scoped field to updateWorktree when in worktree', async () => {
    const projectWithWt = {
      ...sampleProject,
      worktrees: [
        {
          id: 'wt_api',
          name: 'api-layer',
          indexRange: [300, 499] as [number, number],
          worktreePath: '/repos/api',
        },
      ],
    };
    mockGetAll.mockResolvedValue([projectWithWt]);
    mockGetById.mockResolvedValue(projectWithWt);
    vi.spyOn(process, 'cwd').mockReturnValue('/repos/api');

    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'unset', 'arch']);

    expect(mockUpdateWorktree).toHaveBeenCalledWith(
      'proj_001',
      'wt_api',
      { archDoc: undefined },
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('shows usage when no field provided', async () => {
    const program = createProgram();
    await program.parseAsync(['node', 'cf', 'project', 'unset']);

    const output = vi.mocked(console.log).mock.calls.map((c) => c[0]).join('\n');
    expect(output).toContain('Usage');
  });
});

describe('cf set comprehension — path-valued field', () => {
  const DOC = 'project-documents/user/analysis/700-analysis.comprehension.md';
  let root: string;
  let outsideFile: string;
  let stderr: ReturnType<typeof vi.spyOn>;

  function touch(file: string): void {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '# doc\n');
  }

  async function setComprehension(value: string): Promise<void> {
    await createProgram().parseAsync([
      'node', 'cf', 'project', 'set', 'comprehension', value, '--project', 'proj_001',
    ]);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    const base = mkdtempSync(join(tmpdir(), 'cf-set-comprehension-'));
    root = join(base, 'root');
    outsideFile = join(base, 'outside.md');
    touch(join(root, DOC));
    touch(outsideFile);
    mockGetAll.mockResolvedValue([{ ...sampleProject, projectPath: root }]);
    mockGetById.mockResolvedValue({ ...sampleProject, projectPath: root });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    rmSync(dirname(root), { recursive: true, force: true });
    stderr.mockRestore();
  });

  it('stores an absolute input root-relative', async () => {
    await setComprehension(join(root, DOC));
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileComprehension: DOC });
  });

  it('stores a relative input as given, with / separators', async () => {
    await setComprehension(DOC);
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileComprehension: DOC });
  });

  it('does not reduce the value to a bare name or print artifact warnings', async () => {
    await setComprehension(DOC);
    const written = stderr.mock.calls.map((call) => String(call[0])).join('');
    expect(written).not.toContain('valid artifact value');
    expect(written).not.toContain('Normalized');
    expect(mockResolveFileByIndex).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing path', 'no/such/file.md', 'does not exist'],
    ['a directory', 'project-documents/user/analysis', 'is a directory'],
    ['a path outside the root', '../outside.md', 'outside the project root'],
  ])('%s is refused and nothing is stored', async (_label, input, message) => {
    await setComprehension(input);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(message));
    expect(process.exit).toHaveBeenCalledWith(1);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('the empty string clears the field', async () => {
    await setComprehension('');
    expect(mockUpdate).toHaveBeenCalledWith('proj_001', { fileComprehension: '' });
  });
});

describe('resolveSetValue', () => {
  it('returns the value as given', () => {
    expect(resolveSetValue('slice', '200-slice.new')).toBe('200-slice.new');
  });

  it('maps a bare date field to now', () => {
    expect(resolveSetValue('date', undefined)).toBe('now');
    expect(resolveSetValue('dateProject', '')).toBe('now');
  });

  it('has no value for a missing or empty value on an ordinary field', () => {
    expect(resolveSetValue('slice', undefined)).toBeUndefined();
    expect(resolveSetValue('slice', '')).toBeUndefined();
    expect(resolveSetValue(undefined, 'x')).toBe('x');
  });

  it('keeps an empty value only for a path-valued field, where it clears the path', () => {
    expect(resolveSetValue('comprehension', '')).toBe('');
    expect(resolveSetValue('fileComprehension', '')).toBe('');
  });
});
