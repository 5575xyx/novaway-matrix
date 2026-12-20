import { onCleanup, onMount } from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { showToast } from "@novaway/ui/toast"
import { usePrompt, type ContentPart, type ImageAttachmentPart } from "@/context/prompt"
import { useLanguage } from "@/context/language"
import { uuid } from "@/utils/uuid"
import { WORKSPACE_FILE_DRAG_MIME, readWorkspaceFileDragPayload } from "@/utils/workspace-file-drag"
import { getCursorPosition } from "./editor-dom"
import { attachmentMime } from "./files"
import { createDragFeedback } from "./drag-feedback"
import { normalizePaste, pasteMode } from "./paste"
import { MATERIALS_ATTACH_EVENT, type MaterialsAttachPayload } from "@/pages/materials-space-events"

function dataUrl(file: File, mime: string) {
  return new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.addEventListener("error", () => resolve(""))
    reader.addEventListener("load", () => {
      const value = typeof reader.result === "string" ? reader.result : ""
      const idx = value.indexOf(",")
      if (idx === -1) {
        resolve(value)
        return
      }
      resolve(`data:${mime};base64,${value.slice(idx + 1)}`)
    })
    reader.readAsDataURL(file)
  })
}

type PromptAttachmentsInput = {
  composer?: symbol
  scope: () => string
  sessionID: () => string | undefined
  directory: () => string
  editor: () => HTMLDivElement | undefined
  isDialogActive: () => boolean
  setDraggingType: (type: "image" | "@mention" | null) => void
  focusEditor: () => void
  addPart: (part: ContentPart) => boolean
  readClipboardImage?: () => Promise<File | null>
}

