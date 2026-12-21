import { createSignal } from "solid-js"
import { uuid } from "@/utils/uuid"
import { documentBytesSha256 } from "./office-preview-utils"

export type OfficeBackup = {
  id: string
  scope: string
  time: number
  baseline: string
  bytes: Uint8Array
}

let storage: Promise<IDBDatabase> | undefined
function connect() {
  return (storage ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("novaway-office-recovery", 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore("copies", { keyPath: "id" })
      store.createIndex("scope", "scope")
      store.createIndex("time", "time")
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = db.onclose = () => {
        storage = undefined
        db.close()
      }
      resolve(db)
    }
  }).catch((error) => {
    storage = undefined
    throw error
  }))
}

async function transaction<T>(action: (store: IDBObjectStore) => IDBRequest<T>) {
  const db = await connect()
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("copies", "readwrite")
    tx.onabort = () => reject(tx.error)
    const result = action(tx.objectStore("copies"))
    tx.oncomplete = () => resolve(result.result)
  })
}

export async function previousBackup(scope: string, exclude: string) {
  const expired = Date.now() - 7 * 86400000
  const saved = await transaction((store) => {
    const stale = store.index("time").openKeyCursor(IDBKeyRange.upperBound(expired))
    stale.onsuccess = () => {
      const cursor = stale.result
      if (!cursor) return
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
    return store.index("scope").getAll(scope) as IDBRequest<OfficeBackup[]>
  })
  return saved.filter((item) => item.time > expired && item.id !== exclude).sort((a, b) => b.time - a.time)[0]
}

export function removeBackup(item: OfficeBackup) {
  return transaction((store) => {
    const current = store.get(item.id) as IDBRequest<OfficeBackup | undefined>
    current.onsuccess = () => {
      if (current.result?.time === item.time) store.delete(item.id)
    }
    return current
  })
}

// Each mounted editor owns its own record, including when two windows edit one file.
export function createOfficeRecovery(scope: string, restored?: OfficeBackup) {
  const id = uuid()
  const [status, setStatus] = createSignal(restored ? "已恢复到编辑器，请保存" : "")
  let timer: ReturnType<typeof setTimeout> | undefined
  let version = 0
  let source: Uint8Array | undefined
  let digest: Promise<string> | undefined
  let prior = restored
  const clear = () => {
    version++
    clearTimeout(timer)
    setStatus("")
    const original = prior
    prior = undefined
    void Promise.all([transaction((store) => store.delete(id)), original && removeBackup(original)]).catch(() =>
      setStatus("本地恢复副本清理失败"),
    )
  }
  return {
    id,
    status,
    clear,
    dispose() {
      version++
      clearTimeout(timer)
    },
    schedule(capture: () => Promise<{ bytes: Uint8Array; baseline: Uint8Array } | undefined>) {
      clearTimeout(timer)
      const token = ++version
      setStatus("正在准备本地恢复副本")
      timer = setTimeout(async () => {
        try {
          const copy = await capture()
          if (token !== version || !copy) return
          if (source !== copy.baseline) {
            source = copy.baseline
            digest = documentBytesSha256(source)
          }
          const baseline = await digest!
          if (token !== version) return
          const item: OfficeBackup = { scope, id, baseline, bytes: copy.bytes, time: Date.now() }
          await transaction((store) => store.put(item))
          if (token !== version) return
          if (prior) {
            await removeBackup(prior)
            prior = undefined
          }
          if (token === version) setStatus("本地恢复副本已更新 · " + new Date(item.time).toLocaleTimeString())
        } catch {
          if (token === version) setStatus("无法备份到本机，请手动保存")
        }
      }, 2500)
    },
  }
}
