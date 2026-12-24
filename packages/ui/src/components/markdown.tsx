import { createMarkdownCache } from "./markdown-cache"
import { useMarked } from "../context/marked"
import { useI18n } from "../context/i18n"
import { useDialog } from "../context/dialog"
import { ImagePreview } from "./image-preview"
import DOMPurify from "dompurify"
import morphdom from "morphdom"
import { checksum } from "@novaway/core/util/encode"
import { copyMediaToClipboard } from "../util/clipboard"
import { downloadFile, filenameFromUrl } from "../util/download"
import { ComponentProps, createEffect, createMemo, createResource, createSignal, onCleanup, splitProps } from "solid-js"
import { isServer } from "solid-js/web"
import { sharePendingMarkdown } from "./markdown-pending"
import { plainHistoryHTML, plainStreamingRender, stream } from "./markdown-stream"
import { dirPath, filePath, fileReferences, urlPattern } from "./markdown-file-path"
import { fileIconArtwork } from "./file-icon"

type MarkdownPaint = { html: string; head?: string; tail?: string; prose?: boolean }
const emptyPaint: MarkdownPaint = { html: "" }

const cache = createMarkdownCache()

if (typeof window !== "undefined" && DOMPurify.isSupported) {
  DOMPurify.addHook("afterSanitizeAttributes", (node: Element) => {
    if (!(node instanceof HTMLAnchorElement)) return
    if (node.target !== "_blank") return

    const rel = node.getAttribute("rel") ?? ""
    const set = new Set(rel.split(/\s+/).filter(Boolean))
    set.add("noopener")
    set.add("noreferrer")
    node.setAttribute("rel", Array.from(set).join(" "))
  })
}

const config = {
  USE_PROFILES: { html: true, mathMl: true },
  SANITIZE_NAMED_PROPS: true,
  FORBID_TAGS: ["style"],
  FORBID_CONTENTS: ["style", "script"],
  ADD_TAGS: ["svg", "path", "img", "video"],
  ADD_ATTR: ["d", "viewBox", "preserveAspectRatio", "xmlns", "src", "alt", "controls", "width"],
}

const iconPaths = {
  wrap: '<path d="M3 5h14M3 10h11a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M3 15h3" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"/>',
  copy: '<path d="M6.2513 6.24935V2.91602H17.0846V13.7493H13.7513M13.7513 6.24935V17.0827H2.91797V6.24935H13.7513Z" stroke="currentColor" stroke-linecap="round"/>',
  check: '<path d="M5 11.9657L8.37838 14.7529L15 5.83398" stroke="currentColor" stroke-linecap="square"/>',
  download:
    '<path d="M13.9583 10.6257L10 14.584L6.04167 10.6257M10 2.08398V13.959M16.25 17.9173H3.75" stroke="currentColor" stroke-linecap="square"/>',
}

function sanitize(html: string) {
  if (!DOMPurify.isSupported) return ""
  return DOMPurify.sanitize(html, config)
}

function escape(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function fallback(markdown: string) {
  return escape(markdown).replace(/\r\n?/g, "\n").replace(/\n/g, "<br>")
}

type CopyLabels = {
  wrap: string
  collapseCode: string
  viewCode: string
  expandCode: string
  failed: string
  copy: string
  copied: string
  copyImage: string
  copyVideo: string
  download: string
}

function codeUrl(text: string) {
  const href = text.trim().replace(/[),.;!?]+$/, "")
  if (!urlPattern.test(href)) return
  try {
    const url = new URL(href)
    return url.toString()
  } catch {
    return
  }
}

// Markdown nodes are generated outside Solid; use the same artwork as FileIcon.
function attachFileIcon(element: HTMLElement, path: string, type: "file" | "directory") {
  if (element.firstElementChild?.getAttribute("data-component") === "file-icon") return
  const ns = "http://www.w3.org/2000/svg"
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("data-component", "file-icon")
  svg.setAttribute("aria-hidden", "true")
  const id = `markdown-file-icon-${crypto.randomUUID()}`
  svg.innerHTML = fileIconArtwork(path, type, id, false, () => {
    if (svg.parentNode === element) svg.innerHTML = fileIconArtwork(path, type, id)
  })
  element.setAttribute("data-file-reference", "")
  element.insertBefore(svg, element.firstChild)
}

function markProseFileIcons(root: HTMLElement) {
  // Reject whole highlighted blocks before visiting their individual tokens.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node instanceof Element) {
        return node.matches("pre, code, a, button, svg, [data-file-reference]")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_SKIP
      }
      return (node as Text).data.includes(".") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    },
  })
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  for (const node of nodes) {
    const references = fileReferences(node.data)
    if (!references.length) continue
    const fragment = document.createDocumentFragment()
    references.forEach((ref, index) => {
      fragment.append(node.data.slice(references[index - 1]?.end ?? 0, ref.start))
      const span = document.createElement("span")
      span.textContent = ref.path
      attachFileIcon(span, ref.path, "file")
      fragment.append(span)
    })
    fragment.append(node.data.slice(references.at(-1)?.end ?? 0))
    node.replaceWith(fragment)
  }
}

