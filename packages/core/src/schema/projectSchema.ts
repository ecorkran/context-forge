/**
 * Project schema definition — single source of truth for field metadata,
 * aliases, phase maps, and enum definitions.
 */

export type FieldGroup = 'identity' | 'artifacts' | 'workflow' | 'metadata' | 'custom';

export interface FieldDefinition {
  field: string;
  type: string;
  required: boolean;
  readonly: boolean;
  group: FieldGroup;
  description: string;
  aliases: string[];
  label: string;
  enumValues?: string[];
  /**
   * The value is a root-relative file path to an arbitrary file, so stem
   * normalization and index resolution (used for slice/task artifacts) do not apply.
   */
  pathValued?: boolean;
}

// Phase display strings
const PHASE_STRINGS = [
  'Phase 0: Concept',
  'Phase 1: Initiative Plan',
  'Phase 2: Architecture',
  'Phase 3: Slice Planning',
  'Phase 4: Slice Design',
  'Phase 5: Task Breakdown',
  'Phase 6: Implementation',
  'Phase 7: Integration',
] as const;

/** Canonical concept-phase display string — single source of truth for callers that need it. */
export const CONCEPT_PHASE: (typeof PHASE_STRINGS)[0] = PHASE_STRINGS[0];

/** Canonical architecture-phase display string — single source of truth for callers that need it. */
export const ARCHITECTURE_PHASE: (typeof PHASE_STRINGS)[2] = PHASE_STRINGS[2];

/** Canonical slice-planning-phase display string — single source of truth for callers that need it. */
export const SLICE_PLANNING_PHASE: (typeof PHASE_STRINGS)[3] = PHASE_STRINGS[3];

/** Canonical slice-design-phase display string — single source of truth for callers that need it. */
export const SLICE_DESIGN_PHASE: (typeof PHASE_STRINGS)[4] = PHASE_STRINGS[4];

/** Canonical task-breakdown-phase display string — single source of truth for callers that need it. */
export const TASK_BREAKDOWN_PHASE: (typeof PHASE_STRINGS)[5] = PHASE_STRINGS[5];

/** Canonical implementation-phase display string — single source of truth for callers that need it. */
export const IMPLEMENTATION_PHASE: (typeof PHASE_STRINGS)[6] = PHASE_STRINGS[6];

const SPECIAL_PHASES = ['Ad-Hoc Tasks', 'Custom Instruction'] as const;

const ALL_PHASE_VALUES: string[] = [...PHASE_STRINGS, ...SPECIAL_PHASES];

/** Maps phase numbers and short names to full phase strings. */
export const PHASE_MAP: Record<string, string> = {
  // Number shortcuts
  '0': 'Phase 0: Concept',
  '1': 'Phase 1: Initiative Plan',
  '2': 'Phase 2: Architecture',
  '3': 'Phase 3: Slice Planning',
  '4': 'Phase 4: Slice Design',
  '5': 'Phase 5: Task Breakdown',
  '6': 'Phase 6: Implementation',
  '7': 'Phase 7: Integration',
  // P-prefix shortcuts (P0–P7)
  'p0': 'Phase 0: Concept',
  'p1': 'Phase 1: Initiative Plan',
  'p2': 'Phase 2: Architecture',
  'p3': 'Phase 3: Slice Planning',
  'p4': 'Phase 4: Slice Design',
  'p5': 'Phase 5: Task Breakdown',
  'p6': 'Phase 6: Implementation',
  'p7': 'Phase 7: Integration',
  // Short name shortcuts
  'concept': 'Phase 0: Concept',
  'initiative-plan': 'Phase 1: Initiative Plan',
  'architecture': 'Phase 2: Architecture',
  'slice-planning': 'Phase 3: Slice Planning',
  'slice-design': 'Phase 4: Slice Design',
  'task-breakdown': 'Phase 5: Task Breakdown',
  'implementation': 'Phase 6: Implementation',
  'integration': 'Phase 7: Integration',
  // Special phases
  'ad-hoc-tasks': 'Ad-Hoc Tasks',
  'custom-instruction': 'Custom Instruction',
};

/** The instruction a build uses when the project has none. */
export const DEFAULT_INSTRUCTION = 'implementation';

