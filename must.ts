/** A value the page or its data guarantees: a miss is a bug, so stop loudly instead of passing undefined on. */
export function must<T>(value: T | null | undefined, what = "value"): T {
  /* c8 ignore next 2 -- a miss means the page or its data broke an invariant */
  if (value === null || value === undefined) throw new TypeError(`missing ${what}`);
  return value;
}
