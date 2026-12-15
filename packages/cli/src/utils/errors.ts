/** Standard error codes for machine-readable error responses. */
export type ErrorCode =
  | 'PROJECT_NOT_FOUND'
  | 'FIELD_NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'INVALID_VALUE'
  | 'MISSING_CONFIG'
  | 'ARTIFACT_NOT_FOUND'
  | 'READ_ONLY'
  | 'ALREADY_EXISTS'
  | 'REVIEW_GATE_BLOCKED';

/**
 * User-facing error — printed without stack trace.
 * Use for expected failure conditions (missing config, invalid arguments, etc).
 */
export class UserError extends Error {
  code?: ErrorCode;
  suggestion?: string;

  constructor(message: string, code?: ErrorCode, suggestion?: string) {
    super(message);
    this.name = 'UserError';
    this.code = code;
    this.suggestion = suggestion;
  }
}

/** Shared by every command that needs the project's slice plan; `plan` is the `cf set` alias of fileSlicePlan. */
export const NO_SLICE_PLAN_MESSAGE = 'No slice plan configured. Set one with: cf set plan <path>';

/** Module-level JSON mode flag — set during option parsing. */
let jsonMode = false;

/** Enable JSON-structured error output. Called when --json is parsed. */
export function setJsonMode(): void {
  jsonMode = true;
}

/** Check if JSON mode is active (flag or CF_JSON env var). */
export function isJsonMode(): boolean {
  return jsonMode || process.env.CF_JSON === '1';
}

/**
 * Top-level error handler. Prints the message and exits with the given code.
 * In JSON mode, outputs structured JSON to stderr.
 * Otherwise, UserErrors get a clean message; unexpected errors get a brief summary.
 */
export function handleError(err: unknown, exitCode = 1): never {
  if (isJsonMode()) {
    const jsonError: Record<string, unknown> = { error: true };
    if (err instanceof UserError) {
      jsonError.code = err.code ?? 'UNKNOWN';
      jsonError.message = err.message;
      if (err.suggestion) jsonError.suggestion = err.suggestion;
    } else if (err instanceof Error) {
      jsonError.code = 'UNKNOWN';
      jsonError.message = err.message;
    } else {
      jsonError.code = 'UNKNOWN';
      jsonError.message = String(err);
    }
    process.stderr.write(JSON.stringify(jsonError) + '\n');
  } else {
    if (err instanceof UserError) {
      const msg = err.suggestion ? `${err.message}\n  ${err.suggestion}` : err.message;
      console.error(msg);
    } else if (err instanceof Error) {
      console.error(`Error: ${err.message}`);
    } else {
      console.error(`Error: ${String(err)}`);
    }
  }
  process.exit(exitCode);
}

/**
 * Routes uncaught exceptions and unhandled rejections to handleError. Node passes these listeners
 * a second argument (the origin string, or the rejected Promise), so they must not be handleError
 * itself: that argument would land in `exitCode` and make process.exit throw (#145).
 */
export function registerCrashHandlers(): void {
  process.on('uncaughtException', (err) => handleError(err));
  process.on('unhandledRejection', (reason) => handleError(reason));
}
