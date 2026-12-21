import { useParams } from "@solidjs/router"
import { createSimpleContext } from "@novaway/ui/context"
import { checksum } from "@novaway/core/util/encode"
import { useSessionIdentity } from "@/context/session-identity"
import { createMemo, createRoot, getOwner, onCleanup, onMount } from "solid-js"
import { createStore, type SetStoreFunction } from "solid-js/store"
import type { FileSelection } from "@/context/file"
import { useSDK } from "@/context/sdk"
import { decode64 } from "@/utils/base64"
import { pathKey } from "@/utils/path-key"
import { Persist, persisted } from "@/utils/persist"

interface PartBase {
  content: string
  start: number
  end: number
}

export interface TextPart extends PartBase {
  type: "text"
}

export interface FileAttachmentPart extends PartBase {
  type: "file"
  path: string
  selection?: FileSelection
}

export interface AgentPart extends PartBase {
  type: "agent"
  name: string
}

export interface ImageAttachmentPart {
  type: "image"
  id: string
  filename: string
  mime: string
  dataUrl: string
}

export type ContentPart = TextPart | FileAttachmentPart | AgentPart | ImageAttachmentPart
export type Prompt = ContentPart[]

export type FileContextItem = {
  type: "file"
  path: string
  selection?: FileSelection
  comment?: string
  commentID?: string
  commentOrigin?: "review" | "file"
  preview?: string
}

/**
 * 对话/代码引用：用户在聊天区或文件预览里选中一段内容后「添加到当前任务」，
 * 它作为一张引用卡片挂在输入框上方，
 * 而不是把原文直接塞进输入框。发送时以 synthetic 文本块带给模型，
 * 不污染用户自己写的那句话。
 */
export type QuoteContextItem = {
  type: "quote"
  text: string
  /** 展示用来源标签，例如「AI 回答」/「src/a.ts 第 3-7 行」。 */
  label?: string
  /** 文件引用时的路径（发给模型时保留来源）。 */
  path?: string
  /** 用户针对该引用写下的修改要求。 */
  comment?: string
}

export type ContextItem = FileContextItem | QuoteContextItem

export const DEFAULT_PROMPT: Prompt = [{ type: "text", content: "", start: 0, end: 0 }]

function isSelectionEqual(a?: FileSelection, b?: FileSelection) {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.startLine === b.startLine && a.startChar === b.startChar && a.endLine === b.endLine && a.endChar === b.endChar
  )
}

function isPartEqual(partA: ContentPart, partB: ContentPart) {
  switch (partA.type) {
    case "text":
      return partB.type === "text" && partA.content === partB.content
    case "file":
      return partB.type === "file" && partA.path === partB.path && isSelectionEqual(partA.selection, partB.selection)
    case "agent":
      return partB.type === "agent" && partA.name === partB.name
    case "image":
      return partB.type === "image" && partA.id === partB.id
  }
}

export function isPromptEqual(promptA: Prompt, promptB: Prompt): boolean {
  if (promptA.length !== promptB.length) return false
  for (let i = 0; i < promptA.length; i++) {
    if (!isPartEqual(promptA[i], promptB[i])) return false
  }
  return true
}

function cloneSelection(selection?: FileSelection) {
  if (!selection) return undefined
  return { ...selection }
}

function clonePart(part: ContentPart): ContentPart {
  if (part.type === "text") return { ...part }
  if (part.type === "image") return { ...part }
  if (part.type === "agent") return { ...part }
  return {
    ...part,
    selection: cloneSelection(part.selection),
  }
}

function clonePrompt(prompt: Prompt): Prompt {
  return prompt.map(clonePart)
}

function contextItemKey(item: ContextItem) {
  if (item.type === "quote") {
    const comment = item.comment?.trim()
    const path = JSON.stringify([item.path, item.label])
    return `quote:${path}:${checksum(item.text) ?? item.text}:${checksum(comment ?? "") ?? comment ?? ""}`
  }
  const start = item.selection?.startLine
  const end = item.selection?.endLine
  const key = `${item.type}:${item.path}:${start}:${end}`

  if (item.commentID) {
    return `${key}:c=${item.commentID}`
  }

  const comment = item.comment?.trim()
  if (!comment) return key
  const digest = checksum(comment) ?? comment
  return `${key}:c=${digest.slice(0, 8)}`
}

