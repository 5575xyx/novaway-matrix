export function createDeferredTelemetry<Client>(options: {
  load: () => Promise<Client>
  initialize: (client: Client) => void
  capture: (client: Client, error: unknown) => void
}) {
  let client: Client | undefined
  let loading: Promise<void> | undefined
  let enabled = false
  const pending: unknown[] = []

  return {
    initialize() {
      enabled = true
      if (loading) return loading
      loading = options.load().then(
        (loaded) => {
          options.initialize(loaded)
          client = loaded
          for (const error of pending) options.capture(loaded, error)
          pending.length = 0
        },
        () => {
          enabled = false
          pending.length = 0
          loading = undefined
        },
      )
      return loading
    },
    capture(error: unknown) {
      if (!enabled) return
      if (!client) {
        pending.push(error)
        return
      }
      options.capture(client, error)
    },
  }
}
