import { Component, For, Match, Show, Switch, createEffect, createSignal, onCleanup } from "solid-js"
import { Portal } from "solid-js/web"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon, type IconProps } from "@novaway/ui/icon"
import { getDirectory, getFilename } from "@novaway/core/util/path"
import { agentAvatarSrc } from "@/utils/agent-avatar"
import { promptMenuIconColors, type PromptMenuIconTone } from "./icon-colors"

export type AtOption =
  | { type: "category"; category: "rule" | "agent"; display: string; description: string }
  | { type: "rule"; name: string; display: string; description?: string }
  | { type: "agent"; name: string; display: string }
  | { type: "file"; path: string; display: string; recent?: boolean }

export interface SlashCommand {
  id: string
  trigger: string
  title: string
  description?: string
  keybind?: string
  type: "builtin" | "custom"
  group?: SlashGroup
}

const groups = {
  skill: { title: "技能", icon: "brain", tone: "magenta" },
  mcp: { title: "MCP", icon: "mcp", tone: "red" },
} as const
const slashGroups = ["skill", "mcp"] as const

export type SlashGroup = keyof typeof groups
export type SlashCategory = {
  type: "category"
  id: string
  group: SlashGroup
  title: string
  items: SlashCommand[]
}
export type SlashItem = SlashCommand | SlashCategory

export function slashCategories(commands: SlashCommand[]): SlashCategory[] {
  return slashGroups.flatMap((group) => {
    const items = commands.filter((cmd) => cmd.group === group)
    if (!items.length) return []
    return [
      {
        type: "category" as const,
        id: "category." + group,
        group,
        title: groups[group].title,
        items,
      },
    ]
  })
}

const slashIcons: Record<string, IconProps["name"]> = {
  "workspace.toggle": "tree-structure",
  "prompt.goal": "target",
  "session.new": "new-session",
  "session.undo": "lu-undo-2",
  "session.redo": "lu-redo",
  "session.revertTo": "arrow-undo-down",
  "session.compact": "compress",
  "session.fork": "fork",
  "preview.toggle": "browser",
  "custom.init": "lu-file-plus",
  "custom.review": "review",
  "custom.ai-deps": "database",
  "custom.changelog": "lu-file-text",
  "custom.commit": "github",
  "custom.issues": "lu-list-checks",
  "custom.learn": "brain",
  "custom.rmslop": "lu-wrench",
  "custom.spellcheck": "lu-file-text",
  "custom.translate": "globe",
}

const slashTones: Partial<Record<string, PromptMenuIconTone>> = {
  "workspace.toggle": "pink",
  "prompt.goal": "green",
  "session.new": "blue",
  "session.undo": "amber",
  "session.redo": "copper",
  "session.revertTo": "violet",
  "session.compact": "coral",
  "session.fork": "lime",
  "preview.toggle": "cyan",
  "custom.init": "teal",
  "custom.review": "indigo",
  "custom.ai-deps": "cyan",
  "custom.changelog": "indigo",
  "custom.commit": "green",
  "custom.issues": "amber",
  "custom.learn": "violet",
  "custom.rmslop": "coral",
  "custom.spellcheck": "red",
  "custom.translate": "lime",
}

