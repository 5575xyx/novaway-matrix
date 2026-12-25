import { useDialog } from "@novaway/ui/context/dialog"
import { Dialog } from "@novaway/ui/dialog"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon } from "@novaway/ui/icon"
import { A } from "@solidjs/router"
import { base64Encode } from "@novaway/core/util/encode"
import { useCommand } from "@/context/command"
import { useFile } from "@/context/file"
import { useSDK } from "@/context/sdk"
import { useGlobalSync } from "@/context/global-sync"
import { usePermission } from "@/context/permission"
import { useNotification } from "@/context/notification"
import { Persist, persisted } from "@/utils/persist"
import { createStore } from "solid-js/store"
import { sessionStatusOf, sortedRootSessions } from "@/pages/layout/helpers"
import { displaySessionTitle } from "@/utils/session-title"
import { For, Show, createMemo } from "solid-js"
import { useSync } from "@/context/sync"
import { useLayout } from "@/context/layout"
import { useLanguage } from "@/context/language"
import { usePrompt } from "@/context/prompt"
import { PromptInput } from "@/components/prompt-input"
import { createPromptVeil, PromptInputLoading } from "@/components/prompt-input/loading"
import { DraftEmptyState } from "@/components/session/draft-empty-state"
import { useLocal } from "@/context/local"
import { DEFAULT_AGENT } from "@/context/agent-permission"
import { installedOfficeAgent } from "@/pages/session/office-agent-installed"
import { zenActions } from "@/pages/home/zen-office"
import { officeStarterIcon } from "@/pages/home/office-starter-icons"
import { officePptTemplates } from "@/pages/session/office-ppt-template-catalog"
import { useOfficeAgent } from "@/pages/session/office-agent-context"
import { useSettings } from "@/context/settings"
import { formatRelativeTime } from "./relative-time"

const ROOT_CLASS = "size-full min-h-0 overflow-y-auto overflow-x-hidden flex flex-col"

interface NewSessionViewProps {
  worktree: string
  centered: boolean
  inputRef: (el: HTMLDivElement) => void
  autoSubmitKey?: string
  onNewSessionWorktreeReset: () => void
  onNewSessionWorktreeSelect?: (directory: string) => void
  onSubmit: () => void
}

