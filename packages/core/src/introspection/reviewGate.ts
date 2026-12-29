import { join } from 'node:path';
import type { ConfigManager } from '../config/ConfigManager.js';
import { detectDocuments, partNumber } from './parsers/documentDetector.js';
import { parseFrontmatter } from './parsers/frontmatterParser.js';
import { classifyEvidence, describeWeakEvidence } from './reviewProvenance.js';
import type { DocumentDetectionResult, SlicePlanEntry } from './types.js';

/** Frontmatter verdict vocabulary (uppercase, untrusted external data) */
export type Verdict = 'PASS' | 'CONCERNS' | 'FAIL' | 'UNKNOWN';

/** Config token for the verdict floor that clears a gate (lowercase, project policy) */
export type ThresholdToken = 'pass' | 'concerns';

/** Config token naming the stand-in verdict for an untrusted one (UNKNOWN, or a weak-provenance PASS) */
export type StandInPolicy = 'fail' | 'concerns' | 'pass';

/** Outcome of evaluating a present review's verdict against policy */
export type GateOutcome = 'clears' | 'pending' | 'failed';

/** A lifecycle boundary at which a review may be owed */
export type Boundary = 'preSlicePlan' | 'preTasks' | 'preImplementation' | 'preAdvance';

/** Boundary → review type. Single source of truth: position derives the type, never configured. */
const BOUNDARY_REVIEW_TYPE = {
  preSlicePlan: 'arch',
  preTasks: 'slice',
  preImplementation: 'tasks',
  preAdvance: 'code',
} as const;

/**
 * Per-gate threshold override config key, keyed by boundary. Mirrors ConfigKeys.ts.
 * Key segments match BOUNDARY_REVIEW_TYPE's values (arch/slice/tasks/code), not the
 * boundary names, for consistency with the review-type vocabulary used elsewhere.
 */
const BOUNDARY_THRESHOLD_KEY: Record<Boundary, string> = {
  preSlicePlan: 'workflow.review_gates.arch.threshold',
  preTasks: 'workflow.review_gates.slice.threshold',
  preImplementation: 'workflow.review_gates.tasks.threshold',
  preAdvance: 'workflow.review_gates.code.threshold',
};

/** Config key for the weak-provenance PASS stand-in policy; named in rationales and findings. */
export const WEAK_PASS_KEY = 'workflow.review_weak_pass_as';

const KNOWN_VERDICTS: readonly Verdict[] = ['PASS', 'CONCERNS', 'FAIL', 'UNKNOWN'];
const KNOWN_THRESHOLDS: readonly ThresholdToken[] = ['pass', 'concerns'];
const KNOWN_STAND_IN_POLICIES: readonly StandInPolicy[] = ['fail', 'concerns', 'pass'];

/** Maps a lifecycle boundary to the review type owed at that boundary. */
export function positionToReviewType(boundary: Boundary): string {
  return BOUNDARY_REVIEW_TYPE[boundary];
}

/**
 * Normalizes a raw frontmatter verdict to the known vocabulary.
 * Untrusted external data: anything absent or unrecognized degrades to UNKNOWN, never throws.
 * Matches on the leading token so an annotated verdict (e.g. "CONCERNS (resolved — see
 * verifiedUpdate)") still normalizes correctly instead of silently degrading to UNKNOWN.
 */
