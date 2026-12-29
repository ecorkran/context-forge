import { copyFile, mkdir } from 'fs/promises';
import { constants, existsSync } from 'fs';
import { join } from 'path';
import type {
  ProjectData,
  CreateProjectData,
  UpdateProjectData,
} from '../types/project.js';
import type { IProjectStore, ProjectChange } from './interfaces.js';
import { FileStorageService } from './FileStorageService.js';
import { withFileLock } from './fileLock.js';
import { getStoragePath, getLegacyElectronPath } from './storagePaths.js';
import { markLegacyDefaultWorktree } from '../utils/defaultWorktree.js';
import { DEFAULT_INSTRUCTION } from '../schema/projectSchema.js';

const PROJECTS_FILE = 'projects.json';

/** Migration warnings already printed by this process; each prints once. */
const printedMigrationWarnings = new Set<string>();

/**
 * Apply the pure default-worktree migration to one parsed project and print its
 * warnings to stderr. stdout is never used: under the MCP stdio transport it
 * carries the protocol stream.
 */
function migrateDefaultWorktreeMarker(project: ProjectData, projectsJsonPath: string): ProjectData {
  const result = markLegacyDefaultWorktree(project, projectsJsonPath);
  for (const warning of result.warnings) {
    if (printedMigrationWarnings.has(warning)) continue;
    printedMigrationWarnings.add(warning);
    console.warn(warning);
  }
  return result.project;
}

function generateProjectId(): string {
  return `project_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
}

function findIndexOrThrow(all: ProjectData[], id: string): number {
  const index = all.findIndex((p) => p.id === id);
  if (index === -1) {
    throw new Error(`Project not found: ${id}`);
  }
  return index;
}

/**
 * Filesystem-backed project CRUD store using FileStorageService.
 * Lazy-initializes on first access, migrating from legacy Electron location if needed.
 */
export class FileProjectStore implements IProjectStore {
  private readonly storage: FileStorageService;
  private readonly storagePath: string;
  private initialized = false;

  constructor() {
    this.storagePath = getStoragePath();
    this.storage = new FileStorageService(this.storagePath);
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const hasData = await this.storage.exists(PROJECTS_FILE);
    if (!hasData) {
      await this.migrateFromLegacyLocation();
    }
  }

  async getAll(): Promise<ProjectData[]> {
    await this.ensureInitialized();

    try {
      const result = await this.storage.read(PROJECTS_FILE);
      const parsed: unknown = JSON.parse(result.data);

      if (!Array.isArray(parsed)) {
        return [];
      }

      // In-memory only: the next create/update/delete saves the migrated values.
      const projectsJsonPath = join(this.storagePath, PROJECTS_FILE);
      return (parsed as ProjectData[]).map((p) => migrateDefaultWorktreeMarker(p, projectsJsonPath));
    } catch (err) {
      // File not found — empty store
      if (
        err instanceof Error &&
        'code' in err &&
        (err as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return [];
      }
      throw err;
    }
  }

  async getById(id: string): Promise<ProjectData | undefined> {
    const all = await this.getAll();
    return all.find((p) => p.id === id);
  }

  async create(data: CreateProjectData): Promise<ProjectData> {
    const now = new Date().toISOString();
    const project: ProjectData = {
      id: generateProjectId(),
      name: data.name,
      template: data.template,
      fileSlice: data.fileSlice,
      fileTasks: data.fileTasks ?? '',
      instruction: data.instruction ?? DEFAULT_INSTRUCTION,
      developmentPhase: data.developmentPhase,
      workType: data.workType,
      dateProject: data.dateProject,
      projectPath: data.projectPath,
      fileHLD: data.fileHLD,
      fileArch: data.fileArch,
      fileSlicePlan: data.fileSlicePlan,
      fileSpec: data.fileSpec,
      customData: data.customData ?? {},
      createdAt: now,
      updatedAt: now,
    };

    await this.modify((all) => {
      all.push(project);
    });

    return project;
  }

  async update(id: string, updates: UpdateProjectData): Promise<void> {
    await this.updateWith(id, () => updates);
  }

  async updateWith(id: string, change: ProjectChange): Promise<ProjectData> {
    return this.modify((all) => {
      const index = findIndexOrThrow(all, id);
      all[index] = {
        ...all[index],
        ...change(all[index]),
        updatedAt: new Date().toISOString(),
      };
      return all[index];
    });
  }

  async delete(id: string): Promise<void> {
    await this.modify((all) => {
      all.splice(findIndexOrThrow(all, id), 1);
    });
  }

  /**
   * Every change to the registry goes through here: read, change and save under
   * one lock, so concurrent writers cannot drop each other's changes (#157).
   * Nothing is saved if `change` throws.
   */
  private async modify<T>(change: (all: ProjectData[]) => T): Promise<T> {
    return withFileLock(join(this.storagePath, PROJECTS_FILE), async () => {
      const all = await this.getAll();
      const result = change(all);
      await this.storage.write(PROJECTS_FILE, JSON.stringify(all, null, 2));
      return result;
    });
  }

  /**
   * Copy projects.json (and backup) from legacy Electron location to new location.
   * Only runs if new location has no data and legacy location has data.
   */
  private async migrateFromLegacyLocation(): Promise<boolean> {
    const legacyPath = getLegacyElectronPath();
    if (!legacyPath) return false;

    const newFile = join(this.storagePath, PROJECTS_FILE);
    const legacyFile = join(legacyPath, PROJECTS_FILE);

    if (existsSync(newFile) || !existsSync(legacyFile)) {
      return false;
    }

    await mkdir(this.storagePath, { recursive: true });
    try {
      // Exclusive: readers migrate without the lock and must not overwrite a saved registry.
      await copyFile(legacyFile, newFile, constants.COPYFILE_EXCL);
    } catch (err) {
      // Another process migrated between the check above and this copy.
      if (err instanceof Error && 'code' in err && err.code === 'EEXIST') return false;
      throw err;
    }

    // Also copy single backup if it exists
    const legacyBackup = join(legacyPath, `${PROJECTS_FILE}.backup`);
    if (existsSync(legacyBackup)) {
      await copyFile(
        legacyBackup,
        join(this.storagePath, `${PROJECTS_FILE}.backup`)
      );
    }

    console.warn(`Migrated projects.json from legacy location: ${legacyPath}`);
    return true;
  }
}
