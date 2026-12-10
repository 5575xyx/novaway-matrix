import { createEffect, createMemo, createSignal, For, lazy, onCleanup, Show, Suspense, type Component } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { getFilename } from "@novaway/core/util/path"
import { base64Encode } from "@novaway/core/util/encode"
import { Icon } from "@novaway/ui/icon"
import { ContextMenu } from "@novaway/ui/context-menu"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { Popover } from "@novaway/ui/popover"
import { TooltipKeybind } from "@novaway/ui/tooltip"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useLayout, type LocalProject } from "@/context/layout"
import { useDialog } from "@novaway/ui/context/dialog"
import { decode64 } from "@/utils/base64"
import { Dialog } from "@novaway/ui/dialog"

const DialogCreateProject = lazy(() =>
  import("@/components/dialog-create-project").then((module) => ({ default: module.DialogCreateProject })),
)

const SWITCH_KEYBIND = "mod+shift+alt+o"

function projectLabel(project: LocalProject): string {
  return project.name || getFilename(project.worktree)
}

export const ProjectSwitcherChip: Component = () => {
  const layout = useLayout()
  const language = useLanguage()
  const platform = usePlatform()
  const command = useCommand()
  const params = useParams()
  const navigate = useNavigate()
  const dialog = useDialog()

  const currentDir = createMemo(() => (params.dir ? decode64(params.dir) : ""))
  const currentProject = createMemo(() => {
    const dir = currentDir()
    if (!dir) return undefined
    return layout.projects.all().find((project) => project.worktree === dir)
  })
  const chipLabel = createMemo(() =>
    currentProject() ? projectLabel(currentProject()!) : language.t("project.switch.none"),
  )
  const revealWorkspace = () => {
    const directory = currentDir()
    if (!directory) return
    if (platform.showItemInFolder) {
      void platform.showItemInFolder(directory).catch(() => {})
      return
    }
    if (platform.openPath) void platform.openPath(directory).catch(() => {})
  }

  const [search, setSearch] = createSignal("")
  let searchInputRef: HTMLInputElement | undefined

  const projects = createMemo(() => layout.projects.list())
  const filtered = createMemo(() => {
    const query = search().trim().toLowerCase()
    const list = projects()
    if (!query) return list
    return list.filter((project) => {
      const label = projectLabel(project).toLowerCase()
      return label.includes(query) || project.worktree.toLowerCase().includes(query)
    })
  })

  const isCurrent = (project: LocalProject) => {
    const dir = currentDir()
    if (!dir) return false
    return pathMatch(dir, project.worktree)
  }

  function pathMatch(a: string, b: string) {
    if (!a || !b) return false
    return a.replace(/[\\/]+$/, "") === b.replace(/[\\/]+$/, "")
  }

  function selectProject(project: LocalProject) {
    // 项目切换会卸载当前会话。右侧面板的宿主状态是全局持久化的，
    // 必须在导航前完整关闭，避免新项目恢复旧项目的文件树/文件标签。
    layout.sidePane.close()
    layout.projects.open(project.worktree)
    layout.projectPicker.hide()
    navigate(`/${base64Encode(project.worktree)}`)
  }

  function openCreateDialog() {
    layout.projectPicker.hide()
    void dialog.show(() => (
      <Suspense
        fallback={
          <Dialog title={language.t("command.project.create.dialog.title" as never)}>
            <div class="p-5 text-ui-caption text-foreground-subtle">{language.t("common.loading")}</div>
          </Dialog>
        }
      >
        <DialogCreateProject
          onCreate={(path) => {
            layout.sidePane.close()
            navigate(`/${base64Encode(path)}`)
          }}
        />
      </Suspense>
    ))
  }

  function leaveProject() {
    layout.sidePane.close()
    layout.projectPicker.hide()
    // 不指定工作区仍然要进入完整的全局聊天会话，而不是回到会被首页自动选中项目的根路由。
    navigate("/global-chat/session")
  }

  // Auto-focus search input when popover opens
  createEffect(() => {
    if (layout.projectPicker.open()) {
      queueMicrotask(() => {
        searchInputRef?.focus()
        searchInputRef?.select()
      })
    }
  })

  onCleanup(() => {
    if (layout.projectPicker.open()) layout.projectPicker.hide()
  })

  return (
    <ContextMenu>
      <ContextMenu.Trigger as="div" class="contents">
        <Popover
          open={layout.projectPicker.open()}
          onOpenChange={(open) => (open ? layout.projectPicker.show() : layout.projectPicker.hide())}
          placement="bottom-start"
          gutter={8}
          class="w-[340px] rounded-[14px] border border-border bg-popover p-0 shadow-[var(--shadow-md)] backdrop-blur-xl"
        >
          <TooltipKeybind
            placement="top"
            gutter={4}
            title={language.t("project.switch.tooltip")}
            keybind={command.keybind("project.switch") || SWITCH_KEYBIND}
            inactive={layout.projectPicker.open()}
          >
            <button
              type="button"
              data-component="project-switcher-chip"
              data-action="project-switcher-chip"
              data-state={layout.projectPicker.open() ? "open" : "closed"}
              aria-label={language.t("project.switch.tooltip")}
              aria-expanded={layout.projectPicker.open()}
              onClick={() => layout.projectPicker.toggle()}
              class="group flex h-7 min-w-0 max-w-[200px] items-center gap-1.5 rounded-[8px] px-2 text-13-regular text-foreground transition-colors hover:bg-hover data-[state=open]:bg-hover"
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
              }}
            >
              <Icon
                name={currentProject() ? "folder" : "folder-add-left"}
                size="small"
                class="shrink-0 text-foreground-subtle"
              />
              <span class="truncate text-13-medium text-foreground">{chipLabel()}</span>
              <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtlest" />
            </button>
          </TooltipKeybind>
          <div data-slot="popover-body" class="flex flex-col gap-1 p-2">
            <div class="flex items-center gap-2 rounded-[10px] bg-surface px-2 py-1.5">
              <Icon name="magnifying-glass" size="small" class="shrink-0 text-foreground-subtlest" />
              <input
                ref={(el) => {
                  searchInputRef = el
                }}
                type="text"
                value={search()}
                onInput={(event) => setSearch(event.currentTarget.value)}
                placeholder={language.t("project.switch.search")}
                class="flex-1 bg-transparent text-13-regular text-foreground placeholder:text-foreground-subtle outline-none"
                aria-label={language.t("project.switch.search")}
                data-action="project-switcher-search"
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    if (search()) {
                      event.preventDefault()
                      setSearch("")
                    } else {
                      event.preventDefault()
                      layout.projectPicker.hide()
                    }
                  } else if (event.key === "Enter") {
                    const list = filtered()
                    const first = list[0]
                    if (first) {
                      event.preventDefault()
                      selectProject(first)
                    }
                  }
                }}
              />
            </div>

            <div
              class="flex max-h-[280px] flex-col gap-0.5 overflow-y-auto no-scrollbar"
              data-slot="project-switcher-list"
            >
              <For
                each={filtered()}
                fallback={
                  <div class="px-3 py-6 text-center text-12-regular text-foreground-subtle">
                    {projects().length === 0
                      ? language.t("project.switch.empty")
                      : language.t("project.switch.noMatch")}
                  </div>
                }
              >
                {(project) => (
                  <button
                    type="button"
                    data-action="project-switcher-item"
                    data-project={base64Encode(project.worktree)}
                    onClick={() => selectProject(project)}
                    class="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-hover"
                  >
                    <Icon
                      name={isCurrent(project) ? "folder" : "folder"}
                      size="small"
                      class="shrink-0 text-foreground-subtle"
                    />
                    <div class="min-w-0 flex-1">
                      <div class="truncate text-13-medium text-foreground">{projectLabel(project)}</div>
                      <div class="truncate text-11-regular text-foreground-subtle">{project.worktree}</div>
                    </div>
                    <Show when={isCurrent(project)}>
                      <Icon name="check" size="small" class="shrink-0 text-icon-interactive-base" />
                    </Show>
                  </button>
                )}
              </For>
            </div>

            <div class="my-1 h-px bg-border" />

            <button
              type="button"
              data-action="project-switcher-create"
              onClick={openCreateDialog}
              class="flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-hover"
            >
              <Icon name="plus" size="small" class="shrink-0 text-foreground-subtle" />
              <span class="text-13-medium text-foreground">{language.t("project.switch.create")}</span>
            </button>

            <button
              type="button"
              data-action="project-switcher-leave"
              onClick={leaveProject}
              class="flex items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-hover"
            >
              <Icon name="close" size="small" class="shrink-0 text-foreground-subtle" />
              <span class="text-13-medium text-foreground">{language.t("project.switch.leave")}</span>
            </button>
          </div>
        </Popover>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{language.t("session.contextMenu.workspace")}</div>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => layout.projectPicker.show()}>
            <Icon name="folder" size="small" />
            {language.t("project.switch.tooltip")}
          </ContextMenu.Item>
          <Show when={currentDir()}>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              onSelect={() => {
                const directory = currentDir()
                if (directory) navigate(`/${base64Encode(directory)}/session`)
              }}
            >
              <Icon name="plus" size="small" />
              {language.t("session.contextMenu.newTask")}
            </ContextMenu.Item>
            <Show when={platform.showItemInFolder || platform.openPath}>
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={revealWorkspace}>
                <Icon name="folder" size="small" />
                {language.t("session.filePreview.revealInExplorer")}
              </ContextMenu.Item>
            </Show>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              onSelect={() => {
                const directory = currentDir()
                if (directory) void writeClipboard(directory)
              }}
            >
              <Icon name="copy" size="small" />
              {language.t("session.filePreview.copyAbsolutePath")}
            </ContextMenu.Item>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}
