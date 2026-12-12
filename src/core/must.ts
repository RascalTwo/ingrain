/** The value, or a throw naming what was missing: for things the page's own HTML guarantees. */
export function must<T>(value: T | null | undefined, what = "value"): T {
  if (value === null || value === undefined) throw new Error(`missing ${what}`);
  return value;
}
