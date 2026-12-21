/**
 * 文件预览统一外壳。
 *
 * 普通文件使用一行紧凑头部；代码文件通过 `mode="code"` 使用编辑器式头部，
 * 不再显示「视图 / 编辑」这类与代码编辑无关的入口。高频动作直接摆在手上，
 * 低频动作按类型收进一个菜单。窄面板下优先保留文件名，工具放不下时整组换行。
 */
import { createMemo, createSignal, For, Show } from "solid-js"
import { Popover } from "@novaway/ui/popover"
import FileTree from "@/components/file-tree"
import { useFile } from "@/context/file"
import { useSDK } from "@/context/sdk"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Icon, type IconProps } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { getDirectory, getFilename } from "@novaway/core/util/path"
import type { SessionDiffStyle } from "@/context/session-diff"
import { useLanguage } from "@/context/language"
import { PREVIEW_ACTIVE_CLASS } from "./office-ribbon"

export type FilePreviewSaveStatus = "saved" | "dirty" | "saving" | "error"

export type PreviewMenuItem = {
  id: string
  label: string
  onSelect: () => void
  checked?: boolean
  disabled?: boolean
  /** 右侧的快捷键 / 补充说明，例如 ⌘F。 */
  hint?: string
  /** 内置图标名（资源管理器、终端这类系统动作）。 */
  icon?: IconProps["name"]
  /** 真实应用图标的 dataURL（本机编辑器 / Office 应用），优先于 icon。 */
  iconSrc?: string
  /** 在该条目前画一条分隔线（应用列表与系统动作之间）。 */
  divider?: "before"
}

export type PreviewMenuGroup = {
  label?: string
  nested?: boolean
  items: PreviewMenuItem[]
}

export type FilePreviewHeaderProps = {
  onBrowse?: (path: string) => void
  path: string
  saveStatus: FilePreviewSaveStatus
  editing: boolean
  canEdit: boolean
  /** 编辑按钮文案：文档是「编辑」，PDF 这类是「工具」。 */
  editLabel?: string
  onToggleEditing: () => void
  diffToggle?: { target: SessionDiffStyle; select: (style: SessionDiffStyle) => void }
  onFind?: () => void
  /** 撤销 / 重做：由宿主路由到当前文件真正在用的那条历史栈。 */
  onUndo?: () => void
  onRedo?: () => void
  canUndo?: boolean
  canRedo?: boolean
  /** 宿主历史里下一步叫什么（「撤销：改成标题」），放在悬停提示里。 */
  undoLabel?: string
  redoLabel?: string
  /** 保存：唯一的写盘按钮，脏了才亮，⌘/Ctrl+S 走同一个函数。 */
  onSave?: () => void
  /** 用本机默认关联应用打开文件。 */
  onOpenNative?: () => void
  openNativeLabel?: string
  openNativeMenu?: PreviewMenuItem[]
  /** 「视图▾」下拉：预览/源码/表格这类互斥切换，不用二次展开「⋯」。 */
  viewMenu?: PreviewMenuItem[]
  /** 「⋯」菜单：空分组会被跳过。 */
  menu: PreviewMenuGroup[]
  /** 文件名旁边的小徽标，例如「改动」「只读」。 */
  badge?: string
  /** 代码文件使用编辑器专用头部：不显示通用的「视图 / 编辑」入口。 */
  mode?: "default" | "code"
  /** 代码编辑器右侧显示的语言标识，例如 TypeScript。 */
  languageLabel?: string
  /** 内嵌文件树右栏的开关：宿主提供时才渲染按钮。 */
  treeOpen?: boolean
  onToggleTree?: () => void
  /** HTML 文件：文件名旁的地球图标直接变成「在浏览器中预览」按钮，不用翻「⋯」。 */
  onPreviewInBrowser?: () => void
}