export function NewSessionView(props: NewSessionViewProps) {
  const sync = useSync()
  const globalSync = useGlobalSync()
  const permission = usePermission()
  const notification = useNotification()
  const [usage, setUsage] = persisted(Persist.global("draft-shortcut-usage"), createStore<Record<string, number>>({}))
  const sdk = useSDK()
  const command = useCommand()
  const files = useFile()
  const actions = [
    {
      id: "project.open",
      label: "command.project.open",
      shape: "M3 16V5h6l2 2h9v3M3 19l3-9h16l-3 9Z",
      detail: "M9 13h7",
    },
    {
      id: "knowledge.open",
      label: "sidebar.knowledge",
      shape: "M12 7Q7 4 2 5v13q5-1 10 2 5-3 10-2V5q-5-1-10 2v13",
      detail: "M16 5.5v7l2-2 2 1.5V5",
    },
    {
      id: "automation.open",
      label: "sidebar.automation",
      shape: "M4 9a8.5 8.5 0 1 1 1 8M2 5l2 4 4-2",
      detail: "M12 8v5l3 2",
    },
  ] as const
  const dialog = useDialog()
  type Shortcut = (typeof actions)[number]
  const ShortcutIcon = (props: { action: Shortcut }) => (
    <svg
      data-slot="shortcut-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linejoin="round"
      stroke-linecap="round"
    >
      <path d={props.action.shape} fill="currentColor" fill-opacity=".07" />
      <path d={props.action.detail} stroke="var(--nw-ink)" stroke-width="1.8" />
    </svg>
  )
  const [prefs, setPrefs] = persisted(
    Persist.global("draft-shortcut-order"),
    createStore({
      order: [] as string[],
      hidden: [] as string[],
      pinned: [] as string[],
    }),
  )
  const ordered = createMemo(() => {
    const rank = (id: string) => {
      const index = prefs.order.indexOf(id)
      return index < 0 ? actions.length : index
    }
    return [...actions].sort(
      (a, b) =>
        Number(prefs.pinned.includes(b.id)) - Number(prefs.pinned.includes(a.id)) ||
        rank(a.id) - rank(b.id) ||
        (usage[b.id] ?? 0) - (usage[a.id] ?? 0),
    )
  })
  const available = createMemo(() =>
    ordered().filter((action) => action.id !== "project.open" || sdk.directory !== "global-chat"),
  )
  const shortcuts = createMemo(() => available().filter((action) => !prefs.hidden.includes(action.id)))
  const toggle = (key: "hidden" | "pinned", id: string) => {
    setPrefs(key, (list) => (list.includes(id) ? list.filter((value) => value !== id) : [...list, id]))
  }
  const pinned = (item: Shortcut) => prefs.pinned.includes(item.id)
  const movable = (item: Shortcut, target?: Shortcut) => !!target && pinned(item) === pinned(target)
  const move = (item: Shortcut, target: Shortcut) => {
    if (!movable(item, target)) return
    const ids = ordered().map((action) => action.id)
    const index = ids.indexOf(target.id)
    ids.splice(ids.indexOf(item.id), 1)
    ids.splice(index, 0, item.id)
    setPrefs("order", ids)
  }
  const customize = () => {
    let dragging: Shortcut | undefined
    dialog.show(() => (
      <Dialog title={language.t("session.new.shortcuts.edit")}>
        <div data-component="shortcut-editor" class="flex flex-col gap-2 px-4 pb-4">
          <For each={available()}>
            {(item, index) => {
              const hidden = () => prefs.hidden.includes(item.id)
              const neighbor = (delta: number) => available()[index() + delta]
              return (
                <div
                  class="flex flex-wrap items-center gap-1 rounded-lg p-2"
                  draggable="true"
                  data-hidden={hidden()}
                  data-pinned={pinned(item)}
                  onDragStart={(event) => {
                    dragging = item
                    event.dataTransfer?.setData("text/plain", item.id)
                  }}
                  onDragEnd={() => {
                    dragging = undefined
                  }}
                  onDragOver={(event) => {
                    if (dragging && movable(dragging, item)) event.preventDefault()
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    if (dragging) move(dragging, item)
                  }}
                >
                  <span class="mr-auto flex cursor-grab items-center gap-2 text-13-medium">
                    <span aria-hidden="true" data-slot="shortcut-grip" />
                    <ShortcutIcon action={item} />
                    {language.t(item.label)}
                  </span>
                  <button
                    type="button"
                    disabled={!movable(item, neighbor(-1))}
                    aria-label={language.t("session.new.shortcuts.up")}
                    onClick={() => move(item, neighbor(-1))}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={!movable(item, neighbor(1))}
                    aria-label={language.t("session.new.shortcuts.down")}
                    onClick={() => move(item, neighbor(1))}
                  >
                    ↓
                  </button>
                  <button type="button" aria-pressed={pinned(item)} onClick={() => toggle("pinned", item.id)}>
                    {language.t(pinned(item) ? "common.unpin" : "common.pin")}
                  </button>
                  <button type="button" onClick={() => toggle("hidden", item.id)}>
                    {language.t(hidden() ? "session.new.shortcuts.show" : "session.new.shortcuts.hide")}
                  </button>
                </div>
              )
            }}
          </For>
          <button type="button" class="self-end" onClick={() => setPrefs({ order: [], hidden: [], pinned: [] })}>
            {language.t("common.reset")}
          </button>
        </div>
      </Dialog>
    ))
  }
  const slug = () => (sdk.directory === "global-chat" ? "global-chat" : base64Encode(sdk.directory))
  const language = useLanguage()
  const layout = useLayout()
  const last = () => (layout.lastVisit()?.directory === sdk.directory ? layout.lastVisit()?.id : undefined)
  const recent = createMemo(() => {
    const sessions = sortedRootSessions(sync.data, Date.now())
    const visit = sessions.find((item) => item.id === last() && !item.time.archived)
    return visit ? [visit, ...sessions.filter((item) => item.id !== visit.id).slice(0, 2)] : sessions.slice(0, 3)
  })
  const lastPath = createMemo(() => {
    const id = last()
    const tab = id && layout.lastFileTab(slug() + "/" + id)
    return tab ? files.pathFromTab(tab) : undefined
  })
  const prompt = usePrompt()
  const office = useOfficeAgent()
  const local = useLocal()
  const settings = useSettings()

  /**
   * 加载遮罩的显隐。
   *
   * 原来这里是「140ms 后把占位盒换成输入框」——那 140ms 是纯粹凭空加出来的延迟，
   * 而且遮罩盒与真实输入框的几何完全不同（见 PromptInputLoading 的注释），
   * 换过去就是一次跳动。现在改成：输入框**立刻挂载**、遮罩盖在上面，
   * 等到 `prompt.ready()` 后再淡出 —— 没有人为延迟，也没有布局跳动。
   */
  const veiling = createPromptVeil(() => prompt.ready()())

  const isOffice = createMemo(() => local.agent.current()?.options?.modeGroup === "office")
  const officeAgent = createMemo(() =>
    installedOfficeAgent(local.agent.list(), office.activeID(), local.agent.current()?.name),
  )
  const showOfficeStarters = () =>
    sdk.directory !== "global-chat" && !!officeAgent() && (isOffice() || local.agent.current()?.name === DEFAULT_AGENT)
  const [officeMenu, setOfficeMenu] = createStore({ group: "" })
  const starters = createMemo(() => {
    if (!showOfficeStarters() || !language.locale().startsWith("zh")) return []
    const items = officeAgent()?.options?.officeStarters
    if (!Array.isArray(items)) return []
    return items.slice(0, 60).flatMap((item: unknown) => {
      if (
        !item ||
        typeof item !== "object" ||
        !("scene" in item) ||
        !("title" in item) ||
        typeof item.title !== "string" ||
        !item.title.trim() ||
        !("prompt" in item) ||
        typeof item.prompt !== "string" ||
        !item.prompt.trim() ||
        !("group" in item) ||
        typeof item.group !== "string" ||
        !item.group.trim()
      )
        return []
      const action = zenActions.find((entry) => entry.id === item.scene)
      if (!action) return []
      const detail = "detail" in item && typeof item.detail === "string" ? item.detail : action.title
      return [{ action, group: item.group, title: item.title, text: item.prompt, detail }]
    })
  })
  // 演示模板用应用内置的真实 PPT 模板（带预览图），不再沿用插件清单里那两条占位文案。
  const pptTemplates = createMemo(() => {
    if (!showOfficeStarters() || !language.locale().startsWith("zh")) return []
    return officePptTemplates.filter((item) => item.source === "Pptx" || item.source === "Presenton")
  })
  const sceneStarters = createMemo(() => starters().filter((item) => item.group !== "演示模板"))
  const groups = createMemo(() => {
    const scenes = [...new Set(sceneStarters().map((item) => item.group))]
    return pptTemplates().length > 0 ? ["演示模板", ...scenes] : scenes
  })
  const activeGroup = createMemo(() => (groups().includes(officeMenu.group) ? officeMenu.group : groups()[0]))

  return (
    <div class={ROOT_CLASS}>
      <div class="flex-1 flex flex-col items-center justify-center text-center py-4">
        <div
          data-component="session-new-hero"
          class="relative w-full max-w-[760px] flex flex-col items-center text-center gap-6 px-[clamp(12px,4%,32px)]"
        >
          <div data-component="session-new-aurora" aria-hidden="true" />
          <DraftEmptyState class="z-10" />
          <Show when={sync.project}>
            {(project) => (
              <div data-component="draft-project">
                <Icon name="folder" size="small" />
                <span class="truncate" title={project().worktree}>
                  {project().name || project().worktree.split(/[\\/]/).filter(Boolean).at(-1) || project().worktree}
                </span>
                <Show when={(project().time.updated ?? project().time.created) > 0}>
                  <div class="text-ui-sm text-foreground-subtle leading-5 min-w-0 max-w-120 break-words text-center">
                    {language.t("session.new.lastModified")}&nbsp;
                    <span class="text-foreground-subtle">
                      {formatRelativeTime(project().time.updated ?? project().time.created, language.intl())}
                    </span>
                  </div>
                </Show>
              </div>
            )}
          </Show>

          <div class="relative z-10 w-full pointer-events-auto flex flex-col gap-3">
            <Show when={showOfficeStarters() && settings.office.showSuggestions() && prompt.ready()()}>
              <Show when={groups().length > 0}>
                <div data-component="office-home-picker" class="flex flex-col gap-2">
                  <div class="flex flex-wrap items-center gap-1" role="group" aria-label="办公场景">
                    <For each={groups()}>
                      {(group) => (
                        <button
                          type="button"
                          aria-pressed={activeGroup() === group}
                          class="rounded-full px-3 py-1.5 text-12-medium text-text-weak hover:bg-surface-base-hover aria-pressed:bg-surface-base aria-pressed:text-text-strong"
                          onClick={() => setOfficeMenu("group", group)}
                        >
                          {group}
                        </button>
                      )}
                    </For>
                  </div>
                  <Show
                    when={activeGroup() === "演示模板"}
                    fallback={
                      <div
                        data-component="office-starters"
                        class="grid gap-2 text-left"
                        style={{ "grid-template-columns": "repeat(auto-fit, minmax(min(100%, 208px), 1fr))" }}
                      >
                        <For each={sceneStarters().filter((item) => item.group === activeGroup())}>
                          {(item) => {
                            const icon = () => officeStarterIcon(item.action.id, item.detail)
                            return (
                              <button
                                type="button"
                                data-component="office-starter"
                                data-document-type={icon().kind}
                                title={item.text}
                                class="flex min-w-0 items-center gap-3 rounded-xl border border-border-weak-base bg-surface-base px-3 py-2.5 text-left transition-colors hover:bg-surface-base-hover focus-visible:outline-2"
                                onClick={() => {
                                  if (office.activeID() !== item.action.id) office.select(item.action.id)
                                  prompt.set(
                                    [{ type: "text", content: item.text, start: 0, end: item.text.length }],
                                    item.text.length,
                                  )
                                }}
                              >
                                <FileIcon
                                  node={{ path: icon().path, type: "file" }}
                                  class="size-8 shrink-0"
                                  aria-hidden="true"
                                />
                                <span class="flex min-w-0 flex-col gap-0.5">
                                  <span class="truncate text-14-medium text-text-strong">{item.title}</span>
                                  <span class="truncate text-12-regular text-text-weak">{item.detail}</span>
                                </span>
                              </button>
                            )
                          }}
                        </For>
                      </div>
                    }
                  >
                    <div
                      data-component="office-ppt-template-strip"
                      class="flex w-full min-w-0 snap-x snap-mandatory gap-2 overflow-x-auto pb-1 text-left [scrollbar-width:thin]"
                    >
                      <For each={pptTemplates()}>
                        {(template) => {
                          const selected = () => office.pptTemplate() === template.id
                          return (
                            <button
                              type="button"
                              data-component="office-ppt-template"
                              data-ppt-template={template.id}
                              aria-pressed={selected()}
                              title={`${template.name} · ${template.description}`}
                              class="group relative w-[152px] shrink-0 snap-start overflow-hidden rounded-lg border bg-surface-base text-left transition-colors hover:bg-surface-base-hover focus-visible:outline-2"
                              classList={{
                                "border-foreground/40": selected(),
                                "border-border-weak-base": !selected(),
                              }}
                              onClick={() => {
                                office.select("ppt")
                                office.selectPptTemplate(template.id)
                              }}
                            >
                              <span class="relative block aspect-video w-full overflow-hidden bg-surface-base">
                                <Show
                                  when={template.preview}
                                  fallback={
                                    <span class="grid h-full w-full place-items-center text-11-regular text-text-weak">
                                      版式示意
                                    </span>
                                  }
                                >
                                  {(preview) => (
                                    <img
                                      src={preview()}
                                      alt=""
                                      loading="lazy"
                                      draggable={false}
                                      class="h-full w-full object-cover"
                                    />
                                  )}
                                </Show>
                                <Show when={selected()}>
                                  <span class="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-surface-success-base text-text-on-success-base shadow">
                                    <Icon name="check-small" size="small" />
                                  </span>
                                </Show>
                              </span>
                              <span class="block truncate px-2 py-1.5 text-11-medium text-text-strong">
                                {template.name}
                              </span>
                            </button>
                          )
                        }}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
            </Show>

            {/* Prompt input for new session */}
            <div class="relative w-full">
              <PromptInput
                ref={props.inputRef}
                newSessionWorktree={props.worktree}
                autoSubmitKey={props.autoSubmitKey}
                onNewSessionWorktreeReset={props.onNewSessionWorktreeReset}
                onNewSessionWorktreeSelect={props.onNewSessionWorktreeSelect}
                onSubmit={props.onSubmit}
              />
              <Show when={veiling()}>
                <PromptInputLoading fading={prompt.ready()()} />
              </Show>
            </div>
            <div data-component="draft-extras" data-dirty={prompt.dirty() ? "true" : undefined}>
              <Show when={!isOffice()}>
                <div
                  class="flex min-w-0 items-center justify-center gap-1"
                  inert={prompt.dirty()}
                  aria-hidden={prompt.dirty()}
                >
                  <div data-component="draft-shortcuts" class="flex flex-wrap justify-center gap-2">
                    <For each={shortcuts()}>
                      {(action) => (
                        <button
                          type="button"
                          data-shortcut={action.id}
                          data-pinned={pinned(action)}
                          onClick={() => {
                            setUsage(action.id, (count) => (count ?? 0) + 1)
                            command.trigger(action.id)
                          }}
                        >
                          <ShortcutIcon action={action} />
                          {language.t(action.label)}
                        </button>
                      )}
                    </For>
                  </div>
                  <button
                    type="button"
                    data-action="customize-shortcuts"
                    onClick={customize}
                    class="flex size-7 shrink-0 items-center justify-center rounded-md text-foreground-subtle hover:bg-hover"
                    title={language.t("session.new.shortcuts.edit")}
                    aria-label={language.t("session.new.shortcuts.edit")}
                  >
                    <Icon name="sliders" size="small" />
                  </button>
                </div>
              </Show>
              <Show when={settings.appearance.showRecent() && recent().length > 0}>
                <section
                  data-component="draft-recent"
                  aria-label={language.t("sidebar.project.recentSessions")}
                  inert={prompt.dirty()}
                  aria-hidden={prompt.dirty()}
                >
                  <h2>{language.t("sidebar.project.recentSessions")}</h2>
                  <div>
                    <For each={recent()}>
                      {(session, index) => {
                        const status = createMemo(() => sessionStatusOf(globalSync, permission, notification, session))
                        const title = () => displaySessionTitle(session.title, language.t("workspace.header.untitled"))
                        return (
                          <A
                            data-resume={session.id === last() ? "true" : undefined}
                            href={`/${slug()}/session/${session.id}`}
                            title={title()}
                          >
                            <span data-slot="recent-index" aria-hidden="true">
                              <span>{String(index() + 1).padStart(2, "0")}</span>
                              <Icon name="arrow-right" size="small" />
                            </span>
                            <div data-slot="recent-summary">
                              <Show when={session.id === last()}>
                                <strong class="text-12-medium text-interactive-base">
                                  {language.t("session.new.resume")}
                                </strong>
                              </Show>
                              <span class="truncate" data-slot="draft-session-title">
                                {title()}
                              </span>
                              <Show when={session.id === last() && lastPath()}>
                                <span data-slot="recent-path" dir="auto" class="truncate" title={lastPath()}>
                                  {lastPath()}
                                </span>
                              </Show>
                            </div>
                            <div data-slot="recent-meta">
                              <Show when={status() !== "idle"}>
                                <span data-status={status()} class="text-12-medium">
                                  {language.t(
                                    status() === "failed"
                                      ? "statusPanel.background.failed"
                                      : status() === "waiting"
                                        ? "sidebar.filter.waiting"
                                        : "sidebar.filter.running",
                                  )}
                                </span>
                              </Show>
                              <time>
                                {formatRelativeTime(session.time.updated ?? session.time.created, language.intl())}
                              </time>
                            </div>
                          </A>
                        )
                      }}
                    </For>
                  </div>
                </section>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
