import { Button } from "@novaway/ui/button"
import { useDialog } from "@novaway/ui/context/dialog"
import { Dialog } from "@novaway/ui/dialog"
import { List } from "@novaway/ui/list"
import { ProviderIcon } from "@novaway/ui/provider-icon"
import { Tag } from "@novaway/ui/tag"
import { Tooltip } from "@novaway/ui/tooltip"
import { type Component, Show } from "solid-js"
import { useLocal } from "@/context/local"
import { popularProviders, useProviders } from "@/hooks/use-providers"
import { modelIconId } from "@/utils/provider-icon"
import { ModelSummary, ModelTooltip } from "./model-tooltip"
import { useLanguage } from "@/context/language"

type ModelState = ReturnType<typeof useLocal>["model"]

export const DialogSelectModelUnpaid: Component<{ model?: ModelState }> = (props) => {
  const model = props.model ?? useLocal().model
  const dialog = useDialog()
  const providers = useProviders()
  const language = useLanguage()

  const connect = (provider: string) => {
    void import("./dialog-connect-provider").then((x) => {
      dialog.show(() => <x.DialogConnectProvider provider={provider} />)
    })
  }

  const all = () => {
    void import("./dialog-select-provider").then((x) => {
      dialog.show(() => <x.DialogSelectProvider />)
    })
  }

  return (
    <Dialog
      title={language.t("dialog.model.select.title")}
      class="wb-dialog model-picker overflow-y-auto [&_[data-slot=dialog-body]]:overflow-visible [&_[data-slot=dialog-body]]:flex-none"
    >
      <Show when={model.list().length > 0}>
        <div class="flex flex-col gap-3 px-2.5">
          <div class="text-14-medium text-foreground px-2.5">{language.t("dialog.model.unpaid.freeModels.title")}</div>
          <List
            class="[&_[data-slot=list-scroll]]:overflow-visible"
            search={
              model.list().length > 5
                ? { placeholder: language.t("dialog.model.search.placeholder"), autofocus: true }
                : false
            }
            filterKeys={["name", "id", "provider.name", "provider.id"]}
            items={model.list}
            current={model.current()}
            key={(x) => `${x.provider.id}:${x.id}`}
            itemWrapper={(item, node) => (
              <Tooltip
                class="w-full"
                placement="right-start"
                gutter={12}
                value={<ModelTooltip model={item} latest={item.latest} />}
              >
                {node}
              </Tooltip>
            )}
            onSelect={(x) => {
              model.set(x ? { modelID: x.id, providerID: x.provider.id } : undefined, {
                recent: true,
              })
              dialog.close()
            }}
          >
            {(i) => (
              <div class="min-w-0 flex-1 flex items-center gap-x-2.5">
                <ProviderIcon
                  id={modelIconId(i.provider.id, i.provider.name, i.id, i.name)}
                  brand
                  class="size-4 shrink-0"
                />
                <ModelSummary model={i} />
                <Show when={i.latest}>
                  <Tag>{language.t("model.tag.latest")}</Tag>
                </Show>
              </div>
            )}
          </List>
        </div>
      </Show>
      <div class="px-4 pb-4">
        <div class="model-provider-group">
          <div class="w-full flex flex-col items-start gap-4 px-1.5 pt-4 pb-4">
            <div class="px-2 text-14-medium text-foreground">{language.t("dialog.model.unpaid.addMore.title")}</div>
            <div class="w-full">
              <List
                class="w-full px-0"
                key={(x) => x?.id}
                items={providers.popular}
                activeIcon="plus-small"
                sortBy={(a, b) => {
                  if (popularProviders.includes(a.id) && popularProviders.includes(b.id))
                    return popularProviders.indexOf(a.id) - popularProviders.indexOf(b.id)
                  return a.name.localeCompare(b.name)
                }}
                onSelect={(x) => {
                  if (!x) return
                  connect(x.id)
                }}
              >
                {(i) => (
                  <div class="w-full flex items-center gap-x-3">
                    <ProviderIcon data-slot="list-item-extra-icon" id={i.id} brand />
                    <span>{i.name}</span>
                    <Show when={i.id === "anthropic"}>
                      <div class="text-14-regular text-foreground-subtle">
                        {language.t("dialog.provider.anthropic.note")}
                      </div>
                    </Show>
                  </div>
                )}
              </List>
              <Button
                variant="secondary"
                class="w-full justify-start px-[11px] py-3.5 gap-4.5 text-14-medium"
                icon="dot-grid"
                onClick={all}
              >
                {language.t("dialog.provider.viewAll")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </Dialog>
  )
}
