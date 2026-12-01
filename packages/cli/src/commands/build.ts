import { Command } from 'commander';
import {
  ConfigManager,
  FileProjectStore,
  createContextPipeline,
  embedReferencedFiles,
  evaluateBuildGate,
} from '@context-forge/core/node';
import type { ProjectData } from '@context-forge/core';
import { resolvePhaseValue } from '@context-forge/core';
import { resolveProject } from '@context-forge/core';
import { resolveProjectWorktree } from '../utils/project.js';
import { resolveOperationPath } from '../utils/worktree-overlay.js';
import { ensureGuideReady, warnIfGuideOutdated } from '../utils/guideReady.js';
import { withJsonOption, withProjectOption } from '../options.js';
import { handleError, UserError } from '../utils/errors.js';
import { printJson } from '../output/formatter.js';

interface BuildOpts {
  project?: string;
  phase?: string;
  slice?: string;
  instruction?: string;
  instructionType?: string;
  it?: string;
  tasks?: string;
  additional?: string;
  json?: boolean;
  embed?: boolean;
  skipReviewGate?: boolean;
}

const SKIP_REVIEW_GATE_FLAG = '--skip-review-gate';

/**
 * Refuses to build a gated phase (5, 6) whose previous review is missing or below
 * threshold (squadron #405). The override is explicit and always announced on stderr.
 */
async function enforceReviewGate(project: ProjectData, skip: boolean): Promise<void> {
  const projectPath = project.projectPath!;
  const blocked = await evaluateBuildGate(
    projectPath,
    project.developmentPhase,
    project.fileSlice,
    new ConfigManager(projectPath),
  );
  if (!blocked) return;
  if (skip) {
    process.stderr.write(`Review gate skipped by ${SKIP_REVIEW_GATE_FLAG}: ${blocked.rationale}\n`);
    return;
  }
  throw new UserError(
    `Cannot build ${project.developmentPhase}: ${blocked.rationale}`,
    'REVIEW_GATE_BLOCKED',
    `Run the ${blocked.reviewType} review first. Only the Project Manager may override with ${SKIP_REVIEW_GATE_FLAG}.`,
  );
}

export function registerBuildCommand(program: Command): void {
  const buildCmd = program
    .command('build')
    .description('Generate a context prompt');
  withProjectOption(buildCmd);
  buildCmd
    .option('--phase <phase>', 'Override development phase')
    .option('--slice <slice>', 'Override slice name')
    .option('--instruction <instruction>', 'Override instruction type')
    .option('--instruction-type <type>', 'Override instruction type for profile lookup (without persisting)')
    .option('--it <type>', 'Shorthand for --instruction-type')
    .option('--tasks <tasks>', 'Override task file name')
    .option('--additional <text>', 'Additional instructions to append')
    .option('--embed', 'Inline referenced file contents for models without file-read access')
    .option(SKIP_REVIEW_GATE_FLAG, "Build even when the previous phase's review is missing or failed (PM override)");
  withJsonOption(buildCmd);
  buildCmd.action(async (opts: BuildOpts) => {
      try {
        const store = new FileProjectStore();
        const { id, worktreeId } = await resolveProjectWorktree({ project: opts.project }, store);
        const project = await resolveProject(store, id, worktreeId);

        if (!project) {
          throw new UserError(`Project not found: '${id}'.`, 'PROJECT_NOT_FOUND', `Run cf project list to see available projects.`);
        }

        if (!project.projectPath) {
          throw new UserError(
            `Project '${project.name}' has no projectPath configured.\n` +
              '  cf project set projectPath /path/to/project',
          );
        }

        // Status message goes to stderr so stdout stays clean for piping
        process.stderr.write(`Building context for ${project.name}...\n`);

        // Apply overrides to a working copy
        const workingCopy: ProjectData = { ...project };
        if (opts.phase) {
          const resolved = resolvePhaseValue(opts.phase);
          if (!resolved) {
            process.stderr.write(
              `Warning: '${opts.phase}' is not a recognized phase. Use a number (0-7), name (implementation), or shorthand (P6).\n`,
            );
          }
          const phaseValue = resolved ?? opts.phase;
          workingCopy.developmentPhase = phaseValue;
          workingCopy.instruction = phaseValue;
        }
        if (opts.slice) workingCopy.fileSlice = opts.slice;
        if (opts.instruction) workingCopy.instruction = opts.instruction;
        const instructionTypeOverride = opts.instructionType ?? opts.it;
        if (instructionTypeOverride) workingCopy.instruction = instructionTypeOverride;
        if (opts.tasks) workingCopy.fileTasks = opts.tasks;

        await enforceReviewGate(workingCopy, opts.skipReviewGate === true);

        // The guide must be readable before the pipeline reads it: a fresh
        // clone leaves the submodule uninitialized (#80).
        await ensureGuideReady(workingCopy.projectPath!, resolveOperationPath(project, worktreeId));

        const { integrator } = createContextPipeline(workingCopy.projectPath!);
        let contextString = await integrator.generateContextFromProject(workingCopy, worktreeId);

        // Guide-version warning goes beside the prompt (stderr), never inside it (slice 260, D8).
        await warnIfGuideOutdated(workingCopy.projectPath!);

        if (opts.additional) {
          contextString = `${contextString}\n\n${opts.additional}`;
        }

        if (opts.embed) {
          const maxChars = (await new ConfigManager(workingCopy.projectPath).get('embed.comprehension_max_chars')).value;
          if (typeof maxChars !== 'number') {
            throw new UserError(`embed.comprehension_max_chars must be a number, got ${JSON.stringify(maxChars)}`);
          }
          contextString = await embedReferencedFiles(workingCopy, workingCopy.projectPath!, contextString, {
            comprehensionMaxChars: maxChars,
          });
        }

        if (opts.json) {
          printJson({
            project: project.name,
            phase: workingCopy.developmentPhase ?? null,
            context: contextString,
          });
        } else {
          const sliceInfo = workingCopy.fileSlice ? `, slice ${workingCopy.fileSlice}` : '';
          const phaseInfo = workingCopy.developmentPhase ?? 'no phase set';
          process.stderr.write(
            `\nContext built for ${project.name} (${phaseInfo}${sliceInfo}).\n\n` +
            `To use this context:\n` +
            `  /cf:build $ARGUMENTS — load as working context in Claude Code\n` +
            `  cf build --json     — output as JSON for pipelines\n`,
          );
        }
      } catch (err) {
        handleError(err);
      }
    });
}
