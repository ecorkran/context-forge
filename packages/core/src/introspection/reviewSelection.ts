import { partNumber } from './parsers/documentDetector.js';
import type { Boundary } from './reviewGate.js';
import type { DocumentDetectionResult } from './types.js';

/** The review files that decide a boundary, and the part numbers that are owed but absent. */
export interface ReviewSelection {
  paths: string[];
  missingParts: number[];
  /** Must equal the number of files `cf list tasks` gives for the slice: squadron numbers its parts from that list. */
  taskFileCount: number;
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
export function selectReviews(boundary: Boundary, docs: DocumentDetectionResult): ReviewSelection {
  const { reviewParts, wholeReview } = docs;
  const whole = wholeReview === null ? [] : [wholeReview];
  const taskFileCount = docs.taskFile?.length ?? 0;

  if (boundary !== 'preImplementation' || taskFileCount === 0) {
    return { paths: reviewParts.length > 0 ? reviewParts : whole, missingParts: [], taskFileCount };
  }
  if (taskFileCount === 1) {
    return { paths: whole.length > 0 ? whole : reviewParts, missingParts: [], taskFileCount };
  }
  if (reviewParts.length === 0) return { paths: whole, missingParts: [], taskFileCount };

  const present = new Set(reviewParts.map(partNumber));
  const owed = Array.from({ length: taskFileCount }, (_, i) => i + 1);
  return {
    paths: reviewParts.filter((path) => (partNumber(path) ?? 0) <= taskFileCount),
    missingParts: owed.filter((part) => !present.has(part)),
    taskFileCount,
  };
}
