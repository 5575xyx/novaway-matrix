import { createMemo, For, Show } from "solid-js"
import type { PermissionRequest } from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { DockPrompt } from "@novaway/ui/dock-prompt"
import { Icon } from "@novaway/ui/icon"
import { useLanguage } from "@/context/language"

export function SessionPermissionDock(props: {
  request: PermissionRequest
  responding: boolean
  onDecide: (response: "once" | "always" | "reject") => void
}) {
  const language = useLanguage()
  const external = () => props.request.permission === "external_directory"

  const scopes = createMemo(() => {
    const request = props.request
    const always = request.always ?? []
    const distinct = always.length !== request.patterns.length || always.some((item, i) => item !== request.patterns[i])
    // The actual target can be a single file even when the permission covers its whole directory.
    const target = request.metadata?.filepath
    const showTarget = external() && typeof target === "string" && target && !request.patterns.includes(target)
    const scopes = [
      { label: language.t("session.permission.target"), patterns: showTarget ? [target] : [], icon: "target" },
      {
        label: language.t(external() && !distinct ? "session.permission.accessScope" : "session.permission.scope"),
        patterns: request.patterns,
        icon: "folder",
      },
      {
        label: language.t("session.permission.alwaysScope"),
        patterns: distinct ? always : [],
        icon: "folder",
      },
    ] as const
    return scopes.filter((scope) => scope.patterns.length > 0)
  })

  const toolDescription = () => {
    if (external()) return props.request.always?.length ? language.t("session.permission.externalHint") : ""
    const key = `settings.permissions.tool.${props.request.permission}.description`
    const value = language.t(key as Parameters<typeof language.t>[0])
    if (value === key) return ""
    return value
  }

  return (
    <DockPrompt
      kind="permission"
      header={
        <div data-slot="permission-row" data-variant="header">
          <span data-slot="permission-icon" aria-hidden="true">
            <Icon name="lu-lock" size="small" />
          </span>
          <div>
            <div data-slot="permission-header-title">
              <Show when={!external()} fallback={language.t("session.permission.externalTitle")}>
                {language.t("notification.permission.title")}
                <code dir="auto">{props.request.permission}</code>
              </Show>
            </div>
            <Show when={toolDescription()}>{(hint) => <div data-slot="permission-hint">{hint()}</div>}</Show>
          </div>
        </div>
      }
      footer={
        <div data-slot="permission-footer-actions" aria-busy={props.responding}>
          <Button variant="ghost" icon="lu-x" onClick={() => props.onDecide("reject")} disabled={props.responding}>
            {language.t("ui.permission.deny")}
          </Button>
          <Show when={props.request.always?.length}>
            <Button
              variant="secondary"
              icon="shield"
              onClick={() => props.onDecide("always")}
              disabled={props.responding}
            >
              {language.t("ui.permission.allowAlways")}
            </Button>
          </Show>
          <Button variant="primary" icon="lu-check" onClick={() => props.onDecide("once")} disabled={props.responding}>
            {language.t("ui.permission.allowOnce")}
          </Button>
        </div>
      }
    >
      <For each={scopes()}>
        {(scope) => (
          <div data-slot="permission-patterns" data-external={external()} role="group" aria-label={scope.label}>
            <span>
              <Show when={external()}>
                <Icon name={scope.icon} size="small" />
              </Show>
              {scope.label}
            </span>
            <div>
              <For each={scope.patterns}>{(pattern) => <code dir="auto">{pattern}</code>}</For>
            </div>
          </div>
        )}
      </For>
    </DockPrompt>
  )
}
