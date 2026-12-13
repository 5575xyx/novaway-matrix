/** Share preload and mount requests, but allow a fresh URL after a failed import. */
export function editorBundleLoader<T>(load: () => Promise<T>) {
  let cached: Promise<T> | undefined
  return () => {
    cached ??= load().catch((error) => {
      cached = undefined
      throw error
    })
    return cached
  }
}
