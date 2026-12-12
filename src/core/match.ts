// Answer matching: a closed set, not open transcription. General speech recognition mangles names; picking the
// nearest of N known answers is a much easier problem, so that is the one we solve.
import { must } from "./must.ts";

/** Lowercase ASCII letters, digits and single spaces. NFD first so "Renée" decomposes to "e" + a combining mark,
 *  which the ASCII filter then drops; otherwise the accented letter is dropped whole. */
export const norm = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(/[^a-z0-9 ]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

function distance(a: string, b: string) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let corner = must(prev[0]);
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = must(prev[j]);
      prev[j] = Math.min(
        must(prev[j]) + 1,
        must(prev[j - 1]) + 1,
        corner + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      corner = t;
    }
  }
  return must(prev[b.length]);
}

/**
 * Correct iff `want` is the NEAREST of every candidate answer, not merely within some threshold of it.
 * Thresholding alone is wrong in both directions: it passed "Molly Vincent" for "Matt Vincent" (two different
 * people) while rejecting "ock rem sod" for "Akrem Saed" (what a recogniser actually returns). Ranking a closed set
 * fixes both: measured 0 false positives over all 139×138 name pairs, where thresholding gave 2.
 */
export function matches(said: string, want: string, candidates: string[]): boolean {
  const a = norm(said);
  if (!a) return false;
  let best: string | null = null,
    bestD = Infinity;
  for (const c of candidates) {
    const d = distance(a, norm(c));
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  // Still bounded, so pure gibberish loses instead of snapping to a winner.
  return best === want && bestD <= Math.max(3, Math.ceil(norm(want).length * 0.5));
}
