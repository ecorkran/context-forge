import type { ProjectData } from '../types/project.js';
import type { ContextData, EnhancedContextData } from '../types/context.js';
import { TemplateProcessor } from './TemplateProcessor.js';
import { ContextTemplateEngine } from './ContextTemplateEngine.js';
import { ContextProfileParser } from './ContextProfileParser.js';
import type { ProfileMap } from './ContextProfileParser.js';
import type { ListedReferences } from '../adoption/codebaseReference.js';
import { PROMPT_FILE_RELATIVE_PATH, STATEMENTS_FILE_RELATIVE_PATH, DEFAULT_TARGET_BRANCH, CODEBASE_REFERENCE_VARIABLES } from './constants.js';
import { DEFAULT_INSTRUCTION, getFieldNamesByGroup } from '../schema/projectSchema.js';

/**
 * Finds the slice's task file(s) on disk under a checkout and renders them for
 * prompts. Returns undefined when none exist.
 */
export type TaskFilesResolver = (checkoutPath: string, fileSlice: string) => Promise<string | undefined>;

/**
 * Reads the configured git.integration_branch for one checkout (the project
 * root or a worktree's own path). Returns '' when unset.
 */
export type IntegrationBranchResolver = (checkoutPath: string) => Promise<string>;

/**
 * Returns the guide fragment for workflow.permissiveness in one checkout, given
 * the project's `instruction` value. Returns '' when no fragment applies.
 */
export type PermissivenessResolver = (checkoutPath: string, instruction: string) => Promise<string>;

/**
 * Renders the `### Codebase Reference` section for one checkout, given which of its two
 * variables the active profile lists. Called only when at least one is listed. Returns the
 * section text, or '' when there is nothing to show.
 */
export type CodebaseReferenceResolver = (
  checkoutPath: string,
  projectName: string,
  fileComprehension: string,
  listed: ListedReferences,
) => Promise<string>;

/**
 * Raised when workflow.permissiveness is set but its fragment cannot be loaded.
 * generateContextFromProject rethrows it (every other error becomes an error
 * stub) so the build fails instead of silently dropping the setting.
 */
export class PermissivenessFragmentError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PermissivenessFragmentError';
  }
}

/**
 * Default template for context generation
 * Uses markdown format with template variable substitution
 */
const DEFAULT_TEMPLATE = `# Project: {{projectName}}
Template: {{template}}
Slice: {{fileSlice}}
Instruction: {{instruction}}

## Recent Events
{{recentEvents}}

## Additional Context
{{additionalNotes}}

## Current Status
Ready for {{instruction}} work on {{fileSlice}} slice.`;

/**
 * Service for integrating project data with context generation
 * Transforms ProjectData into formatted context strings
 */
export class ContextIntegrator {
  private templateProcessor: TemplateProcessor;
  private templateEngine: ContextTemplateEngine;
  private enableNewEngine: boolean;
  private profileParser: ContextProfileParser;
  private cachedProfiles: ProfileMap | null = null;
  private cachedPromptPath: string | null = null;
  private readFileFn: ((path: string) => string) | null;
  private resolveTaskFilesFn: TaskFilesResolver | null;
  private resolveIntegrationBranchFn: IntegrationBranchResolver | null;
  private resolvePermissivenessFn: PermissivenessResolver | null;
  private resolveCodebaseReferenceFn: CodebaseReferenceResolver | null;

