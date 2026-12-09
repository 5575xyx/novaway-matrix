import { For, Show, type Accessor, type Setter } from "solid-js"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { Icon } from "@novaway/ui/icon"
import type { ElicitationRequest } from "@novaway/sdk/v2/client"
import { useLanguage } from "@/context/language"
import type { ElicitationField } from "./elicitation-schema"

function FieldInput(props: {
  field: ElicitationField
  values: Record<string, unknown>
  setValues: Setter<Record<string, unknown>>
}) {
  const value = () => {
    const raw = props.values[props.field.name]
    return typeof raw === "string" || typeof raw === "number" ? String(raw) : ""
  }
  const change = (next: string) => props.setValues((prev) => ({ ...prev, [props.field.name]: next }))
  const style = "h-9 rounded-md border border-border bg-background px-2 text-13-regular text-foreground"
  return (
    <Show
      when={props.field.options}
      fallback={
        <input
          class={style}
          type={props.field.type === "number" || props.field.type === "integer" ? "number" : "text"}
          value={value()}
          onInput={(event) => change(event.currentTarget.value)}
        />
      }
    >
      {(options) => (
        <select class={style} value={value()} onChange={(event) => change(event.currentTarget.value)}>
          <For each={options()}>{(option) => <option value={option}>{option}</option>}</For>
        </select>
      )}
    </Show>
  )
}

export function ElicitationDialogContent(props: {
  request: ElicitationRequest
  title: string | undefined
  fields: ElicitationField[]
  values: Record<string, unknown>
  setValues: Setter<Record<string, unknown>>
  busy: Accessor<boolean>
  dismiss: () => void
  reply: (action: "accept" | "decline") => void
}) {
  const language = useLanguage()
  return (
    <Dialog title={props.title} fit>
      <div data-slot="dialog-body" class="flex flex-col gap-3 p-4">
        <div class="text-14-regular text-foreground">{props.request.message}</div>
        <Show when={props.request.mode === "url"}>
          <div class="flex flex-col gap-2">
            <div class="text-12-regular text-foreground-subtle">{language.t("elicitation.url.hint")}</div>
            <Show when={props.request.url}>
              {(url) => (
                <a
                  href={url()}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="text-12-regular text-interactive-base underline break-all"
                >
                  {url()}
                </a>
              )}
            </Show>
            <Show when={props.request.completed}>
              <div class="text-12-regular text-foreground-subtle">{language.t("elicitation.completed")}</div>
            </Show>
          </div>
        </Show>
        <Show when={props.request.mode === "form" && props.fields.length > 0}>
          <div class="flex flex-col gap-3">
            <For each={props.fields}>
              {(field) => (
                <label class="flex flex-col gap-1">
                  <span class="text-12-regular text-foreground-subtle">
                    {field.label}
                    <Show when={field.required}>
                      <span class="text-critical-base"> *</span>
                    </Show>
                  </span>
                  <Show
                    when={field.type === "boolean"}
                    fallback={<FieldInput field={field} values={props.values} setValues={props.setValues} />}
                  >
                    <input
                      type="checkbox"
                      checked={!!props.values[field.name]}
                      onChange={(event) =>
                        props.setValues((prev) => ({ ...prev, [field.name]: event.currentTarget.checked }))
                      }
                    />
                  </Show>
                  <Show when={field.description}>
                    <span class="text-11-regular text-foreground-subtle">{field.description}</span>
                  </Show>
                </label>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div class="flex justify-end gap-2 p-4 pt-0">
        <Button variant="ghost" size="large" onClick={props.dismiss} disabled={props.busy()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="ghost" size="large" onClick={() => props.reply("decline")} disabled={props.busy()}>
          {language.t("elicitation.decline")}
        </Button>
        <Button variant="primary" size="large" onClick={() => props.reply("accept")} disabled={props.busy()}>
          <Icon name="check-small" size="small" />
          {props.request.mode === "url" ? language.t("elicitation.done") : language.t("elicitation.accept")}
        </Button>
      </div>
    </Dialog>
  )
}