export function createPromptAttachments(
  input: PromptAttachmentsInput,
  events: Document = document,
  globalEvents: Window = window,
) {
  const prompt = usePrompt()
  const language = useLanguage()

  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  const addAttachments = async (files: File[], toast = true, instruction?: string) => {
    const scope = input.scope()
    const current = () => !disposed && scope === input.scope()
    const failed: File[] = []
    const unsupported: string[] = []
    let found = false
    for (const file of files) {
      if (!current()) break
      try {
        const mime = await attachmentMime(file)
        if (!mime) {
          unsupported.push(file.name)
          continue
        }
        const url = await dataUrl(file, mime)
        const editor = input.editor()
        if (!current() || !editor) break
        if (!url) {
          failed.push(file)
          continue
        }
        const attachment: ImageAttachmentPart = {
          type: "image",
          id: uuid(),
          filename: file.name,
          mime,
          dataUrl: url,
        }
        const parts = prompt.current()
        if (instruction) {
          const start = parts.reduce((n, part) => n + (part.type === "image" ? 0 : part.content.length), 0)
          const content = (start ? "\n\n" : "") + instruction
          const end = start + content.length
          prompt.set([...parts, { type: "text", content, start, end }, attachment], end)
        } else {
          prompt.set([...parts, attachment], prompt.cursor() ?? getCursorPosition(editor))
        }
        found = true
      } catch {
        failed.push(file)
      }
    }
    if (toast && current() && unsupported.length) {
      showToast({ title: language.t("prompt.toast.pasteUnsupported.title"), description: unsupported.join(", ") })
    }
    if (toast && current() && failed.length) {
      showToast({
        title: language.t("prompt.attachment.failed"),
        description: failed.map((item) => item.name).join(", "),
        actions: [
          {
            label: language.t("run.action.retry"),
            onClick: () => {
              if (current()) void addAttachments(failed)
            },
          },
        ],
      })
    }
    return found
  }
  const addAttachment = (file: File) => addAttachments([file])

  const moveAttachment = (id: string, target: string) => {
    const parts = prompt.current()
    const images = parts.filter((part): part is ImageAttachmentPart => part.type === "image")
    const from = images.findIndex((item) => item.id === id)
    const to = images.findIndex((item) => item.id === target)
    if (from < 0 || to < 0 || from === to) return
    images.splice(to, 0, ...images.splice(from, 1))
    let index = 0
    prompt.set(
      parts.map((part) => (part.type === "image" ? images[index++] : part)),
      prompt.cursor(),
    )
  }

  const clearAttachments = () => {
    prompt.set(
      prompt.current().filter((part) => part.type !== "image"),
      prompt.cursor(),
    )
    input.focusEditor()
  }

  const removeAttachment = (id: string) => {
    const current = prompt.current()
    const next = current.filter((part) => part.type !== "image" || part.id !== id)
    prompt.set(next, prompt.cursor())
  }

  const handlePaste = async (event: ClipboardEvent) => {
    const clipboardData = event.clipboardData
    if (!clipboardData) return

    event.preventDefault()
    event.stopPropagation()

    const files = Array.from(clipboardData.items).flatMap((item) => {
      if (item.kind !== "file") return []
      const file = item.getAsFile()
      return file ? [file] : []
    })

    if (files.length > 0) {
      await addAttachments(files)
      return
    }

    const plainText = clipboardData.getData("text/plain") ?? ""

    // Desktop: Browser clipboard has no images and no text, try platform's native clipboard for images
    if (input.readClipboardImage && !plainText) {
      const file = await input.readClipboardImage()
      if (file) {
        await addAttachment(file)
        return
      }
    }

    if (!plainText) return

    const text = normalizePaste(plainText)

    const put = () => {
      if (input.addPart({ type: "text", content: text, start: 0, end: 0 })) return true
      input.focusEditor()
      return input.addPart({ type: "text", content: text, start: 0, end: 0 })
    }

    if (pasteMode(text) === "manual") {
      put()
      return
    }

    const inserted = typeof document.execCommand === "function" && document.execCommand("insertText", false, text)
    if (inserted) return

    put()
  }

  const dragFeedback = createDragFeedback(input.setDraggingType)
  const resetDragging = dragFeedback.reset

  const handleGlobalDragOver = (event: DragEvent) => {
    if (input.isDialogActive()) {
      resetDragging()
      return
    }

    const types = event.dataTransfer?.types
    const hasFiles = types?.includes("Files")
    const hasText = types?.includes("text/plain")
    const hasWorkspaceFile = types?.includes(WORKSPACE_FILE_DRAG_MIME)
    if (hasWorkspaceFile || hasText) {
      event.preventDefault()
      dragFeedback.activate("@mention")
    } else if (hasFiles) {
      event.preventDefault()
      dragFeedback.activate("image")
    }
  }

  const handleGlobalDragLeave = (event: DragEvent) => {
    if (!event.relatedTarget) resetDragging()
  }

  const handleGlobalDrop = async (event: DragEvent) => {
    resetDragging()
    if (input.isDialogActive()) return

    event.preventDefault()

    const workspaceFile = readWorkspaceFileDragPayload(event.dataTransfer)
    if (workspaceFile) {
      input.focusEditor()
      // 目录没有文件可读，作为 @ 路径引用插入，交给 agent 自行展开。
      if (workspaceFile.type === "directory") {
        input.addPart({ type: "text", content: `@${workspaceFile.path} `, start: 0, end: 0 })
        return
      }
      input.addPart({ type: "file", path: workspaceFile.path, content: "@" + workspaceFile.path, start: 0, end: 0 })
      return
    }

    const plainText = event.dataTransfer?.getData("text/plain")
    const filePrefix = "file:"
    if (plainText?.startsWith(filePrefix)) {
      const filePath = plainText.slice(filePrefix.length)
      input.focusEditor()
      input.addPart({ type: "file", path: filePath, content: "@" + filePath, start: 0, end: 0 })
      return
    }

    const dropped = event.dataTransfer?.files
    if (!dropped) return

    await addAttachments(Array.from(dropped))
  }

  const handleMaterialsAttach = (event: Event) => {
    const payload = (event as CustomEvent<MaterialsAttachPayload>).detail
    if (event.defaultPrevented || !payload?.filename) return
    if (payload.composer && payload.composer !== input.composer) return
    if (payload.targetDirectory && payload.targetDirectory !== input.directory()) return
    if (payload.targetSessionID !== input.sessionID()) return
    const scope = input.scope()
    if (payload.path && payload.directory === input.directory()) {
      event.preventDefault()
      input.focusEditor()
      input.addPart({ type: "file", path: payload.path, content: `@${payload.path}`, start: 0, end: 0 })
      payload.result = Promise.resolve(true)
      return
    }
    if (payload.file) {
      event.preventDefault()
      payload.result = addAttachments([payload.file], true, payload.instruction)
      return
    }
    if (!payload.url) return
    event.preventDefault()
    payload.result = fetch(payload.url)
      .then(async (response) => {
        if (!response.ok) throw new Error("Attachment unavailable")
        const blob = await response.blob()
        return new File([blob], payload.filename, { type: payload.mime || blob.type })
      })
      .then((file) => !disposed && scope === input.scope() && addAttachment(file))
      .catch(() => false)
  }

  onMount(() => {
    makeEventListener(events, "dragover", handleGlobalDragOver)
    makeEventListener(events, "dragleave", handleGlobalDragLeave)
    makeEventListener(events, "drop", handleGlobalDrop)
    makeEventListener(globalEvents, "dragend", resetDragging)
    makeEventListener(globalEvents, "drop", resetDragging)
    makeEventListener(globalEvents, "blur", resetDragging)
    makeEventListener(globalEvents, MATERIALS_ATTACH_EVENT, handleMaterialsAttach)
  })

  return {
    addAttachment,
    addAttachments,
    removeAttachment,
    moveAttachment,
    clearAttachments,
    handlePaste,
  }
}
