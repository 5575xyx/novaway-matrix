import { Icon } from "@novaway/ui/icon"
import { For, Show, onCleanup, onMount, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { getWorkspacePortHints } from "@/utils/workspace-port-hints"
import { ConfirmDialog } from "./dialog-confirm"

type Port = { address: string; port: number; pid: number | null; processName: string }

export const PortMonitorPanel: Component = () => {
  const language = useLanguage()
  const platform = usePlatform()
  const [state, setState] = createStore({
    ports: [] as Port[],
    loading: false,
    error: "",
    message: "",
    externalExpanded: false,
    pendingStop: undefined as Port | undefined,
  })
  const refresh = async () => {
    if (!window.api?.getListeningPorts) {
      setState("error", language.t("ports.unavailable" as never))
      return
    }
    setState({ loading: true, error: "", message: "" })
    try {
      setState("ports", await window.api.getListeningPorts())
    } catch (error) {
      setState("error", error instanceof Error ? error.message : String(error))
    } finally {
      setState("loading", false)
    }
  }
  const workspacePorts = () => new Set(getWorkspacePortHints().map((hint) => hint.port))
  const workspace = () => state.ports.filter((port) => workspacePorts().has(port.port))
  const external = () => state.ports.filter((port) => !workspacePorts().has(port.port))
  let timer: number | undefined
  onMount(() => {
    void refresh()
    timer = window.setInterval(() => void refresh(), 5000)
  })
  onCleanup(() => {
    if (timer !== undefined) window.clearInterval(timer)
  })

  const addressUrl = (port: Port) => {
    const host = ["", "*", "0.0.0.0", "::"].includes(port.address) ? "localhost" : port.address
    const formattedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host
    return `http://${formattedHost}:${port.port}`
  }
  const copy = async (port: Port) => {
    const url = addressUrl(port)
    try {
      const copied = await platform.writeTextToClipboard?.(url)
      if (!copied) throw new Error("Clipboard unavailable")
      setState("message", language.t("ports.copied" as never, { url }))
    } catch (error) {
      setState("error", error instanceof Error ? error.message : String(error))
    }
  }
  const stop = async (port: Port) => {
    if (!port.pid || !workspacePorts().has(port.port) || !window.api?.stopWorkspacePort) return
    setState({ error: "", message: "" })
    try {
      await window.api.stopWorkspacePort(port.port, port.pid)
      setState("message", language.t("ports.stopped" as never, { port: String(port.port) }))
      await refresh()
    } catch (error) {
      setState("error", error instanceof Error ? error.message : String(error))
    }
  }
  const open = (port: Port) => platform.openLink(addressUrl(port))

  const rows = (items: Port[], stoppable: boolean) => (
    <Show
      when={items.length}
      fallback={
        <div class="px-3 py-2 text-11-regular text-foreground-subtle">{language.t("ports.empty" as never)}</div>
      }
    >
      <For each={items}>
        {(item) => (
          <div class="group relative flex min-w-0 items-center gap-2 px-3 py-2">
            <span class="min-w-0 flex-1 truncate text-12-medium text-foreground">{item.processName}</span>
            <span class="shrink-0 font-mono text-11-regular text-foreground-subtle">
              {item.address}:{item.port}
            </span>
            <Show when={item.pid}>
              <span class="shrink-0 text-10-regular text-foreground-subtle">PID {item.pid}</span>
            </Show>
            <div class="absolute inset-y-0 right-1 flex items-center gap-0.5 rounded-md bg-surface px-1 opacity-0 shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <button
                type="button"
                class="rounded p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
                aria-label={language.t("ports.openUrl" as never)}
                title={language.t("ports.openUrl" as never)}
                onClick={() => open(item)}
              >
                <Icon name="square-arrow-top-right" size="small" />
              </button>
              <button
                type="button"
                class="rounded p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
                aria-label={language.t("ports.copyUrl" as never)}
                title={language.t("ports.copyUrl" as never)}
                onClick={() => void copy(item)}
              >
                <Icon name="copy" size="small" />
              </button>
              <button
                type="button"
                class="rounded p-1 text-foreground-subtle hover:bg-surface-critical-weak hover:text-foreground-critical disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-foreground-subtle"
                aria-label={stoppable ? language.t("ports.stop" as never) : language.t("ports.stopExternal" as never)}
                title={stoppable ? language.t("ports.stop" as never) : language.t("ports.stopExternal" as never)}
                disabled={!stoppable || !item.pid}
                onClick={() => setState("pendingStop", item)}
              >
                <Icon name="stop" size="small" />
              </button>
            </div>
          </div>
        )}
      </For>
    </Show>
  )

  return (
    <div class="flex flex-col gap-2">
      <Show when={state.pendingStop} keyed>
        {(port) => (
          <ConfirmDialog
            open
            variant="danger"
            title={language.t("ports.stop" as never)}
            confirmText={language.t("ports.stop" as never)}
            description={language.t("ports.stopConfirm" as never, {
              process: port.processName,
              port: String(port.port),
            })}
            onConfirm={() => void stop(port)}
            onClose={() => setState("pendingStop", undefined)}
          />
        )}
      </Show>
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2 text-13-medium text-foreground">
          <Icon name="lu-activity" size="small" />
          {language.t("ports.title" as never)}
        </div>
        <button
          type="button"
          class="rounded p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
          onClick={() => void refresh()}
          aria-label={language.t("settings.data.refresh" as never)}
        >
          <Icon name="refresh" size="small" />
        </button>
      </div>
      <Show when={state.error}>
        <div role="alert" class="text-11-regular text-foreground-critical">
          {state.error}
        </div>
      </Show>
      <Show when={state.message}>
        <div role="status" class="text-11-regular text-foreground-subtle">
          {state.message}
        </div>
      </Show>
      <Show when={state.loading && !state.ports.length}>
        <div class="py-3 text-12-regular text-foreground-subtle">…</div>
      </Show>
      <div class="overflow-hidden rounded-lg border border-border bg-surface">
        <div class="border-b border-border px-3 py-2 text-11-semibold text-foreground">
          {language.t("ports.workspace" as never)} <span class="text-foreground-subtle">({workspace().length})</span>
        </div>
        {rows(workspace(), true)}
      </div>
      <div class="overflow-hidden rounded-lg border border-border bg-surface">
        <button
          type="button"
          class="flex w-full items-center justify-between border-b border-border px-3 py-2 text-left text-11-semibold text-foreground hover:bg-hover"
          aria-expanded={state.externalExpanded}
          onClick={() => setState("externalExpanded", !state.externalExpanded)}
        >
          <span>
            {language.t("ports.external" as never)} <span class="text-foreground-subtle">({external().length})</span>
          </span>
          <Icon
            name="chevron-down"
            size="small"
            class={`text-foreground-subtle transition-transform ${state.externalExpanded ? "rotate-180" : ""}`}
          />
        </button>
        <Show when={state.externalExpanded}>{rows(external(), false)}</Show>
      </div>
    </div>
  )
}
