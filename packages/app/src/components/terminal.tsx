import { withAlpha } from "@novaway/ui/theme/color"
import { useTheme } from "@novaway/ui/theme/context"
import { resolveThemeVariant } from "@novaway/ui/theme/resolve"
import type { HexColor } from "@novaway/ui/theme/types"
import { showToast } from "@novaway/ui/toast"
import { Button } from "@novaway/ui/button"
import { ContextMenu } from "@novaway/ui/context-menu"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import type { FitAddon, Ghostty, Terminal as Term } from "ghostty-web"
import {
  type ComponentProps,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  splitProps,
} from "solid-js"
import { SerializeAddon } from "@/addons/serialize"
import { matchKeybind, parseKeybind } from "@/context/command"
import { useDevServers } from "@/context/dev-server"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { terminalFontFamily, useSettings } from "@/context/settings"
import type { LocalPTY } from "@/context/terminal"
import { disposeIfDisposable, getHoveredLinkText, setOptionIfSupported } from "@/utils/runtime-adapters"
import type { createTerminalSnapshots } from "@/utils/terminal-snapshots"
import { terminalWriter } from "@/utils/terminal-writer"
import { terminalWebSocketURL } from "@/utils/terminal-websocket-url"
import { Icon } from "@novaway/ui/icon"

const TOGGLE_TERMINAL_ID = "terminal.toggle"
const DEFAULT_TOGGLE_TERMINAL_KEYBIND = "ctrl+`"
export interface TerminalProps extends ComponentProps<"div"> {
  pty: LocalPTY
  active?: boolean
  autoFocus?: boolean
  onSubmit?: () => void
  snapshots?: ReturnType<typeof createTerminalSnapshots>
  onConnect?: () => void
  onSessionMissing?: () => void
}

let shared: Promise<{ mod: typeof import("ghostty-web"); ghostty: Ghostty }> | undefined

const loadGhostty = () => {
  if (shared) return shared
  shared = import("ghostty-web")
    .then(async (mod) => ({ mod, ghostty: await mod.Ghostty.load() }))
    .catch((err) => {
      shared = undefined
      throw err
    })
  return shared
}

type TerminalColors = {
  background: string
  foreground: string
  cursor: string
  selectionBackground: string
}

const readTerminalFallback = (): TerminalColors => {
  const root = getComputedStyle(document.documentElement)
  const body = getComputedStyle(document.body)
  const background = root.getPropertyValue("--background-stronger").trim() || body.backgroundColor
  const foreground = root.getPropertyValue("--text-stronger").trim() || body.color
  const selectionBackground = colorWithAlpha(foreground, 0.22)
  return { background, foreground, cursor: foreground, selectionBackground }
}

const colorWithAlpha = (color: string, alpha: number) => {
  if (color.startsWith("#")) return withAlpha(color as HexColor, alpha)
  const match = color.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (match) return `rgba(${match[1]}, ${match[2]}, ${match[3]}, ${alpha})`
  return color
}

const debugTerminal = (...values: unknown[]) => {
  if (!import.meta.env.DEV) return
  console.debug("[terminal]", ...values)
}

