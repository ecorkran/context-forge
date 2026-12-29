/**
 * Build-time review gate (squadron #405): building a phase's prompt requires the
 * previous phase's review to clear. Only phases that start new work on a slice are
 * gated. Off whenever `workflow.review_enabled` is off — no artifact is read then.
 */

import { basename } from 'node:path';
import type { ConfigManager } from '../config/ConfigManager.js';
import { DEFAULT_INSTRUCTION, PHASE_MAP, resolvePhaseValue } from '../schema/projectSchema.js';
import { resolvePromptFilePath } from '../services/promptFilePath.js';
import { SystemPromptParser } from '../services/SystemPromptParser.js';
import { evaluateReviewGate, isBlockingGate, resolveGateConfig, type Boundary, type GateEvaluation } from './reviewGate.js';
import { extractSliceIndex } from './WorkflowNavigator.js';

/** Phase string → the boundary whose review must clear before that phase's prompt is built. */
const PHASE_BOUNDARY: ReadonlyMap<string, Boundary> = new Map([
  [PHASE_MAP['5'], 'preTasks'],
  [PHASE_MAP['6'], 'preImplementation'],
]);

/** The phase number in a guide prompt's heading, e.g. "Task Breakdown (Phase 5)". */
const PROMPT_PHASE_NUMBER = /\(\s*Phase\s+(\d+)/i;

/** Error code for a build the review gate refuses. */
export const REVIEW_GATE_BLOCKED = 'REVIEW_GATE_BLOCKED';

/** What is about to be built, overrides applied. */
export interface BuildGateTarget {
  projectPath: string;
  developmentPhase?: string;
  /** Selects the prompt. May name a different phase than `developmentPhase`. */
  instruction?: string;
  fileSlice?: string;
}

/** A refused build, with the text every caller shows. */
export interface BuildGateBlock extends GateEvaluation {
  message: string;
  hint: string;
}

/**
 * The phase of the prompt `instruction` selects, or undefined when it belongs to none.
 * Falls back to the guide lookup the build itself uses, because that lookup is fuzzy
 * ("breakdown" selects the Phase 5 prompt).
 */
async function phaseOfInstruction(projectPath: string, instruction: string): Promise<string | undefined> {
  const known = resolvePhaseValue(instruction);
  if (known) return known;
  const prompt = await new SystemPromptParser(resolvePromptFilePath(projectPath)).getPromptForInstruction(instruction);
  const number = prompt?.name.match(PROMPT_PHASE_NUMBER)?.[1];
  return number === undefined ? undefined : resolvePhaseValue(number);
}

/**
 * Why building `target` is refused, or null when the build may proceed (gating off,
 * phase not gated, review clears, or the slice is exempt). Both the project's phase and
 * the phase of the prompt the instruction selects are checked. The guide must be readable.
 * Throws when a phase is gated but no slice index can be read from `fileSlice`:
 * an unidentifiable slice must never look like a reviewed one.
 */
export async function evaluateBuildGate(target: BuildGateTarget, config: ConfigManager): Promise<BuildGateBlock | null> {
  const gate = await resolveGateConfig(config);
  if (gate === null) return null;

  const { projectPath, developmentPhase, fileSlice } = target;
  const instruction = target.instruction || DEFAULT_INSTRUCTION;
  const projectPhase = developmentPhase ? resolvePhaseValue(developmentPhase) : undefined;
  const phases = new Set([projectPhase, await phaseOfInstruction(projectPath, instruction)]);

  for (const phase of phases) {
    const boundary = phase ? PHASE_BOUNDARY.get(phase) : undefined;
    if (!boundary) continue;

    // The caller may never have named this phase, so say where it came from.
    const fromInstruction = phase !== projectPhase;
    const label = fromInstruction ? `${phase} (selected by instruction '${instruction}')` : phase;

    const index = extractSliceIndex(fileSlice ? basename(fileSlice) : undefined);
    if (index === null) {
      throw new Error(
        `Cannot check the review gate for ${label}: no slice index in slice '${fileSlice ?? ''}'. Set the slice to a file name starting with its index.`,
      );
    }

    const result = await evaluateReviewGate(projectPath, index, boundary, config, gate);
    if (isBlockingGate(result)) {
      return {
        ...result,
        message: `Cannot build ${label}: ${result.rationale}`,
        hint:
          `Run the ${result.reviewType} review first. Only the Project Manager can waive it.` +
          (fromInstruction ? ' If you meant to build another phase, set the instruction to match it.' : ''),
      };
    }
  }
  return null;
}
