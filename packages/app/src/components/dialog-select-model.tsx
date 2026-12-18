import { Popover as Kobalte } from "@kobalte/core/popover"
import { Component, ComponentProps, createMemo, createSignal, JSX, Show, ValidComponent } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocal } from "@/context/local"
import { useModels } from "@/context/models"
import { useDialog } from "@novaway/ui/context/dialog"
import { popularProviders } from "@/hooks/use-providers"
import { Button } from "@novaway/ui/button"
import { Tag } from "@novaway/ui/tag"
import { ProviderIcon } from "@novaway/ui/provider-icon"
import { modelIconId } from "@/utils/provider-icon"
import { Icon } from "@novaway/ui/icon"
import { Dialog } from "@novaway/ui/dialog"
import { List } from "@novaway/ui/list"
import { Tooltip } from "@novaway/ui/tooltip"
import { ModelSummary, ModelTooltip } from "./model-tooltip"
import { useLanguage } from "@/context/language"
import { isAutoModel } from "@/utils/model"

type ModelState = ReturnType<typeof useLocal>["model"]
type ModelItem = ReturnType<ModelState["list"]>[number]
const modelKeyOf = (item: ModelItem) => `${item.provider.id}:${item.id}`

export const ModelList: Component<{
  provider?: string
  class?: string
  onSelect: () => void
  action?: JSX.Element
  model?: ModelState
  /** 覆盖当前选中项（按 providerID:modelID），配合 onChoose 可在不影响会话模型的情况下复用本列表。 */
  currentKey?: string
  filter?: (item: ModelItem) => boolean
  onChoose?: (item: ModelItem) => void
}> = (props) => {
  const model = props.model
  const modelsCtx = useModels()
  const language = useLanguage()

  // 设置面板挂在不含 LocalProvider 的层，所以这里不能默认取 useLocal()；
  // 没传 model 时直接读全局模型列表，选中态由 currentKey / onChoose 驱动。
  const all = createMemo(() => (model ? model.list() : modelsCtx.list()))
  const isVisible = (item: ModelItem) =>
    model
      ? model.visible({ modelID: item.id, providerID: item.provider.id })
      : modelsCtx.visible({ modelID: item.id, providerID: item.provider.id })

  const [capability, setCapability] = createSignal("all")
  const pinned = (item: ModelItem) => modelsCtx.favorites().has(modelKeyOf(item))
  const supports = (item: ModelItem) => {
    switch (capability()) {
      case "favorites":
        return pinned(item)
      case "reasoning":
        return !!item.capabilities?.reasoning
      case "image":
        return !!item.capabilities?.input?.image
      case "pdf":
        return !!item.capabilities?.input?.pdf
      default:
        return true
    }
  }
  const models = createMemo(() => {
    // Auto Mode ON 时，返回空列表（隐藏模型列表）
    if (modelsCtx.autoMode()) return []

    // Auto 关闭后，仅排除内置的 auto 条目，内置实时模型仍可选择。
    return all()
      .filter((m) => isVisible(m) && supports(m))
      .filter((m) => !isAutoModel(m.provider.id, m.id))
      .filter((m) => (props.provider ? m.provider.id === props.provider : true))
      .filter((m) => (props.filter ? props.filter(m) : true))
  })

  const recent = createMemo(
    () => new Map(modelsCtx.recent.list().map((item, index) => [item.providerID + ":" + item.modelID, index])),
  )
  const rank = (item: ModelItem) => (pinned(item) ? -1 : (recent().get(modelKeyOf(item)) ?? Number.MAX_SAFE_INTEGER))
  const current = createMemo(() => {
    const selected = model?.current()
    const key = props.currentKey ?? (selected && modelKeyOf(selected))
    return models().find((item) => modelKeyOf(item) === key)
  })

  return (
    <List
      class={`model-options flex-1 min-h-0 [&_[data-slot=list-scroll]]:flex-1 [&_[data-slot=list-scroll]]:min-h-0 ${props.class ?? ""}`}
      search={{
        placeholder: language.t("dialog.model.search.placeholder"),
        autofocus: true,
        action: (
          <>
            <select
              data-action="model-capability"
              class="max-w-[36%] shrink-0 truncate rounded-md bg-background px-1 py-1 text-12-regular"
              aria-label={language.t("model.summary.filter")}
              value={capability()}
              onChange={(event) => setCapability(event.currentTarget.value)}
            >
              <option value="all">{language.t("sidebar.filter.all")}</option>
              <option value="favorites">{language.t("model.summary.favorites")}</option>
              <option value="reasoning">{language.t("model.summary.reasoning")}</option>
              <option value="image">{language.t("model.input.image")}</option>
              <option value="pdf">PDF</option>
            </select>
            {props.action}
          </>
        ),
      }}
      emptyMessage={language.t("dialog.model.empty")}
      key={(x) => `${x.provider.id}:${x.id}`}
      items={models}
      current={current()}
      filterKeys={["provider.id", "provider.name", "name", "id"]}
      sortBy={(a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)}
      groupBy={(x) =>
        pinned(x)
          ? language.t("model.summary.favorites")
          : recent().has(modelKeyOf(x))
            ? language.t("model.summary.recent")
            : x.provider.name
      }
      sortGroupsBy={(a, b) => {
        const priority = rank(a.items[0]) - rank(b.items[0])
        if (priority) return priority
        const aProvider = a.items[0].provider.id
        const bProvider = b.items[0].provider.id
        if (popularProviders.includes(aProvider) && !popularProviders.includes(bProvider)) return -1
        if (!popularProviders.includes(aProvider) && popularProviders.includes(bProvider)) return 1
        return popularProviders.indexOf(aProvider) - popularProviders.indexOf(bProvider)
      }}
      itemWrapper={(item, node) => (
        <div class="flex w-full min-w-0 items-center gap-1">
          <Tooltip
            class="min-w-0 flex-1"
            placement="right-start"
            gutter={12}
            value={<ModelTooltip model={item} latest={item.latest} />}
          >
            {node}
          </Tooltip>
          <button
            type="button"
            data-action="favorite-model"
            class="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-hover aria-pressed:bg-surface-interactive-weak aria-pressed:text-interactive-base"
            aria-label={language.t("model.summary.favorite") + " " + item.name}
            title={language.t("model.summary.favorite")}
            aria-pressed={pinned(item)}
            onClick={() => modelsCtx.toggleFavorite({ providerID: item.provider.id, modelID: item.id })}
          >
            <Icon name="pin" size="small" />
          </button>
        </div>
      )}
      onSelect={(x) => {
        if (props.onChoose) {
          if (x) props.onChoose(x)
          props.onSelect()
          return
        }
        model?.set(x ? { modelID: x.id, providerID: x.provider.id } : undefined, {
          recent: true,
        })
        props.onSelect()
      }}
    >
      {(i) => (
        <div class="min-w-0 flex-1 flex items-center gap-x-2 text-13-regular">
          <ProviderIcon
            id={modelIconId(i.provider.id, i.provider.name, i.id, i.name)}
            colorId={modelIconId(i.provider.id, i.provider.name, i.id, i.name)}
            brand
            class="size-4 shrink-0 text-foreground-subtle"
          />
          <ModelSummary model={i} />
          <Show when={i.latest}>
            <Tag>{language.t("model.tag.latest")}</Tag>
          </Show>
        </div>
      )}
    </List>
  )
}

