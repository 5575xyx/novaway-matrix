import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Session } from "@novaway/sdk/v2/client"
import { createRoot, createSignal } from "solid-js"
import { isServer } from "solid-js/web"
import { createSidebarChildIndex } from "./sidebar-child-index"

const layoutSource = readFileSync(join(import.meta.dir, "..", "layout.tsx"), "utf8")
const tasksSource = readFileSync(join(import.meta.dir, "sidebar-tasks.tsx"), "utf8")

describe("sidebar selection avoids repeated route decoding", () => {
  test("normalizes the active route once and compares cached row directory keys", () => {
    expect(tasksSource).toContain("const selectedRoute = createMemo(() => {")
    expect(tasksSource).toContain("return { id: params.id, directory: pathKey(directory) }")
    expect(tasksSource).toContain("const sessionDirectory = pathKey(session.directory)")
    expect(tasksSource).toContain("const selected = selectedTask()")
    expect(tasksSource).toContain("selected?.id === session.id && selected.directory === sessionDirectory")
  })
})

describe("task filter drives the project badge", () => {
  test("uses the same filtered list for project counts and task rows", () => {
    expect(layoutSource).toContain("const projectTaskCount = () => model.sessions().length")
    expect(layoutSource).toContain("<ProjectTaskList {...taskListView} model={model} />")
    expect(tasksSource).toContain("props.bucketSessions?.() ?? allSessions()")
  })

  test("root-only task lists do not load children or offer tree actions", () => {
    expect(tasksSource).not.toContain("globalSync.session.loadChildren(")
    expect(tasksSource).not.toContain("session.contextMenu.collapseTaskTree")
    expect(tasksSource).not.toContain("session.contextMenu.expandTaskTree")
    expect(tasksSource).toContain("!s.parentID && s.time?.archived != null")
  })

  test("task context menu deletes through the existing cascade-confirmation dialog", () => {
    expect(tasksSource).toContain('import { DialogDeleteSession } from "@/pages/layout/dialog-delete-session"')
    expect(tasksSource).toContain("<DialogDeleteSession")
    expect(tasksSource).toContain("sessionID={session.id}")
    expect(tasksSource).toContain("directory={session.directory}")
    expect(tasksSource).toContain('language.t("session.delete.button")')
  })

  test("the workspace view menu owns batch selection and the rows share that state", () => {
    const menu = layoutSource.slice(layoutSource.indexOf('icon="sliders"'))
    expect(menu.slice(0, 1500)).toContain('"session.batch.select"')
    expect(tasksSource).not.toContain('"session.batch.select"')
    expect(tasksSource).toContain("checked={props.batch.selected(session.id)}")
    expect(layoutSource).toContain("const targets = [...taskBatch.selected]")
    expect(layoutSource).toContain('results[index].status === "rejected"')
  })

  test("asks for help when a non-default filter matches nothing", () => {
    // 分段（按日期 / 自定义）自己会因"这段没任务"整段不渲染，所以那句
    // 「没有匹配的任务」只在没有分段时说，否则会看到四五个空标题排队道歉。
    expect(tasksSource).toContain('props.filter() !== "all" && !props.bucket && sessions().length === 0')
    expect(tasksSource).toContain('language.t("sidebar.filter.empty")')
  })
})

describe("sidebar project entry points", () => {
  // 侧栏顶部改成两个整宽入口后，第一个是「新建任务」，不再有把图标挤在一起的 plus 工具条。
  // 「打开项目」入口保留在：项目列表为空时的空态按钮、以及 command（mod+o）。
  test("the header new-task entry creates a task, the project entry lives in the empty state", () => {
    const header = layoutSource.slice(layoutSource.indexOf('data-component="sidebar-actions"'))
    // 入口现在复用 startNewTask（图标条收起时也用同一个函数），跳转逻辑在它里面。
    expect(header.slice(0, 700)).toContain("onClick={startNewTask}")
    const start = layoutSource.slice(layoutSource.indexOf("function startNewTask"))
    expect(start.slice(0, 400)).toContain("navigateWithSidebarReset")
    const emptyState = layoutSource.slice(layoutSource.indexOf('language.t("sidebar.empty.title")'))
    expect(emptyState.slice(0, 400)).toContain("onClick={chooseProject}")
  })

  test("every project row keeps its own new task action", () => {
    expect(layoutSource).toContain('aria-label={language.t("sidebar.newTask")}')
    expect(layoutSource).toContain("opacity-0 group-hover:opacity-100 focus-visible:opacity-100")
    expect(layoutSource).toContain("navigateWithSidebarReset(`/${base64Encode(directory)}/session`)")
  })
})