  /**
   * @param engine Template engine for context generation
   * @param enableNewEngine Toggle between new and legacy template systems
   * @param readFileFn Optional file reader for profile loading (Node.js only)
   * @param resolveTaskFilesFn Optional on-disk task file lookup (Node.js only)
   * @param resolveIntegrationBranchFn Optional per-checkout integration branch lookup (Node.js only)
   * @param resolvePermissivenessFn Optional per-checkout permissiveness fragment lookup (Node.js only)
   * @param resolveCodebaseReferenceFn Optional Codebase Reference section renderer (Node.js only)
   */
  constructor(
    engine: ContextTemplateEngine,
    enableNewEngine: boolean = true,
    readFileFn: ((path: string) => string) | null = null,
    resolveTaskFilesFn: TaskFilesResolver | null = null,
    resolveIntegrationBranchFn: IntegrationBranchResolver | null = null,
    resolvePermissivenessFn: PermissivenessResolver | null = null,
    resolveCodebaseReferenceFn: CodebaseReferenceResolver | null = null,
  ) {
    this.resolveTaskFilesFn = resolveTaskFilesFn;
    this.resolveIntegrationBranchFn = resolveIntegrationBranchFn;
    this.resolvePermissivenessFn = resolvePermissivenessFn;
    this.resolveCodebaseReferenceFn = resolveCodebaseReferenceFn;
    this.templateProcessor = new TemplateProcessor();
    this.templateEngine = engine;
    this.enableNewEngine = enableNewEngine;
    this.profileParser = new ContextProfileParser();
    this.readFileFn = readFileFn;
  }

  /**
   * Generates a complete context string from project data
   * Main integration point - takes project data and returns formatted context
   * @param project Project data from storage
   * @returns Formatted context string ready for display/copying
   */
  async generateContextFromProject(project: ProjectData, worktreeId?: string): Promise<string> {
    try {
      if (this.enableNewEngine) {
        return await this.generateWithTemplateEngine(project, worktreeId);
      } else {
        return this.generateWithLegacySystem(project);
      }
    } catch (error: unknown) {
      // A configured permissiveness level that cannot be applied must fail the build.
      if (error instanceof PermissivenessFragmentError) throw error;
      console.error('Error generating context from project:', error);
      return this.getErrorContext(project, error);
    }
  }

  /**
   * Generate context using the new template engine
   */
  private async generateWithTemplateEngine(project: ProjectData, worktreeId?: string): Promise<string> {
    // Resolve absolute file paths from project root before service calls
    if (project.projectPath) {
      const base = project.projectPath.replace(/\/+$/, '');
      const promptPath = `${base}/${PROMPT_FILE_RELATIVE_PATH}`;
      this.cachedPromptPath = promptPath;
      this.templateEngine.updateServicePaths(promptPath, `${base}/${STATEMENTS_FILE_RELATIVE_PATH}`);
    }

    // All lookups read from the checkout being worked in: the worktree's own
    // path when one is selected, else the project root.
    const worktree = (project.worktrees ?? []).find((w) => w.id === worktreeId);
    const checkoutPath = worktree?.worktreePath ?? project.projectPath;

    // Map project data to enhanced context data
    const enhancedData = this.mapProjectToEnhancedContext(project, worktreeId);

    // Resolve the slice's real task file(s)
    if (this.resolveTaskFilesFn && project.fileSlice && checkoutPath) {
      enhancedData.taskFiles = await this.resolveTaskFilesFn(checkoutPath, project.fileSlice);
    }

    // Resolve where work in this checkout forks from and merges into
    if (this.resolveIntegrationBranchFn && checkoutPath) {
      const integrationBranch = await this.resolveIntegrationBranchFn(checkoutPath);
      enhancedData.integrationBranch = integrationBranch;
      enhancedData.targetBranch = integrationBranch || DEFAULT_TARGET_BRANCH;
    }

    // Resolve the permissiveness fragment for this checkout. Keyed on the same
    // `instruction` value that selects the instruction prompt; errors propagate.
    if (this.resolvePermissivenessFn && checkoutPath) {
      enhancedData.permissivenessFragment = await this.resolvePermissivenessFn(
        checkoutPath,
        enhancedData.instruction
      );
    }

    // Render the Codebase Reference section. Only when the profile lists one of its variables,
    // so a build that does not show the section never walks the docs tree.
    if (this.resolveCodebaseReferenceFn && checkoutPath) {
      const listed = this.listedReferences(enhancedData.instruction);
      if (listed.comprehension || listed.docsMap) {
        enhancedData.codebaseReference = await this.resolveCodebaseReferenceFn(
          checkoutPath,
          project.name,
          project.fileComprehension ?? '',
          listed,
        );
      }
    }

    // Generate using template engine
    return await this.templateEngine.generateContext(enhancedData);
  }

