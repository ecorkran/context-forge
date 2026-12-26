import { mkdir } from 'fs/promises';
import { dirname } from 'path';
import lockfile from 'proper-lockfile';

/** A lock whose holder stopped refreshing it this long ago is taken over. */
export const LOCK_STALE_MS = 10_000;

/** How long to keep trying: about 19s, which outlasts LOCK_STALE_MS. */
const LOCK_RETRIES = { retries: 100, factor: 1.5, minTimeout: 10, maxTimeout: 200, randomize: true };

export type LockRetries = typeof LOCK_RETRIES;

function hasCode(err: unknown, code: string): boolean {
  return err instanceof Error && 'code' in err && err.code === code;
}

/**
 * Run `action` while holding an inter-process lock on `target`.
 *
 * The lock is the directory `<target>.lock`. It is removed when the action ends
 * and when the process exits or is interrupted; one left by a killed process
 * goes stale and is taken over. Waiting is bounded. Not re-entrant.
 */
export async function withFileLock<T>(
  target: string,
  action: () => Promise<T>,
  retries: LockRetries = LOCK_RETRIES,
): Promise<T> {
  const lockPath = `${target}.lock`;
  await mkdir(dirname(target), { recursive: true });

  let lost: Error | undefined;
  let release: () => Promise<void>;
  try {
    release = await lockfile.lock(target, {
      realpath: false, // the target need not exist yet
      stale: LOCK_STALE_MS,
      retries,
      // The library's default throws from a timer, which would kill the MCP server.
      onCompromised: (err) => {
        lost = err;
      },
    });
  } catch (err) {
    if (!hasCode(err, 'ELOCKED')) throw err;
    throw new Error(
      `Timed out waiting for the lock ${lockPath}: another cf process is holding it. ` +
        `Retry. If no cf process is running, delete that directory.`,
      { cause: err },
    );
  }

  try {
    const result = await action();
    if (lost) {
      throw new Error(
        `Lost the lock ${lockPath} while writing, so another cf process may have ` +
          `overwritten this change. Check it and run the command again.`,
        { cause: lost },
      );
    }
    return result;
  } finally {
    // A lost lock is no longer ours to remove.
    if (!lost) {
      try {
        await release();
      } catch (err) {
        // Not rethrown: the action has already succeeded or failed on its own terms, and
        // the lock is no longer refreshed, so the next writer takes it over as stale.
        console.warn(`Could not remove the lock ${lockPath}:`, err);
      }
    }
  }
}