function markFileLinks(codeNodes: NodeListOf<HTMLElement>, clickable: boolean) {
  for (const code of codeNodes) {
    const parentLink =
      code.parentElement instanceof HTMLAnchorElement && code.parentElement.classList.contains("external-link")
        ? code.parentElement
        : null
    if (parentLink) continue
    const path = filePath(code.textContent ?? "")
    if (!path) continue
    const element = code as HTMLElement
    if (clickable) {
      element.setAttribute("data-file-open", "")
      element.setAttribute("data-file-path", path)
    }
    attachFileIcon(element, path, "file")
  }
}

/** 目录 chip：只加图标，不加 data-file-open —— 点开目录会开出空标签。 */
function markDirIcons(codeNodes: NodeListOf<HTMLElement>) {
  for (const element of codeNodes) {
    if (element.hasAttribute("data-file-open")) continue
    const path = dirPath(element.textContent ?? "")
    if (!path) continue
    attachFileIcon(element, path, "directory")
  }
}

function setupFileOpen(root: HTMLDivElement, onFileOpen: ((path: string) => void) | undefined) {
  if (!onFileOpen) return

  const handler = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const node = target.closest("[data-file-open]")
    if (!(node instanceof HTMLElement)) return
    const path = node.getAttribute("data-file-path")
    if (!path) return
    event.preventDefault()
    event.stopPropagation()
    onFileOpen(path)
  }

  root.addEventListener("click", handler)
  return () => {
    root.removeEventListener("click", handler)
  }
}

/**
 * 任务列表复选框：marked 输出的是 `disabled` 的复选框，阅读时点不动。
 * 宿主提供 `onTaskToggle` 时去掉 disabled，并给每个框标上序号（按文档顺序），
 * 点击时把序号交回去 —— 宿主据此改对应那一行的 `[ ]` / `[x]`。
 */
function markTaskBoxes(root: HTMLDivElement) {
  const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  boxes.forEach((box, index) => {
    box.removeAttribute("disabled")
    box.setAttribute("data-task-index", String(index))
    box.style.cursor = "pointer"
  })
}

function setupTaskToggle(root: HTMLDivElement, onTaskToggle: ((index: number) => void) | undefined) {
  if (!onTaskToggle) return

  const handler = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return
    const raw = target.getAttribute("data-task-index")
    if (raw === null) return
    event.preventDefault()
    event.stopPropagation()
    onTaskToggle(Number(raw))
  }

  root.addEventListener("click", handler)
  return () => {
    root.removeEventListener("click", handler)
  }
}

function setupLinkOpen(root: HTMLDivElement, onLinkOpen: ((url: string) => boolean | void) | undefined) {
  if (!onLinkOpen) return

  const handler = (event: MouseEvent) => {
    // Keep the browser's normal new-tab behavior for modified clicks. Plain
    // primary clicks are the ones the host can route into its embedded browser.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const target = event.target
    if (!(target instanceof Element)) return
    const node = target.closest("a[href]")
    if (!(node instanceof HTMLAnchorElement)) return
    const rawHref = node.getAttribute("href")?.trim() ?? ""
    if (!rawHref || rawHref.startsWith("#")) return
    const href = node.href
    if (!href) return

    const handled = onLinkOpen(href)
    if (handled !== false) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  root.addEventListener("click", handler)
  return () => {
    root.removeEventListener("click", handler)
  }
}

/**
 * `[[wikilink]]`：链接目标交给调用方按当前文件所在目录解析成真实路径。
 */
function setupWikiLinks(root: HTMLDivElement, onWikiLink: ((target: string) => void) | undefined) {
  if (!onWikiLink) return

  const handler = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const node = target.closest("[data-wikilink]")
    if (!(node instanceof HTMLElement)) return
    const value = node.getAttribute("data-wikilink")
    if (!value) return
    event.preventDefault()
    event.stopPropagation()
    onWikiLink(value)
  }

  root.addEventListener("click", handler)
  return () => {
    root.removeEventListener("click", handler)
  }
}

function createIcon(path: string, slot: string) {
  const icon = document.createElement("div")
  icon.setAttribute("data-component", "icon")
  icon.setAttribute("data-size", "small")
  icon.setAttribute("data-slot", slot)
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("data-slot", "icon-svg")
  svg.setAttribute("fill", "none")
  svg.setAttribute("viewBox", "0 0 20 20")
  svg.setAttribute("aria-hidden", "true")
  svg.innerHTML = path
  icon.appendChild(svg)
  return icon
}