  /**
   * Generate context using the legacy system
   */
  private generateWithLegacySystem(project: ProjectData): string {
    // Map project data to context data structure
    const contextData = this.mapProjectToContext(project);

    // Process template with context data
    const processedContext = this.templateProcessor.processTemplate(DEFAULT_TEMPLATE, contextData);

    // Apply final formatting
    return this.formatOutput(processedContext);
  }

  /**
   * Maps ProjectData structure to EnhancedContextData structure
   * Includes tool detection and additional template features
   * @param project Project data from storage
   * @returns Enhanced context data ready for template engine
   */
  private mapProjectToEnhancedContext(project: ProjectData, worktreeId?: string): EnhancedContextData {
    // Detect available tools and MCP servers
    const availableTools = this.detectAvailableTools();
    const mcpServers = this.detectMCPServers();

    const enhanced: EnhancedContextData = {
      projectName: project.name || 'Unknown Project',
      template: project.template || '',
      fileSlice: project.fileSlice || '',
      fileTasks: project.fileTasks || '',
      instruction: project.instruction || DEFAULT_INSTRUCTION,
      developmentPhase: project.developmentPhase || 'WARNING: MISSING DEVELOPMENT PHASE',
      workType: project.workType || 'continue',
      dateProject: project.dateProject || new Date().toISOString().split('T')[0],
      fileArch: project.fileArch || '',
      fileSlicePlan: project.fileSlicePlan || '',
      fileHLD: project.fileHLD || '',
      fileSpec: project.fileSpec || '',
      fileConcept: project.fileConcept || '',
      fileComprehension: project.fileComprehension || '',
      recentEvents: project.customData?.recentEvents || '',
      additionalNotes: project.customData?.additionalNotes || '',
      availableTools,
      mcpServers,
      templateVersion: '1.0.0',
      customData: project.customData
    };

    // Populate worktree identity fields when worktreeId is provided
    if (worktreeId) {
      const wt = (project.worktrees ?? []).find(w => w.id === worktreeId);
      if (wt) {
        enhanced.worktreeName = wt.name;
        enhanced.worktreeIndexStart = wt.indexRange[0];
        enhanced.worktreeIndexEnd = wt.indexRange[1];
      }
    }

    // Apply profile-aware filtering if profiles are available
    this.applyProfileFiltering(enhanced, project.instruction || DEFAULT_INSTRUCTION);

    return enhanced;
  }

  /**
   * The variable names the active instruction's profile lists, or null when no profiles are
   * available (no file reader, no prompt path, or no profiles block): callers then skip filtering.
   */
  private activeProfileVariables(instruction: string): string[] | null {
    if (!this.readFileFn || !this.cachedPromptPath) return null;

    // Lazy-load and cache profiles
    if (this.cachedProfiles === null) {
      try {
        const content = this.readFileFn(this.cachedPromptPath);
        this.cachedProfiles = this.profileParser.parseProfiles(content);
      } catch {
        this.cachedProfiles = {};
      }
    }

    const profiles = this.cachedProfiles;
    if (Object.keys(profiles).length === 0) return null;

    return this.profileParser.getProfileForInstruction(instruction, profiles);
  }

  /**
   * Zeros out artifact fields not in the active instruction's profile.
   * Skips filtering if profiles are unavailable.
   */
  private applyProfileFiltering(data: EnhancedContextData, instruction: string): void {
    const allowedVars = this.activeProfileVariables(instruction);
    if (!allowedVars) return;

    for (const field of getFieldNamesByGroup('artifacts')) {
      if (!allowedVars.includes(field)) {
        (data as unknown as Record<string, unknown>)[field] = '';
      }
    }
  }

