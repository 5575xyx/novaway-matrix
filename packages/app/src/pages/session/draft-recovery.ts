let database: Promise<IDBDatabase> | undefined

function connect() {
  if (database) return database
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("novaway-editor-drafts", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("drafts")
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = db.onclose = () => {
        database = undefined
        db.close()
      }
      resolve(db)
    }
  }).catch((error) => {
    database = undefined
    throw error
  })
  return database
}

async function transact(
  key: string,
  action: "read" | "write" | "delete",
  value?: string,
  matches?: (text: string) => boolean,
) {
  const db = await connect()
  return new Promise<string | undefined>((resolve, reject) => {
    const tx = db.transaction("drafts", action === "read" ? "readonly" : "readwrite")
    const store = tx.objectStore("drafts")
    let result: string | undefined
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => resolve(result)
    if (action === "write") {
      store.put(value, key)
      return
    }
    if (action === "delete" && !matches) {
      store.delete(key)
      return
    }
    // Compare and delete within one readwrite transaction, not two separate requests to the queue.
    const request = store.get(key)
    request.onsuccess = () => {
      if (typeof request.result !== "string") return
      if (action === "read") result = request.result
      else if (matches?.(request.result)) store.delete(key)
    }
  })
}

// Preserve ordering across tab remounts, including a save while a fallback write is in flight.
export function createRecovery(run = transact) {
  // Only consecutive writes may merge. Reads and deletes are ordering barriers.
  const waiting = new Map<string, { value: string; committed: () => void; done: Promise<void> }>()
  const pending = new Map<string, Promise<unknown>>()
  function queue<T>(key: string, task: () => Promise<T>) {
    const result = (pending.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(task)
      .finally(() => {
        if (pending.get(key) === result) pending.delete(key)
      })
    pending.set(key, result)
    return result
  }
  return {
    read(key: string) {
      waiting.delete(key)
      return queue(key, () => run(key, "read"))
    },
    write(key: string, value: string, committed: () => void) {
      const previous = waiting.get(key)
      if (previous) {
        previous.value = value
        previous.committed = committed
        return previous.done
      }
      const done = queue(key, async () => {
        if (waiting.get(key) === entry) waiting.delete(key)
        await run(key, "write", entry.value)
        entry.committed()
      })
      const entry = { value, committed, done }
      waiting.set(key, entry)
      return done
    },
    remove(key: string, matches?: (text: string) => boolean) {
      waiting.delete(key)
      return queue(key, () => run(key, "delete", undefined, matches))
    },
  }
}

export const recovery = createRecovery()
