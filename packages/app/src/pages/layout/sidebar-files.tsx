import { For, Show, batch, createMemo, createSignal } from "solid-js"
import { hijackLiveFollow } from "@/pages/session/live-follow"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { encodeFilePath } from "@/context/file/path"
import * as RecentFiles from "@/context/file/recent-files"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { requestPreviewOpenMode } from "@/pages/session/editor-memory"
import { isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import { createWorkspaceFiles } from "./workspace-files-store"

/**
 * 左侧「文件」视图：最近打开 + 变更文件列表。
 *
 * 整棵文件树已经搬到右侧面板，
 * 左栏只留"我改了哪些文件"这种一眼能看完的清单，头部按钮负责打开右侧树。
 */
export function SidebarFiles(props: { directory: string; sessionKey: () => string; active?: () => boolean }) {
  const language = useLanguage()
  const layout = useLayout()
  const files = createWorkspaceFiles(() => props.directory, { active: props.active, changesOnly: true })
  const recent = () => RecentFiles.recent(props.directory)
  const [showRecent, setShowRecent] = createSignal(true)

  const [query, setQuery] = createSignal("")
  const matches = createMemo(() => {
    const term = query().trim().toLowerCase().replaceAll("\\", "/")
    return term
      ? files.changedEntries().filter((entry) => entry.path.toLowerCase().includes(term))
      : files.changedEntries()
  })
  const marks = { added: "A", modified: "M", deleted: "D", renamed: "R", unmerged: "U", untracked: "?" }

  const tabs = layout.tabs(props.sessionKey)
  const openFile = (path: string, mode: "diff" | "file") => {
    batch(() => {
      hijackLiveFollow()
      requestPreviewOpenMode(props.directory, path, mode)
      void tabs.open(`file://${encodeFilePath(path)}`)
      layout.sidePane.add(isOfficePreviewPath(path) ? "office" : "preview")
    })
  }

  const openTree = () => {
    // 树嵌在「工作区文件」面板里：展开右栏并确保预览标签在前。
    hijackLiveFollow()
    layout.sidePane.setTree(true)
    layout.sidePane.add("preview")
    layout.sidePane.open()
  }

  return (
    <div data-component="sidebar-files" class="flex size-full min-h-0 flex-col">
      <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-2">
        <span class="flex-1 text-ui-caption text-foreground">{language.t("sidebar.tree.title")}</span>
        <IconButton
          icon="tree-structure"
          size="small"
          variant="ghost"
          data-action="sidebar-open-file-tree"
          title={language.t("sidebar.tree.openInPane")}
          aria-label={language.t("sidebar.tree.openInPane")}
          onClick={openTree}
        />
        <IconButton
          icon="refresh"
          size="small"
          variant="ghost"
          title={language.t("git.refresh")}
          aria-label={language.t("git.refresh")}
          onClick={() => files.refresh()}
        />
      </div>
      {/* 最近打开：只读路径不读内容，点一条按标签页打开。 */}
      <section data-slot="recent-files">
        <div class="shrink-0 border-b border-border">
          <div class="flex h-7 w-full items-center gap-1 px-2 text-ui-caption text-foreground-subtle">
            <button
              type="button"
              data-action="sidebar-recent-toggle"
              aria-expanded={showRecent()}
              class="flex min-w-0 flex-1 items-center gap-1 text-left transition-colors hover:text-foreground"
              onClick={() => setShowRecent(!showRecent())}
            >
              <Icon name={showRecent() ? "chevron-down" : "chevron-right"} size="small" class="shrink-0" />
              <span class="truncate">{language.t("sidebar.tree.recent")}</span>
            </button>
            <Show when={recent().length > 0}>
              <button
                type="button"
                data-action="sidebar-recent-clear"
                class="shrink-0 rounded px-1 py-0.5 text-ui-xs text-foreground-subtlest transition-colors hover:bg-hover hover:text-foreground"
                title={language.t("sidebar.tree.recentClear")}
                onClick={() => {
                  for (const item of recent()) RecentFiles.forgetRecent(props.directory, item)
                }}
              >
                {language.t("sidebar.tree.recentClear")}
              </button>
            </Show>
          </div>
          <Show when={showRecent()}>
            <Show
              when={recent().length > 0}
              fallback={
                <div class="px-6 pb-2 text-ui-xs text-foreground-subtle">{language.t("sidebar.tree.recentEmpty")}</div>
              }
            >
              <div class="max-h-[22dvh] overflow-y-auto pb-1">
                <For each={recent().slice(0, 10)}>
                  {(recentPath) => (
                    <button
                      type="button"
                      data-action="sidebar-recent-open"
                      data-path={recentPath}
                      class="flex w-full items-center gap-1.5 px-6 py-0.5 text-left text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                      title={recentPath}
                      onClick={() => openFile(recentPath, "file")}
                    >
                      <FileIcon node={{ path: recentPath, type: "file" }} class="size-3.5 shrink-0" />
                      <span class="min-w-0 truncate">{recentPath}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </Show>
        </div>
      </section>
      <div data-slot="changed-files-header" class="flex shrink-0 items-center gap-2">
        <span class="flex-1 truncate">{language.t("sidebar.tree.changed")}</span>
        <span data-slot="changed-files-count">
          {query().trim()
            ? matches().length + " / " + files.changedEntries().length
            : language.t("sidebar.tree.changes", { count: files.changedEntries().length })}
        </span>
      </div>
      <Show when={files.changedEntries().length > 0 || !!query()}>
        <label data-slot="changes-search">
          <Icon name="magnifying-glass" size="small" />
          <input
            type="search"
            value={query()}
            placeholder={language.t("sidebar.tree.search")}
            aria-label={language.t("sidebar.tree.search")}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.isComposing) return
              event.stopPropagation()
              setQuery("")
            }}
          />
        </label>
      </Show>
      <div class="min-h-0 flex-1 overflow-y-auto px-1 py-1">
        <Show
          when={matches().length > 0}
          fallback={
            <div class="px-3 py-4 text-ui-xs text-foreground-subtle">
              {query().trim()
                ? language.t("sidebar.tree.noSearchResults")
                : !props.directory
                  ? language.t("sidebar.tree.empty")
                  : language.t("sidebar.tree.noChanges")}
            </div>
          }
        >
          <For each={matches()}>
            {(entry) => {
              const path = entry.path.replace(/\/+$/, "")
              const status = () => files.statusByPath().get(path)
              const description = () => {
                const current = status()
                if (current) return language.t(`git.status.${current}`)
              }
              const parent = path.slice(0, path.lastIndexOf("/") + 1)
              const name = entry.name || path.slice(parent.length)
              return (
                <button
                  type="button"
                  data-slot="sidebar-change-row"
                  data-action="sidebar-change-open"
                  data-path={entry.path}
                  class="flex w-full items-center gap-1.5 rounded-md text-left text-ui-caption text-foreground transition-colors hover:bg-hover"
                  title={[entry.path, description()].filter(Boolean).join("\n")}
                  aria-label={[entry.path, description()].filter(Boolean).join(", ")}
                  onClick={() => openFile(entry.path, "diff")}
                >
                  <FileIcon
                    node={{ path, type: entry.path.endsWith("/") ? "directory" : "file" }}
                    class="size-4 shrink-0 text-foreground-subtlest"
                  />
                  <span data-slot="changed-file-name" class="min-w-0 flex-1 truncate">
                    {name}
                  </span>
                  <Show when={parent}>
                    <span data-slot="change-parent" dir="rtl" class="truncate">
                      <bdi>{parent.slice(0, -1)}</bdi>
                    </span>
                  </Show>
                  <Show when={status()}>
                    {(value) => (
                      <span
                        data-slot="change-mark"
                        data-status={value()}
                        aria-hidden="true"
                        style={files.statusColor(value())}
                      >
                        {marks[value()]}
                      </span>
                    )}
                  </Show>
                </button>
              )
            }}
          </For>
        </Show>
      </div>
    </div>
  )
}