const slashCopy: Record<string, { title: string; description: string }> = {
  "workspace.toggle": { title: "切换工作区", description: "显示或隐藏项目工作区" },
  "prompt.goal": {
    title: "目标模式",
    description: "创建目标，或输入 status、pause、resume、edit、cancel 管理当前目标",
  },
  "session.new": { title: "新建任务", description: "开始一个新任务" },
  "session.undo": { title: "撤销", description: "撤销上一条消息" },
  "session.redo": { title: "重做", description: "恢复上一条撤销的消息" },
  "session.revertTo": { title: "回滚到某一轮", description: "选择一条消息并回到它之前的状态" },
  "session.compact": { title: "压缩", description: "压缩会话上下文，可补充摘要重点" },
  "session.fork": { title: "从消息分叉", description: "从之前的消息创建新任务" },
  "preview.toggle": { title: "切换浏览器预览", description: "打开浏览器预览面板" },
  "custom.init": { title: "初始化项目说明", description: "根据项目内容生成 AGENTS.md" },
  "custom.review": { title: "审查代码改动", description: "审查未提交改动、提交、分支或 PR" },
  "custom.ai-deps": { title: "检查 AI SDK 依赖更新", description: "查看可升级的次要版本和补丁版本" },
  "custom.changelog": { title: "生成更新日志", description: "根据结构化提交信息生成发布说明" },
  "custom.commit": { title: "提交并推送代码", description: "检查改动并创建提交，然后推送" },
  "custom.issues": { title: "查找相关 Issue", description: "搜索与当前问题相关的 GitHub Issue" },
  "custom.learn": { title: "整理项目知识", description: "提取值得记录的项目经验" },
  "custom.rmslop": { title: "清理冗余代码", description: "检查并移除不必要或不一致的改动" },
  "custom.spellcheck": { title: "检查 Markdown 拼写", description: "检查改动文档中的拼写和语法" },
  "custom.translate": { title: "翻译改动内容", description: "将改动中的英文内容翻译为其他语言" },
}

export function slashCommand(command: SlashCommand): SlashCommand {
  if (command.group) return command
  return { ...command, ...slashCopy[command.id] }
}

export function slashIcon(command: SlashItem): IconProps["name"] {
  if (command.group) return groups[command.group].icon
  return slashIcons[command.id] ?? "console"
}

const pluginColors = Object.values(promptMenuIconColors)

