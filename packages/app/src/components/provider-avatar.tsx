import { Component, Show, createEffect, createSignal, onCleanup } from "solid-js"
import { ProviderIcon } from "@novaway/ui/provider-icon"
import { usePlatform } from "@/context/platform"
import { providerIconId } from "@/utils/provider-icon"

// A timeline owns one appearance subscription, regardless of how many rows
// enter or leave its viewport. Settings can switch the same view between providers.
export function useBuiltinIcon(enabled = () => true) {
  const platform = usePlatform()
  const [icon, setIcon] = createSignal<string>()
  createEffect(() => {
    if (platform.platform !== "desktop" || !enabled()) {
      setIcon(undefined)
      return
    }
    let stale = false
    const dispose = platform.onAppAppearanceChange?.((appearance) => {
      stale = true
      setIcon(appearance.iconData)
    })
    void platform.getAppAppearance?.().then((appearance) => {
      if (!stale) setIcon(appearance.iconData)
    }).catch(() => undefined)
    onCleanup(() => {
      stale = true
      dispose?.()
    })
  })
  return icon
}

/**
 * 供应商图标。
 *
 * 「内置」网关就是本产品自己，图标直接跟随「设置 → 应用图标与名称」里当前选择的
 * 应用图标（主进程按当前主题下发对应变体），换图标或切深浅色时同步变化；
 * web 端或取不到图标时回退到内置品牌标志。其他供应商仍按厂商解析品牌图标。
 */
export const ProviderAvatar: Component<{
  id: string
  name?: string
  brand?: boolean
  class?: string
}> = (props) => {
  const iconData = useBuiltinIcon(() => props.id === "builtin")

  return (
    <Show
      when={props.id === "builtin" ? iconData() : undefined}
      fallback={
        <ProviderIcon
          id={props.id === "builtin" ? "nova" : providerIconId(props.id, props.name)}
          colorId={props.id}
          brand={props.brand}
          class={props.class}
        />
      }
    >
      {(src) => <img src={src()} alt="" class={`object-contain ${props.class ?? ""}`} draggable={false} />}
    </Show>
  )
}
