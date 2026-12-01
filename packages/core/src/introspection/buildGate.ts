/**
 * Build-time review gate (squadron #405): building a phase's prompt requires the
 * previous phase's review to clear. Only phases that start new work on a slice are
 * gated. Off whenever `workflow.review_enabled` is off — no artifact is read then.
 */

import { basename } from 'node:path';
import type { ConfigManager } from '../config/ConfigManager.js';
import { PHASE_MAP, resolvePhaseValue } from '../schema/projectSchema.js';
import { evaluateReviewGate, isBlockingGate, resolveGateConfig, type Boundary, type GateEvaluation } from './reviewGate.js';
import { extractSliceIndex } from './WorkflowNavigator.js';

/** Phase string → the boundary whose review must clear before that phase's prompt is built. */
const PHASE_BOUNDARY: ReadonlyMap<string, Boundary> = new Map([
  [PHASE_MAP['5'], 'preTasks'],
  [PHASE_MAP['6'], 'preImplementation'],
]);

/**
 * The blocking gate result for building `phase` on `fileSlice`, or null when the build
 * may proceed (gating off, phase not gated, review clears, or the slice is exempt).
 * Throws when the phase is gated but no slice index can be read from `fileSlice`:
 * an unidentifiable slice must never look like a reviewed one.
 */
export async function evaluateBuildGate(
  projectPath: string,
  phase: string | undefined,
  fileSlice: string | undefined,
  config: ConfigManager,
): Promise<GateEvaluation | null> {
  const boundary = phase ? PHASE_BOUNDARY.get(resolvePhaseValue(phase) ?? phase) : undefined;
  if (!boundary) return null;

  const gate = await resolveGateConfig(config);
  if (gate === null) return null;

  const index = extractSliceIndex(fileSlice ? basename(fileSlice) : undefined);
  if (index === null) {
    throw new Error(
      `Cannot check the review gate for ${phase}: no slice index in slice '${fileSlice ?? ''}'. Set the slice (--slice) to a file name starting with its index.`,
    );
  }

  const result = await evaluateReviewGate(projectPath, index, boundary, config, gate);
  return isBlockingGate(result) ? result : null;
}
