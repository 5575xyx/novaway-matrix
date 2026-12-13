type Owner = {
  isDestroyed(): boolean
  isCrashed(): boolean
  on(event: "destroyed" | "render-process-gone" | "did-navigate", listener: () => void): void
  removeListener(event: "destroyed" | "render-process-gone" | "did-navigate", listener: () => void): void
}

// Called inside the per-model IPC queue. Native streams own the entire model until reset.
export function createStreamOwners<Key, Session extends { resetStream(): void }>() {
  const active = new Map<Key, { owner: Owner; session: Session; release: () => void }>()
  const events = ["destroyed", "render-process-gone", "did-navigate"] as const
  const available = (id: Key) => {
    if (active.has(id)) throw new Error("该语音模型正在听写，请先结束当前录音或切换模型。")
  }
  return {
    available,
    has: (id: Key) => active.has(id),
    async start(id: Key, owner: Owner, session: Session, open: () => Promise<unknown>) {
      available(id)
      if (owner.isDestroyed() || owner.isCrashed()) throw new Error("听写窗口已关闭")
      let opening = true
      const release = () => {
        if (active.get(id)?.release !== release) return
        active.delete(id)
        for (const event of events) owner.removeListener(event, release)
        if (!opening) session.resetStream()
      }
      active.set(id, { owner, session, release })
      for (const event of events) owner.on(event, release)
      let ready = false
      try {
        await open()
        ready = active.get(id)?.release === release
        if (!ready) throw new Error("听写窗口已关闭")
      } finally {
        opening = false
        if (!ready) {
          if (active.get(id)?.release === release) release()
          else session.resetStream() // The window closed while the native stream was opening.
        }
      }
    },
    async use<T>(id: Key, owner: Owner, finish: boolean, run: (session: Session) => Promise<T>) {
      const current = active.get(id)
      if (!current || current.owner !== owner) throw new Error("当前窗口没有正在运行的语音流")
      let success = false
      try {
        const result = await run(current.session)
        if (active.get(id) !== current) throw new Error("听写已取消")
        success = true
        return result
      } finally {
        if (finish || !success) current.release()
      }
    },
    dispose() {
      for (const current of active.values()) current.release()
    },
  }
}

/** Only release loaded models when both the IPC queue and the native stream are idle. */
export function createSpeechCache<Key, Session extends { dispose(): void }>(
  busy: (id: Key) => boolean,
  now = () => performance.now(),
) {
  const entries = new Map<Key, { session: Session; lastUsed: number }>()
  return {
    get(id: Key, create: () => Session) {
      const cached = entries.get(id)
      if (cached) return cached.session
      const session = create()
      entries.set(id, { session, lastUsed: now() })
      return session
    },
    touch(id: Key) {
      const entry = entries.get(id)
      if (entry) entry.lastUsed = now()
    },
    sweep() {
      const cutoff = now() - 5 * 60_000
      for (const [id, entry] of entries) {
        if (entry.lastUsed > cutoff || busy(id)) continue
        entries.delete(id)
        entry.session.dispose()
      }
    },
    dispose() {
      for (const entry of entries.values()) entry.session.dispose()
      entries.clear()
    },
  }
}
