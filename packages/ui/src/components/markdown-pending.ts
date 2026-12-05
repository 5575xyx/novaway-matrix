/** Share only pending work for identical parser input; failures remain retryable. */
export function sharePendingMarkdown(parse: (source: string) => Promise<string>) {
  const pending = new Map<string, Promise<string>>()
  return (source: string) => {
    const existing = pending.get(source)
    if (existing) return existing

    const result = Promise.resolve()
      .then(() => parse(source))
      .finally(() => pending.delete(source))
    pending.set(source, result)
    return result
  }
}