export function normalizeVerdict(raw: string | undefined): Verdict {
  if (raw === undefined) return 'UNKNOWN';
  const upper = raw.trim().toUpperCase();
  const leadingToken = upper.split(/[\s(]/, 1)[0];
  return (KNOWN_VERDICTS as readonly string[]).includes(leadingToken)
    ? (leadingToken as Verdict)
    : 'UNKNOWN';
}

function parseThresholdToken(raw: string, key: string): ThresholdToken {
  if ((KNOWN_THRESHOLDS as readonly string[]).includes(raw)) {
    return raw as ThresholdToken;
  }
  throw new Error(
    `Config key "${key}" must be one of [${KNOWN_THRESHOLDS.map((v) => `"${v}"`).join(', ')}], got "${raw}"`
  );
}

function parseStandInPolicy(raw: string, key: string): StandInPolicy {
  if ((KNOWN_STAND_IN_POLICIES as readonly string[]).includes(raw)) {
    return raw as StandInPolicy;
  }
  throw new Error(
    `Config key "${key}" must be one of [${KNOWN_STAND_IN_POLICIES.map((v) => `"${v}"`).join(', ')}], got "${raw}"`
  );
}

/**
 * The verdict decision matrix (design TD-2). Returns only 'clears'/'failed' — the
 * 'pending' outcome belongs to the caller, derived from the absent-artifact signal.
 */
export function evaluateVerdict(
  verdict: Verdict,
  threshold: ThresholdToken,
  unknownAs: StandInPolicy
): GateOutcome {
  switch (verdict) {
    case 'PASS':
      return 'clears';
    case 'FAIL':
      return 'failed';
    case 'CONCERNS':
      return threshold === 'concerns' ? 'clears' : 'failed';
    case 'UNKNOWN':
      return evaluateVerdict(standInVerdict(unknownAs), threshold, unknownAs);
  }
}

/** The verdict a stand-in policy substitutes for an untrusted one. */
export function standInVerdict(policy: StandInPolicy): Verdict {
  return policy === 'fail' ? 'FAIL' : policy === 'concerns' ? 'CONCERNS' : 'PASS';
}

/** Resolved gate policy, ready for the navigator to evaluate any boundary. */
export interface ResolvedGate {
  threshold: ThresholdToken;
  unknownAs: StandInPolicy;
  /** Stand-in for a PASS whose review reports weak provenance (TD-2) */
  weakPassAs: StandInPolicy;
  thresholdFor(boundary: Boundary): ThresholdToken;
  /** YYYYMMDD cutoff, or '' for no cutoff. Grandfathers artifacts dated earlier out of every boundary. */
  effectiveDate: string;
}

/**
 * Reads gate config and resolves policy. Returns null when gating is off (caller skips
 * — no artifact lookup). A missing config file is not a failure (ConfigManager already
 * falls through to the built-in default, i.e. gating off). A genuine read/parse failure
 * propagates (TD-8a). An out-of-vocabulary token throws a descriptive error (TD-8b) —
 * config is the project's own declared policy, so it fails fast rather than degrading
 * to UNKNOWN the way an untrusted frontmatter verdict does.
 */
export async function resolveGateConfig(config: ConfigManager): Promise<ResolvedGate | null> {
  const enabled = await config.get('workflow.review_enabled');
  if (enabled.value !== true) {
    return null;
  }

  const globalThresholdRaw = await config.get('workflow.review_threshold');
  const unknownAsRaw = await config.get('workflow.review_unknown_as');
  const globalThreshold = parseThresholdToken(
    String(globalThresholdRaw.value),
    'workflow.review_threshold'
  );
  const unknownAs = parseStandInPolicy(String(unknownAsRaw.value), 'workflow.review_unknown_as');
  const weakPassAsRaw = await config.get(WEAK_PASS_KEY);
  const weakPassAs = parseStandInPolicy(String(weakPassAsRaw.value), WEAK_PASS_KEY);

  const overrides = new Map<Boundary, ThresholdToken>();
  for (const boundary of Object.keys(BOUNDARY_THRESHOLD_KEY) as Boundary[]) {
    const key = BOUNDARY_THRESHOLD_KEY[boundary];
    const overrideRaw = await config.get(key);
    const overrideValue = String(overrideRaw.value);
    if (overrideValue !== '') {
      overrides.set(boundary, parseThresholdToken(overrideValue, key));
    }
  }

  const effectiveDateRaw = await config.get('workflow.review_gate_effective_date');
  const effectiveDate = String(effectiveDateRaw.value);

  return {
    threshold: globalThreshold,
    unknownAs,
    weakPassAs,
    effectiveDate,
    thresholdFor(boundary: Boundary): ThresholdToken {
      return overrides.get(boundary) ?? globalThreshold;
    },
  };
}

/** Gated status a boundary evaluation can produce, or null to keep the caller's existing status. */
type GateStatus = 'pending-review' | 'review-failed';

/** Result of evaluating a gate at a boundary: the status plus a human-readable rationale. */
export interface GateEvaluation {
  status: GateStatus;
  reviewType: string;
  rationale: string;
  /** Relative path (from projectPath) to the review artifact, when one was found.
   *  Absent for pending-review (no artifact exists yet). Lets callers point a
   *  finding's location at the artifact without a second detectDocuments call. */
  artifactPath?: string;
}

/** Why a gate was skipped without consulting a review. Single source of these tokens. */
export const EXEMPT_REASON = {
  ReviewNone: 'review-none',
  Grandfathered: 'grandfathered',
} as const;

export type ExemptReason = (typeof EXEMPT_REASON)[keyof typeof EXEMPT_REASON];

/** Display text per exemption reason. The only place this text exists. Callers surface review-none only. */
export const EXEMPT_NOTE: Record<ExemptReason, string> = {
  [EXEMPT_REASON.ReviewNone]: 'review gate skipped: slice declares review: none',
  [EXEMPT_REASON.Grandfathered]: 'review gate skipped: created before the review gate effective date',
};

/** The gate was skipped: the gated artifact is exempt from review at this boundary. */
export interface GateExemption {
  status: 'exempt';
  reason: ExemptReason;
  rationale: string;
}

/** Skip reason for a retroactive slice plan entry (D3). Single source of this token. */
export const RETROACTIVE_SKIP_REASON = 'retroactive';

/** Display text for the retroactive skip. The only place this text exists. */
export const RETROACTIVE_NOTE = 'retroactive: recorded history, not reviewed';

/**
 * The gate skipped a retroactive entry: the work predates adoption and was never reviewed.
 * Distinct from `clears` (nothing was reviewed) and `exempt` (the PM-only `review: none` and
 * grandfathering). Not blocking.
 */
export interface GateSkip {
  status: 'skipped';
  reason: typeof RETROACTIVE_SKIP_REASON;
  rationale: string;
}

/** A review part that cleared on weak provenance. */
export interface WeakPart {
  /** Relative path (from projectPath) to the review part */
  path: string;
  /** Human description of the weak signals, from describeWeakEvidence() */
  evidence: string;
}

/** Review frontmatter key: the PM accepted this review despite its verdict (squadron #404). Value is a YYYYMMDD date. */
export const PM_ACCEPTED_KEY = 'pmAccepted';

/** A review part whose verdict fell short but which the PM accepted. */
export interface AcceptedPart {
  /** Relative path (from projectPath) to the review part */
  path: string;
  verdict: Verdict;
  /** The pmAccepted value as written */
  acceptedOn: string;
}

/**
 * Every review part cleared. weakParts lists parts that cleared on weak provenance;
 * acceptedParts lists parts that cleared only because the PM accepted them.
 */
export interface GateClearance {
  status: 'clears';
  weakParts: WeakPart[];
  acceptedParts: AcceptedPart[];
}

/** Outcome of evaluating one boundary while gating is on. */
export type GateResult = GateClearance | GateExemption | GateEvaluation | GateSkip;

/** True when the result blocks progress (pending-review or review-failed). */
export function isBlockingGate(result: GateResult | null): result is GateEvaluation {
  return result !== null && (result.status === 'pending-review' || result.status === 'review-failed');
}

/**
 * Exemption checks for one boundary, given the gated artifact's already-parsed
 * frontmatter (architecture at preSlicePlan, slice design elsewhere). Pure.
 * Returns the exempt variant, or null when the boundary must be evaluated.
 */
export function evaluateExemption(
  boundary: Boundary,
  gate: ResolvedGate,
  gatedFrontmatter: Record<string, string> | null,
): GateExemption | null {
  if (gatedFrontmatter === null) return null;

  // Effective-date grandfather cutoff: a slice/architecture designed before this
  // date is exempt from every gate boundary, uniformly, so turning on gating on
  // a project with existing history doesn't retroactively demand reviews for
  // work that predates the gate. Checked before the docs-only declaration below
  // since a grandfathered slice needs no declaration at all.
  const dateCreated = gatedFrontmatter.dateCreated;
  if (gate.effectiveDate !== '' && dateCreated && dateCreated < gate.effectiveDate) {
    return {
      status: 'exempt',
      reason: EXEMPT_REASON.Grandfathered,
      rationale: `created ${dateCreated}, before review gate effective date ${gate.effectiveDate}`,
    };
  }

  // Review-exempt declaration (#57): a slice-design frontmatter of review: none
  // clears every slice-scoped gate unconditionally — this slice cannot produce
  // slice/tasks/code reviews (docs, analysis, minimal-doc, etc). Absent (the
  // default) leaves gates unaffected. Does not apply to preSlicePlan, which
  // gates the architecture index, a different document from this slice-design.
  if (boundary !== 'preSlicePlan' && gatedFrontmatter.review === 'none') {
    return {
      status: 'exempt',
      reason: EXEMPT_REASON.ReviewNone,
      rationale: 'slice design declares review: none',
    };
  }
  return null;
}

/** What a boundary's index names: preSlicePlan gates an architecture, every other boundary a slice. */
function gatedNoun(boundary: Boundary): string {
  return boundary === 'preSlicePlan' ? 'Architecture' : 'Slice';
}

/** "a tasks" / "an arch" for the review-type word in a sentence. */
function withArticle(word: string): string {
  return /^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`;
}

/** The review files that decide a boundary, and the part numbers that are owed but absent. */
interface ReviewSelection {
  paths: string[];
  missingParts: number[];
}

/**
 * Picks the reviews that decide a boundary. A tasks review is written per task file
 * (`part-1` to `part-N`, or no suffix for a single file), so it is matched against the
 * slice's current task files: a part that was never saved is missing, and one left over
 * from a larger split is ignored (squadron #351, #365).
 *
 * A review of the other shape (written before the breakdown was split or merged) decides
 * only when no review of the current shape exists, so finished slices keep their reviews.
 */
function selectReviews(boundary: Boundary, docs: DocumentDetectionResult): ReviewSelection {
  const { reviewParts, wholeReview } = docs;
  const whole = wholeReview === null ? [] : [wholeReview];
  const taskFileCount = docs.taskFile?.length ?? 0;

  if (boundary !== 'preImplementation' || taskFileCount === 0) {
    return { paths: reviewParts.length > 0 ? reviewParts : whole, missingParts: [] };
  }
  if (taskFileCount === 1) {
    return { paths: whole.length > 0 ? whole : reviewParts, missingParts: [] };
  }
  if (reviewParts.length === 0) return { paths: whole, missingParts: [] };

  const present = new Set(reviewParts.map(partNumber));
  const owed = Array.from({ length: taskFileCount }, (_, i) => i + 1);
  return {
    paths: reviewParts.filter((path) => (partNumber(path) ?? 0) <= taskFileCount),
    missingParts: owed.filter((part) => !present.has(part)),
  };
}

/**
 * Composite gate evaluation for one boundary of one slice/arch index.
 * Returns null only when gating is off. Otherwise one of:
 * - exempt: grandfathered or review: none — no review consulted
 * - pending-review: no review artifact exists, or a split tasks review lacks a part
 * - review-failed: a review part's verdict does not clear the threshold
 * - clears: every review part clears
 * Pure I/O over the pure helpers; both WorkflowNavigator and ConsistencyChecker call this.
 */
export async function evaluateReviewGate(
  projectPath: string,
  index: number,
  boundary: Boundary,
  config: ConfigManager,
  resolved?: ResolvedGate,
): Promise<GateResult | null> {
  const gate = resolved ?? (await resolveGateConfig(config));
  if (gate === null) return null;

  const reviewType = positionToReviewType(boundary);
  const docs = await detectDocuments(projectPath, index, reviewType);

  // preSlicePlan gates an architecture index; every other boundary gates a
  // slice index — read whichever artifact's frontmatter is relevant to this boundary.
  const gatedArtifactPath = boundary === 'preSlicePlan' ? docs.architecture : docs.sliceDesign;
  const gatedArtifactFrontmatter = gatedArtifactPath
    ? await parseFrontmatter(join(projectPath, gatedArtifactPath))
    : null;

  const exemption = evaluateExemption(boundary, gate, gatedArtifactFrontmatter?.data ?? null);
  if (exemption !== null) return exemption;

  const { paths: reviewPaths, missingParts } = selectReviews(boundary, docs);
  if (missingParts.length > 0) {
    const parts = `part${missingParts.length > 1 ? 's' : ''} ${missingParts.join(', ')}`;
    const files = missingParts.map((part) => `${index}-review.${reviewType}.*.part-${part}.md`).join(', ');
    return {
      status: 'pending-review',
      reviewType,
      rationale: `Slice ${index} has ${docs.taskFile?.length} task files but no ${reviewType} review for ${parts}. Add ${files} under the reviews folder.`,
    };
  }
  if (reviewPaths.length === 0) {
    return {
      status: 'pending-review',
      reviewType,
      rationale: `${gatedNoun(boundary)} ${index} requires ${withArticle(reviewType)} review before proceeding — no review artifact found. Add ${index}-review.${reviewType}.*.md under the reviews folder.`,
    };
  }

  // Split reviews (#106): every part must clear, so one failing part blocks the
  // gate even when a later part passes. An unsplit review is a list of one.
  // Provenance is classified per part (TD-4): a weak PASS is evaluated as the
  // weakPassAs stand-in; CONCERNS/FAIL/UNKNOWN ignore provenance.
  const threshold = gate.thresholdFor(boundary);
  const weakParts: WeakPart[] = [];
  const acceptedParts: AcceptedPart[] = [];
  for (const reviewPath of reviewPaths) {
    const frontmatter = await parseFrontmatter(join(projectPath, reviewPath));
    const verdict = normalizeVerdict(frontmatter.data.verdict);
    const isWeakPass = verdict === 'PASS' && classifyEvidence(frontmatter.data) === 'weak';
    const evidence = isWeakPass ? describeWeakEvidence(frontmatter.data) : '';
    const effective = isWeakPass ? standInVerdict(gate.weakPassAs) : verdict;
    if (evaluateVerdict(effective, threshold, gate.unknownAs) === 'clears') {
      if (isWeakPass) weakParts.push({ path: reviewPath, evidence });
      continue;
    }
    const acceptedOn = frontmatter.data[PM_ACCEPTED_KEY]?.trim();
    if (acceptedOn) {
      acceptedParts.push({ path: reviewPath, verdict, acceptedOn });
      continue;
    }

    const verdictText = isWeakPass
      ? `${verdict} (${evidence}) treated as ${effective} by ${WEAK_PASS_KEY}`
      : verdict;
    return {
      status: 'review-failed',
      reviewType,
      rationale: `Review artifact present but verdict ${verdictText} does not clear threshold '${threshold}' for slice ${index} (${reviewPath}).`,
      artifactPath: reviewPath,
    };
  }
  return { status: 'clears', weakParts, acceptedParts };
}

/**
 * Gate evaluation for a slice plan entry (D3). A retroactive entry is skipped at every
 * slice-scoped boundary without reading any file; `preSlicePlan` gates the architecture,
 * not an entry, so it always delegates. Everything else delegates to evaluateReviewGate
 * unchanged. Returns null when gating is off. Called by the checker; the navigator tests
 * `entry.retroactive` directly because a retroactive slice has no design file (R3).
 */
export async function evaluateEntryGate(
  projectPath: string,
  entry: SlicePlanEntry,
  boundary: Boundary,
  config: ConfigManager,
  resolved?: ResolvedGate,
): Promise<GateResult | null> {
  const gate = resolved ?? (await resolveGateConfig(config));
  if (gate === null) return null;

  if (entry.retroactive && boundary !== 'preSlicePlan') {
    return {
      status: 'skipped',
      reason: RETROACTIVE_SKIP_REASON,
      rationale: `Slice ${entry.index} is ${RETROACTIVE_NOTE}.`,
    };
  }
  return evaluateReviewGate(projectPath, entry.index, boundary, config, gate);
}
