import { createEffect, createMemo, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useSDK } from "@/context/sdk"
import { useLanguage } from "@/context/language"
import { readWorkflowState, turnDeliveryKey, verificationHistory } from "./workflow-status-state"

export function DeliveryCard(props: {
  sessionID: string
  turnID: string
  files: string[]
  review?: (turnID: string, files: string[]) => void
  previewRevert?: (turnID: string) => void
}) {
  const sdk = useSDK()
  const language = useLanguage()
  const [state, setState] = createStore<{
    label?: ReturnType<typeof turnDeliveryKey>
    history?: ReturnType<typeof verificationHistory>
    expanded: boolean
    failed: boolean
  }>({ expanded: false, failed: false })
  const target = createMemo(() => ({ id: props.sessionID, turn: props.turnID, directory: sdk.directory }))
  createEffect(() => {
    const current = target()
    let active = true
    onCleanup(() => {
      active = false
    })
    setState({ label: undefined, history: undefined, expanded: false, failed: false })
    void readWorkflowState(sdk, current.id, current.directory).then((result) => {
      if (active) setState("label", turnDeliveryKey(result, current.turn))
    })
  })
  createEffect(() => {
    if (!state.expanded || state.history) return
    const current = target()
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    setState("failed", false)
    const url = `${sdk.url}/session/${encodeURIComponent(current.id)}/workflow-events?directory=${encodeURIComponent(current.directory)}`
    void sdk
      .request(url, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((events) => {
        if (!controller.signal.aborted) setState("history", verificationHistory(events, current.id, current.turn))
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("failed", true)
      })
  })
  const blocked = () => ["delivery.blocked", "delivery.failed", "delivery.unverified"].includes(state.label ?? "")
  return (
    <Show when={state.label && (blocked() || state.label === "delivery.verified" || props.files.length > 0)}>
      <section
        data-component="delivery-card"
        data-blocked={blocked() ? "true" : undefined}
        class="my-2 rounded-lg border border-border px-3 py-2 text-ui-caption"
      >
        <div class="flex flex-wrap items-center gap-2">
          <strong class="text-foreground">{language.t(state.label!)}</strong>
          <Show when={props.files.length && props.review}>
            <button
              type="button"
              class="text-interactive-base hover:underline"
              onClick={() => props.review?.(props.turnID, props.files)}
            >
              {language.t("session.review.filesChanged", { count: props.files.length })}
            </button>
          </Show>
          <Show when={props.files.length && props.previewRevert}>
            <button
              type="button"
              class="text-foreground-subtle hover:underline"
              onClick={() => props.previewRevert?.(props.turnID)}
            >
              {language.t("delivery.previewRevert")}
            </button>
          </Show>
          <button
            type="button"
            class="ml-auto text-foreground-subtle hover:underline"
            aria-expanded={state.expanded}
            onClick={() => setState("expanded", (value) => !value)}
          >
            {language.t("delivery.history")}
          </button>
        </div>
        <Show when={blocked()}>
          <p class="mt-1 text-foreground-subtle">{language.t("delivery.next")}</p>
        </Show>
        <Show when={state.label === "delivery.pending"}>
          <p class="mt-1 text-foreground-subtle">{language.t("delivery.pendingHint")}</p>
        </Show>
        <Show when={state.expanded}>
          <ol class="mt-2 max-h-48 overflow-auto border-t border-border pt-1">
            <For
              each={state.history}
              fallback={
                <li>
                  {language.t(
                    state.failed ? "delivery.unavailable" : state.history ? "delivery.empty" : "delivery.loading",
                  )}
                </li>
              }
            >
              {(entry, index) => (
                <li class="flex flex-wrap gap-2 py-1">
                  <span>
                    {index() + 1}. {language.t(entry.key)}
                  </span>
                  <Show when={entry.count !== undefined}>
                    <span class="text-foreground-subtle">{language.t("delivery.scope", { count: entry.count! })}</span>
                  </Show>
                </li>
              )}
            </For>
          </ol>
        </Show>
      </section>
    </Show>
  )
}
