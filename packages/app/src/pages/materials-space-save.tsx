import type { Part } from "@novaway/sdk/v2"
import { createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { useLanguage } from "@/context/language"
import { listCopies, saveCopy, saveSelectedCopies, type LocalCopy } from "./materials-space-copies"
import type { MaterialsAsset } from "./materials-space-model"

export function SaveMaterials(props: {
  items: MaterialsAsset[]
  read: (item: MaterialsAsset, signal: AbortSignal, cache: Map<string, Part[]>) => Promise<Blob | string>
  onUpdate: (copies: LocalCopy[], pending: string[]) => void
  onClose: () => void
  onView: () => void
}) {
  const language = useLanguage()
  const [state, setState] = createStore({
    running: false,
    stopping: false,
    name: "",
    done: 0,
    total: 0,
    saved: 0,
    skipped: 0,
    unavailable: false,
  })
  const [report, setReport] = createSignal<Awaited<ReturnType<typeof saveSelectedCopies>>>()
  let dialog!: HTMLDialogElement
  let controller: AbortController
  let disposed = false
  const stop = () => {
    setState("stopping", true)
    controller.abort()
  }
  const run = async (items: MaterialsAsset[]) => {
    if (state.running) return
    controller = new AbortController()
    setState({ running: true, stopping: false, name: "", done: 0, total: items.length, unavailable: false })
    const current = await listCopies().catch(() => undefined)
    if (disposed) return
    if (!current) {
      setState({ running: false, unavailable: true })
      return
    }
    const cache = new Map<string, Part[]>()
    const result = await saveSelectedCopies({
      items,
      existing: new Set(current.map((item) => item.id)),
      read: (asset, signal) => props.read(asset, signal, cache),
      write: saveCopy,
      signal: controller.signal,
      progress: (done, name) => setState({ done, name }),
    })
    if (disposed) return
    setReport(result)
    setState({
      running: false,
      saved: state.saved + result.added.length,
      skipped: state.skipped + result.skipped.length,
    })
    props.onUpdate(
      [...result.added, ...current],
      [...result.failures.map((f) => f.item.id), ...result.remaining.map((item) => item.id)],
    )
  }
  onMount(() => {
    dialog.showModal()
    void run(props.items)
  })
  onCleanup(() => {
    disposed = true
    controller?.abort()
  })
  return (
    <dialog
      ref={dialog}
      class="lib-preview rounded-xl border border-border bg-background text-foreground"
      style={{ width: "min(480px,92vw)" }}
      aria-label={language.t("sidebar.library.batchSave")}
      onCancel={(event) => {
        if (state.running) {
          event.preventDefault()
          stop()
        }
      }}
      onClose={props.onClose}
    >
      <div class="flex flex-col gap-4 p-5">
        <strong>{language.t("sidebar.library.batchSave")}</strong>
        <Show when={state.running}>
          <div class="flex gap-3">
            <span class="truncate flex-1">{state.name}</span>
            <span>
              {state.done} / {state.total}
            </span>
          </div>
          <progress class="w-full h-2" max={state.total} value={state.done} />
          <Button variant="ghost" disabled={state.stopping} onClick={stop}>
            {language.t("common.cancel")}
          </Button>
        </Show>
        <Show when={!state.running}>
          <Show when={state.unavailable}>
            <p role="alert">{language.t("sidebar.library.storageError")}</p>
          </Show>
          <Show when={report()}>
            {(result) => (
              <>
                <p role="status">
                  {language.t("sidebar.library.batchReport", {
                    saved: state.saved,
                    skipped: state.skipped,
                    failed: result().failures.length,
                    remaining: result().remaining.length,
                  })}
                </p>
                <Show when={result().failures.length}>
                  <ul class="max-h-48 overflow-auto text-ui-xs">
                    <For each={result().failures}>
                      {(failure) => (
                        <li class="flex gap-2 py-2 border-b border-border">
                          <span class="truncate flex-1" title={failure.item.name}>
                            {failure.item.name}
                          </span>
                          <span>
                            {language.t(
                              failure.reason === "read"
                                ? "sidebar.library.readFailure"
                                : "sidebar.library.writeFailure",
                            )}
                          </span>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </>
            )}
          </Show>
          <div class="flex flex-wrap gap-2 justify-end">
            <Button variant="ghost" onClick={() => dialog.close()}>
              {language.t("common.close")}
            </Button>
            <Show when={state.saved + state.skipped > 0}>
              <Button variant="secondary" onClick={props.onView}>
                {language.t("sidebar.library.viewCopies")}
              </Button>
            </Show>
            <Show when={state.unavailable || report()?.failures.length || report()?.remaining.length}>
              <Button
                variant="primary"
                onClick={() => {
                  const result = report()
                  void run(result ? [...result.failures.map((f) => f.item), ...result.remaining] : props.items)
                }}
              >
                {language.t("sidebar.library.retry")}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </dialog>
  )
}
