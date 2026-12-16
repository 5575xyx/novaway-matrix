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

  const scopes = createMemo(() => {
    const request = props.request
    const always = request.always ?? []
    const distinct = always.length !== request.patterns.length || always.some((item, i) => item !== request.patterns[i])
    return [
      { label: language.t("session.permission.scope"), patterns: request.patterns },
      { label: language.t("session.permission.alwaysScope"), patterns: distinct ? always : [] },
    ].filter((scope) => scope.patterns.length > 0)
  })

  const toolDescription = () => {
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
          <span data-slot="permission-icon">
            <Icon name="warning" size="normal" />
          </span>
          <div data-slot="permission-header-title">
            {language.t("notification.permission.title")}
            <code>{props.request.permission}</code>
          </div>
        </div>
      }
      footer={
        <>
          <div data-slot="permission-footer-actions" aria-busy={props.responding}>
            <Button variant="ghost" size="normal" onClick={() => props.onDecide("reject")} disabled={props.responding}>
              {language.t("ui.permission.deny")}
            </Button>
            <Show when={props.request.always?.length}>
              <Button
                variant="secondary"
                size="normal"
                onClick={() => props.onDecide("always")}
                disabled={props.responding}
              >
                {language.t("ui.permission.allowAlways")}
              </Button>
            </Show>
            <Button variant="primary" size="normal" onClick={() => props.onDecide("once")} disabled={props.responding}>
              {language.t("ui.permission.allowOnce")}
            </Button>
          </div>
        </>
      }
    >
      <Show when={toolDescription()}>
        <div data-slot="permission-row">
          <span data-slot="permission-spacer" aria-hidden="true" />
          <div data-slot="permission-hint">{toolDescription()}</div>
        </div>
      </Show>

      <For each={scopes()}>
        {(scope) => (
          <div data-slot="permission-patterns" role="group" aria-label={scope.label}>
            <span>{scope.label}</span>
            <For each={scope.patterns}>{(pattern) => <code dir="auto">{pattern}</code>}</For>
          </div>
        )}
      </For>
    </DockPrompt>
  )
}
