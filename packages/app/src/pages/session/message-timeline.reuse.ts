import { Binary } from "@novaway/core/util/binary"

/** Reconcile only the changed range; streaming appends normally leave a large shared prefix. */
export function reuseKeyedRows<T>(
  previous: T[] | undefined,
  rows: T[],
  key: (row: T) => string,
  equals: (previous: T, next: T) => boolean,
): T[] {
  if (!previous?.length || previous === rows) return rows
  const common = Math.min(previous.length, rows.length)
  let start = 0
  while (start < common && previous[start] === rows[start]) start++
  if (start === common) return previous.length === rows.length ? previous : rows
  let end = rows.length
  let oldEnd = previous.length
  while (end > start && oldEnd > start && previous[oldEnd - 1] === rows[end - 1]) {
    end--
    oldEnd--
  }
  let byKey: Map<string, T> | undefined
  let unchanged = previous.length === rows.length
  for (let index = start; index < end; index++) {
    const row = rows[index]
    if (row === previous[index]) continue
    const id = key(row)
    if (!byKey && (index >= oldEnd || key(previous[index]) !== id)) {
      byKey = new Map()
      for (let i = start; i < oldEnd; i++) byKey.set(key(previous[i]), previous[i])
    }
    const existing = byKey ? byKey.get(id) : previous[index]
    if (existing !== undefined && (existing === row || equals(existing, row))) rows[index] = existing
    if (rows[index] !== previous[index]) unchanged = false
  }
  return unchanged ? previous : rows
}

/** Keep positions separate from values: refreshed content must not invalidate the virtualizer's keys. */
export function createRowIndex<T>(key: (row: T) => string) {
  let previous: T[] = []
  let index = { keys: [] as string[], positions: new Map<string, number>() }
  return (rows: T[]) => {
    const keys = index.keys
    let start = 0
    // Duplicate keys retain Map semantics (first position in the list, last value for lookup).
    if (previous.length === keys.length) {
      const common = Math.min(rows.length, previous.length)
      while (start < common && (rows[start] === previous[start] || key(rows[start]) === keys[start])) start++
    }
    if (start !== rows.length || start !== previous.length) {
      const positions = new Map<string, number>()
      for (let i = 0; i < start; i++) positions.set(keys[i], i)
      for (let i = start; i < rows.length; i++) positions.set(key(rows[i]), i)
      index = { keys: [...positions.keys()], positions }
    }
    previous = rows
    return index
  }
}

/** The sync reducer inserts parts in ID order. Older imported sessions may not be sorted. */
export function findTimelinePart<T extends { id: string }>(parts: T[], id: string) {
  if (parts.length >= 16) {
    const result = Binary.search(parts, id, (part) => part.id)
    if (result.found) return parts[result.index]
  }
  return parts.find((part) => part.id === id)
}
