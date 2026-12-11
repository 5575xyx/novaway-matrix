import { createStore } from "solid-js/store"
import { Show } from "solid-js"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { useDialog } from "@novaway/ui/context/dialog"
import { useLanguage } from "@/context/language"

export function DialogSessionAction(props: {
  action: "archive" | "delete"
  count: number
  name?: string
  run: () => Promise<number>
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const [state, setState] = createStore({ pending: false, failed: 0 })
  const action = () => language.t(props.action === "archive" ? "common.archive" : "common.delete")
  const confirm = async () => {
    if (state.pending || state.failed) return
    const dialogID = dialog.active?.id
    setState("pending", true)
    const failed = await props.run().catch(() => props.count)
    setState({ pending: false, failed })
    if (!failed && dialog.active?.id === dialogID) dialog.close()
  }
  return (
    <Dialog
      title={action()}
      fit
      variant={props.action === "delete" ? "danger" : "default"}
      footer={
        <>
          <Button variant="ghost" size="large" disabled={state.pending} onClick={() => dialog.close()}>
            {language.t(state.failed ? "common.close" : "common.cancel")}
          </Button>
          <Button
            variant={props.action === "delete" ? "destructive" : "primary"}
            size="large"
            disabled={state.pending || state.failed > 0}
            onClick={() => void confirm()}
          >
            {action()}
          </Button>
        </>
      }
    >
      <p class="break-words px-6 pb-4 text-14-regular text-foreground">
        {props.name
          ? language.t(props.action === "archive" ? "session.archive.confirm" : "session.delete.confirm", {
              name: props.name,
            })
          : language.t("session.batch.confirm", { action: action(), count: props.count })}{" "}
        {language.t(props.action === "archive" ? "session.archive.note" : "session.delete.note")}
      </p>
      <Show when={state.failed}>
        <p role="alert" class="px-6 pb-4 text-14-regular text-foreground">
          {language.t("session.batch.failed", { count: state.failed })}
        </p>
      </Show>
    </Dialog>
  )
}