function AutoModelHint() {
  const language = useLanguage()
  return (
    <div class="model-auto-hint">
      <Icon name="autopilot" size="large" />
      <p>{language.t("dialog.model.autoHint")}</p>
    </div>
  )
}

type ModelSelectorTriggerProps = Omit<ComponentProps<typeof Kobalte.Trigger>, "as" | "ref">
type Dismiss = "escape" | "outside" | "select" | "manage" | "provider"

export function ModelSelectorPopover(props: {
  provider?: string
  model?: ModelState
  children?: JSX.Element
  triggerAs?: ValidComponent
  triggerProps?: ModelSelectorTriggerProps
  onClose?: (cause: "escape" | "select") => void
}) {
  const [store, setStore] = createStore<{
    open: boolean
    dismiss: Dismiss | null
  }>({
    open: false,
    dismiss: null,
  })
  const dialog = useDialog()
  const modelsCtx = useModels()

  // 思考强度已经移到工具栏的独立下拉（thinking-effort-popover），这里只保留模型列表。
  const close = (dismiss: Dismiss) => {
    setStore("dismiss", dismiss)
    setStore("open", false)
  }

  const handleConnectProvider = () => {
    close("provider")
    void import("./dialog-select-provider").then((x) => {
      dialog.show(() => <x.DialogSelectProvider />)
    })
  }
  const language = useLanguage()

  return (
    <Kobalte
      open={store.open}
      onOpenChange={(next) => {
        if (next) setStore("dismiss", null)
        setStore("open", next)
      }}
      modal={false}
      placement="top-start"
      gutter={4}
    >
      <Kobalte.Trigger as={props.triggerAs ?? "div"} {...props.triggerProps}>
        {props.children}
      </Kobalte.Trigger>
      <Kobalte.Portal>
        <Kobalte.Content
          class="model-picker model-popover flex flex-col border border-border bg-popover z-50 outline-none overflow-hidden"
          data-auto={modelsCtx.autoMode()}
          onEscapeKeyDown={(event) => {
            close("escape")
            event.preventDefault()
            event.stopPropagation()
          }}
          onPointerDownOutside={() => close("outside")}
          onFocusOutside={() => close("outside")}
          onCloseAutoFocus={(event) => {
            const dismiss = store.dismiss
            if (dismiss === "outside") event.preventDefault()
            if (dismiss === "escape" || dismiss === "select") {
              event.preventDefault()
              props.onClose?.(dismiss)
            }
            setStore("dismiss", null)
          }}
        >
          <Kobalte.Title class="sr-only">{language.t("dialog.model.select.title")}</Kobalte.Title>
          <Show when={!modelsCtx.autoMode()}>
            <ModelList provider={props.provider} model={props.model} onSelect={() => close("select")} class="p-1" />
            <div class="model-picker-footer">
              <Button
                variant="ghost"
                class="w-full justify-start gap-1.5 text-13-regular h-7"
                icon="plus-small"
                onClick={handleConnectProvider}
              >
                {language.t("dialog.model.add")}
              </Button>
            </div>
          </Show>
          <Show when={modelsCtx.autoMode()}>
            <AutoModelHint />
          </Show>
        </Kobalte.Content>
      </Kobalte.Portal>
    </Kobalte>
  )
}

export const DialogSelectModel: Component<{ provider?: string; model?: ModelState }> = (props) => {
  const dialog = useDialog()
  const modelsCtx = useModels()
  const language = useLanguage()

  const provider = () => {
    void import("./dialog-select-provider").then((x) => {
      dialog.show(() => <x.DialogSelectProvider />)
    })
  }

  return (
    <Dialog class="wb-dialog model-picker" title={language.t("dialog.model.select.title")}>
      <Show when={!modelsCtx.autoMode()}>
        <ModelList provider={props.provider} model={props.model} onSelect={() => dialog.close()} />
        <Button
          variant="ghost"
          class="ml-3 mt-3 mb-4 text-foreground self-start gap-1.5"
          icon="plus-small"
          onClick={provider}
        >
          {language.t("dialog.model.add")}
        </Button>
      </Show>
      <Show when={modelsCtx.autoMode()}>
        <AutoModelHint />
      </Show>
    </Dialog>
  )
}