/** All field definitions for ProjectData. */
export const PROJECT_FIELDS: FieldDefinition[] = [
  // Identity
  { field: 'name', type: 'string', required: true, readonly: false, group: 'identity', description: 'Project display name', aliases: [], label: 'Name' },
  { field: 'id', type: 'string', required: false, readonly: true, group: 'identity', description: 'Auto-generated project identifier', aliases: [], label: 'ID' },
  { field: 'projectPath', type: 'string', required: true, readonly: false, group: 'identity', description: 'Absolute path to project directory', aliases: ['path'], label: 'Path' },
  { field: 'template', type: 'string', required: false, readonly: false, group: 'identity', description: 'Context template name', aliases: [], label: 'Template' },

  // Artifacts — ordered by methodology progression: spec → hld → arch → plan → slice → tasks
  { field: 'fileSpec', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Project specification path', aliases: ['spec'], label: 'Spec' },
  { field: 'fileHLD', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'High-level design document path', aliases: ['hld'], label: 'HLD' },
  { field: 'fileConcept', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Concept document path (relative)', aliases: ['concept'], label: 'Concept' },
  { field: 'fileArch', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Architecture document path (relative)', aliases: ['arch'], label: 'Architecture' },
  { field: 'fileSlicePlan', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Slice plan document path (relative)', aliases: ['plan'], label: 'Slice Plan' },
  { field: 'fileSlice', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Current slice design path (relative)', aliases: ['slice'], label: 'Slice' },
  { field: 'fileTasks', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Current tasks file path (relative)', aliases: ['tasks'], label: 'Tasks' },
  { field: 'fileComprehension', type: 'string', required: false, readonly: false, group: 'artifacts', description: 'Codebase comprehension doc path (relative to project root)', aliases: ['comprehension'], label: 'Codebase Comprehension', pathValued: true },

  // Workflow
  { field: 'developmentPhase', type: 'string', required: false, readonly: false, group: 'workflow', description: 'Current methodology phase', aliases: ['phase'], label: 'Phase', enumValues: ALL_PHASE_VALUES },
  { field: 'instruction', type: 'string', required: false, readonly: false, group: 'workflow', description: 'Active instruction/phase for context', aliases: [], label: 'Instruction', enumValues: ALL_PHASE_VALUES },
  { field: 'workType', type: 'string', required: false, readonly: false, group: 'workflow', description: 'Whether starting or continuing work', aliases: [], label: 'Work Type', enumValues: ['start', 'continue'] },
  { field: 'dateProject', type: 'string', required: false, readonly: false, group: 'workflow', description: 'Project date for context', aliases: ['date'], label: 'Date' },

  // Metadata
  { field: 'createdAt', type: 'string', required: false, readonly: true, group: 'metadata', description: 'Timestamp of project creation', aliases: [], label: 'Created' },
  { field: 'updatedAt', type: 'string', required: false, readonly: true, group: 'metadata', description: 'Timestamp of last update', aliases: [], label: 'Updated' },

  // Custom
  { field: 'customData.recentEvents', type: 'string', required: false, readonly: false, group: 'custom', description: 'State summary and recent events', aliases: ['events'], label: 'Recent Events' },
  { field: 'customData.additionalNotes', type: 'string', required: false, readonly: false, group: 'custom', description: 'Phase instructions and notes', aliases: ['notes'], label: 'Notes' },
  { field: 'customData.availableTools', type: 'string', required: false, readonly: false, group: 'custom', description: 'Available tools for context', aliases: ['tools'], label: 'Tools' },
];

/** Maps aliases to canonical field names, derived from PROJECT_FIELDS. */
export const FIELD_ALIASES: Record<string, string> = Object.fromEntries(
  PROJECT_FIELDS.flatMap((f) =>
    f.aliases.map((alias) => [alias, f.field]),
  ),
);

// Build a lowercase lookup map for canonical fields and aliases
const fieldLookup: Record<string, string> = {};
for (const f of PROJECT_FIELDS) {
  fieldLookup[f.field.toLowerCase()] = f.field;
  for (const alias of f.aliases) {
    fieldLookup[alias.toLowerCase()] = f.field;
  }
}

// Build a lowercase lookup map for phase values
const phaseLookup: Record<string, string> = {};
for (const [key, val] of Object.entries(PHASE_MAP)) {
  phaseLookup[key.toLowerCase()] = val;
}
// Also add full phase strings for passthrough
for (const phase of ALL_PHASE_VALUES) {
  phaseLookup[phase.toLowerCase()] = phase;
}
// Backward-compat: "Phase 1: Concept" (pre-v0.14.0) resolves to new "Phase 0: Concept"
phaseLookup['phase 1: concept'] = 'Phase 0: Concept';

/**
 * Resolve a user-provided field name to its canonical ProjectData field name.
 * Supports aliases, case-insensitive matching, and singular/plural tolerance
 * (`slices` → `slice`, `task` → `tasks`): an exact match always wins, otherwise a
 * trailing "s" is toggled.
 * Returns undefined if the input doesn't match any known field.
 */
export function resolveFieldName(input: string): string | undefined {
  const key = input.toLowerCase();
  if (key === '') return undefined;
  return fieldLookup[key] ?? fieldLookup[key.endsWith('s') ? key.slice(0, -1) : `${key}s`];
}

/** True when the canonical field holds a root-relative file path (see `FieldDefinition.pathValued`). */
export function isPathValuedField(field: string): boolean {
  return PROJECT_FIELDS.some((f) => f.field === field && f.pathValued === true);
}

/**
 * Resolve a user-provided phase value to the full phase string.
 * Accepts phase numbers (0-7), short names, or full strings.
 * Case-insensitive. Returns undefined if no match.
 */
export function resolvePhaseValue(input: string): string | undefined {
  return phaseLookup[input.toLowerCase()];
}

/**
 * Validate a value against a field's enum constraints.
 * Returns { valid: true } for non-enum fields or valid values.
 * Returns { valid: false, error: '...' } for invalid enum values.
 */
export function validateFieldValue(
  field: string,
  value: string,
): { valid: boolean; error?: string } {
  const def = PROJECT_FIELDS.find((f) => f.field === field);
  if (!def?.enumValues) {
    return { valid: true };
  }

  if (def.enumValues.includes(value)) {
    return { valid: true };
  }

  return {
    valid: false,
    error: `Invalid value "${value}" for field "${field}". Allowed values: ${def.enumValues.join(', ')}`,
  };
}

/** Field group display order. */
export const FIELD_GROUPS: FieldGroup[] = ['identity', 'artifacts', 'workflow', 'metadata', 'custom'];

/** Get field names belonging to a given group. */
export function getFieldNamesByGroup(group: FieldGroup): string[] {
  return PROJECT_FIELDS.filter((f) => f.group === group).map((f) => f.field);
}

/**
 * Returns the full schema structure for external consumption (MCP, CLI --schema).
 */
export function getSchema(): {
  fields: FieldDefinition[];
  aliases: Record<string, string>;
  groups: FieldGroup[];
} {
  return {
    fields: PROJECT_FIELDS,
    aliases: FIELD_ALIASES,
    groups: FIELD_GROUPS,
  };
}
