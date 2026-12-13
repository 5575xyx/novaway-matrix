import type { KnowledgeImportJob } from "@novaway/sdk/v2"
import { createAdaptivePoll } from "@/utils/adaptive-poll"

export function watchKnowledgeImport(input: {
  read: (signal: AbortSignal) => Promise<KnowledgeImportJob | undefined>
  update: (job: KnowledgeImportJob) => void
  failed: () => void
}) {
  const controller = new AbortController()
  const signal = controller.signal
  let pending = false
  let failures = 0
  const stop = () => {
    controller.abort()
    poll.stop()
  }
  const refresh = async () => {
    if (signal.aborted || pending) return
    pending = true
    const job = await input.read(AbortSignal.any([signal, AbortSignal.timeout(15_000)])).catch(() => undefined)
    pending = false
    if (signal.aborted) return
    if (!job) {
      if (++failures < 3) return
      stop()
      input.failed()
      return
    }
    failures = 0
    if (job.status !== "running") stop()
    input.update(job)
  }
  const poll = createAdaptivePoll(() => void refresh(), { fast: 1200, active: () => true, immediate: false })
  poll.poke()
  return { stop, refresh, signal }
}