const useTerminalUiBindings = (input: {
  container: HTMLDivElement
  term: Term
  cleanups: VoidFunction[]
  handlePointerDown: () => void
  handleLinkClick: (event: MouseEvent) => void
}) => {
  const handleCopy = (event: ClipboardEvent) => {
    const selection = input.term.getSelection()
    if (!selection) return

    const clipboard = event.clipboardData
    if (!clipboard) return

    event.preventDefault()
    clipboard.setData("text/plain", selection)
  }

  const handlePaste = (event: ClipboardEvent) => {
    const clipboard = event.clipboardData
    const text = clipboard?.getData("text/plain") ?? clipboard?.getData("text") ?? ""
    if (!text) return

    event.preventDefault()
    event.stopPropagation()
    input.term.paste(text)
  }

  const handleTextareaFocus = () => {
    input.term.options.cursorBlink = true
  }
  const handleTextareaBlur = () => {
    input.term.options.cursorBlink = false
  }

  input.container.addEventListener("copy", handleCopy, true)
  input.cleanups.push(() => input.container.removeEventListener("copy", handleCopy, true))

  input.container.addEventListener("paste", handlePaste, true)
  input.cleanups.push(() => input.container.removeEventListener("paste", handlePaste, true))

  input.container.addEventListener("pointerdown", input.handlePointerDown)
  input.cleanups.push(() => input.container.removeEventListener("pointerdown", input.handlePointerDown))

  input.container.addEventListener("click", input.handleLinkClick, {
    capture: true,
  })
  input.cleanups.push(() =>
    input.container.removeEventListener("click", input.handleLinkClick, {
      capture: true,
    }),
  )

  input.term.textarea?.addEventListener("focus", handleTextareaFocus)
  input.term.textarea?.addEventListener("blur", handleTextareaBlur)
  input.cleanups.push(() => input.term.textarea?.removeEventListener("focus", handleTextareaFocus))
  input.cleanups.push(() => input.term.textarea?.removeEventListener("blur", handleTextareaBlur))
}

