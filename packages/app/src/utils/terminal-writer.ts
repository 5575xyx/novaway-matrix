const batchSize = 32 * 1024

export function nextTerminalTask(flush: VoidFunction) {
  // Background windows throttle timers, which would delay terminal cleanup on tab close.
  const channel = new MessageChannel()
  channel.port1.onmessage = () => {
    channel.port1.close()
    channel.port2.close()
    flush()
  }
  channel.port2.postMessage(null)
}

export function terminalWriter(
  write: (data: string, done?: VoidFunction) => void,
  schedule: (flush: VoidFunction) => void = queueMicrotask,
  yieldToUI: (flush: VoidFunction) => void = nextTerminalTask,
) {
  let chunks: string[] = []
  let head = 0
  let waits: VoidFunction[] | undefined
  let scheduled = false
  let writing = false
  let stopped = false

  const settle = () => {
    if (scheduled || writing || chunks.length) return
    const list = waits
    if (!list?.length) return
    waits = undefined
    for (const fn of list) {
      fn()
    }
  }

  const run = () => {
    if (writing) return
    scheduled = false
    if (!chunks.length) {
      settle()
      return
    }
    // Bound each terminal parse without joining the entire backlog or splitting a surrogate pair.
    let data = ""
    let remaining = batchSize
    while (head < chunks.length && remaining > 0) {
      const chunk = chunks[head]!
      if (chunk.length > remaining) {
        const last = chunk.charCodeAt(remaining - 1)
        if (last >= 0xd800 && last <= 0xdbff) remaining--
        data += chunk.slice(0, remaining)
        chunks[head] = chunk.slice(remaining)
        break
      }
      data += chunk
      remaining -= chunk.length
      chunks[head++] = ""
    }
    if (head === chunks.length) {
      chunks.length = 0
      head = 0
    } else if (head >= 1024 && head * 2 >= chunks.length) {
      chunks = chunks.slice(head)
      head = 0
    }
    const backlog = chunks.length > 0
    writing = true
    write(data, () => {
      writing = false
      if (chunks.length) {
        if (scheduled) return
        scheduled = true
        if (backlog || data.length >= batchSize) yieldToUI(run)
        else schedule(run)
        return
      }
      settle()
    })
  }

  const push = (data: string) => {
    if (stopped || !data) return
    // 高频小片段先合并，限制一次解析需要遍历的数组项数，保留完整输出。
    const tail = chunks.length - 1
    if (tail >= head && chunks[tail]!.length + data.length <= 1024) chunks[tail] += data
    else chunks.push(data)

    if (scheduled || writing) return
    scheduled = true
    schedule(run)
  }

  const flush = (done?: VoidFunction) => {
    if (!scheduled && !writing && !chunks.length) {
      done?.()
      return
    }
    if (done) {
      if (waits) waits.push(done)
      else waits = [done]
    }
    if (!scheduled) run()
  }

  // Only discard output when the terminal itself is being destroyed.
  const stop = () => {
    stopped = true
    chunks = []
    head = 0
    scheduled = false
    writing = false
    settle()
  }

  return { push, flush, stop }
}
