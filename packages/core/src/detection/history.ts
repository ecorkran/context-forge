// History fact (slice 261, D5). Reported for the prompt; since #149 it can also mark a young
// repository, which keeps a small new project from reading as brownfield.
import { gitExec } from '../guides/gitExec.js';

export type HistoryFact =
  /** `firstCommitAt`: ISO-8601 committer date of the oldest commit touching `root`; null with no commits. */
  | { kind: 'known'; commits: number; shallow: boolean; firstCommitAt: string | null }
  | { kind: 'unknown'; reason: string };

export const HISTORY_GIT_TIMEOUT_MS = 5000;

/** Commits touching `root` (scoped, so a monorepo subdirectory reports its own), shallow status and first commit date. */
export async function readHistory(root: string): Promise<HistoryFact> {
  const opts = { timeoutMs: HISTORY_GIT_TIMEOUT_MS };
  try {
    const count = await gitExec(['rev-list', '--count', 'HEAD', '--', '.'], root, opts);
    const shallow = await gitExec(['rev-parse', '--is-shallow-repository'], root, opts);
    const commits = Number.parseInt(count.stdout, 10);
    if (Number.isNaN(commits)) {
      return { kind: 'unknown', reason: `unexpected git output: ${JSON.stringify(count.stdout)}` };
    }
    // `git log` lists the same commits newest first, so skipping all but one leaves the oldest.
    const first =
      commits === 0
        ? null
        : (await gitExec(['log', `--skip=${commits - 1}`, '--format=%cI', 'HEAD', '--', '.'], root, opts)).stdout;
    return { kind: 'known', commits, shallow: shallow.stdout === 'true', firstCommitAt: first };
  } catch (error) {
    // Not a repo, no commits, no git, or a timeout. History is only a secondary signal (D1),
    // so "unknown" with the reason is a stated fact, not a fallback.
    return { kind: 'unknown', reason: error instanceof Error ? error.message : String(error) };
  }
}