function iconOf(path: string) {
  const lower = path.toLowerCase()
  if (/\.(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/.test(lower)) return "lu-image"
  if (/\.(xlsx?|xlsm|xltx|xltm|csv)$/.test(lower)) return "lu-table"
  if (/\.(pptx?|pptm|potx|potm|ppsx|ppsm|odp)$/.test(lower)) return "lu-presentation"
  if (/\.(md|markdown|mdx)$/.test(lower)) return "lu-file-text"
  if (/\.(html?|xhtml|shtml)$/.test(lower)) return "lu-globe"
  if (/\.(tsx?|jsx?|mjs|cjs|jsonc?|css|scss|less|py|rs|go|java|c|cpp|h|hpp|sh|ya?ml|toml)$/.test(lower))
    return "code-lines"
  return "lu-file-text"
}

function FileBreadcrumbs(props: { path: string; browse: (path: string) => void }) {
  const sdk = useSDK()
  const file = useFile()
  const [open, setOpen] = createSignal<number>()
  const parts = createMemo(() => [getFilename(sdk.directory) || "/", ...props.path.split(/[\\/]/)])
  return (
    <div class="min-w-0 overflow-x-auto no-scrollbar" dir="rtl">
      <div data-slot="file-breadcrumbs" dir="ltr">
        <For each={parts()}>
          {(name, index) => {
            const parent = () => parts().slice(1, Math.max(1, index())).join("/")
            const selected = () =>
              parts()
                .slice(1, index() + 1)
                .join("/")
            return (
              <>
                <Show when={index()}>
                  <span aria-hidden="true">/</span>
                </Show>
                <Popover
                  triggerAs="button"
                  triggerProps={{ type: "button", title: selected() || sdk.directory }}
                  trigger={name}
                  placement="bottom-start"
                  open={open() === index()}
                  onOpenChange={(next) => {
                    setOpen(next ? index() : undefined)
                    if (next && index() && index() < parts().length - 1) file.tree.expand(selected())
                  }}
                  style={{ width: "min(380px, 90vw)" }}
                >
                  <Show when={open() === index()}>
                    <div class="max-h-[min(45vh,320px)] overflow-auto p-1">
                      <FileTree
                        path={parent()}
                        active={selected()}
                        onFileClick={(node) => {
                          setOpen(undefined)
                          props.browse(node.path)
                        }}
                      />
                    </div>
                  </Show>
                </Popover>
              </>
            )
          }}
        </For>
      </div>
    </div>
  )
}

export function FilePreviewHeader(props: FilePreviewHeaderProps) {
  const language = useLanguage()
  const filename = () => getFilename(props.path)
  // 已保存不必提示，只有本地的状态偏离磁盘时才占用这一行。
  const status = () => {
    if (props.saveStatus === "dirty") return language.t("common.unsaved")
    if (props.saveStatus === "saving") return language.t("common.saving")
    if (props.saveStatus === "error") return language.t("common.saveFailed")
    return undefined
  }
  const groups = () => props.menu.filter((group) => group.items.length > 0)
  const views = () => props.viewMenu ?? []
  const defaultNativeItem = () => props.openNativeMenu?.find((item) => item.id === "default")
  const dirty = () => props.saveStatus === "dirty" || props.saveStatus === "error"

  return (
    <div
      class="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-b px-2.5 py-1"
      data-print-hide
      data-component="file-preview-header"
      data-save-state={props.saveStatus}
      data-editor-mode={props.mode ?? "default"}
    >
      {/* 文件树开关放在最左：树展开时它贴着树与预览的分界，收起后仍留在同一位置，
          不会跟着右侧动作区一起漂走。 */}
      <Show when={props.onToggleTree}>
        <IconButton
          icon="tree-structure"
          variant="ghost"
          size="small"
          data-action="file-preview-toggle-tree"
          aria-pressed={!!props.treeOpen}
          classList={{
            "-ml-1 shrink-0": true,
            "text-interactive-base": !!props.treeOpen,
            "text-foreground-subtle": !props.treeOpen,
          }}
          aria-label={props.treeOpen ? language.t("sidePane.tree.hide") : language.t("sidePane.tree.show")}
          title={props.treeOpen ? language.t("sidePane.tree.hide") : language.t("sidePane.tree.show")}
          onClick={() => props.onToggleTree?.()}
        />
      </Show>
      <div data-slot="preview-identity" class="flex min-w-0 items-center gap-1.5">
        {props.onPreviewInBrowser ? (
          <IconButton
            icon={iconOf(props.path)}
            variant="ghost"
            size="small"
            data-action="file-preview-open-browser"
            class="-ml-1 shrink-0 text-foreground-subtle hover:text-interactive-base"
            aria-label={language.t("session.filePreview.previewInBrowser")}
            title={language.t("session.filePreview.previewInBrowser")}
            onClick={() => props.onPreviewInBrowser?.()}
          />
        ) : (
          <Icon name={iconOf(props.path)} size="small" class="shrink-0 text-foreground-subtlest" />
        )}
        <div data-slot="preview-path" class="min-w-0" title={props.path}>
          <Show
            when={!/^(?:[\\/]|[A-Za-z]:|\.\.[\\/])/.test(props.path) && props.onBrowse}
            fallback={
              <>
                <div class="truncate text-ui-sm font-medium text-foreground">{filename()}</div>
                <Show when={/[\\/]/.test(props.path)}>
                  <div data-slot="preview-directory" class="truncate" dir="rtl">
                    <bdi dir="ltr">{getDirectory(props.path)}</bdi>
                  </div>
                </Show>
              </>
            }
          >
            {(browse) => <FileBreadcrumbs path={props.path} browse={browse()} />}
          </Show>
        </div>
        <Show when={props.mode === "code" && props.languageLabel}>
          <span data-slot="preview-language" class="shrink-0 font-mono">
            {props.languageLabel}
          </span>
        </Show>
        <Show when={props.badge}>
          <span data-slot="preview-badge" class="shrink-0 text-ui-xs text-foreground-subtle">
            {props.badge}
          </span>
        </Show>
        <Show when={status()}>
          <span
            role="status"
            class="shrink-0 text-ui-xs"
            classList={{
              "text-foreground-subtle": props.saveStatus === "dirty",
              "text-interactive-base": props.saveStatus === "saving",
              "text-critical-base": props.saveStatus === "error",
            }}
          >
            {status()}
          </span>
        </Show>
      </div>

      <div data-slot="preview-actions" class="ml-auto flex max-w-full flex-wrap items-center justify-end gap-0.5">
        <Show when={props.onUndo && props.canUndo}>
          <IconButton
            icon="lu-undo"
            variant="ghost"
            size="small"
            disabled={!props.canUndo}
            class="shrink-0 text-foreground-subtle"
            aria-label={language.t("session.filePreview.undo")}
            title={
              props.undoLabel
                ? language.t("session.filePreview.undoNamed", { label: props.undoLabel })
                : `${language.t("session.filePreview.undo")} (Ctrl+Z)`
            }
            onClick={() => props.onUndo?.()}
          />
        </Show>
        <Show when={props.onRedo && props.canRedo}>
          <IconButton
            icon="lu-redo"
            variant="ghost"
            size="small"
            disabled={!props.canRedo}
            class="shrink-0 text-foreground-subtle"
            aria-label={language.t("session.filePreview.redo")}
            title={
              props.redoLabel
                ? language.t("session.filePreview.redoNamed", { label: props.redoLabel })
                : `${language.t("session.filePreview.redo")} (Ctrl+Shift+Z)`
            }
            onClick={() => props.onRedo?.()}
          />
        </Show>
        <Show when={props.onSave && (dirty() || props.saveStatus === "saving")}>
          <IconButton
            data-action="file-preview-save"
            icon="lu-save"
            variant="ghost"
            size="small"
            disabled={!dirty() || props.saveStatus === "saving"}
            classList={{
              "shrink-0": true,
              "text-interactive-base": dirty(),
              "text-foreground-subtle": !dirty(),
            }}
            aria-label={language.t("common.save")}
            title={`${language.t("common.save")} (Ctrl+S)`}
            onClick={() => props.onSave?.()}
          />
        </Show>
        <Show when={props.onOpenNative || (props.openNativeMenu?.length ?? 0) > 0}>
          <div class="flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-border bg-surface">
            <Show when={props.onOpenNative}>
              <button
                type="button"
                data-action="file-preview-open-native"
                class="flex h-full w-6 items-center justify-center text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                aria-label={props.openNativeLabel ?? "用默认应用打开"}
                title={props.openNativeLabel ?? "用默认应用打开"}
                onClick={() => props.onOpenNative?.()}
              >
                <MenuItemIcon
                  item={
                    defaultNativeItem() ?? {
                      id: "default",
                      label: props.openNativeLabel ?? "用默认应用打开",
                      icon: "lu-arrow-up-right",
                      onSelect: () => {},
                    }
                  }
                />
              </button>
            </Show>
            <DropdownMenu gutter={4} placement="bottom-end">
              <DropdownMenu.Trigger
                as={IconButton}
                icon="chevron-down"
                variant="ghost"
                size="small"
                class="h-full w-6 shrink-0 rounded-none text-foreground-subtlest"
                aria-label={language.t("session.filePreview.openWith")}
                title={language.t("session.filePreview.openWith")}
              />
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="max-h-[70vh] overflow-y-auto" style={{ "min-width": "230px" }}>
                  <For each={props.openNativeMenu ?? []}>
                    {(item) => (
                      <>
                        <Show when={item.divider === "before"}>
                          <DropdownMenu.Separator />
                        </Show>
                        <DropdownMenu.Item disabled={item.disabled} onSelect={item.onSelect}>
                          <DropdownMenu.ItemLabel class="flex items-center gap-2">
                            <MenuItemIcon item={item} />
                            <span class="min-w-0 flex-1 truncate">{item.label}</span>
                            <Show when={item.checked}>
                              <Icon name="check-small" size="small" class="shrink-0 text-interactive-base" />
                            </Show>
                          </DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                      </>
                    )}
                  </For>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
          </div>
        </Show>
        <Show when={props.diffToggle}>
          {(toggle) => {
            const label = () =>
              [language.t("session.review.diffStyle.toggle"), language.t(`session.review.diffStyle.${toggle().target}`)].join(" · ")
            return (
              <IconButton
                icon="split-panes"
                variant="ghost"
                size="small"
                class="shrink-0 text-foreground-subtle"
                classList={{ "rotate-90": toggle().target === "unified" }}
                aria-label={label()}
                title={label()}
                onClick={() => toggle().select(toggle().target)}
              />
            )
          }}
        </Show>
        <Show when={props.onFind}>
          <IconButton
            icon="magnifying-glass"
            variant="ghost"
            size="small"
            class="shrink-0 text-foreground-subtle"
            aria-label={language.t("session.filePreview.find")}
            title={language.t("session.filePreview.findTitle")}
            onClick={() => props.onFind?.()}
          />
        </Show>
        <Show when={props.mode !== "code" && views().length > 1}>
          <DropdownMenu gutter={4} placement="bottom-end">
            <DropdownMenu.Trigger
              as={IconButton}
              icon="lu-eye"
              variant="ghost"
              size="small"
              class="shrink-0 text-foreground-subtle"
              aria-label={language.t("session.filePreview.group.view")}
              title={language.t("session.filePreview.group.view")}
            />
            <DropdownMenu.Portal>
              <DropdownMenu.Content style={{ "min-width": "180px" }}>
                <MenuItems items={views()} />
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </Show>
        <Show when={props.mode !== "code" && props.canEdit}>
          <button
            type="button"
            data-action="file-preview-toggle-edit"
            aria-pressed={props.editing}
            class="flex h-6 items-center gap-1 rounded-md border px-2 text-ui-xs transition-colors"
            classList={{
              "border-border bg-background text-foreground hover:bg-hover": !props.editing,
              [PREVIEW_ACTIVE_CLASS]: props.editing,
            }}
            onClick={() => props.onToggleEditing()}
          >
            <Icon name={props.editing ? "check-small" : "pencil-line"} size="small" class="shrink-0" />
            {props.editing ? language.t("common.done") : (props.editLabel ?? language.t("common.edit"))}
          </button>
        </Show>
        <Show when={groups().length > 0}>
          <DropdownMenu gutter={4} placement="bottom-end">
            <DropdownMenu.Trigger
              as={IconButton}
              data-action="file-more"
              icon="dot-grid"
              variant="ghost"
              size="small"
              class="shrink-0 text-foreground-subtle"
              aria-label={language.t("common.moreOptions")}
              title={language.t("common.moreOptions")}
            />
            <DropdownMenu.Portal>
              <DropdownMenu.Content class="max-h-[70vh] overflow-y-auto" style={{ "min-width": "220px" }}>
                <For each={groups()}>
                  {(group, index) => (
                    <>
                      <Show
                        when={group.nested}
                        fallback={
                          <>
                            <Show when={index() > 0}>
                              <DropdownMenu.Separator />
                            </Show>
                            <DropdownMenu.Group>
                              <Show when={group.label}>
                                <DropdownMenu.GroupLabel>{group.label}</DropdownMenu.GroupLabel>
                              </Show>
                              <MenuItems items={group.items} />
                            </DropdownMenu.Group>
                          </>
                        }
                      >
                        <DropdownMenu.Sub>
                          <DropdownMenu.SubTrigger>
                            <span>{group.label}</span>
                            <Icon name="chevron-right" size="small" class="ml-auto text-foreground-subtlest" />
                          </DropdownMenu.SubTrigger>
                          <DropdownMenu.Portal>
                            <DropdownMenu.SubContent
                              class="max-h-[70vh] overflow-y-auto"
                              style={{ "min-width": "210px" }}
                            >
                              <MenuItems items={group.items} />
                            </DropdownMenu.SubContent>
                          </DropdownMenu.Portal>
                        </DropdownMenu.Sub>
                      </Show>
                    </>
                  )}
                </For>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </Show>
      </div>
    </div>
  )
}

/** 菜单条目左侧的图标位：真实应用图标（dataURL）优先，其次内置图标，再次是选中勾。 */
function MenuItemIcon(props: { item: PreviewMenuItem }) {
  return (
    <span class="flex w-4 shrink-0 items-center justify-center">
      <Show
        when={props.item.iconSrc}
        fallback={
          <Show
            when={props.item.icon}
            fallback={<span class="text-ui-xs text-foreground">{props.item.checked ? "✓" : ""}</span>}
          >
            <Icon name={props.item.icon!} size="small" class="text-foreground-subtle" />
          </Show>
        }
      >
        <img src={props.item.iconSrc} alt="" class="size-4 shrink-0 object-contain" draggable={false} />
      </Show>
    </span>
  )
}

/** 「视图▾」与「⋯」共用同一套条目渲染：选中勾、快捷键提示只在这里定义一次。 */
function MenuItems(props: { items: PreviewMenuItem[] }) {
  return (
    <For each={props.items}>
      {(item) => (
        <DropdownMenu.Item disabled={item.disabled} onSelect={item.onSelect}>
          <DropdownMenu.ItemLabel class="flex items-center gap-2">
            <MenuItemIcon item={item} />
            <span class="min-w-0 flex-1 truncate">{item.label}</span>
            <Show when={item.hint}>
              <span class="shrink-0 text-ui-xs text-foreground-subtlest">{item.hint}</span>
            </Show>
          </DropdownMenu.ItemLabel>
        </DropdownMenu.Item>
      )}
    </For>
  )
}