function createCopyButton(labels: CopyLabels) {
  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("data-component", "icon-button")
  button.setAttribute("data-variant", "secondary")
  button.setAttribute("data-size", "small")
  button.setAttribute("data-slot", "markdown-copy-button")
  button.setAttribute("aria-label", labels.copy)
  button.setAttribute("data-tooltip", labels.copy)
  button.appendChild(createIcon(iconPaths.copy, "copy-icon"))
  button.appendChild(createIcon(iconPaths.check, "check-icon"))
  return button
}

function setCopyState(button: HTMLButtonElement, labels: CopyLabels, copied: boolean) {
  button.removeAttribute("data-copy-failed")
  if (copied) {
    button.setAttribute("data-copied", "true")
    button.setAttribute("aria-label", labels.copied)
    button.setAttribute("data-tooltip", labels.copied)
    return
  }
  button.removeAttribute("data-copied")
  button.setAttribute("aria-label", labels.copy)
  button.setAttribute("data-tooltip", labels.copy)
}

function ensureCodeWrapper(block: HTMLPreElement, labels: CopyLabels) {
  const parent = block.parentElement
  if (!parent) return
  const wrapped = parent.getAttribute("data-component") === "markdown-code"
  if (!wrapped) {
    const wrapper = document.createElement("div")
    wrapper.setAttribute("data-component", "markdown-code")
    wrapper.dataset.language = block.dataset.language || "text"
    parent.replaceChild(wrapper, block)
    wrapper.appendChild(block)
    const wrap = document.createElement("button")
    wrap.type = "button"
    wrap.setAttribute("data-slot", "markdown-wrap-button")
    wrap.setAttribute("aria-label", labels.wrap)
    wrap.setAttribute("aria-pressed", "false")
    wrap.title = labels.wrap
    wrap.appendChild(createIcon(iconPaths.wrap, "wrap-icon"))
    const fold = document.createElement("button")
    fold.type = "button"
    fold.setAttribute("data-slot", "markdown-fold-button")
    fold.setAttribute("aria-expanded", "true")
    fold.setAttribute("aria-label", labels.collapseCode)
    fold.title = labels.collapseCode
    fold.appendChild(createIcon('<path d="M5 12l5-5 5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>', "fold-icon"))
    const view = document.createElement("button")
    view.type = "button"
    view.dataset.slot = "markdown-view-button"
    view.title = labels.viewCode
    view.setAttribute("aria-label", view.title)
    view.appendChild(createIcon('<path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5" stroke="currentColor" stroke-width="1.5" fill="none"/>', "view-icon"))
    wrapper.appendChild(view)
    wrapper.appendChild(fold)
    wrapper.appendChild(wrap)
    wrapper.appendChild(createCopyButton(labels))
    return
  }

  const buttons = Array.from(parent.querySelectorAll('[data-slot="markdown-copy-button"]')).filter(
    (el): el is HTMLButtonElement => el instanceof HTMLButtonElement,
  )
  const wrap = parent.querySelector('[data-slot="markdown-wrap-button"]')
  if (wrap?.getAttribute("aria-pressed") === "true") parent.setAttribute("data-wrap", "true")
  else parent.removeAttribute("data-wrap")
  const fold = parent.querySelector('[data-slot="markdown-fold-button"]')
  if (fold?.getAttribute("aria-expanded") === "false") parent.setAttribute("data-collapsed", "true")
  else parent.removeAttribute("data-collapsed")

  if (buttons.length === 0) {
    parent.appendChild(createCopyButton(labels))
    return
  }

  for (const button of buttons.slice(1)) {
    button.remove()
  }
}

function markCodeLinks(codeNodes: NodeListOf<HTMLElement>) {
  for (const code of codeNodes) {
    const href = codeUrl(code.textContent ?? "")
    const parentLink =
      code.parentElement instanceof HTMLAnchorElement && code.parentElement.classList.contains("external-link")
        ? code.parentElement
        : null

    if (!href) {
      if (parentLink) parentLink.replaceWith(code)
      continue
    }

    if (parentLink) {
      parentLink.href = href
      continue
    }

    const link = document.createElement("a")
    link.href = href
    link.className = "external-link"
    link.target = "_blank"
    link.rel = "noopener noreferrer"
    code.parentNode?.replaceChild(link, code)
    link.appendChild(code)
  }
}

function decorate(root: HTMLDivElement, labels: CopyLabels, onFileOpen?: (path: string) => void) {
  for (const block of root.querySelectorAll("pre")) {
    ensureCodeWrapper(block, labels)
  }
  for (const strong of root.querySelectorAll("strong")) {
    strong.closest("p")?.setAttribute("data-has-strong", "")
  }
  const codes = root.querySelectorAll<HTMLElement>(":not(pre) > code")
  markCodeLinks(codes)
  markFileLinks(codes, !!onFileOpen)
  markDirIcons(codes)
  markProseFileIcons(root)
  for (const media of root.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video")) {
    if (media instanceof HTMLImageElement) media.style.cursor = "pointer"
    wrapMediaElement(media, labels)
  }
}

