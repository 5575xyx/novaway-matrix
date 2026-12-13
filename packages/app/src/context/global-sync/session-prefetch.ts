const key = (directory: string, sessionID: string) => `${directory}\n${sessionID}`

export const SESSION_PREFETCH_TTL = 15_000
export const INITIAL_SESSION_MESSAGE_LIMIT = 80

type Meta = {
  limit: number
  cursor?: string
  complete: boolean
  at: number
}

export function shouldSkipSessionPrefetch(input: { message: boolean; info?: Meta; chunk: number; now?: number }) {
  if (input.message) {
    if (!input.info) return true
    if (input.info.complete) return true
    if (input.info.limit > input.chunk) return true
  } else {
    if (!input.info) return false
  }

  return (input.now ?? Date.now()) - input.info.at < SESSION_PREFETCH_TTL
}

const cache = new Map<string, Meta>()
const inflight = new Map<string, { controller: AbortController; promise: Promise<Meta | undefined> }>()

export function getSessionPrefetch(directory: string, sessionID: string) {
  return cache.get(key(directory, sessionID))
}

export function getSessionPrefetchPromise(directory: string, sessionID: string) {
  return inflight.get(key(directory, sessionID))?.promise
}

export function clearSessionPrefetchInflight() {
  const pending = [...inflight.values()]
  inflight.clear()
  for (const job of pending) job.controller.abort()
}

export function isSessionPrefetchCurrent(directory: string, sessionID: string, value: AbortSignal) {
  return inflight.get(key(directory, sessionID))?.controller.signal === value
}

export function runSessionPrefetch(input: {
  directory: string
  sessionID: string
  task: (value: AbortSignal) => Promise<Meta | undefined>
}) {
  const id = key(input.directory, input.sessionID)
  const pending = inflight.get(id)
  if (pending) return pending.promise

  // Tokens live only as long as their request. Clearing a directory must not
  // leave a permanent revision entry for every session ever visited.
  const controller = new AbortController()
  const promise = Promise.resolve()
    .then(() => (controller.signal.aborted ? undefined : input.task(controller.signal)))
    .finally(() => {
      if (inflight.get(id)?.controller === controller) inflight.delete(id)
    })
  inflight.set(id, { controller, promise })
  return promise
}

export function setSessionPrefetch(input: {
  directory: string
  sessionID: string
  limit: number
  cursor?: string
  complete: boolean
  at?: number
}) {
  cache.set(key(input.directory, input.sessionID), {
    limit: input.limit,
    cursor: input.cursor,
    complete: input.complete,
    at: input.at ?? Date.now(),
  })
}

export function clearSessionPrefetch(directory: string, sessionIDs: Iterable<string>) {
  for (const sessionID of sessionIDs) {
    if (!sessionID) continue
    const id = key(directory, sessionID)
    cache.delete(id)
    const job = inflight.get(id)
    inflight.delete(id)
    job?.controller.abort()
  }
}

export function clearSessionPrefetchDirectory(directory: string) {
  const prefix = `${directory}\n`
  const keys = new Set([...cache.keys(), ...inflight.keys()])
  for (const id of keys) {
    if (!id.startsWith(prefix)) continue
    cache.delete(id)
    const job = inflight.get(id)
    inflight.delete(id)
    job?.controller.abort()
  }
}
