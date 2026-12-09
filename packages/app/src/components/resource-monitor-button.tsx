import { Icon } from "@novaway/ui/icon"
import { Popover } from "@novaway/ui/popover"
import { Show, Suspense, createSignal, lazy, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { formatResourceSize } from "./settings-data"
import type { ResourceCleanup, ResourceReport } from "./resource-monitor-overview"
const PortMonitorPanel = lazy(() =>
  import("./port-monitor-button").then((module) => ({ default: module.PortMonitorPanel })),
)
const ResourceMonitorOverview = lazy(() =>
  import("./resource-monitor-overview").then((module) => ({ default: module.ResourceMonitorOverview })),
)

/** Compact desktop-only activity-rail popover for runtime files. */
export const ResourceMonitorButton: Component = () => {
  const language = useLanguage()
  const [state, setState] = createStore({
    report: undefined as ResourceReport | undefined,
    cleanup: { olderThanDays: 3, lastRunAt: null } as ResourceCleanup,
    cleaning: false,
    loading: false,
    failed: false,
    message: "",
    tab: "resources" as "resources" | "ports",
    open: false,
  })
  const available = () => window.api?.getResourceReport !== undefined
  const [resourcesRequested, setResourcesRequested] = createSignal(false)

  const refresh = async (force = false) => {
    const api = window.api
    if (!api?.getResourceReport || state.loading) return
    setState({ loading: true, failed: false })
    try {
      const [report, cleanup] = await Promise.all([api.getResourceReport(force), api.getResourceCleanupConfig?.()])
      if (report) setState("report", report as ResourceReport)
      if (cleanup) setState("cleanup", cleanup as ResourceCleanup)
    } catch {
      setState("failed", true)
    } finally {
      setState("loading", false)
    }
  }
  const clean = async () => {
    if (!window.api?.cleanResources || state.cleaning) return
    setState({ cleaning: true, message: "" })
    try {
      const result = await window.api.cleanResources(state.cleanup.olderThanDays)
      setState(
        "message",
        language.t("settings.data.cleanResult" as never, {
          files: String(result.deletedFiles),
          eligible: String(result.eligibleFiles),
          failed: String(result.failedFiles + result.failedDirectories),
          size: formatResourceSize(result.deletedBytes),
        }),
      )
      await refresh()
    } catch (error) {
      setState("message", error instanceof Error ? error.message : String(error))
    } finally {
      setState("cleaning", false)
    }
  }

  return (
    <Popover
      placement="right-end"
      gutter={8}
      style={{ width: "360px", padding: 0 }}
      onOpenChange={(open) => {
        setState("open", open)
        if (!open || state.tab !== "resources") return
        setResourcesRequested(true)
        void refresh()
      }}
      onOpenAutoFocus={(event) => event.preventDefault()}
      triggerAs="button"
      triggerProps={{
        type: "button",
        "aria-label": language.t("settings.monitor.open" as never),
        class:
          "group relative flex size-10 shrink-0 items-center justify-center rounded-[10px] text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground",
      }}
      trigger={<Icon name="chart" size="normal" class="transition-transform duration-150 group-hover:scale-105" />}
    >
      <div class="flex max-h-[70vh] flex-col gap-2 overflow-hidden p-3">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2 text-13-medium text-foreground">
            <Icon name="chart" size="small" />
            {language.t("settings.monitor.title" as never)}
          </div>
          <Show when={state.tab === "resources"}>
            <button
              type="button"
              class="rounded p-1 text-foreground-subtle hover:bg-hover hover:text-foreground"
              disabled={state.loading || state.cleaning}
              onClick={() => void refresh(true)}
              aria-label={language.t("settings.data.refresh" as never)}
            >
              <Icon name="refresh" size="small" />
            </button>
          </Show>
        </div>
        <div
          role="tablist"
          aria-label={language.t("settings.monitor.tabs" as never)}
          class="flex rounded-lg bg-surface p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={state.tab === "resources"}
            class={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-12-medium transition-colors ${state.tab === "resources" ? "bg-background text-foreground shadow-sm" : "text-foreground-subtle hover:text-foreground"}`}
            onClick={() => {
              setState("tab", "resources")
              setResourcesRequested(true)
              void refresh()
            }}
          >
            <Icon name="chart" size="small" />
            {language.t("settings.monitor.resourcesTab" as never)}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={state.tab === "ports"}
            class={`flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-12-medium transition-colors ${state.tab === "ports" ? "bg-background text-foreground shadow-sm" : "text-foreground-subtle hover:text-foreground"}`}
            onClick={() => setState("tab", "ports")}
          >
            <Icon name="lu-activity" size="small" />
            {language.t("ports.tab" as never)}
          </button>
        </div>
        <div class="max-h-[55vh] overflow-y-auto overscroll-contain pr-1">
          <Show when={state.tab === "resources" && resourcesRequested()}>
            <Suspense
              fallback={<div class="py-3 text-12-regular text-foreground-subtle">{language.t("common.loading")}</div>}
            >
              <ResourceMonitorOverview
                available={available()}
                report={state.report}
                cleanup={state.cleanup}
                loading={state.loading}
                failed={state.failed}
                cleaning={state.cleaning}
                message={state.message}
                onClean={clean}
              />
            </Suspense>
          </Show>
          <Show when={state.tab === "ports" && state.open}>
            <Suspense
              fallback={<div class="py-3 text-12-regular text-foreground-subtle">{language.t("common.loading")}</div>}
            >
              <PortMonitorPanel />
            </Suspense>
          </Show>
        </div>
      </div>
    </Popover>
  )
}