function setupImagePreview(root: HTMLDivElement, openImagePreview: (url: string, alt?: string) => void) {
  const handler = (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof HTMLImageElement)) return
    openImagePreview(target.src, target.alt)
  }
  root.addEventListener("click", handler)
  return () => {
    root.removeEventListener("click", handler)
  }
}

function setupCodeCopy(root: HTMLDivElement, getLabels: () => CopyLabels) {
  const timeouts = new Map<HTMLButtonElement, ReturnType<typeof setTimeout>>()

  const updateLabel = (button: HTMLButtonElement) => {
    const labels = getLabels()
    const copied = button.getAttribute("data-copied") === "true"
    setCopyState(button, labels, copied)
  }

  const handleClick = async (event: MouseEvent) => {
    const target = event.target
    if (!(target instanceof Element)) return

    const section = target.closest<HTMLButtonElement>('[data-slot="reply-outline"] > button')
    if (section) {
      const heading = root.querySelectorAll<HTMLElement>("h1,h2,h3,h4")[Number(section.dataset.outlineIndex)]
      if (heading) {
        heading.tabIndex = -1
        heading.focus({ preventScroll: true })
        heading.scrollIntoView({ block: "center", inline: "nearest" })
      }
      return
    }
    const fold = target.closest('[data-slot="markdown-fold-button"]')
    if (fold instanceof HTMLButtonElement) {
      const expanded = fold.getAttribute("aria-expanded") !== "true"
      const labels = getLabels()
      fold.setAttribute("aria-expanded", String(expanded))
      fold.title = expanded ? labels.collapseCode : labels.expandCode
      fold.setAttribute("aria-label", fold.title)
      const block = fold.closest('[data-component="markdown-code"]')
      if (expanded) block?.removeAttribute("data-collapsed")
      else block?.setAttribute("data-collapsed", "true")
      return
    }
    const wrap = target.closest('[data-slot="markdown-wrap-button"]')
    if (wrap instanceof HTMLButtonElement) {
      const wrapped = wrap.getAttribute("aria-pressed") !== "true"
      wrap.setAttribute("aria-pressed", String(wrapped))
      const block = wrap.closest('[data-component="markdown-code"]')
      if (wrapped) block?.setAttribute("data-wrap", "true")
      else block?.removeAttribute("data-wrap")
      return
    }
    const button = target.closest('[data-slot="markdown-copy-button"]')
    if (!(button instanceof HTMLButtonElement)) return
    const code = button.closest('[data-component="markdown-code"]')?.querySelector("code")
    const content = code?.textContent ?? ""
    if (!content) return
    const copied = await navigator.clipboard?.writeText(content).then(() => true, () => false)
    if (!root.contains(button)) return
    const labels = getLabels()
    setCopyState(button, labels, !!copied)
    if (!copied) {
      button.setAttribute("data-copy-failed", "true")
      button.setAttribute("aria-label", labels.failed)
      button.setAttribute("data-tooltip", labels.failed)
    }
    const existing = timeouts.get(button)
    if (existing) clearTimeout(existing)
    const timeout = setTimeout(() => {
      timeouts.delete(button)
      setCopyState(button, labels, false)
    }, 2000)
    timeouts.set(button, timeout)
  }

  const buttons = Array.from(root.querySelectorAll('[data-slot="markdown-copy-button"]'))
  for (const button of buttons) {
    if (button instanceof HTMLButtonElement) updateLabel(button)
  }

  const navigateOutline = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const outline = target.parentElement
    if (!(outline instanceof HTMLDetailsElement) || !outline.open || outline.dataset.slot !== "reply-outline") return
    const summary = outline.querySelector("summary")
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      outline.open = false
      summary?.focus()
      return
    }
    const destinations: Record<string, Element | null> = {
      ArrowDown: target.nextElementSibling,
      ArrowUp: target.previousElementSibling,
      Home: summary,
      End: outline.lastElementChild,
    }
    const next = destinations[event.key]
    if (!(next instanceof HTMLElement)) return
    event.preventDefault()
    event.stopPropagation()
    next.focus()
  }

  root.addEventListener("keydown", navigateOutline)
  root.addEventListener("click", handleClick)

  return () => {
    root.removeEventListener("keydown", navigateOutline)
    root.removeEventListener("click", handleClick)
    for (const timeout of timeouts.values()) {
      clearTimeout(timeout)
    }
  }
}

