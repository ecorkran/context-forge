import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, readdir } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { FileProjectStore } from '../../src/storage/FileProjectStore.js';
import { WorktreeService } from '../../src/services/WorktreeService.js';

const WRITERS = [1, 2, 3, 4, 5, 6];

/** Each writer gets its own store, as separate `cf` commands do (#157). */
describe('FileProjectStore with concurrent writers', () => {
  let tempDir: string;
  let originalEnv: string | undefined;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'cf-concurrency-test-'));
    originalEnv = process.env.CONTEXT_FORGE_DATA_DIR;
    process.env.CONTEXT_FORGE_DATA_DIR = tempDir;
    await writeFile(join(tempDir, 'projects.json'), '[]');
  });

  afterEach(async () => {
    if (originalEnv === undefined) {
      delete process.env.CONTEXT_FORGE_DATA_DIR;
    } else {
      process.env.CONTEXT_FORGE_DATA_DIR = originalEnv;
    }
    await rm(tempDir, { recursive: true, force: true });
  });

  const createProject = (name: string) =>
    new FileProjectStore().create({ name, template: 'default', fileSlice: '' });

  it('keeps every project created at the same time', async () => {
    await Promise.all(WRITERS.map((n) => createProject(`p${n}`)));

    expect(await new FileProjectStore().getAll()).toHaveLength(WRITERS.length);
  });

  it('keeps every change to different projects', async () => {
    const projects = [];
    for (const n of WRITERS) projects.push(await createProject(`p${n}`));

    await Promise.all(
      projects.map((p) => new FileProjectStore().update(p.id, { fileSlice: `slice-${p.name}` })),
    );

    const saved = await new FileProjectStore().getAll();
    expect(saved.map((p) => p.fileSlice)).toEqual(WRITERS.map((n) => `slice-p${n}`));
  });

  it('keeps every change built from the current record of one project', async () => {
    const { id } = await createProject('shared');

    await Promise.all(
      WRITERS.map((n) =>
        new FileProjectStore().updateWith(id, (current) => ({
          customData: { ...current.customData, [`key${n}`]: 'set' },
        })),
      ),
    );

    const saved = await new FileProjectStore().getById(id);
    expect(Object.keys(saved?.customData ?? {})).toHaveLength(WRITERS.length);
  });

  it('keeps every change to different worktrees of one project', async () => {
    const { id } = await createProject('worktrees');
    const added = [];
    for (const n of WRITERS) {
      const service = new WorktreeService(new FileProjectStore());
      const { worktree } = await service.addWorktree(id, {
        name: `wt${n}`,
        indexRange: [n * 100, n * 100 + 99],
        worktreePath: join(tempDir, `wt${n}`),
      });
      added.push(worktree);
    }

    await Promise.all(
      added.map((wt) =>
        new WorktreeService(new FileProjectStore()).updateWorktree(id, wt.id, {
          developmentPhase: `phase-${wt.name}`,
        }),
      ),
    );

    const saved = await new WorktreeService(new FileProjectStore()).listWorktrees(id);
    // The first add also migrates the project's own fields into a default worktree.
    const phases = saved.filter((wt) => !wt.isDefault).map((wt) => wt.developmentPhase);
    expect(phases).toEqual(WRITERS.map((n) => `phase-wt${n}`));
  });

  it('keeps worktrees added and removed at the same time', async () => {
    const { id } = await createProject('add-remove');
    const service = () => new WorktreeService(new FileProjectStore());
    const add = (n: number) =>
      service().addWorktree(id, {
        name: `wt${n}`,
        indexRange: [n * 100, n * 100 + 99],
        worktreePath: join(tempDir, `wt${n}`),
      });
    const first = [];
    for (const n of [1, 2, 3]) first.push((await add(n)).worktree);

    await Promise.all([
      ...first.map((wt) => service().removeWorktree(id, wt.id)),
      ...[4, 5, 6].map(add),
    ]);

    const names = (await service().listWorktrees(id)).filter((wt) => !wt.isDefault).map((wt) => wt.name);
    expect(names.sort()).toEqual(['wt4', 'wt5', 'wt6']);
  });

  it('leaves no temp or lock files behind', async () => {
    await Promise.all(WRITERS.map((n) => createProject(`p${n}`)));

    const leftovers = (await readdir(tempDir)).filter((f) => /\.(tmp|lock)$/.test(f));
    expect(leftovers).toEqual([]);
  });
});
