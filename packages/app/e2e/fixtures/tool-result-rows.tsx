import { For } from "solid-js"
import { createStore } from "solid-js/store"
import { render } from "solid-js/web"
import type { AssistantMessage, ToolPart } from "@novaway/sdk/v2"
import { DataProvider, DialogProvider, FileComponentProvider, I18nProvider } from "@novaway/ui/context"
import { File } from "@novaway/ui/file"
import { ContextToolGroup, Part } from "@novaway/ui/message-part"
import { ThemeProvider, useTheme } from "@novaway/ui/theme/context"
import { LanguageProvider, useLanguage } from "@/context/language"
import { PlatformProvider, type Platform } from "@/context/platform"
import "@/index.css"

const platform: Platform = {
  platform: "web",
  openLink: () => {},
  back: () => {},
  forward: () => {},
  restart: async () => {},
  notify: async () => {},
}

const directory = String.raw`C:\fixture`
const time = { start: 1, end: 2 }
const message: AssistantMessage = {
  id: "msg-fixture",
  sessionID: "ses-fixture",
  role: "assistant",
  parentID: "msg-parent",
  time: { created: 1, completed: 2 },
  modelID: "fixture",
  providerID: "fixture",
  mode: "build",
  agent: "build",
  path: { cwd: directory, root: directory },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
}

function part(tool: string, state: ToolPart["state"], id = tool): ToolPart {
  return { id, type: "tool", callID: id, tool, messageID: message.id, sessionID: message.sessionID, state }
}

const completed = (state: Partial<Extract<ToolPart["state"], { status: "completed" }>> = {}) =>
  ({ status: "completed", input: {}, output: "", title: "", metadata: {}, time, ...state }) as const

const running = (state: Partial<Extract<ToolPart["state"], { status: "running" }>> = {}) =>
  ({ status: "running", input: {}, time: { start: 1 }, ...state }) as const

const rows = [
  part(
    "edit",
    completed({
      title: "src/renamed.ts",
      metadata: {
        filediff: {
          file: String.raw`C:\fixture\src\renamed.ts`,
          additions: 1,
          deletions: 1,
          patch: "--- src/renamed.ts\n+++ src/renamed.ts\n@@ -1 +1 @@\n-before\n+after\n",
        },
      },
    }),
  ),
  part("write", {
    status: "error",
    input: { filePath: String.raw`C:\fixture\blocked.ts` },
    error: "Permission denied",
    time,
  }),
  part("apply_patch", {
    status: "error",
    input: { patchText: "*** Begin Patch\n*** Update File: src/main.ts\n@@\n-old\n+new\n*** End Patch" },
    error: "Permission denied",
    time,
  }),
  part("edit", completed({ title: "src/history.ts" }), "history"),
  part(
    "write",
    completed({
      metadata: {
        filepath: "src/new.ts",
        filediff: {
          file: "src/new.ts",
          additions: 1,
          deletions: 0,
          patch: "--- src/new.ts\n+++ src/new.ts\n@@ -0,0 +1 @@\n+new file content\n",
        },
      },
    }),
    "write-history",
  ),
  part("bash", completed({ input: { command: "echo ok" } })),
  part("fixture_tool", completed({ input: { description: "检查项目状态" } }), "generic"),
  part("fixture_running", { status: "running", input: { description: "读取项目配置" }, time: { start: 1 } }),
  part("fixture_pending", { status: "pending", input: { description: "等待执行" }, raw: "" }, "pending"),
]

function Fixture() {
  const theme = useTheme()
  const language = useLanguage()
  const [state, setState] = createStore({
    row: part("bash", running({ input: { command: "bun test" } }), "live"),
    group: part("read", running({ input: { filePath: "src/main.ts" } }), "group"),
    search: part("grep", running({ input: { pattern: "test" } }), "search"),
  })
  const transitions = {
    succeed() {
      setState("row", "state", completed({ input: state.row.state.input }))
    },
    fail() {
      setState("row", "state", { status: "error", input: state.row.state.input, error: "boom", time })
    },
    failSearch() {
      setState("search", "state", { status: "error", input: state.search.state.input, error: "boom", time })
    },
    finishGroup() {
      setState("group", "state", completed({ input: state.group.state.input }))
      if (state.search.state.status === "running") setState("search", "state", completed({ input: state.search.state.input }))
    },
  }
  return (
    <I18nProvider value={{ locale: language.intl, t: language.t }}>
      <DialogProvider>
        <DataProvider
          directory={directory}
          data={{ session: [], session_status: {}, session_diff: {}, message: {}, part: {} }}
        >
          <FileComponentProvider component={File}>
            <main class="mx-auto max-w-xl p-4" data-tool-density="compact">
              <button onClick={() => theme.setColorScheme("light")}>Light</button>
              <button onClick={() => theme.setColorScheme("dark")}>Dark</button>
              <button onClick={transitions.succeed}>Succeed</button>
              <button onClick={transitions.fail}>Fail</button>
              <button onClick={transitions.failSearch}>Fail search</button>
              <button onClick={transitions.finishGroup}>Finish group</button>
              <div data-testid="live" data-slot="session-turn-assistant-content" data-content-kind="tool">
                <Part part={state.row} message={message} />
              </div>
              <div data-testid="live-group" data-slot="session-turn-assistant-content" data-content-kind="context">
                <ContextToolGroup parts={[state.group, state.search]} />
              </div>
              <div data-component="turn-fold" data-open="true" data-history>
                <div data-component="turn-fold-detail" aria-hidden="false">
                  <div>
                    <div data-component="turn-fold-rows" data-variant="history" data-tool-density="compact">
                      <For each={rows}>
                        {(row) => (
                          <div data-timeline-row="AssistantPart">
                            <div
                              data-slot="session-turn-assistant-content"
                              data-content-kind="tool"
                              data-testid={row.id}
                            >
                              <Part part={row} message={message} />
                            </div>
                          </div>
                        )}
                      </For>
                      <div data-timeline-row="AssistantPart" data-testid="context">
                        <div data-slot="session-turn-assistant-content" data-content-kind="context">
                          <ContextToolGroup parts={[part("read", completed({ input: { filePath: "src/main.ts" } }))]} />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </main>
          </FileComponentProvider>
        </DataProvider>
      </DialogProvider>
    </I18nProvider>
  )
}

render(
  () => (
    <PlatformProvider value={platform}>
      <ThemeProvider defaultTheme="novaway">
        <LanguageProvider locale="zh">
          <Fixture />
        </LanguageProvider>
      </ThemeProvider>
    </PlatformProvider>
  ),
  document.getElementById("root")!,
)
