import { MaterialsReview } from "./materials-space-review"
import type { RevisionSource } from "./materials-space-revision"
import { createSignal, Show } from "solid-js"
import { Button } from "@novaway/ui/button"
import { useLanguage } from "@/context/language"
import type { LocalCopy } from "./materials-space-copies"

export function MaterialsAssist(props: {
  copy: LocalCopy
  current: () => RevisionSource
  onReplace: (next: RevisionSource, previous: RevisionSource) => void
  disabled: boolean
  onContinue: (instruction: string) => void
}) {
  const language = useLanguage()
  const suggestion = language.t(
    props.copy.document?.template === "todo"
      ? "sidebar.library.suggestTodo"
      : /[.](csv|xlsx)$/i.test(props.copy.name)
        ? "sidebar.library.suggestSheet"
        : /[.]pptx$/i.test(props.copy.name)
          ? "sidebar.library.suggestSlides"
          : "sidebar.library.suggestDoc",
  )
  const [review, setReview] = createSignal<RevisionSource>()
  const [instruction, setInstruction] = createSignal("")
  return (
    <>
      <Show when={review()} keyed>
        {(source) => (
          <MaterialsReview
            source={source}
            instruction={instruction()}
            current={props.current}
            close={() => setReview(undefined)}
            replace={props.onReplace}
          />
        )}
      </Show>
      <form
        class="lib-assist"
        onSubmit={(e) => {
          e.preventDefault()
          if (!props.disabled && instruction().trim()) props.onContinue(instruction().trim())
        }}
      >
        <input
          aria-label={language.t("sidebar.library.ask")}
          placeholder={language.t("sidebar.library.ask")}
          value={instruction()}
          onInput={(e) => setInstruction(e.currentTarget.value)}
          onKeyDown={(e) => {
            e.stopPropagation()
          }}
        />
        <div class="flex gap-1">
          <Button
            type="button"
            data-revise
            disabled={props.disabled || !instruction().trim()}
            onClick={() => setReview(props.current())}
          >
            {language.t("sidebar.library.revision")}
          </Button>
          <Button type="submit" variant="primary" disabled={props.disabled || !instruction().trim()}>
            {language.t("sidebar.library.continue")}
          </Button>
        </div>
        <button
          class="lib-suggestion truncate"
          type="button"
          title={suggestion}
          onClick={(e) => {
            setInstruction(suggestion)
            e.currentTarget.form?.querySelector("input")?.focus()
          }}
        >
          {suggestion}
        </button>
        <small>{language.t("sidebar.library.draft")}</small>
      </form>
    </>
  )
}
