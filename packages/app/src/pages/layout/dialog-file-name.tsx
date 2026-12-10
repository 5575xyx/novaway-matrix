import { createSignal } from "solid-js"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { TextField } from "@novaway/ui/text-field"
import { useDialog } from "@novaway/ui/context/dialog"
import { showToast } from "@novaway/ui/toast"
import { useLanguage } from "@/context/language"

export function DialogFileName(props: {
  title: string
  label: string
  initial?: string
  submitText: string
  onSubmit: (name: string) => Promise<void>
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const [value, setValue] = createSignal(props.initial ?? "")
  const [error, setError] = createSignal("")
  const [busy, setBusy] = createSignal(false)

  const submit = async (event: SubmitEvent) => {
    event.preventDefault()
    if (busy()) return
    const name = value().trim()
    if (!name || name === "." || name === ".." || /[\\/\0]/.test(name)) {
      setError(language.t("fileTree.name.invalid"))
      return
    }
    setBusy(true)
    setError("")
    try {
      await props.onSubmit(name)
      dialog.close()
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      showToast({ variant: "error", title: language.t("common.requestFailed"), description: message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={props.title}
      fit
      footer={
        <>
          <Button variant="ghost" size="large" disabled={busy()} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" form="file-name-form" variant="primary" size="large" disabled={busy()}>
            {props.submitText}
          </Button>
        </>
      }
    >
      <form id="file-name-form" onSubmit={submit} class="px-6 pb-4" data-component="dialog-form">
        <TextField autofocus label={props.label} value={value()} onChange={setValue} error={error()} />
      </form>
    </Dialog>
  )
}
