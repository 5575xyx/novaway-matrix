import { For, Show } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { useLanguage } from "@/context/language"
import { formatResourceSize } from "./settings-data"

export type ResourceLocation = { id: string; label: string; path: string; size: number; fileCount: number }
export type ResourceReport = { generatedAt: number; totalSize: number; locations: ResourceLocation[] }
export type ResourceCleanup = { olderThanDays: number; lastRunAt: number | null }

export function ResourceMonitorOverview(props: {
  available: boolean
  report: ResourceReport | undefined
  cleanup: ResourceCleanup
  loading: boolean
  failed: boolean
  cleaning: boolean
  message: string
  onClean: () => void
}) {
  const language = useLanguage()
  const locationLabel = (id: string) => language.t(`settings.data.location.${id}` as never)

  return (
    <Show
      when={props.available}
      fallback={
        <div class="py-3 text-12-regular text-foreground-subtle">{language.t("settings.data.noDesktop" as never)}</div>
      }
    >
      <Show
        when={props.report}
        fallback={
          <div class="py-3 text-12-regular text-foreground-subtle">
            {language.t(props.failed ? "settings.data.loadFailed" : "settings.data.loading")}
          </div>
        }
      >
        {(report) => (
          <>
            <div class="rounded-lg border border-border bg-surface px-3 py-2">
              <div class="text-11-regular text-foreground-subtle">{language.t("settings.data.total" as never)}</div>
              <div class="mt-0.5 text-18-semibold tabular-nums text-foreground">
                {formatResourceSize(report().totalSize)}
              </div>
            </div>
            <div class="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
              <For each={report().locations}>
                {(location) => (
                  <div class="flex items-center gap-2 px-3 py-2">
                    <Icon
                      name={location.id === "logs" ? "console" : location.id === "temp" ? "lu-clock" : "database"}
                      size="small"
                      class="shrink-0 text-foreground-subtle"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="truncate text-12-medium text-foreground">{locationLabel(location.id)}</div>
                      <div class="text-11-regular text-foreground-subtle">
                        {location.fileCount} {language.t("settings.data.files" as never)}
                      </div>
                    </div>
                    <span class="shrink-0 text-12-medium tabular-nums text-foreground-subtle">
                      {formatResourceSize(location.size)}
                    </span>
                  </div>
                )}
              </For>
            </div>
            <div class="flex items-center justify-between gap-2 pt-1">
              <span class="text-11-regular text-foreground-subtle">
                {language.t("settings.data.cleanupDays" as never)} {props.cleanup.olderThanDays}{" "}
                {language.t("settings.data.days" as never)}
              </span>
              <button
                type="button"
                class="flex items-center gap-1 rounded-md bg-surface-critical-weak px-2 py-1.5 text-11-medium text-foreground transition-colors hover:bg-surface-critical-base/20"
                disabled={props.cleaning || props.loading}
                onClick={() => void props.onClean()}
              >
                <Icon name="trash" size="small" />
                {props.cleaning ? "…" : language.t("settings.data.cleanNow" as never)}
              </button>
            </div>
            <Show when={props.message}>
              <div class="text-11-regular text-foreground-subtle" role="status">
                {props.message}
              </div>
            </Show>
          </>
        )}
      </Show>
    </Show>
  )
}
