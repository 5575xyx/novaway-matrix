import { createMemo, createSignal, For, Show, type Accessor, type JSX } from "solid-js"
import { base64Encode } from "@novaway/core/util/encode"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { IconButton } from "@novaway/ui/icon-button"
import { showToast } from "@novaway/ui/toast"
import { useLayout, type LocalProject } from "@/context/layout"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useNotification } from "@/context/notification"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"

export type ProjectSidebarContext = {
  currentDir: Accessor<string>
  currentProject: Accessor<LocalProject | undefined>
  sidebarOpened: Accessor<boolean>
  navigateToProject: (directory: string) => void
  navigateToNewSession: (directory: string) => void
  closeProject: (directory: string) => void
  showEditProjectDialog: (project: LocalProject) => void
  toggleProjectWorkspaces: (project: LocalProject) => void
  workspacesEnabled: (project: LocalProject) => boolean
  workspaceIds: (project: LocalProject) => string[]
  workspaceLabel: (directory: string, branch?: string, projectId?: string) => string
  workspaceExpanded: (directory: string, local: boolean) => boolean
  setWorkspaceExpanded: (directory: string, value: boolean) => void
  isBusy: (directory: string) => boolean
  openWorkspace: (directory: string) => void
  showRenameWorkspaceDialog: (directory: string, projectId?: string) => void
  showResetWorkspaceDialog: (root: string, directory: string) => void
  showDeleteWorkspaceDialog: (root: string, directory: string) => void
}

export function ProjectMenu(props: { project: LocalProject; ctx: ProjectSidebarContext }): JSX.Element {
  const globalSync = useGlobalSync()
  const layout = useLayout()
  const language = useLanguage()
  const notification = useNotification()
  const globalSDK = useGlobalSDK()
  const platform = usePlatform()
  const project = props.project
  const ctx = props.ctx

  // 侧栏挂在应用级 layout,没有 Session 的 SDKProvider。桌面端走原生 shell.openPath
  // (与 session-header 一致);pty spawn explorer 在 Windows 上会 500,只作网页端兜底。
  const revealInExplorer = () => {
    if (platform.openPath) {
      void platform.openPath(project.worktree).catch(() => {})
      return
    }
    globalSDK
      .createClient({ directory: project.worktree })
      .pty.create({ command: "explorer", args: [project.worktree], title: "reveal" })
      .then(() => {})
      .catch(() => {})
  }

  const dirs = () => ctx.workspaceIds(project)
  const [gitBusy, setGitBusy] = createSignal(false)

  // 工作树依赖 git worktree：非 git 项目无法启用。这里把「启用工作树」换成
  // 「初始化 Git 仓库」，点一下就地建仓并刷新项目元数据，不必再去项目行找入口。
  const initGit = async () => {
    if (gitBusy()) return
    setGitBusy(true)
    try {
      await globalSDK.createClient({ directory: project.worktree }).project.initGit()
      globalSync.project.refresh()
      showToast({ variant: "success", icon: "circle-check", title: language.t("git.init.success") })
    } catch (error) {
      const message =
        error instanceof Error ? error.message : typeof error === "string" ? error : language.t("git.init.failed")
      showToast({ variant: "error", title: language.t("git.init.failed"), description: message })
    } finally {
      setGitBusy(false)
    }
  }

  const unseenCount = createMemo(() =>
    dirs().reduce((total, directory) => total + notification.project.unseenCount(directory), 0),
  )

  const clear = () =>
    dirs()
      .filter((directory) => notification.project.unseenCount(directory) > 0)
      .forEach((directory) => notification.project.markViewed(directory))

  const isLocalWorkspace = (directory: string) => directory === project.worktree

  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        as={IconButton}
        icon="dot-grid"
        variant="ghost"
        size="small"
        aria-label={language.t("sidebar.projectMenu")}
        class="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      />
      <DropdownMenu.Portal>
        <DropdownMenu.Content>
          <DropdownMenu.Item
            data-action="project-toggle-pin"
            data-project={base64Encode(project.worktree)}
            onSelect={() => layout.pinned.toggleProject(project.worktree)}
          >
            <DropdownMenu.ItemLabel>
              {language.t(layout.pinned.project(project.worktree) ? "common.unpin" : "common.pin")}
            </DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => ctx.showEditProjectDialog(project)}>
            <DropdownMenu.ItemLabel>{language.t("common.edit")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={revealInExplorer}>
            <DropdownMenu.ItemLabel>{language.t("sidebar.project.openInExplorer")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
          <Show
            when={project.vcs === "git"}
            fallback={
              <DropdownMenu.Item
                data-action="project-git-init"
                disabled={gitBusy()}
                onSelect={() => void initGit()}
              >
                <DropdownMenu.ItemLabel>{language.t("git.init.action")}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            }
          >
            <DropdownMenu.Item
              data-action="project-workspaces-toggle"
              data-project={base64Encode(project.worktree)}
              onSelect={() => ctx.toggleProjectWorkspaces(project)}
            >
              <DropdownMenu.ItemLabel>
                {ctx.workspacesEnabled(project)
                  ? language.t("sidebar.workspaces.disable")
                  : language.t("sidebar.workspaces.enable")}
              </DropdownMenu.ItemLabel>
            </DropdownMenu.Item>
          </Show>
          <Show when={ctx.workspacesEnabled(project)}>
            <For each={ctx.workspaceIds(project)}>
              {(directory) => {
                const [child] = globalSync.child(directory, { bootstrap: false })
                const local = () => isLocalWorkspace(directory)
                const busy = () => ctx.isBusy(directory)
                return (
                  <DropdownMenu.Sub>
                    <DropdownMenu.SubTrigger>
                      <span>
                        {local() ? language.t("workspace.type.local") : language.t("workspace.type.sandbox")} :
                        {ctx.workspaceLabel(directory, child.vcs?.branch, project.id)}
                      </span>
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.SubContent>
                        <DropdownMenu.Item onSelect={() => ctx.openWorkspace(directory)}>
                          <DropdownMenu.ItemLabel>{language.t("common.open")}</DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => ctx.navigateToNewSession(directory)}>
                          <DropdownMenu.ItemLabel>{language.t("command.session.new")}</DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          disabled={local()}
                          onSelect={() => ctx.showRenameWorkspaceDialog(directory, project.id)}
                        >
                          <DropdownMenu.ItemLabel>{language.t("common.rename")}</DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          disabled={local() || busy()}
                          onSelect={() => ctx.showResetWorkspaceDialog(project.worktree, directory)}
                        >
                          <DropdownMenu.ItemLabel>{language.t("common.reset")}</DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          disabled={local() || busy()}
                          onSelect={() => ctx.showDeleteWorkspaceDialog(project.worktree, directory)}
                        >
                          <DropdownMenu.ItemLabel>{language.t("common.delete")}</DropdownMenu.ItemLabel>
                        </DropdownMenu.Item>
                      </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Sub>
                )
              }}
            </For>
          </Show>
          <DropdownMenu.Item
            data-action="project-clear-notifications"
            data-project={base64Encode(project.worktree)}
            disabled={unseenCount() === 0}
            onSelect={clear}
          >
            <DropdownMenu.ItemLabel>{language.t("sidebar.project.clearNotifications")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            data-action="project-close-menu"
            data-project={base64Encode(project.worktree)}
            onSelect={() => ctx.closeProject(project.worktree)}
          >
            <DropdownMenu.ItemLabel>{language.t("common.close")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}