export function slashIconColor(command: SlashItem): string {
  if (command.type === "category") return promptMenuIconColors[groups[command.group].tone]
  const tone = slashTones[command.id]
  if (tone) return promptMenuIconColors[tone]
  // Plugin commands retain their color when the list is filtered or reordered.
  let hash = 0
  for (const char of command.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return pluginColors[hash % pluginColors.length] ?? promptMenuIconColors.blue
}

type PromptPopoverProps = {
  popover: "at" | "slash" | null
  anchor: () => HTMLElement | undefined
  setSlashPopoverRef: (el: HTMLDivElement) => void
  atFlat: AtOption[]
  atActive?: string
  atKey: (item: AtOption) => string
  setAtActive: (id: string) => void
  onAtSelect: (item: AtOption) => void
  slashFlat: SlashItem[]
  slashActive?: string
  setSlashActive: (id: string) => void
  onSlashSelect: (item: SlashItem) => void
  slashScope?: SlashCategory
  categories: SlashCategory[]
  onSlashBack: () => void
  commandKeybind: (id: string) => string | undefined
  t: (key: string) => string
}

export const PromptPopover: Component<PromptPopoverProps> = (props) => {
  const [position, setPosition] = createSignal({ left: 0, bottom: 0, width: 0 })

  createEffect(() => {
    if (!props.popover) return
    const update = () => {
      const anchor = props.anchor()
      if (!anchor?.isConnected) return
      const rect = anchor.getBoundingClientRect()
      const width = Math.min(rect.width, window.innerWidth - 16)
      setPosition({
        left: Math.min(rect.left, window.innerWidth - width - 8),
        bottom: window.innerHeight - rect.top + 8,
        width,
      })
    }
    update()
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    onCleanup(() => {
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
    })
  })

  return (
    <Portal mount={document.body}>
      <Show when={props.popover}>
        <div
          ref={(el) => {
            props.setSlashPopoverRef(el)
          }}
          style={{
            position: "fixed",
            left: position().left + "px",
            bottom: position().bottom + "px",
            width: position().width + "px",
            "max-height": "min(20rem, calc(100vh - 16px))",
          }}
          class="max-h-80 min-h-10
                 z-30 overflow-auto flex flex-col p-2 rounded-[12px]
                 border border-border bg-popover shadow-[var(--shadow-md)]"
          onMouseDown={(e) => e.preventDefault()}
        >
          <Switch>
            <Match when={props.popover === "at"}>
              <Show
                when={props.atFlat.length > 0}
                fallback={<div class="text-foreground-subtle px-2 py-1">{props.t("prompt.popover.emptyResults")}</div>}
              >
                <For each={props.atFlat}>
                  {(item) => {
                    const key = props.atKey(item)

                    if (item.type === "category") {
                      return (
                        <button
                          class="w-full flex items-center justify-between gap-x-3 rounded-md px-2 py-1"
                          classList={{ "bg-hover": props.atActive === key }}
                          data-at-active={props.atActive === key ? "true" : undefined}
                          onClick={() => props.onAtSelect(item)}
                          onMouseEnter={() => props.setAtActive(key)}
                        >
                          <div class="flex items-center gap-x-2 min-w-0">
                            <Icon
                              name={item.category === "rule" ? "shield" : "brain"}
                              size="small"
                              class="text-icon-interactive-base shrink-0"
                            />
                            <span class="text-14-regular text-foreground whitespace-nowrap">{item.display}</span>
                            <span class="text-13-regular text-foreground-subtle truncate">{item.description}</span>
                          </div>
                          <Icon name="chevron-right" size="small" class="text-foreground-subtle shrink-0" />
                        </button>
                      )
                    }

                    if (item.type === "rule") {
                      return (
                        <button
                          class="w-full flex items-center gap-x-2 rounded-md px-2 py-0.5"
                          classList={{ "bg-hover": props.atActive === key }}
                          data-at-active={props.atActive === key ? "true" : undefined}
                          onClick={() => props.onAtSelect(item)}
                          onMouseEnter={() => props.setAtActive(key)}
                        >
                          <Icon name="shield" size="small" class="text-icon-interactive-base shrink-0" />
                          <span class="text-14-regular text-foreground whitespace-nowrap">@{item.name}</span>
                          <Show when={item.description || item.display !== item.name}>
                            <span class="text-13-regular text-foreground-subtle truncate">
                              {item.description || item.display}
                            </span>
                          </Show>
                        </button>
                      )
                    }

                    if (item.type === "agent") {
                      return (
                        <button
                          class="w-full flex items-center gap-x-2 rounded-md px-2 py-0.5"
                          classList={{ "bg-hover": props.atActive === key }}
                          data-at-active={props.atActive === key ? "true" : undefined}
                          onClick={() => props.onAtSelect(item)}
                          onMouseEnter={() => props.setAtActive(key)}
                        >
                          <img
                            src={agentAvatarSrc(item.name)}
                            alt=""
                            draggable={false}
                            class="size-4 shrink-0 rounded object-cover"
                          />
                          <span class="text-14-regular text-foreground whitespace-nowrap">@{item.name}</span>
                          <Show when={item.display !== item.name}>
                            <span class="text-13-regular text-foreground-subtle truncate">{item.display}</span>
                          </Show>
                        </button>
                      )
                    }

                    const isDirectory = item.path.endsWith("/")
                    const directory = isDirectory ? item.path : getDirectory(item.path)
                    const filename = isDirectory ? "" : getFilename(item.path)

                    return (
                      <button
                        class="w-full flex items-center gap-x-2 rounded-md px-2 py-0.5"
                        classList={{ "bg-hover": props.atActive === key }}
                        data-at-active={props.atActive === key ? "true" : undefined}
                        onClick={() => props.onAtSelect(item)}
                        onMouseEnter={() => props.setAtActive(key)}
                      >
                        <FileIcon node={{ path: item.path, type: "file" }} class="shrink-0 size-4" />
                        <div class="flex items-center text-14-regular min-w-0">
                          <span class="text-foreground-subtle whitespace-nowrap truncate min-w-0">{directory}</span>
                          <Show when={!isDirectory}>
                            <span class="text-foreground whitespace-nowrap">{filename}</span>
                          </Show>
                        </div>
                      </button>
                    )
                  }}
                </For>
              </Show>
            </Match>
            <Match when={props.popover === "slash"}>
              <div class="@container flex min-h-0" data-component="slash-menu" data-group={props.slashScope?.group}>
                <Show when={props.slashScope}>
                  <div class="hidden @[480px]:flex w-36 shrink-0 flex-col gap-1 pr-2 mr-2 border-r border-border">
                    <For each={props.categories}>
                      {(category) => (
                        <button
                          type="button"
                          data-slash-group={category.group}
                          aria-pressed={props.slashScope?.group === category.group}
                          class="flex items-center gap-2 rounded-md px-2 py-2 hover:bg-hover text-13-medium text-foreground"
                          classList={{ "bg-hover": props.slashScope?.group === category.group }}
                          onClick={() => props.onSlashSelect(category)}
                        >
                          <Icon name={slashIcon(category)} size="small" style={{ color: slashIconColor(category) }} />
                          {category.title}
                          <span class="ml-auto text-12-regular text-foreground-subtle">{category.items.length}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
                <div class="flex flex-1 min-w-0 flex-col">
                  <Show when={props.slashScope}>
                    {(scope) => (
                      <div class="flex shrink-0 items-center gap-2 pb-1 mb-1 border-b border-border">
                        <button
                          type="button"
                          data-action="slash-back"
                          class="flex items-center gap-1 rounded-md p-1.5 text-13-regular text-foreground-subtle hover:bg-hover"
                          onClick={props.onSlashBack}
                        >
                          <Icon name="chevron-left" size="small" />
                          {props.t("common.back")}
                        </button>
                        <span class="text-14-medium text-foreground">{scope().title}</span>
                        <span class="text-12-regular text-foreground-subtle">{props.slashFlat.length}</span>
                        <span class="ml-auto mr-2 text-12-regular text-foreground-subtle">Esc</span>
                      </div>
                    )}
                  </Show>
                  <div class="overflow-y-auto min-h-0" role="group" aria-label={props.slashScope?.title}>
                    <Show
                      when={props.slashFlat.length > 0}
                      fallback={
                        <div class="text-foreground-subtle px-2 py-1">{props.t("prompt.popover.emptyCommands")}</div>
                      }
                    >
                      <For each={props.slashFlat}>
                        {(cmd) => {
                          const category = cmd.type === "category"
                          const name = category ? cmd.title : cmd.title === cmd.trigger ? "/" + cmd.trigger : cmd.title
                          const description = category ? undefined : cmd.description
                          return (
                            <button
                              type="button"
                              data-slash-id={cmd.id}
                              title={description ? name + "\n" + description : name}
                              aria-label={category || cmd.title === cmd.trigger ? name : name + " /" + cmd.trigger}
                              aria-expanded={category ? props.slashScope?.id === cmd.id : undefined}
                              class="w-full flex items-center gap-2.5 rounded-md px-2 py-1.5 text-left"
                              classList={{ "bg-hover": props.slashActive === cmd.id }}
                              onClick={() => props.onSlashSelect(cmd)}
                              onMouseEnter={() => props.setSlashActive(cmd.id)}
                            >
                              <span
                                class="size-8 rounded-lg flex items-center justify-center shrink-0"
                                style={{
                                  "--command-color": slashIconColor(cmd),
                                  background: "color-mix(in srgb, var(--command-color) 10%, transparent)",
                                }}
                              >
                                <Icon name={slashIcon(cmd)} size="small" style={{ color: "var(--command-color)" }} />
                              </span>
                              <span class="flex flex-col min-w-0 flex-1">
                                <span class="text-14-medium text-foreground truncate">{name}</span>
                                <Show when={description}>
                                  <span class="text-12-regular text-foreground-subtle truncate">{description}</span>
                                </Show>
                              </span>
                              <span class="flex items-center gap-2 shrink-0 max-w-[45%] text-12-regular text-foreground-subtle">
                                {category ? (
                                  <>
                                    <span>{cmd.items.length}</span>
                                    <Icon name="chevron-right" size="small" />
                                  </>
                                ) : (
                                  <>
                                    <Show when={cmd.title !== cmd.trigger}>
                                      <span class="px-1.5 py-0.5 bg-surface rounded truncate">/{cmd.trigger}</span>
                                    </Show>
                                    <Show when={!props.slashScope && cmd.group}>
                                      {(group) => groups[group()].title}
                                    </Show>
                                    <Show when={props.commandKeybind(cmd.id)}>
                                      {(key) => <span class="truncate">{key()}</span>}
                                    </Show>
                                  </>
                                )}
                              </span>
                            </button>
                          )
                        }}
                      </For>
                    </Show>
                  </div>
                </div>
              </div>
            </Match>
          </Switch>
        </div>
      </Show>
    </Portal>
  )
}