function createMediaButton(iconPath: string, label: string, onClick: () => void) {
  const button = document.createElement("button")
  button.type = "button"
  button.setAttribute("data-component", "icon-button")
  button.setAttribute("data-variant", "secondary")
  button.setAttribute("data-size", "small")
  button.setAttribute("aria-label", label)
  button.style.display = "flex"
  button.style.alignItems = "center"
  button.style.justifyContent = "center"
  button.style.padding = "4px"
  button.style.background = "color-mix(in srgb, var(--surface-raised-strong) 88%, transparent)"
  button.style.color = "var(--foreground)"
  button.style.border = "none"
  button.style.borderRadius = "4px"
  button.style.cursor = "pointer"
  button.appendChild(createIcon(iconPath, "icon"))
  button.addEventListener("click", (event) => {
    event.stopPropagation()
    onClick()
  })
  return button
}

function createMediaToolbar(url: string, kind: "image" | "video", labels: CopyLabels) {
  const toolbar = document.createElement("div")
  toolbar.setAttribute("data-slot", "markdown-media-toolbar")
  toolbar.style.position = "absolute"
  toolbar.style.bottom = "8px"
  toolbar.style.right = "8px"
  toolbar.style.display = "flex"
  toolbar.style.gap = "6px"
  toolbar.style.opacity = "0"
  toolbar.style.transition = "opacity 0.15s ease"
  toolbar.style.zIndex = "10"

  const copyLabel = kind === "video" ? labels.copyVideo : labels.copyImage
  let copiedTimeout: ReturnType<typeof setTimeout> | undefined
  const copyButton = createMediaButton(iconPaths.copy, copyLabel, async () => {
    if (await copyMediaToClipboard(url, kind)) {
      copyButton.innerHTML = ""
      copyButton.appendChild(createIcon(iconPaths.check, "icon"))
      copyButton.setAttribute("aria-label", labels.copied)
      if (copiedTimeout) clearTimeout(copiedTimeout)
      copiedTimeout = setTimeout(() => {
        copyButton.innerHTML = ""
        copyButton.appendChild(createIcon(iconPaths.copy, "icon"))
        copyButton.setAttribute("aria-label", copyLabel)
      }, 2000)
    }
  })
  toolbar.appendChild(copyButton)

  const downloadButton = createMediaButton(iconPaths.download, labels.download, () => {
    const fallback = kind === "video" ? "video.mp4" : "image.png"
    void downloadFile(url, filenameFromUrl(url, fallback))
  })
  toolbar.appendChild(downloadButton)

  return toolbar
}

function wrapMediaElement(element: HTMLImageElement | HTMLVideoElement, labels: CopyLabels) {
  if (element.parentElement?.getAttribute("data-component") === "markdown-media") return
  const url = element.src
  const kind = element instanceof HTMLImageElement ? "image" : "video"
  const container = document.createElement("div")
  container.setAttribute("data-component", "markdown-media")
  container.style.position = "relative"
  container.style.display = "inline-block"
  container.style.maxWidth = "100%"
  element.parentNode?.replaceChild(container, element)
  container.appendChild(element)
  const toolbar = createMediaToolbar(url, kind, labels)
  container.appendChild(toolbar)
  container.addEventListener("mouseenter", () => {
    toolbar.style.opacity = "1"
  })
  container.addEventListener("mouseleave", () => {
    toolbar.style.opacity = "0"
  })
}

