import { onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { useLanguage } from "@/context/language"
import { copyExtension, validCopyName } from "./materials-space-copies"

export function RenameCopy(props: { name: string; onClose: () => void; onSave: (name: string) => Promise<boolean> }) {
  const language = useLanguage()
  const [form, setForm] = createStore({ name: props.name, saving: false })
  const valid = () => validCopyName(props.name, form.name)
  let dialog!: HTMLDialogElement
  let input!: HTMLInputElement
  onMount(() => {
    dialog.showModal()
    input.focus()
    input.setSelectionRange(0, props.name.length - copyExtension(props.name).length)
  })
  const submit = async () => {
    if (!valid() || form.saving) return
    setForm("saving", true)
    if (await props.onSave(form.name)) dialog.close()
    setForm("saving", false)
  }
  return (
    <dialog
      ref={dialog}
      class="lib-preview rounded-xl border border-border bg-background text-foreground"
      style={{ width: "min(420px,92vw)" }}
      aria-label={language.t("sidebar.library.rename")}
      onClose={props.onClose}
    >
      <form
        class="flex flex-col gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <strong>{language.t("sidebar.library.rename")}</strong>
        <input
          ref={input}
          aria-label={language.t("sidebar.library.filename")}
          class="w-full h-9 px-3 bg-background rounded-lg border border-border"
          maxLength={255}
          value={form.name}
          disabled={form.saving}
          onInput={(event) => setForm("name", event.currentTarget.value)}
        />
        <Show
          when={!valid()}
          fallback={<p class="text-ui-xs text-foreground-subtle">{language.t("sidebar.library.renameHint")}</p>}
        >
          <p role="alert" class="text-ui-xs">
            {language.t("sidebar.library.invalidName")}
          </p>
        </Show>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="secondary" disabled={!valid() || form.saving || form.name === props.name}>
            {language.t("common.save")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
