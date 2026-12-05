import { Button } from "@novaway/ui/button"
import { useDialog } from "@novaway/ui/context/dialog"
import { Dialog } from "@novaway/ui/dialog"
import { TextField } from "@novaway/ui/text-field"
import { showToast } from "@novaway/ui/toast"
import { createStore } from "solid-js/store"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"

export function DialogEditGoal(props: {
  directory: string
  sessionID: string
  goalID: string
  title: string
  description: string
  successCriteria: string[]
  onSave: (value: { title: string; description: string; successCriteria: string[] }) => void
}) {
  const dialog = useDialog()
  const globalSync = useGlobalSync()
  const language = useLanguage()
  const [store, setStore] = createStore({
    title: props.title,
    description: props.description,
    successCriteria: props.successCriteria.join("\n"),
    saving: false,
  })

  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    const title = store.title.trim()
    if (!title || store.saving) return
    const value = {
      title,
      description: store.description.trim() || title,
      successCriteria: store.successCriteria
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean),
    }
    setStore("saving", true)
    const updated = await globalSync
      .sdkForDirectory(props.directory)
      .goal.updateGoal({
        sessionId: props.sessionID,
        goalId: props.goalID,
        ...value,
      })
      .then(() => true)
      .catch(() => false)
    setStore("saving", false)
    if (!updated) {
      showToast({ title: language.t("common.requestFailed") })
      return
    }
    props.onSave(value)
    dialog.close()
  }

  return (
    <Dialog
      title={language.t("prompt.goal.editTitle" as never)}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" form="edit-goal-form" variant="primary" disabled={store.saving || !store.title.trim()}>
            {store.saving ? language.t("common.saving" as never) : language.t("common.save" as never)}
          </Button>
        </>
      }
    >
      <form id="edit-goal-form" onSubmit={save} class="flex flex-col gap-4 p-6 pt-0" data-component="dialog-form">
        <TextField
          autofocus
          label={language.t("prompt.goal.editName" as never)}
          value={store.title}
          onChange={(value) => setStore("title", value)}
        />
        <label class="flex flex-col gap-1.5">
          <span class="text-12-medium text-foreground-subtle">
            {language.t("prompt.goal.editDescription" as never)}
          </span>
          <textarea
            class="min-h-28 resize-y rounded-md border border-border bg-background px-3 py-2 text-13-regular text-foreground outline-none focus:border-interactive-base"
            value={store.description}
            onInput={(event) => setStore("description", event.currentTarget.value)}
          />
        </label>
        <label class="flex flex-col gap-1.5">
          <span class="text-12-medium text-foreground-subtle">{language.t("prompt.goal.criteriaLabel" as never)}</span>
          <textarea
            class="min-h-20 resize-y rounded-md border border-border bg-background px-3 py-2 text-13-regular text-foreground outline-none focus:border-interactive-base"
            placeholder={language.t("prompt.goal.criteriaPlaceholder" as never)}
            value={store.successCriteria}
            onInput={(event) => setStore("successCriteria", event.currentTarget.value)}
          />
        </label>
      </form>
    </Dialog>
  )
}