function isCommentItem(item: ContextItem | (ContextItem & { key: string })) {
  return item.type === "file" && !!item.comment?.trim()
}

function createPromptActions(
  setStore: SetStoreFunction<{
    prompt: Prompt
    cursor?: number
    context: {
      items: (ContextItem & { key: string })[]
    }
  }>,
) {
  return {
    set(prompt: Prompt, cursorPosition?: number) {
      const next = clonePrompt(prompt)
      // 持久化按 setter 调用序列化，内容与光标一起提交，避免每次输入写两份草稿。
      if (cursorPosition === undefined) setStore("prompt", next)
      else setStore({ prompt: next, cursor: cursorPosition })
    },
    reset() {
      setStore({ prompt: clonePrompt(DEFAULT_PROMPT), cursor: 0 })
    },
  }
}

const WORKSPACE_KEY = "__workspace__"
const MAX_PROMPT_SESSIONS = 20

type PromptGoalState = {
  goalMode: boolean
  longTaskEnabled: boolean
  goalMaxIterations: number
  longTaskCriteria: string
  longTaskToolBudget: number
}

type PromptSession = ReturnType<typeof createPromptSession>

type Scope = {
  dir: string
  id?: string
}

type PromptCacheEntry = {
  value: PromptSession
  dispose: VoidFunction
}

function createPromptSession(dir: string, id: string | undefined) {
  const legacy = `${dir}/prompt${id ? "/" + id : ""}.v2`

  const draft = createStore<{
    prompt: Prompt
    cursor?: number
    context: { items: (ContextItem & { key: string })[] }
  }>({ prompt: clonePrompt(DEFAULT_PROMPT), cursor: undefined, context: { items: [] } })
  const [store, setStore, _, ready] = persisted(Persist.scoped(dir, id, "prompt", [legacy]), draft)

  const actions = createPromptActions(setStore)
  const edits = createPromptActions(draft[1])
  let pause: number | undefined
  let deadline: number | undefined
  const cancelSave = () => {
    if (deadline === undefined) return
    window.clearTimeout(pause)
    window.clearTimeout(deadline)
    pause = undefined
    deadline = undefined
    window.removeEventListener("pagehide", flush)
    window.removeEventListener("blur", flush)
    document.removeEventListener("visibilitychange", onVisibility)
  }
  const flush = () => {
    if (deadline === undefined) return
    cancelSave()
    // The persisted setter serializes the current store, including attachments.
    // Reuse the cursor so flushing never replaces the editor's live parts.
    setStore("cursor", store.cursor)
  }
  const onVisibility = () => {
    if (document.hidden) flush()
  }
  onCleanup(flush)
  const [goal, setGoal] = createStore<PromptGoalState>({
    goalMode: false,
    longTaskEnabled: false,
    goalMaxIterations: 0,
    longTaskCriteria: "",
    longTaskToolBudget: 0,
  })

  return {
    ready,
    goal: {
      state: goal,
      set: setGoal,
    },
    current: () => store.prompt,
    cursor: createMemo(() => store.cursor),
    dirty: () => !isPromptEqual(store.prompt, DEFAULT_PROMPT),
    context: {
      items: createMemo(() => store.context.items),
      add(item: ContextItem) {
        const key = contextItemKey(item)
        if (store.context.items.find((x) => x.key === key)) return
        setStore("context", "items", (items) => [...items, { key, ...item }])
      },
      remove(key: string) {
        setStore("context", "items", (items) => items.filter((x) => x.key !== key))
      },
      removeComment(path: string, commentID: string) {
        setStore("context", "items", (items) =>
          items.filter((item) => !(item.type === "file" && item.path === path && item.commentID === commentID)),
        )
      },
      updateComment(path: string, commentID: string, next: Partial<FileContextItem> & { comment?: string }) {
        setStore("context", "items", (items) =>
          items.map((item) => {
            if (item.type !== "file" || item.path !== path || item.commentID !== commentID) return item
            const value = { ...item, ...next }
            return { ...value, key: contextItemKey(value) }
          }),
        )
      },
      replaceComments(items: FileContextItem[]) {
        setStore("context", "items", (current) => [
          ...current.filter((item) => !isCommentItem(item)),
          ...items.map((item) => ({ ...item, key: contextItemKey(item) })),
        ])
      },
    },
    edit(parts: Prompt, cursor: number) {
      // Until hydration completes use the persisted setter to guard against a late read.
      if (!ready()) return actions.set(parts, cursor)
      edits.set(parts, cursor)
      window.clearTimeout(pause)
      pause = window.setTimeout(flush, 300)
      if (deadline !== undefined) return
      deadline = window.setTimeout(flush, 2000)
      window.addEventListener("pagehide", flush)
      window.addEventListener("blur", flush)
      document.addEventListener("visibilitychange", onVisibility)
    },
    flush,
    set(parts: Prompt, cursor?: number) {
      cancelSave()
      actions.set(parts, cursor)
    },
    reset() {
      cancelSave()
      actions.reset()
    },
  }
}

