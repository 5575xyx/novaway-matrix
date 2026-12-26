import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Icon } from "@novaway/ui/icon"
import { showToast } from "@novaway/ui/toast"
import { Show, createEffect, createMemo, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { FastModeSelection } from "@/context/fast-mode-selection"

type SessionMode = "standard" | "fast"

const MODES: readonly {
  value: SessionMode
  titleKey: "session.mode.standard" | "session.mode.fast"
  descriptionKey: "session.mode.standard.description" | "session.mode.fast.description"
  icon: "layers" | "lu-zap"
}[] = [
  {
    value: "standard",
    titleKey: "session.mode.standard",
    descriptionKey: "session.mode.standard.description",
    icon: "layers",
  },
  {
    value: "fast",
    titleKey: "session.mode.fast",
    descriptionKey: "session.mode.fast.description",
    icon: "lu-zap",
  },
]

/**
 * 输入框底部的会话模式切换器（标准模式 / 快速模式）。
 *
 * 切换只写当前会话的 `fastMode` 字段，默认标准模式；不会改动全局设置，
 * 也不会影响其他会话。新建会话在还没有 sessionID 时先写待定槽位，
 * 首次发送消息创建会话时一起写入 `fastMode`。
 */
export const SessionModeSelect: Component<{
  sessionID?: string
}> = (props) => {
  const language = useLanguage()
  const sdk = useSDK()
  const sync = useSync()
  const [optimistic, setOptimistic] = createStore<{ sessionID?: string; value?: boolean }>({})

  const info = createMemo(() => (props.sessionID ? sync.session.get(props.sessionID) : undefined))
  const stored = createMemo(() => {
    if (!props.sessionID) return FastModeSelection.pending(sdk.directory) === true
    return info()?.fastMode === true
  })
  const fast = createMemo(() =>
    optimistic.sessionID === props.sessionID && optimistic.value !== undefined ? optimistic.value : stored(),
  )
  const current = (): SessionMode => (fast() ? "fast" : "standard")

  // 内核值追上刚点的那一档后撤掉乐观值，避免它一直盖住真实值。
  createEffect(() => {
    if (optimistic.value === undefined) return
    if (optimistic.sessionID !== props.sessionID) {
      setOptimistic({ sessionID: undefined, value: undefined })
      return
    }
    if (stored() === optimistic.value) setOptimistic({ sessionID: undefined, value: undefined })
  })

  const apply = (value: SessionMode) => {
    const enabled = value === "fast"
    if (enabled === fast()) return

    if (!props.sessionID) {
      FastModeSelection.setPending(sdk.directory, enabled)
      return
    }

    const sessionID = props.sessionID
    const directory = sdk.directory
    setOptimistic({ sessionID, value: enabled })
    const update = sdk.client.session
      .update({ directory, sessionID, fastMode: enabled })
      .then((result) => {
        if (result.error) throw result.error
        if (result.data === undefined) throw new Error("Session update returned no data")
        return true
      })
      .catch(() => false)
    FastModeSelection.trackSessionUpdate(directory, sessionID, update)
    void update.then((succeeded) => {
      if (succeeded) return
      if (optimistic.sessionID !== sessionID || optimistic.value !== enabled) return
      setOptimistic({ sessionID: undefined, value: undefined })
      showToast({ title: language.t("session.mode.saveFailed"), variant: "error" })
    })
  }

  const label = () => language.t(current() === "fast" ? "session.mode.fast" : "session.mode.standard")
  const scopeHint = () => language.t(props.sessionID ? "session.mode.scopeHint" : "session.mode.pending")

  return (
    <div data-component="session-mode-select" class="flex items-center gap-1.5">
      <DropdownMenu gutter={4} placement="top-start">
        <DropdownMenu.Trigger
          as="button"
          type="button"
          data-action="prompt-session-mode"
          class="flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-md px-1.5 text-foreground-subtle transition-colors hover:bg-hover"
          aria-label={`${language.t("session.mode.label")}: ${label()}`}
          title={`${label()} · ${scopeHint()}`}
        >
          <Icon
            name={fast() ? "lu-zap" : "layers"}
            size="small"
            class={`shrink-0 ${fast() ? "text-icon-interactive-base" : ""}`}
          />
          <span
            data-slot="session-mode-label"
            class={`truncate ${fast() ? "text-foreground" : ""}`}
            style={{ "font-weight": "var(--font-weight-semibold)" }}
          >
            {label()}
          </span>
          <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtle" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content style={{ "min-width": "288px" }}>
            {MODES.map((item) => (
              <DropdownMenu.Item onSelect={() => apply(item.value)}>
                <div class="flex w-full items-start gap-2.5">
                  <Icon
                    name={item.icon}
                    size="small"
                    class={`mt-0.5 shrink-0 ${item.value === "fast" ? "text-icon-interactive-base" : "text-icon-base"}`}
                  />
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="flex items-center gap-1.5 text-13-medium text-foreground">
                      {language.t(item.titleKey)}
                      <Show when={item.value === "standard"}>
                        <span class="rounded bg-surface px-1 py-px text-10-medium text-foreground-subtlest">
                          {language.t("session.mode.defaultTag")}
                        </span>
                      </Show>
                    </span>
                    <span class="text-11-regular leading-4 text-foreground-subtle">
                      {language.t(item.descriptionKey)}
                    </span>
                  </div>
                  <Show when={item.value === current()}>
                    <Icon
                      name="check"
                      size="small"
                      class={`mt-0.5 shrink-0 ${
                        item.value === "fast" ? "text-icon-interactive-base" : "text-icon-base"
                      }`}
                    />
                  </Show>
                </div>
              </DropdownMenu.Item>
            ))}
            <div class="border-t border-border-weak-base px-2 pt-2 pb-1 text-11-regular leading-4 text-foreground-subtlest">
              {scopeHint()}
            </div>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </div>
  )
}
