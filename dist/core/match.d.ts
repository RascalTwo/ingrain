/** Lowercase ASCII letters, digits and single spaces. NFD first so "Renée" decomposes to "e" + a combining mark,
 *  which the ASCII filter then drops; otherwise the accented letter is dropped whole. */
export declare const norm: (s: string) => string;
/**
 * Correct iff `want` is the NEAREST of every candidate answer, not merely within some threshold of it.
 * Thresholding alone is wrong in both directions: it passed "Molly Vincent" for "Matt Vincent" (two different
 * people) while rejecting "ock rem sod" for "Akrem Saed" (what a recogniser actually returns). Ranking a closed set
 * fixes both: measured 0 false positives over all 139×138 name pairs, where thresholding gave 2.
 */
export declare function matches(said: string, want: string, candidates: string[]): boolean;