export const Terminal = (props: TerminalProps) => {
  const platform = usePlatform()
  const sdk = useSDK()
  const settings = useSettings()
  const theme = useTheme()
  const language = useLanguage()
  const devServers = useDevServers()
  const server = useServer()
  const directory = sdk.directory
  const client = sdk.client
  const url = sdk.url
  const auth = server.current?.http
  const username = auth?.username ?? "NovaWay"
  const password = auth?.password ?? ""
  const sameOrigin = new URL(url, location.href).origin === location.origin
  let container!: HTMLDivElement
  const [local, others] = splitProps(props, [
    "pty",
    "snapshots",
    "class",
    "classList",
    "active",
    "autoFocus",
    "onConnect",
    "onSessionMissing",
  ])
  const id = local.pty.id
  const snapshots = local.snapshots
  let ws: WebSocket | undefined
  let term: Term | undefined
  let _ghostty: Ghostty
  const [contextSelection, setContextSelection] = createSignal("")
  let serializeAddon: SerializeAddon
  let fitAddon: FitAddon
  let fitFrame: number | undefined
  let sizeTimer: ReturnType<typeof setTimeout> | undefined
  let pendingSize: { cols: number; rows: number } | undefined
  let lastSize: { cols: number; rows: number } | undefined
  let syncingSize = false
  const lifetime = new AbortController()
  const bindings: VoidFunction[] = []
  let disposed = false
  const cleanups: VoidFunction[] = []
  let cursor = 0
  let output: ReturnType<typeof terminalWriter> | undefined
  let drop: VoidFunction | undefined
  let reconn: ReturnType<typeof setTimeout> | undefined
  let tries = 0
  const giveUp = { value: false }
  let reconnect: (() => void) | undefined
  const [connectError, setConnectError] = createSignal<string | undefined>()

  const cleanup = (list = cleanups) => {
    if (!list.length) return
    const fns = list.splice(0).reverse()
    for (const fn of fns) {
      try {
        fn()
      } catch (err) {
        debugTerminal("cleanup failed", err)
      }
    }
  }

  // 后端较慢时只保留最后一次拖动的尺寸，避免旧请求乱序覆盖新尺寸。
  const pushSize = () => {
    if (disposed || syncingSize || sizeTimer !== undefined || !pendingSize) return
    const size = pendingSize
    pendingSize = undefined
    if (lastSize?.cols === size.cols && lastSize.rows === size.rows) return
    syncingSize = true
    lastSize = size
    void client.pty
      .update(
        { ptyID: id, size },
        { signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]), throwOnError: true },
      )
      .catch((err) => {
        lastSize = undefined
        if (!disposed) debugTerminal("failed to sync terminal size", err)
      })
      .finally(() => {
        syncingSize = false
        pushSize()
      })
  }

  const getTerminalColors = (): TerminalColors => {
    const mode = theme.mode() === "dark" ? "dark" : "light"
    const fallback = readTerminalFallback()
    const currentTheme = theme.themes()[theme.themeId()]
    if (!currentTheme) return fallback
    const variant = mode === "dark" ? currentTheme.dark : currentTheme.light
    if (!variant?.seeds && !variant?.palette) return fallback
    const resolved = resolveThemeVariant(variant, mode === "dark")
    const text = resolved["text-stronger"] ?? fallback.foreground
    const background = resolved["background-stronger"] ?? fallback.background
    return {
      background,
      foreground: text,
      cursor: text,
      selectionBackground: colorWithAlpha(text, mode === "dark" ? 0.25 : 0.2),
    }
  }

  const terminalColors = createMemo(getTerminalColors)

  const scheduleFit = () => {
    if (disposed) return
    if (!fitAddon || local.active === false || document.hidden) return
    if (fitFrame !== undefined) return

    fitFrame = requestAnimationFrame(() => {
      fitFrame = undefined
      if (disposed || local.active === false || document.hidden || !container.clientWidth || !container.clientHeight)
        return
      fitAddon.fit()
    })
  }

  const scheduleSize = (cols: number, rows: number) => {
    if (disposed) return
    if (lastSize?.cols === cols && lastSize?.rows === rows) {
      pendingSize = undefined
      return
    }

    pendingSize = { cols, rows }

    if (!lastSize) return pushSize()
    if (sizeTimer !== undefined) return
    sizeTimer = setTimeout(() => {
      sizeTimer = undefined
      pushSize()
    }, 100)
  }

  createEffect(() => {
    const colors = terminalColors()
    if (!term) return
    setOptionIfSupported(term, "theme", colors)
  })

  createEffect(() => {
    const font = terminalFontFamily(settings.appearance.terminalFont())
    if (!term) return
    setOptionIfSupported(term, "fontFamily", font)
    scheduleFit()
  })

  createEffect(() => {
    if (local.active !== false) scheduleFit()
  })

  let zoom = platform.webviewZoom?.()
  createEffect(() => {
    const next = platform.webviewZoom?.()
    if (next === undefined) return
    if (next === zoom) return
    zoom = next
    scheduleFit()
  })

  const toggleKeys = createMemo(() =>
    parseKeybind(settings.keybinds.get(TOGGLE_TERMINAL_ID) ?? DEFAULT_TOGGLE_TERMINAL_KEYBIND),
  )
  const focusTerminal = () => {
    const t = term
    if (!t) return
    t.focus()
    t.textarea?.focus()
    setTimeout(() => {
      if (!disposed && local.active !== false && container.contains(document.activeElement)) t.textarea?.focus()
    }, 0)
  }
  const handlePointerDown = () => {
    const activeElement = document.activeElement
    if (activeElement instanceof HTMLElement && activeElement !== container && !container.contains(activeElement)) {
      activeElement.blur()
    }
    focusTerminal()
  }

  const handleLinkClick = (event: MouseEvent) => {
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) return
    if (event.altKey) return
    if (event.button !== 0) return

    const t = term
    if (!t) return

    const text = getHoveredLinkText(t)
    if (!text) return

    event.preventDefault()
    event.stopImmediatePropagation()
    devServers.open(text)
  }

  const retryConnection = () => {
    if (disposed) return
    if (reconn !== undefined) {
      clearTimeout(reconn)
      reconn = undefined
    }
    tries = 0
    giveUp.value = false
    setConnectError(undefined)
    reconnect?.()
  }

  onMount(() => {
    const run = async () => {
      // A failed local snapshot must not trigger PTY replacement. Reconnect from the last saved cursor.
      const [loaded] = await Promise.all([loadGhostty(), snapshots?.pending(id)?.catch(() => undefined)])
      if (disposed) return

      const restore = typeof local.pty.buffer === "string" ? local.pty.buffer : ""
      const restoreSize =
        restore &&
        typeof local.pty.cols === "number" &&
        Number.isSafeInteger(local.pty.cols) &&
        local.pty.cols > 0 &&
        typeof local.pty.rows === "number" &&
        Number.isSafeInteger(local.pty.rows) &&
        local.pty.rows > 0
          ? { cols: local.pty.cols, rows: local.pty.rows }
          : undefined
      const scrollY = typeof local.pty.scrollY === "number" ? local.pty.scrollY : undefined
      const start =
        typeof local.pty.cursor === "number" && Number.isSafeInteger(local.pty.cursor) ? local.pty.cursor : undefined
      cursor = start ?? 0
      let seek = start !== undefined ? start : restore ? -1 : 0

      const mod = loaded.mod
      const g = loaded.ghostty

      const t = new mod.Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        cols: restoreSize?.cols,
        rows: restoreSize?.rows,
        fontSize: 14,
        fontFamily: terminalFontFamily(settings.appearance.terminalFont()),
        allowTransparency: false,
        convertEol: false,
        theme: terminalColors(),
        scrollback: 10_000,
        ghostty: g,
      })
      cleanups.push(() => t.dispose())
      if (disposed) {
        cleanup()
        return
      }
      _ghostty = g
      term = t
      output = terminalWriter((data, done) =>
        t.write(data, () => {
          done?.()
        }),
      )
      cleanups.push(output.stop)

      t.attachCustomKeyEventHandler((event) => {
        const key = event.key.toLowerCase()

        if (event.ctrlKey && event.shiftKey && !event.metaKey && key === "c") {
          document.execCommand("copy")
          return true
        }

        // allow for toggle terminal keybinds in parent
        return matchKeybind(toggleKeys(), event)
      })

      const fit = new mod.FitAddon()
      const serializer = new SerializeAddon()
      cleanups.push(() => disposeIfDisposable(fit))
      t.loadAddon(serializer)
      t.loadAddon(fit)
      fitAddon = fit
      serializeAddon = serializer

      t.open(container)
      useTerminalUiBindings({
        container,
        term: t,
        cleanups: bindings,
        handlePointerDown,
        handleLinkClick,
      })

      if (local.autoFocus !== false) focusTerminal()

      if (typeof document !== "undefined" && document.fonts) {
        void document.fonts.ready.then(scheduleFit)
      }

      const onResize = t.onResize((size) => {
        scheduleSize(size.cols, size.rows)
      })
      bindings.push(() => disposeIfDisposable(onResize))
      const onData = t.onData((data) => {
        if (ws?.readyState === WebSocket.OPEN) ws.send(data)
      })
      bindings.push(() => disposeIfDisposable(onData))
      const onKey = t.onKey((key) => {
        if (key.key == "Enter") {
          props.onSubmit?.()
        }
      })
      bindings.push(() => disposeIfDisposable(onKey))

      const startResize = () => {
        const observer = new ResizeObserver(scheduleFit)
        observer.observe(container)
        document.addEventListener("visibilitychange", scheduleFit)
        bindings.push(() => {
          observer.disconnect()
          document.removeEventListener("visibilitychange", scheduleFit)
        })
      }

      const write = (data: string) =>
        new Promise<void>((resolve) => {
          if (!output) {
            resolve()
            return
          }
          output.push(data)
          output.flush(resolve)
        })

      if (restore && restoreSize) {
        await write(restore)
        if (disposed) return
        fit.fit()
        scheduleSize(t.cols, t.rows)
        if (scrollY !== undefined) t.scrollToLine(scrollY)
        startResize()
      } else {
        fit.fit()
        scheduleSize(t.cols, t.rows)
        if (restore) {
          await write(restore)
          if (disposed) return
          if (scrollY !== undefined) t.scrollToLine(scrollY)
        }
        startResize()
      }

      const once = giveUp
      const decoder = new TextDecoder()

      const fail = (err: unknown) => {
        if (disposed) return
        if (once.value) return
        once.value = true
        setConnectError(err instanceof Error ? err.message : language.t("terminal.connectError.description"))
      }

      const gone = () =>
        client.pty
          .get({ ptyID: id }, { throwOnError: false, signal: lifetime.signal })
          .then((result) => result.response.status === 404)
          .catch((err) => {
            debugTerminal("failed to inspect terminal session", err)
            return false
          })

      const connectToken = async () => {
        const result = await client.pty
          .connectToken(
            { ptyID: id, directory },
            {
              throwOnError: false,
              signal: lifetime.signal,
              headers: { "x-novaway-ticket": "1" },
            },
          )
          .catch((err: unknown) => {
            if (err instanceof Error && err.message.includes("Request is not supported")) return
            throw err
          })
        if (!result) return
        if (result.response.status === 200 && result.data?.ticket) return result.data.ticket
        if (result.response.status === 404 || result.response.status === 405) return
        const status = result.response.status
        const error = new Error(status === 403
          ? "PTY connect ticket rejected by origin or CSRF checks. Check the server CORS config."
          : `PTY connect ticket failed with ${status}`)
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          fail(error)
          return
        }
        throw error
      }

      const retry = () => {
        if (disposed) return
        if (reconn !== undefined) return

        const ms = Math.min(250 * 2 ** Math.min(tries, 4), 4_000)
        reconn = setTimeout(async () => {
          reconn = undefined
          if (disposed) return
          if (await gone()) {
            if (disposed) return
            fail(new Error("PTY session not found (404)"))
            local.onSessionMissing?.()
            return
          }
          if (disposed) return
          tries += 1
          open()
        }, ms)
      }

      const open = async () => {
        if (disposed) return
        drop?.()

        const ticket = await connectToken().catch((err) => {
          if (disposed) return
          if (tries >= 5) {
            fail(err)
            return
          }
          // A transient API failure should not clone or discard the PTY. Retry the
          // connection in place so terminal output and the user's process survive.
          retry()
          return undefined
        })
        if (!ticket && reconn !== undefined) return
        if (once.value) return
        if (disposed) return

        const socket = new WebSocket(
          terminalWebSocketURL({
            url,
            id,
            directory,
            cursor: seek,
            ticket,
            sameOrigin,
            username,
            password,
            authToken: server.current?.type === "http" ? server.current.authToken : false,
          }),
        )
        socket.binaryType = "arraybuffer"
        ws = socket

        const handleOpen = () => {
          if (disposed) return
          tries = 0
          local.onConnect?.()
          scheduleSize(t.cols, t.rows)
        }

        const handleMessage = (event: MessageEvent) => {
          if (disposed) return
          if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data)
            if (bytes[0] !== 0) return
            const json = decoder.decode(bytes.subarray(1))
            try {
              const meta = JSON.parse(json) as { cursor?: unknown }
              const next = meta?.cursor
              if (typeof next === "number" && Number.isSafeInteger(next) && next >= 0) {
                cursor = next
                seek = next
              }
            } catch (err) {
              debugTerminal("invalid websocket control frame", err)
            }
            return
          }

          const data = typeof event.data === "string" ? event.data : ""
          if (!data) return
          devServers.report(data)
          output?.push(data)
          cursor += data.length
          seek = cursor
        }

        const handleError = (error: Event) => {
          if (disposed) return
          debugTerminal("websocket error", error)
        }

        const stop = () => {
          socket.removeEventListener("open", handleOpen)
          socket.removeEventListener("message", handleMessage)
          socket.removeEventListener("error", handleError)
          socket.removeEventListener("close", handleClose)
          if (ws === socket) ws = undefined
          if (drop === stop) drop = undefined
          if (socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) socket.close(1000)
        }

        const handleClose = (event: CloseEvent) => {
          if (ws === socket) ws = undefined
          if (drop === stop) drop = undefined
          socket.removeEventListener("open", handleOpen)
          socket.removeEventListener("message", handleMessage)
          socket.removeEventListener("error", handleError)
          socket.removeEventListener("close", handleClose)
          if (disposed) return
          if (event.code === 1000) return
          retry()
        }

        drop = stop
        socket.addEventListener("open", handleOpen)
        socket.addEventListener("message", handleMessage)
        socket.addEventListener("error", handleError)
        socket.addEventListener("close", handleClose)
      }

      open()
      reconnect = () => void open()
    }

    void run().catch((err) => {
      if (disposed) return
      showToast({
        variant: "error",
        title: language.t("terminal.connectionLost.title"),
        description: err instanceof Error ? err.message : language.t("terminal.connectionLost.description"),
      })
    })
  })

  onCleanup(() => {
    disposed = true
    lifetime.abort()
    cleanup(bindings)
    if (fitFrame !== undefined) cancelAnimationFrame(fitFrame)
    if (sizeTimer !== undefined) clearTimeout(sizeTimer)
    if (reconn !== undefined) clearTimeout(reconn)
    drop?.()
    if (ws && ws.readyState !== WebSocket.CLOSED && ws.readyState !== WebSocket.CLOSING) ws.close(1000)

    const writer = output
    const current = term
    if (!writer || !current || !serializeAddon || !snapshots) {
      cleanup()
      return
    }

    // Register before draining so a fast remount waits for this exact PTY.
    void snapshots
      .save(id, async (signal) => {
        signal.addEventListener("abort", writer.stop, { once: true })
        await new Promise<void>((resolve) => writer.flush(resolve))
        signal.removeEventListener("abort", writer.stop)
        const buffer = await serializeAddon.serializeAsync(signal)
        if (buffer === undefined) return
        return { buffer, cursor, rows: current.rows, cols: current.cols, scrollY: current.getViewportY() }
      })
      .catch((error) => debugTerminal("failed to save terminal buffer", error))
      .finally(cleanup)
  })

  return (
    <ContextMenu
      onOpenChange={(open) => {
        if (open) setContextSelection(term?.getSelection() ?? "")
      }}
    >
      <ContextMenu.Trigger as="div" class="contents">
        <div
          ref={container}
          data-component="terminal"
          data-prevent-autofocus
          tabIndex={-1}
          style={{ "background-color": terminalColors().background }}
          classList={{
            ...local.classList,
            "select-text": true,
            "size-full px-6 py-3 font-mono relative overflow-hidden": true,
            [local.class ?? ""]: !!local.class,
          }}
          {...others}
        >
          <Show when={connectError()}>
            {(message) => (
              <div class="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-panel px-6 text-center">
                <div class="text-ui-base text-foreground">{language.t("terminal.connectError.title")}</div>
                <div class="text-ui-caption text-foreground-subtle break-words max-w-md">{message()}</div>
                <Button variant="secondary" size="small" onClick={retryConnection}>
                  {language.t("terminal.connectError.retry")}
                </Button>
              </div>
            )}
          </Show>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{language.t("terminal.title")}</div>
          <ContextMenu.Item
            class="novaway-remote-menu__key"
            disabled={!contextSelection()}
            onSelect={() => void writeClipboard(contextSelection())}
          >
            <Icon name="copy" size="small" />
            {language.t("terminal.contextMenu.copy")}
          </ContextMenu.Item>
          <ContextMenu.Item
            class="novaway-remote-menu__key"
            onSelect={() => {
              term?.selectAll()
              setContextSelection(term?.getSelection() ?? "")
            }}
          >
            <Icon name="task" size="small" />
            {language.t("common.selectAll")}
          </ContextMenu.Item>
          <ContextMenu.Separator class="novaway-remote-menu__separator" />
          <ContextMenu.Item
            class="novaway-remote-menu__key"
            onSelect={() => {
              term?.clear()
              term?.focus()
            }}
          >
            <Icon name="trash" size="small" />
            {language.t("terminal.contextMenu.clear")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}