export const { use: usePrompt, provider: PromptProvider } = createSimpleContext({
  name: "Prompt",
  gate: false,
  init: () => {
    const params = useSessionIdentity(useParams)
    const sdk = useSDK()
    const cache = new Map<string, PromptCacheEntry>()

    const disposeAll = () => {
      for (const entry of cache.values()) {
        entry.dispose()
      }
      cache.clear()
    }

    onCleanup(disposeAll)

    const prune = () => {
      while (cache.size > MAX_PROMPT_SESSIONS) {
        const first = cache.keys().next().value
        if (!first) return
        const entry = cache.get(first)
        entry?.dispose()
        cache.delete(first)
      }
    }

    const owner = getOwner()
    const load = (dir: string, id: string | undefined) => {
      // Retain unsent text and goal settings across equivalent workspace route slugs.
      const directory = dir === "global-chat" ? dir : pathKey(decode64(dir) ?? dir)
      const key = `${directory}:${id ?? WORKSPACE_KEY}`
      const existing = cache.get(key)
      if (existing) {
        cache.delete(key)
        cache.set(key, existing)
        return existing.value
      }

      const entry = createRoot(
        (dispose) => ({
          value: createPromptSession(dir, id),
          dispose,
        }),
        owner,
      )

      cache.set(key, entry)
      prune()
      return entry.value
    }

    // 无项目聊天没有 :dir 路由参数，草稿按 SDK 目录（global-chat）存取。
    const session = createMemo(() => load(params.dir ?? sdk.directory, params.id))
    const pick = (scope?: Scope) => (scope ? load(scope.dir, scope.id) : session())

    const onPluginCommand = (event: Event) => {
      const detail = (event as CustomEvent<{ command?: unknown }>).detail
      if (!detail || typeof detail.command !== "string" || detail.command.length === 0) return
      const text = `/${detail.command} `
      session().set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
      window.dispatchEvent(new CustomEvent("novaway:focus-prompt"))
    }
    onMount(() => window.addEventListener("novaway:plugin-command", onPluginCommand))
    onCleanup(() => window.removeEventListener("novaway:plugin-command", onPluginCommand))

    return {
      get goal() {
        return session().goal
      },
      draft: pick,
      edit: (parts: Prompt, cursor: number) => session().edit(parts, cursor),
      flush: () => session().flush(),
      ready: () => session().ready,
      current: () => session().current(),
      cursor: () => session().cursor(),
      dirty: () => session().dirty(),
      context: {
        items: () => session().context.items(),
        add: (item: ContextItem) => session().context.add(item),
        remove: (key: string) => session().context.remove(key),
        removeComment: (path: string, commentID: string) => session().context.removeComment(path, commentID),
        updateComment: (path: string, commentID: string, next: Partial<FileContextItem> & { comment?: string }) =>
          session().context.updateComment(path, commentID, next),
        replaceComments: (items: FileContextItem[]) => session().context.replaceComments(items),
      },
      set: (prompt: Prompt, cursorPosition?: number, scope?: Scope) => pick(scope).set(prompt, cursorPosition),
      reset: (scope?: Scope) => pick(scope).reset(),
    }
  },
})
