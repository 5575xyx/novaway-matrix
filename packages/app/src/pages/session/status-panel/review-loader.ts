// One loader per workspace/session. Polls can be dropped, but an event during a
// read invalidates its snapshot and requires one trailing read.
export function createReviewLoader<T>(input: {
  read: (signal: AbortSignal) => Promise<T>
  apply: (value: T) => void
  fail: (error: unknown) => void
}) {
  const scope = new AbortController()
  let busy = false
  let dirty = false
  const load = async (event = false) => {
    if (scope.signal.aborted) return
    if (busy) {
      dirty ||= event
      return
    }
    busy = true
    do {
      dirty = false
      const signal = AbortSignal.any([scope.signal, AbortSignal.timeout(15_000)])
      await input.read(signal).then(
        (value) => {
          if (!dirty && !scope.signal.aborted) input.apply(value)
        },
        (error) => {
          if (!dirty && !scope.signal.aborted) input.fail(error)
        },
      )
    } while (dirty && !scope.signal.aborted)
    busy = false
  }
  return { load, stop: () => scope.abort() }
}
