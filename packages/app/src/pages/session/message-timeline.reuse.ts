/** Reconcile a freshly built list with the previous list, retaining unchanged items by stable key. */
export function reuseKeyedRows<T>(
  previous: T[] | undefined,
  rows: T[],
  key: (row: T) => string,
  equals: (previous: T, next: T) => boolean,
): T[] {
  if (!previous?.length || previous === rows) return rows

  const sameOrder =
    previous.length === rows.length &&
    rows.every((row, index) => previous[index] === row || key(previous[index]!) === key(row))
  const byKey = sameOrder ? undefined : new Map(previous.map((row) => [key(row), row] as const))
  let unchanged = previous.length === rows.length
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    const existing = byKey ? byKey.get(key(row)) : previous[index]
    if (existing !== undefined && (existing === row || equals(existing, row))) rows[index] = existing
    if (rows[index] !== previous[index]) unchanged = false
  }
  return unchanged ? previous : rows
}
