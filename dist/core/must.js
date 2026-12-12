/** The value, or a throw naming what was missing: for things the page's own HTML guarantees. */
export function must(value, what = "value") {
    if (value === null || value === undefined)
        throw new Error(`missing ${what}`);
    return value;
}
//# sourceMappingURL=must.js.map