export function Markdown(
  props: ComponentProps<"div"> & {
    text: string
    cacheKey?: string
    streaming?: boolean
    class?: string
    classList?: Record<string, boolean>
    onFileOpen?: (path: string) => void
    /** Open a rendered link through the host application instead of navigating the page. */
    onLinkOpen?: (url: string) => boolean | void
    /** 点 `[[wikilink]]`：目标原样交回去，由调用方解析成工作区路径。 */
    onWikiLink?: (target: string) => void
    /** 点任务列表复选框：序号按渲染结果里的顺序（0 起）。 */
    onTaskToggle?: (index: number) => void
  },
) {
  const [local, others] = splitProps(props, [
    "text",
    "cacheKey",
    "streaming",
    "class",
    "classList",
    "onFileOpen",
    "onLinkOpen",
    "onWikiLink",
    "onTaskToggle",
  ])
  const marked = useMarked()
  const parsePending = sharePendingMarkdown(async (source) => sanitize(await marked.parse(source)))
  const i18n = useI18n()
  const dialog = useDialog()
  const [root, setRoot] = createSignal<HTMLDivElement>()
  let previousPlainRender: ReturnType<typeof plainStreamingRender>
  const plainRender = createMemo(() => {
    if (!local.streaming || marked.custom) {
      previousPlainRender = undefined
      return undefined
    }
    const render = plainStreamingRender(local.text, previousPlainRender)
    previousPlainRender = render
    return render
  })
  let streamParseFrame: number | undefined
  let lastParse = 0
  let queuedParse: (() => void) | undefined
  let cancelQueuedStreamParse: ((value: MarkdownPaint) => void) | undefined
  const cancelStreamParse = () => {
    if (streamParseFrame !== undefined) cancelAnimationFrame(streamParseFrame)
    streamParseFrame = undefined
    queuedParse = undefined
    cancelQueuedStreamParse?.(emptyPaint)
    cancelQueuedStreamParse = undefined
  }
  const paintStream = (now: number) => {
    // Long rich responses can take several frames to parse. Keep only the latest snapshot.
    const interval = local.text.length >= 64000 ? 96 : local.text.length >= 16000 ? 48 : 0
    if (now - lastParse < interval) {
      streamParseFrame = requestAnimationFrame(paintStream)
      return
    }
    lastParse = now
    streamParseFrame = undefined
    cancelQueuedStreamParse = undefined
    const run = queuedParse
    queuedParse = undefined
    run?.()
  }
  const scheduleStreamParse = (parse: () => Promise<MarkdownPaint>) =>
    new Promise<MarkdownPaint>((resolve) => {
      cancelQueuedStreamParse?.(emptyPaint)
      cancelQueuedStreamParse = resolve
      queuedParse = () => void parse().then(resolve, () => resolve(emptyPaint))
      streamParseFrame ??= requestAnimationFrame(paintStream)
    })
  createEffect(() => {
    if (plainRender()) cancelStreamParse()
  })
  const [parsed] = createResource(
    () => {
      if (plainRender()) return false
      return {
        text: local.text,
        key: local.cacheKey,
        streaming: local.streaming ?? false,
      }
    },
    (src): MarkdownPaint | Promise<MarkdownPaint> => {
      if (isServer) return { html: fallback(src.text) }
      if (!src.text) {
        cancelStreamParse()
        return emptyPaint
      }

      const renderBlock = (key: string | undefined, hash: string | undefined, source: string) => {
        const cached = key && hash ? cache.get(key, hash) : undefined
        if (cached !== undefined) return cached
        return parsePending(source).then((safe) => {
          if (key && hash) cache.set(key, hash, safe)
          return safe
        })
      }
      if (!src.streaming) {
        cancelStreamParse()
        // Avoid two DOM passes and a row-height correction on first scroll into view.
        const prose = !marked.custom && plainHistoryHTML(src.text)
        if (prose) return { html: prose, prose: true }
        // A virtualized history row can paint cached HTML synchronously, without
        // first laying out a plain-text placeholder at a different height.
        const hash = checksum(src.text)
        const base = src.key ?? hash
        const html = renderBlock(base ? `${base}:0:full` : hash, hash, src.text)
        if (typeof html === "string") return { html }
        return html.then(
          (html) => ({ html }),
          () => ({ html: fallback(src.text) }),
        )
      }
      return scheduleStreamParse(() => {
        const base = src.key ?? checksum(src.text)
        return Promise.all(
          stream(src.text, true).map((block, index) => {
            if (block.preview !== undefined) return block.preview
            const hash = checksum(block.raw)
            return renderBlock(base ? `${base}:${index}:${block.mode}` : hash, hash, block.src)
          }),
        )
          .then((list) => ({
            html: list.join(""),
            ...(list.length === 2 ? { head: list[0], tail: list[1] } : {}),
          }))
          .catch(() => ({ html: fallback(src.text) }))
      })
    },
    { initialValue: { html: fallback(local.text) } },
  )

  // Pending parsing keeps the previous paint; identical HTML does not trigger decoration again.
  const displayed = createMemo(
    () => {
      if (!local.text) return emptyPaint
      const plain = plainRender()
      return plain ? { html: plain.html } : (parsed.latest ?? parsed() ?? emptyPaint)
    },
    emptyPaint,
    { equals: (a, b) => a.html === b.html && a.head === b.head && a.tail === b.tail },
  )

  const openImagePreview = (url: string, alt?: string) => {
    dialog.show(() => <ImagePreview src={url} alt={alt} />)
  }

  let copyCleanup: (() => void) | undefined
  let imagePreviewCleanup: (() => void) | undefined
  let fileOpenCleanup: (() => void) | undefined
  let linkOpenCleanup: (() => void) | undefined
  let wikiOpenCleanup: (() => void) | undefined
  let taskCleanup: (() => void) | undefined
  let previousPlainParagraphCount = 0
  let previousPlainPrefix = ""
  let previousPlainTail = ""
  let paragraphHead: string | undefined
  let previousCodeTail:
    | {
        head: string
        element: Element
        labels: CopyLabels
        onFileOpen: typeof local.onFileOpen
      }
    | undefined

  createEffect(() => {
    const container = root()
    const paint = displayed()
    const content = paint.html
    const plain = plainRender()
    if (!container) return
    if (isServer) return

    // plainHistoryHTML produces only escaped text in paragraphs. A newly
    // mounted row needs neither a diff nor code, media or link handlers.
    // Later rich content still goes through the regular decoration path.
    if (!content || paint.prose) {
      paragraphHead = undefined
      previousCodeTail = undefined
      container.innerHTML = content
      if (content.includes(".")) markProseFileIcons(container)
      previousPlainParagraphCount = 0
      previousPlainPrefix = ""
      previousPlainTail = ""
      return
    }

    if (
      plain &&
      plain.paragraphCount > 0 &&
      plain.paragraphCount === previousPlainParagraphCount &&
      content.startsWith(previousPlainPrefix) &&
      container.lastElementChild instanceof HTMLParagraphElement
    ) {
      const paragraph = container.lastElementChild as HTMLParagraphElement
      const textNode = paragraph.firstChild
      const boundary = previousPlainTail.slice(-300).match(/\S+$/)?.[0] ?? ""
      const append = plain.tailText.slice(previousPlainTail.length)
      if (
        textNode instanceof Text &&
        textNode.data === previousPlainTail &&
        textNode === paragraph.lastChild &&
        plain.tailText.startsWith(previousPlainTail) &&
        !fileReferences(plain.tailText.length < 8192 ? plain.tailText : boundary + append).length
      ) {
        textNode.appendData(append)
      } else {
        paragraph.textContent = plain.tailText
        markProseFileIcons(paragraph)
      }
      previousPlainTail = plain.tailText
      return
    }

    const labels = {
      wrap: i18n.t("ui.message.wrapLines"),
      collapseCode: i18n.t("ui.message.collapseCode"),
      viewCode: i18n.t("ui.message.viewCode"),
      expandCode: i18n.t("ui.message.expandCode"),
      failed: i18n.t("ui.message.copyFailed"),
      copy: i18n.t("ui.message.copy"),
      copied: i18n.t("ui.message.copied"),
      copyImage: i18n.t("ui.message.copyImage"),
      copyVideo: i18n.t("ui.message.copyVideo"),
      download: i18n.t("ui.message.download"),
    }
    const onFileOpen = local.onFileOpen
    const morphOptions = {
      onBeforeElUpdated: (fromEl: Element, toEl: Element) => {
        if (
          fromEl.getAttribute("data-component") === "markdown-code" &&
          toEl.getAttribute("data-component") === "markdown-code"
        ) {
          if (fromEl.getAttribute("data-wrap") === "true") toEl.setAttribute("data-wrap", "true")
          else toEl.removeAttribute("data-wrap")
          if (fromEl.getAttribute("data-collapsed") === "true") toEl.setAttribute("data-collapsed", "true")
          else toEl.removeAttribute("data-collapsed")
        }
        if (fromEl.matches('[data-slot="markdown-fold-button"][aria-expanded="false"]') &&
            toEl.matches('[data-slot="markdown-fold-button"]')) {
          toEl.setAttribute("aria-expanded", "false")
          toEl.setAttribute("title", labels.expandCode)
          toEl.setAttribute("aria-label", labels.expandCode)
        }
        if (
          fromEl instanceof HTMLButtonElement &&
          fromEl.getAttribute("data-slot") === "markdown-wrap-button" &&
          toEl.getAttribute("data-slot") === "markdown-wrap-button" &&
          fromEl.getAttribute("aria-pressed") === "true"
        ) {
          toEl.setAttribute("aria-pressed", "true")
        }
        if (
          fromEl instanceof HTMLButtonElement &&
          toEl instanceof HTMLButtonElement &&
          fromEl.getAttribute("data-slot") === "markdown-copy-button" &&
          toEl.getAttribute("data-slot") === "markdown-copy-button" &&
          fromEl.getAttribute("data-copied") === "true"
        ) {
          setCopyState(toEl, labels, true)
        }
        return !fromEl.isEqualNode(toEl)
      },
    }
    const temp = document.createElement("div")
    let standaloneTail: HTMLPreElement | undefined
    const singleCode = local.streaming && paint.tail === undefined && /^\s*<pre[\s>]/i.test(content)
    const head = singleCode ? "" : paint.head
    const tail = singleCode ? content : paint.tail
    const sameHead = head !== undefined && head === paragraphHead
    paragraphHead = undefined
    if (head !== undefined && tail !== undefined && !local.onTaskToggle) {
      // Only replace a single sanitized tail without touching the highlighted prefix.
      temp.innerHTML = tail
      const pre = temp.firstElementChild
      if (
        pre instanceof HTMLParagraphElement &&
        Array.from(temp.childNodes).every((node) => node === pre || (node instanceof Text && !node.data.trim()))
      ) {
        paragraphHead = head
        if (sameHead && container.lastElementChild instanceof HTMLParagraphElement) {
          decorate(temp, labels, onFileOpen)
          morphdom(container.lastElementChild, pre, morphOptions)
          return
        }
      }
      if (
        pre instanceof HTMLPreElement &&
        pre.firstElementChild instanceof HTMLElement &&
        pre.firstElementChild.tagName === "CODE" &&
        !pre.querySelector("img, video, pre, :not(pre) > code") &&
        Array.from(temp.childNodes).every((node) => node === pre || (node instanceof Text && !node.data.trim()))
      )
        standaloneTail = pre
      const current = previousCodeTail?.element.firstElementChild
      if (
        standaloneTail &&
        current instanceof HTMLPreElement &&
        previousCodeTail && previousCodeTail.head === head &&
        previousCodeTail.element === container.lastElementChild &&
        previousCodeTail.onFileOpen === onFileOpen &&
        Object.entries(labels).every(([key, value]) => previousCodeTail?.labels[key as keyof CopyLabels] === value)
      ) {
        // Keep the toolbar and its copy, wrap and fold state across token updates.
        const language = standaloneTail.dataset.language || "text"
        if (previousCodeTail.element.getAttribute("data-language") !== language)
          previousCodeTail.element.setAttribute("data-language", language)
        morphdom(current, standaloneTail, morphOptions)
        return
      }
    }

    if (!singleCode || local.onTaskToggle || content.includes('class="shiki"')) temp.innerHTML = content
    const tailIsLast = !!standaloneTail && standaloneTail.isEqualNode(temp.lastElementChild)
    decorate(temp, labels, onFileOpen)
    if (!local.streaming && container.closest('[data-component="text-part"]')) {
      const headings = Array.from(temp.querySelectorAll("h1,h2,h3,h4"))
      if (headings.length >= 3) {
        const outline = document.createElement("details")
        outline.dataset.slot = "reply-outline"
        outline.open = !!container.querySelector(':scope > details[data-slot="reply-outline"][open]')
        const summary = document.createElement("summary")
        summary.textContent = i18n.t("ui.message.outline") + " · " + headings.length
        outline.appendChild(summary)
        const base = Math.min(...headings.map((heading) => Number(heading.tagName[1])))
        headings.forEach((heading, index) => {
          const button = document.createElement("button")
          button.type = "button"
          button.dataset.outlineIndex = String(index)
          button.style.paddingInlineStart = 10 + (Number(heading.tagName[1]) - base) * 12 + "px"
          button.textContent = heading.textContent?.trim() || String(index + 1)
          button.title = button.textContent
          outline.appendChild(button)
        })
        temp.insertBefore(outline, temp.firstChild)
      }
    }
    morphdom(container, temp, { ...morphOptions, childrenOnly: true })
    const element = container.lastElementChild
    previousCodeTail =
      tailIsLast && head !== undefined && element?.getAttribute("data-component") === "markdown-code"
        ? { head, element, labels, onFileOpen }
        : undefined
    previousPlainParagraphCount = plain?.paragraphCount ?? 0
    previousPlainTail = plain?.tailText ?? ""
    const lastParagraphStart = plain ? content.lastIndexOf("<p>") : -1
    previousPlainPrefix = lastParagraphStart >= 0 ? content.slice(0, lastParagraphStart) : ""

    if (!copyCleanup)
      copyCleanup = setupCodeCopy(container, () => ({
        wrap: i18n.t("ui.message.wrapLines"),
        collapseCode: i18n.t("ui.message.collapseCode"),
        viewCode: i18n.t("ui.message.viewCode"),
        expandCode: i18n.t("ui.message.expandCode"),
        failed: i18n.t("ui.message.copyFailed"),
        copy: i18n.t("ui.message.copy"),
        copied: i18n.t("ui.message.copied"),
        copyImage: i18n.t("ui.message.copyImage"),
        copyVideo: i18n.t("ui.message.copyVideo"),
        download: i18n.t("ui.message.download"),
      }))
    if (!imagePreviewCleanup) imagePreviewCleanup = setupImagePreview(container, openImagePreview)
    if (!fileOpenCleanup) fileOpenCleanup = setupFileOpen(container, local.onFileOpen)
    if (!linkOpenCleanup) linkOpenCleanup = setupLinkOpen(container, local.onLinkOpen)
    if (!wikiOpenCleanup) wikiOpenCleanup = setupWikiLinks(container, local.onWikiLink)
    if (local.onTaskToggle) markTaskBoxes(container)
    if (!taskCleanup) taskCleanup = setupTaskToggle(container, local.onTaskToggle)
  })

  onCleanup(() => {
    cancelStreamParse()
    if (copyCleanup) copyCleanup()
    if (imagePreviewCleanup) imagePreviewCleanup()
    if (fileOpenCleanup) fileOpenCleanup()
    if (linkOpenCleanup) linkOpenCleanup()
    if (wikiOpenCleanup) wikiOpenCleanup()
    if (taskCleanup) taskCleanup()
  })

  return (
    <div
      data-component="markdown"
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
      ref={setRoot}
      {...others}
    />
  )
}