  /** Which Codebase Reference variables the active profile lists. Neither, when no profiles are available. */
  private listedReferences(instruction: string): ListedReferences {
    const vars = this.activeProfileVariables(instruction) ?? [];
    return {
      comprehension: vars.includes(CODEBASE_REFERENCE_VARIABLES.comprehension),
      docsMap: vars.includes(CODEBASE_REFERENCE_VARIABLES.docsMap),
    };
  }

  /**
   * Maps ProjectData structure to ContextData structure (legacy)
   * Handles null/undefined values with appropriate defaults
   * @param project Project data from storage
   * @returns Context data ready for template processing
   */
  private mapProjectToContext(project: ProjectData): ContextData {
    return {
      projectName: project.name || 'Unknown Project',
      template: project.template || 'Unknown Template',
      fileSlice: project.fileSlice || '',
      fileTasks: project.fileTasks || '',
      instruction: project.instruction || DEFAULT_INSTRUCTION,
      developmentPhase: project.developmentPhase || 'WARNING: MISSING DEVELOPMENT PHASE',
      workType: project.workType || 'continue',
      dateProject: project.dateProject || new Date().toISOString().split('T')[0],
      fileArch: project.fileArch || '',
      fileSlicePlan: project.fileSlicePlan || '',
      fileHLD: project.fileHLD || '',
      fileSpec: project.fileSpec || '',
      fileConcept: project.fileConcept || '',
      recentEvents: project.customData?.recentEvents || '',
      additionalNotes: project.customData?.additionalNotes || ''
    };
  }

  /**
   * Applies final formatting to processed context
   * @param content Processed template content
   * @returns Formatted context string
   */
  private formatOutput(content: string): string {
    // Clean up multiple blank lines
    let formatted = content.replace(/\n\s*\n\s*\n/g, '\n\n');

    // Trim leading/trailing whitespace
    formatted = formatted.trim();

    // Ensure consistent line endings
    formatted = formatted.replace(/\r\n/g, '\n');

    return formatted;
  }

  /**
   * Generates error context when main generation fails
   * @param project Original project data
   * @param error Error that occurred
   * @returns Fallback context string
   */
  private getErrorContext(project: ProjectData, error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return `# Project: ${project.name || 'Unknown'}

⚠️ Error generating context: ${message}

## Project Details
- Template: ${project.template || 'Unknown'}
- Slice: ${project.fileSlice || 'Unknown'}
- Instruction: ${project.instruction || 'Unknown'}

Please check the console for detailed error information.`;
  }

  /**
   * Validates project data before processing
   * @param project Project data to validate
   * @returns True if project has minimum required fields
   */
  validateProject(project: ProjectData | null | undefined): boolean {
    if (!project) {
      return false;
    }

    return Boolean(
      project.name &&
      project.template &&
      project.fileSlice
    );
  }

  /**
   * Detect available tools for the project
   * Currently returns placeholder data - can be enhanced for actual detection
   */
  private detectAvailableTools(): string[] {
    // Placeholder implementation - can be enhanced to actually detect tools
    return ['npm', 'git', 'vscode'];
  }

  /**
   * Detect available MCP servers for the project
   * Currently returns placeholder data - can be enhanced for actual detection
   */
  private detectMCPServers(): string[] {
    // Placeholder implementation - can be enhanced to detect actual MCP servers
    return ['context7'];
  }

  /**
   * Check if new template engine is enabled
   */
  isNewEngineEnabled(): boolean {
    return this.enableNewEngine;
  }

  /**
   * Toggle between new and legacy template systems
   */
  setNewEngineEnabled(enabled: boolean): void {
    this.enableNewEngine = enabled;
  }

  /**
   * Gets the default template string (legacy)
   * @returns Default template string
   */
  getDefaultTemplate(): string {
    return DEFAULT_TEMPLATE;
  }
}
