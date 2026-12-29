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
import { evaluateReviewGate, isBlockingGate, resolveGateConfig, type Boundary, type GateEvaluation, type ResolvedGate } from './reviewGate.js';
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

/** The phase a guide prompt belongs to, or undefined when it belongs to none. */
function phaseOfPrompt(promptName: string): string | undefined {
  return resolvePhaseValue(promptName.match(PROMPT_PHASE_NUMBER)?.[1] ?? promptName);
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
  return prompt ? phaseOfPrompt(prompt.name) : undefined;
}

/**
 * The blocking result for starting `phase` on `fileSlice`, or null when it may start.
 * Throws when the phase is gated but no slice index can be read from `fileSlice`:
 * an unidentifiable slice must never look like a reviewed one.
 */
async function evaluatePhaseGate(
  projectPath: string,
  phase: string | undefined,
  label: string | undefined,
  fileSlice: string | undefined,
  config: ConfigManager,
  gate: ResolvedGate,
): Promise<GateEvaluation | null> {
  const boundary = phase ? PHASE_BOUNDARY.get(phase) : undefined;
  if (!boundary) return null;

  const index = extractSliceIndex(fileSlice ? basename(fileSlice) : undefined);
  if (index === null) {
    throw new Error(
      `Cannot check the review gate for ${label}: no slice index in slice '${fileSlice ?? ''}'. Set the slice to a file name starting with its index.`,
    );
  }
  const result = await evaluateReviewGate(projectPath, index, boundary, config, gate);
  return isBlockingGate(result) ? result : null;
}

function reviewHint(blocked: GateEvaluation): string {
  return `Run the ${blocked.reviewType} review first. Only the Project Manager can waive it.`;
}

/**
 * Why building `target` is refused, or null when the build may proceed (gating off,
 * phase not gated, review clears, or the slice is exempt). Both the project's phase and
 * the phase of the prompt the instruction selects are checked. The guide must be readable.
 */
export async function evaluateBuildGate(target: BuildGateTarget, config: ConfigManager): Promise<BuildGateBlock | null> {
  const gate = await resolveGateConfig(config);
  if (gate === null) return null;

  const { projectPath, developmentPhase, fileSlice } = target;
  const instruction = target.instruction || DEFAULT_INSTRUCTION;
  const projectPhase = developmentPhase ? resolvePhaseValue(developmentPhase) : undefined;
  const phases = new Set([projectPhase, await phaseOfInstruction(projectPath, instruction)]);

  for (const phase of phases) {
    // The caller may never have named this phase, so say where it came from.
    const fromInstruction = phase !== projectPhase;
    const label = fromInstruction ? `${phase} (selected by instruction '${instruction}')` : phase;
    const blocked = await evaluatePhaseGate(projectPath, phase, label, fileSlice, config, gate);
    if (blocked) {
      const otherPhase = ' If you meant to build another phase, set the instruction to match it.';
      return {
        ...blocked,
        message: `Cannot build ${label}: ${blocked.rationale}`,
        hint: reviewHint(blocked) + (fromInstruction ? otherPhase : ''),
      };
    }
  }
  return null;
}

/**
 * Why handing out one guide prompt is refused, or null when it may be given. Only the
 * prompt's own phase counts; the project's phase does not.
 */
export async function evaluatePromptGate(
  target: { projectPath: string; promptName: string; fileSlice?: string },
  config: ConfigManager,
): Promise<BuildGateBlock | null> {
  const gate = await resolveGateConfig(config);
  if (gate === null) return null;

  const phase = phaseOfPrompt(target.promptName);
  const blocked = await evaluatePhaseGate(target.projectPath, phase, phase, target.fileSlice, config, gate);
  if (!blocked) return null;
  return { ...blocked, message: `Cannot give the prompt for ${phase}: ${blocked.rationale}`, hint: reviewHint(blocked) };
}
