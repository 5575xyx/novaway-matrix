import { useSettings } from "@/context/settings"
import { For, Show, createMemo, type JSX } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { IconButton } from "@novaway/ui/icon-button"
import { SessionHeader } from "@/components/session/session-header"
import { WorkflowStatus } from "@/components/session/workflow-status"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSessionLayout } from "@/pages/session/session-layout"
import { decode64 } from "@/utils/base64"
import { displaySessionTitle } from "@/utils/session-title"

export function WorkspaceHeader(props: { embedded?: boolean; children?: JSX.Element }) {
  const settings = useSettings()
  const navigate = useNavigate()
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const sessionLayout = useSessionLayout()
  const params = sessionLayout.params
  const sdk = useSDK()
  const workspaceAvailable = createMemo(() => sdk.directory !== "global-chat")
  const directory = createMemo(() => (workspaceAvailable() ? (decode64(params.dir) ?? "") : "global-chat"))
  const sessionStore = createMemo(() => globalSync.child(directory())[0])
  const session = createMemo(() => sessionStore()?.session.find((s) => s.id === params.id))
  const working = createMemo(() => {
    const id = session()?.id
    const store = sessionStore()
    return id && store ? store.session_working(id) : false
  })
  const dirName = createMemo(() =>
    workspaceAvailable()
      ? (directory().split(/[\\/]/).filter(Boolean).pop() ?? directory())
      : language.t("sidebar.globalChat.title"),
  )
  const branch = createMemo(() => sessionStore()?.vcs?.branch ?? "")
  // 子会话的父会话（同一个 directory 的会话列表里找），用于顶部面包屑。
  const parentSession = createMemo(() => {
    const parentID = session()?.parentID
    if (!parentID) return
    return sessionStore()?.session.find((item) => item.id === parentID)
  })
  const openParentSession = () => {
    const parentID = session()?.parentID
    if (!parentID) return
    navigate(`/${params.dir}/session/${parentID}`)
  }

  return (
    <div
      data-component="workspace-header"
      class="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2 select-none"
    >
      <Show when={working()}>
        <span class="size-2 rounded-full bg-[var(--surface-success-base)] novaway-breathe-dot shrink-0" />
      </Show>
      {/* 子智能体会话的面包屑：`父会话标题 › 本会话标题`。
          子会话从父会话派生而来，只给标题看不出它是谁的子任务
          （侧栏的树能看出来，但会话页本身此前只有在输入框被禁用时才有一个"回到父会话"）。 */}
      <Show when={parentSession()}>
        {(parent) => (
          <>
            <button
              data-slot="workspace-parent"
              type="button"
              class="max-w-[160px] shrink truncate text-ui-caption text-foreground-subtle transition-colors hover:text-foreground"
              title={displaySessionTitle(parent().title, language.t("workspace.header.untitled"))}
              onClick={openParentSession}
            >
              {displaySessionTitle(parent().title, language.t("workspace.header.untitled"))}
            </button>
            <span class="shrink-0 text-foreground-subtlest" aria-hidden="true">
              ›
            </span>
          </>
        )}
      </Show>
      <span data-slot="workspace-title" class="text-ui-base font-medium text-foreground truncate max-w-[240px]">
        {workspaceAvailable() || params.id
          ? displaySessionTitle(session()?.title, language.t("workspace.header.untitled"))
          : language.t("sidebar.globalChat.title")}
      </span>
      <Show when={workspaceAvailable()}>
        <span
          data-slot="workspace-branch"
          title={directory()}
          class="text-ui-xs text-foreground-subtle truncate max-w-[180px] hidden md:block"
        >
          {branch()
            ? language.t("workspace.header.projectBranch", { project: dirName(), branch: branch() })
            : dirName()}
        </span>
      </Show>
      {/* 模型名与思考强度不再显示在这里：输入框底栏已经有同一组控件，
          而且那才是真正能改的地方 —— 顶栏这份是只读的重复信息，还挤占标题宽度。 */}
      <div class="flex-1" />
      <WorkflowStatus />
      {props.children}
      <SessionHeader />
      <DropdownMenu>
        <DropdownMenu.Trigger
          as={IconButton}
          icon="dot-grid"
          variant="ghost"
          aria-label={language.t("workspace.header.more")}
        />
        <DropdownMenu.Portal>
          <DropdownMenu.Content>
            <DropdownMenu.Item
              onSelect={() => {
                void navigator.clipboard.writeText(directory())
              }}
            >
              <DropdownMenu.ItemLabel>{language.t("workspace.header.copyPath")}</DropdownMenu.ItemLabel>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => {
                void navigator.clipboard.writeText(session()?.title ?? directory())
              }}
            >
              <DropdownMenu.ItemLabel>{language.t("workspace.header.copyTitle")}</DropdownMenu.ItemLabel>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <For each={["compact", "auto", "expanded"] as const}>
              {(mode) => (
                <DropdownMenu.Item onSelect={() => settings.appearance.setToolDetails(mode)}>
                  <DropdownMenu.ItemLabel>
                    {language.t("settings.toolDetails.title")} · {language.t(`settings.toolDetails.${mode}`)}
                  </DropdownMenu.ItemLabel>
                  <Show when={settings.appearance.toolDetails() === mode}>
                    <span class="ml-auto pl-2">✓</span>
                  </Show>
                </DropdownMenu.Item>
              )}
            </For>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu>
    </div>
  )
}
