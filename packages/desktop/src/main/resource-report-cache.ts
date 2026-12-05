export function createResourceReportCache<T>(scan: () => Promise<T>, ttlMs = 30_000, now = Date.now) {
  let tail = Promise.resolve()
  let pending = 0
  let generation = 0
  let cached: { value: T; expires: number } | undefined
  let scanning: Promise<T> | undefined

  const enqueue = <R>(run: () => Promise<R>) => {
    pending++
    const job = tail.then(run).finally(() => pending--)
    tail = job.then(
      () => undefined,
      () => undefined,
    )
    return job
  }

  return {
    get(force = false) {
      if (scanning) return scanning
      if (!force && cached && cached.expires > now()) return Promise.resolve(cached.value)
      const started = generation
      const job = enqueue(scan)
        .then((value) => {
          if (started === generation) cached = { value, expires: now() + ttlMs }
          return value
        })
        .finally(() => {
          if (scanning === job) scanning = undefined
        })
      scanning = job
      return job
    },
    busy: () => pending > 0,
    mutate<R>(run: () => Promise<R>) {
      generation++
      cached = undefined
      scanning = undefined
      return enqueue(run)
    },
  }
}