describe("archive management entry", () => {
  const archiveSource = readFileSync(join(import.meta.dir, "..", "archive-management.tsx"), "utf8")
  test("opens the dedicated archive page with search and restore actions instead of filtering the task list", () => {
    expect(layoutSource).toContain('data-action="sidebar-archive-records"')
    expect(layoutSource).toContain("openArchivePage()")
    expect(layoutSource).toContain("<ArchiveManagementPage")
    expect(archiveSource).toContain('language.t("sidebar.archiveSearch")')
    expect(archiveSource).toContain('language.t("session.archive.restore")')
    expect(archiveSource).toContain('language.t("sidebar.archiveLoadMore")')
    expect(archiveSource).toContain('language.t("sidebar.archiveSelectAll")')
    expect(archiveSource).toContain('language.t("sidebar.archiveRestoreSelected"')
    expect(layoutSource).toContain("onRestoreMany={(sessions) => restoreTasks(sessions, true)}")
  })
})

const session = (id: string, directory: string, parentID?: string): Session => ({
  id,
  directory,
  parentID,
  projectID: "project",
  scope: "project",
  slug: id,
  title: id,
  version: "test",
  time: { created: 0, updated: 0 },
})

describe("sidebar child index", () => {
  test("includes children loaded into another worktree without a visible root there", () => {
    const root = session("root", "/workspace")
    const child = session("child", "/sandbox", root.id)
    createRoot((dispose) => {
      const indexed = createSidebarChildIndex(
        () => [root],
        (directory) => (directory === child.directory ? [child] : [root]),
        () => ["/workspace", "/sandbox"],
      )
      expect(indexed().get(root.id)).toEqual([child])
      dispose()
    })
  })

  test("reads each normalized directory once for 200 root tasks and preserves parent and child order", () => {
    const workspace = "C:/workspace"
    const sandbox = "/workspace-sandbox"
    const roots = Array.from({ length: 200 }, (_, index) =>
      session(`root-${index}`, index % 2 === 0 ? workspace : ["C:", "workspace", ""].join(String.fromCharCode(92))),
    )
    const first = session("child-first", workspace, "root-0")
    const second = session("child-second", workspace, "root-0")
    const last = session("child-sandbox", sandbox, "root-0")
    const duplicate = session(first.id, sandbox, "root-0")
    const sandboxChild = session("child-other-parent", sandbox, "sandbox-root")
    const rows = new Map([
      [workspace, [...roots, first, second, session(first.id, workspace, "root-0")]],
      [sandbox, [duplicate, last, sandboxChild]],
    ])
    const reads: string[] = []
    createRoot((dispose) => {
      const sandboxRoot = session("sandbox-root", sandbox)
      const [visible, setVisible] = createSignal([...roots, sandboxRoot])
      const [workspaceRows, setWorkspaceRows] = createSignal(rows.get(workspace))
      const indexed = createSidebarChildIndex(visible, (directory) => {
        reads.push(directory)
        return directory === workspace ? workspaceRows() : rows.get(directory)
      })
      try {
        expect(reads).toEqual([workspace, sandbox])
        expect(indexed().get("root-0")).toEqual([first, second, last])
        expect(indexed().get("root-0")?.[0]).toBe(first)
        expect(indexed().get("sandbox-root")).toEqual([sandboxChild])
        expect(indexed().has("root-1")).toBe(false)

        // The default Bun runner resolves Solid's non-reactive SSR build.
        if (isServer) return
        const initial = indexed()
        setVisible([...roots].reverse().concat(sandboxRoot))
        expect(indexed()).toBe(initial)
        expect(reads).toEqual([workspace, sandbox])

        setWorkspaceRows([...roots, second])
        expect(indexed().get("root-0")).toEqual([second, duplicate, last])

        setVisible([sandboxRoot])
        expect(indexed().get("root-0")).toEqual([duplicate, last])
      } finally {
        dispose()
      }
    })
  })
})
