import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { showToast } from "@novaway/ui/toast"
import { getAvcCodecString } from "./android-emulator-codec"
import { publishAndroidEmulatorStatus } from "./android-emulator-status-event"

type State = {
  enabled: boolean
  openingMode: "last-used" | "ask" | "specific"
  defaultDevice: string
  lastUsedDevice: string
  available: boolean
  sdk: string | null
  devices: Array<{ id: string; state: string; details: string }>
  avds: string[]
  error: string | null
}
const api = () => window.api

export function AndroidEmulatorPanel(props: { active: boolean }) {
  const [visible, setVisible] = createSignal(document.visibilityState === "visible")
  const active = () => props.active && visible()
  const visibility = () => setVisible(document.visibilityState === "visible")
  document.addEventListener("visibilitychange", visibility)
  onCleanup(() => document.removeEventListener("visibilitychange", visibility))
  const [state, setState] = createSignal<State | null>(null)
  const [selected, setSelected] = createSignal("")
  const [image, setImage] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [text, setText] = createSignal("")
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>()
  const [streaming, setStreaming] = createSignal(false)
  const [streamAttempt, setStreamAttempt] = createSignal(0)
  const [packageId, setPackageId] = createSignal("")
  const [permissionName, setPermissionName] = createSignal("android.permission.CAMERA")
  const [diagnostics, setDiagnostics] = createSignal("")
  let pointerStart:
    | { x: number; y: number; at: number; pointerId: number; lastX: number; lastY: number; lastMoveAt: number }
    | undefined
  const refresh = async () => {
    if (!api()?.androidEmulatorStatus) return
    setBusy(true)
    try {
      const next = await api()!.androidEmulatorStatus!()
      setState(next)
      publishAndroidEmulatorStatus(next)
      const ready = next.devices.filter((device) => device.state === "device")
      const selectedStillReady = ready.some((device) => device.id === selected())
      if (!selectedStillReady) {
        const preferred =
          next.openingMode === "ask"
            ? ""
            : next.openingMode === "specific"
              ? ready.some((device) => device.id === next.defaultDevice)
                ? next.defaultDevice
                : ""
              : ready.some((device) => device.id === next.lastUsedDevice)
                ? next.lastUsedDevice
                : (ready[0]?.id ?? "")
        setSelected(preferred)
        if (preferred && next.openingMode === "last-used") void api()?.androidEmulatorSetLastUsedDevice?.(preferred)
      }
    } catch (error) {
      showToast({ title: "读取 Android 模拟器状态失败", description: String(error) })
    } finally {
      setBusy(false)
    }
  }
  const command = async (action: string, ...args: string[]) => {
    const id = selected()
    if (!id || !api()?.androidEmulatorCommand) return
    setBusy(true)
    try {
      const result = await api()!.androidEmulatorCommand!(action, id, args)
      if (action === "screenshot") setImage(result)
      else if (action === "ax" || action === "logcat") setDiagnostics(String(result).slice(0, 50000))
      else await takeScreenshot()
    } catch (error) {
      showToast({ title: "Android 操作失败", description: String(error) })
    } finally {
      setBusy(false)
    }
  }
  let screenshot: symbol | undefined
  const takeScreenshot = async () => {
    const id = selected()
    if (!id || streaming() || screenshot || !active() || !api()?.androidEmulatorCommand) return
    const token = Symbol()
    screenshot = token
    const result = await api()!.androidEmulatorCommand!("screenshot", id, []).catch(() => "")
    if (screenshot !== token) return
    screenshot = undefined
    if (id === selected() && active() && !streaming()) setImage(result)
  }
  createEffect(() => {
    if (!active() || !selected()) return
    onCleanup(() => {
      screenshot = undefined
      setImage("")
      pointerStart = undefined
    })
  })
  const sendTouch = (phase: "down" | "move" | "up", x: number, y: number) => {
    const serial = selected()
    if (!serial) return
    void api()
      ?.androidEmulatorCommand?.("touch", serial, [phase, String(x), String(y)])
      .catch((error) => {
        showToast({ title: "发送触摸事件失败", description: String(error) })
      })
  }
  const sendScreenKey = (key: string) => {
    const serial = selected()
    if (!serial) return
    const keycodes: Record<string, number> = {
      Enter: 66,
      Backspace: 67,
      Tab: 61,
      Escape: 4,
      ArrowUp: 19,
      ArrowDown: 20,
      ArrowLeft: 21,
      ArrowRight: 22,
    }
    if (keycodes[key] !== undefined) {
      void api()
        ?.androidEmulatorCommand?.("keycode", serial, [String(keycodes[key])])
        .catch((error) => showToast({ title: "发送按键失败", description: String(error) }))
    } else if (key.length === 1) {
      void api()
        ?.androidEmulatorCommand?.("text", serial, [key])
        .catch((error) => showToast({ title: "发送文本失败", description: String(error) }))
    }
  }
  createEffect(() => {
    const serial = selected()
    streamAttempt()
    const target = canvas()
    const bridge = api()
    if (
      !active() ||
      state()?.enabled === false ||
      !serial ||
      !target ||
      !bridge?.androidEmulatorStreamStart ||
      !bridge.onAndroidEmulatorVideoFrame
    )
      return
    const Decoder = (globalThis as any).VideoDecoder
    const Chunk = (globalThis as any).EncodedVideoChunk
    if (!Decoder || !Chunk) {
      showToast({ title: "当前 Electron 不支持 H.264 实时解码", description: "请升级 NovaWay 桌面端。" })
      return
    }
    let disposed = false
    let streamId: string | undefined
    let config: Uint8Array | undefined
    let codecString = "avc1.640028"
    let lastPts = 0
    const queued: Array<{ streamId: string; config: boolean; keyFrame: boolean; pts: string; bytes: ArrayBuffer }> = []
    const context = target.getContext("2d")
    const decoder = new Decoder({
      output: (frame: VideoFrame) => {
        try {
          if (disposed || !context) return
          // Assigning either dimension resets the backing bitmap, even for equal values.
          if (target.width !== frame.displayWidth) target.width = frame.displayWidth
          if (target.height !== frame.displayHeight) target.height = frame.displayHeight
          context.drawImage(frame, 0, 0)
          setStreaming(true)
          setImage("")
        } finally {
          frame.close()
        }
      },
      error: (error: Error) => {
        if (disposed) return
        dispose()
        showToast({ title: "模拟器视频解码失败", description: error.message })
      },
    })
    const decode = (message: { config: boolean; keyFrame: boolean; pts: string; bytes: ArrayBuffer }) => {
      const bytes = new Uint8Array(message.bytes)
      if (message.config) {
        config = bytes
        codecString = getAvcCodecString(bytes) ?? codecString
        try {
          if (decoder.state === "configured") decoder.reset()
          decoder.configure({ codec: codecString, optimizeForLatency: true })
        } catch (error) {
          dispose()
          showToast({ title: "无法初始化 H.264 解码器", description: String(error) })
        }
        return
      }
      if (decoder.state !== "configured") return
      let data: Uint8Array = bytes
      if (message.keyFrame && config) {
        data = new Uint8Array(config.length + bytes.length)
        data.set(config)
        data.set(bytes, config.length)
        config = undefined
      }
      try {
        const pts = Number(BigInt(message.pts))
        lastPts = Math.max(lastPts + 1, pts)
        decoder.decode(new Chunk({ type: message.keyFrame ? "key" : "delta", timestamp: lastPts, data }))
      } catch (error) {
        dispose()
        showToast({ title: "模拟器视频帧解码失败", description: String(error) })
      }
    }
    const removeFrame = bridge.onAndroidEmulatorVideoFrame((message) => {
      if (disposed) return
      if (!streamId) {
        if (queued.length < 40) queued.push(message)
        return
      }
      if (message.streamId === streamId) decode(message)
    })
    const removeError = bridge.onAndroidEmulatorVideoError?.((message) => {
      if (message.streamId === streamId && !disposed) {
        dispose()
        showToast({ title: "模拟器实时画面断开", description: message.message })
      }
    })
    const removeStopped = bridge.onAndroidEmulatorVideoStopped?.((message) => {
      if (message.streamId === streamId && !disposed) {
        dispose(false)
        void refresh()
      }
    })
    void bridge
      .androidEmulatorStreamStart(serial)
      .then((startedStream) => {
        streamId = startedStream.streamId
        if (disposed) {
          void bridge.androidEmulatorStreamStop?.(streamId).catch(() => undefined)
          return
        }
        for (const event of queued.splice(0)) if (!disposed && event.streamId === streamId) decode(event)
      })
      .catch((error) => {
        if (!disposed) showToast({ title: "启动实时画面失败", description: String(error) })
        dispose()
      })
    onCleanup(() => dispose())
    function dispose(stop = true) {
      if (!target) return
      if (disposed) return
      disposed = true
      queued.length = 0
      config = undefined
      setStreaming(false)
      removeFrame()
      removeError?.()
      removeStopped?.()
      if (decoder.state !== "closed") decoder.close()
      target.width = 0
      target.height = 0
      if (stop && streamId) void bridge?.androidEmulatorStreamStop?.(streamId).catch(() => undefined)
    }
  })

  onMount(() => void refresh())
  createEffect(() => {
    if (!active() || !selected() || streaming() || !state()?.enabled) return
    const timer = window.setInterval(() => {
      if (!busy()) void takeScreenshot()
    }, 2500)
    onCleanup(() => window.clearInterval(timer))
  })
  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <header class="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
        <div class="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
          <Icon name="smartphone" size="small" />
          <span class="truncate">Android 手机模拟器</span>
          <Show when={selected()}>
            <span class="flex shrink-0 items-center gap-1 text-ui-xs font-normal text-foreground-subtle">
              <span
                class="size-1.5 rounded-full"
                classList={{ "bg-success": streaming(), "bg-warning": !streaming() }}
              />
              {streaming() ? "实时连接" : "连接中"}
            </span>
          </Show>
        </div>
        <IconButton
          icon="refresh"
          variant="ghost"
          size="small"
          aria-label="刷新设备并重连实时画面"
          disabled={busy()}
          onClick={() => {
            void refresh()
            if (selected()) setStreamAttempt((attempt) => attempt + 1)
          }}
        />
      </header>
      <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
        <Show
          when={state()?.enabled !== false}
          fallback={
            <div class="m-4 rounded-lg border border-border bg-surface p-4 text-ui-sm text-foreground-subtle">
              手机模拟器已关闭。请在设置 → 手机模拟器中启用后使用。
            </div>
          }
        >
          <Show
            when={state()?.available}
            fallback={
              <div class="rounded-lg border border-border bg-surface p-4 text-ui-sm text-foreground-subtle">
                <div class="mb-2 font-medium text-foreground">
                  {api()?.androidEmulatorStatus ? "未检测到 Android SDK" : "手机模拟器仅在 NovaWay 桌面端可用"}
                </div>
                <Show
                  when={api()?.androidEmulatorStatus}
                  fallback={<p>请安装并打开 NovaWay 桌面端，再从 Android SDK 设置中配置本机模拟器。</p>}
                >
                  <p>
                    安装 Android Studio，并在 SDK Manager 中安装 Android SDK Platform-Tools、Android Emulator
                    和系统镜像。也可以设置 ANDROID_HOME 后刷新。
                  </p>
                </Show>
                <Show when={state()?.error}>
                  <p class="mt-2 break-words text-ui-xs">{state()?.error}</p>
                </Show>
                <button
                  class="mt-3 rounded-md border border-border px-3 py-2 text-ui-xs text-foreground hover:bg-hover"
                  onClick={async () => {
                    const root = await api()?.openDirectoryPicker?.({ title: "选择 Android SDK 根目录" })
                    if (typeof root !== "string") return
                    try {
                      const next = await api()?.androidEmulatorSetSdkPath?.(root)
                      if (next) {
                        setState(next)
                        publishAndroidEmulatorStatus(next)
                        setSelected("")
                        showToast({ title: "Android SDK 路径已保存" })
                      }
                    } catch (error) {
                      showToast({ title: "Android SDK 路径无效", description: String(error) })
                    }
                  }}
                >
                  定位 Android SDK
                </button>
              </div>
            }
          >
            <Show when={state()?.error}>
              <div class="text-ui-xs text-danger">{state()?.error}</div>
            </Show>
            <div class="flex gap-2">
              <select
                class="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-ui-sm"
                value={selected()}
                onChange={(event) => {
                  const serial = event.currentTarget.value
                  setSelected(serial)
                  setImage("")
                  if (serial) void api()?.androidEmulatorSetLastUsedDevice?.(serial)
                }}
              >
                <option value="">选择已启动设备</option>
                <For each={state()?.devices ?? []}>
                  {(device) => (
                    <option value={device.id} disabled={device.state !== "device"}>
                      {device.id} · {device.state}
                    </option>
                  )}
                </For>
              </select>
            </div>
            <Show when={(state()?.avds.length ?? 0) > 0}>
              <div class="flex flex-wrap gap-2">
                <For each={state()?.avds}>
                  {(avd) => (
                    <button
                      class="rounded-md border border-border px-2 py-1 text-ui-xs hover:bg-hover"
                      disabled={busy()}
                      onClick={async () => {
                        setBusy(true)
                        showToast({ title: `正在启动并等待 ${avd} 就绪` })
                        try {
                          const started = await api()?.androidEmulatorStart?.(avd)
                          const next = await api()?.androidEmulatorStatus?.()
                          if (next) {
                            setState(next)
                            publishAndroidEmulatorStatus(next)
                          }
                          if (started?.serial) {
                            setSelected(started.serial)
                            void api()?.androidEmulatorSetLastUsedDevice?.(started.serial)
                          }
                          showToast({ title: `${avd} 已启动` })
                        } catch (error) {
                          showToast({ title: "启动模拟器失败", description: String(error) })
                        } finally {
                          setBusy(false)
                        }
                      }}
                    >
                      启动 {avd}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show
              when={selected()}
              fallback={
                <div class="flex min-h-48 flex-1 items-center justify-center rounded-lg border border-dashed border-border text-center text-ui-sm text-foreground-subtle">
                  {state()?.openingMode === "specific" && state()?.defaultDevice
                    ? `默认设备 ${state()?.defaultDevice} 当前不可用，请连接该设备或在模拟器设置中更改默认设备。`
                    : "启动或连接 Android 模拟器后，在此选择设备。"}
                </div>
              }
            >
              <div class="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-border bg-gradient-to-br from-surface to-background p-3">
                <div class="max-h-full max-w-full rounded-[2.25rem] border-[5px] border-zinc-700 bg-zinc-900 p-2 shadow-2xl ring-1 ring-black/30">
                  <div class="relative overflow-hidden rounded-[1.65rem] bg-black">
                    <canvas
                      ref={setCanvas}
                      tabIndex={0}
                      aria-label="Android 模拟器实时画面；触摸操作设备"
                      class="max-h-full max-w-full cursor-crosshair object-contain touch-none focus:outline-none"
                      classList={{ hidden: !streaming() }}
                      onKeyDown={(event) => {
                        if (event.ctrlKey || event.metaKey || event.altKey) return
                        if (
                          event.key.length === 1 ||
                          [
                            "Enter",
                            "Backspace",
                            "Tab",
                            "Escape",
                            "ArrowUp",
                            "ArrowDown",
                            "ArrowLeft",
                            "ArrowRight",
                          ].includes(event.key)
                        ) {
                          event.preventDefault()
                          sendScreenKey(event.key)
                        }
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0) return
                        event.preventDefault()
                        event.currentTarget.focus()
                        event.currentTarget.setPointerCapture(event.pointerId)
                        const rect = event.currentTarget.getBoundingClientRect()
                        pointerStart = {
                          x: Math.round(((event.clientX - rect.left) * event.currentTarget.width) / rect.width),
                          y: Math.round(((event.clientY - rect.top) * event.currentTarget.height) / rect.height),
                          at: event.timeStamp,
                          pointerId: event.pointerId,
                          lastX: Math.round(((event.clientX - rect.left) * event.currentTarget.width) / rect.width),
                          lastY: Math.round(((event.clientY - rect.top) * event.currentTarget.height) / rect.height),
                          lastMoveAt: event.timeStamp,
                        }
                        sendTouch("down", pointerStart.x, pointerStart.y)
                      }}
                      onPointerMove={(event) => {
                        const start = pointerStart
                        if (!start || start.pointerId !== event.pointerId) return
                        const rect = event.currentTarget.getBoundingClientRect()
                        const x = Math.round(((event.clientX - rect.left) * event.currentTarget.width) / rect.width)
                        const y = Math.round(((event.clientY - rect.top) * event.currentTarget.height) / rect.height)
                        if (event.timeStamp - start.lastMoveAt < 16 || Math.hypot(x - start.lastX, y - start.lastY) < 2)
                          return
                        start.lastX = x
                        start.lastY = y
                        start.lastMoveAt = event.timeStamp
                        sendTouch("move", x, y)
                      }}
                      onPointerUp={(event) => {
                        const start = pointerStart
                        pointerStart = undefined
                        if (!start || start.pointerId !== event.pointerId) return
                        const rect = event.currentTarget.getBoundingClientRect()
                        const x = Math.round(((event.clientX - rect.left) * event.currentTarget.width) / rect.width)
                        const y = Math.round(((event.clientY - rect.top) * event.currentTarget.height) / rect.height)
                        sendTouch("up", x, y)
                      }}
                      onPointerCancel={(event) => {
                        const start = pointerStart
                        pointerStart = undefined
                        if (start && start.pointerId === event.pointerId) sendTouch("up", start.x, start.y)
                      }}
                    />
                    <Show when={!streaming()} fallback={null}>
                      <Show
                        when={image()}
                        fallback={
                          <button class="text-ui-sm text-white" onClick={() => void takeScreenshot()}>
                            正在连接实时画面；点击读取截图
                          </button>
                        }
                      >
                        <img
                          src={image()}
                          alt="Android 模拟器画面"
                          class="max-h-full max-w-full cursor-crosshair object-contain"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect()
                            const x = Math.round(
                              ((event.clientX - rect.left) * event.currentTarget.naturalWidth) / rect.width,
                            )
                            const y = Math.round(
                              ((event.clientY - rect.top) * event.currentTarget.naturalHeight) / rect.height,
                            )
                            sendTouch("down", x, y)
                            sendTouch("up", x, y)
                          }}
                        />
                      </Show>
                    </Show>
                  </div>
                </div>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void takeScreenshot()}
                >
                  刷新画面
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("key", "BACK")}
                >
                  返回
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("key", "HOME")}
                >
                  主页
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("keycode", "24")}
                >
                  音量 +
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("keycode", "25")}
                >
                  音量 −
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={async () => {
                    const apk = await api()?.openFilePicker?.({ title: "选择 Android APK", extensions: ["apk"] })
                    if (typeof apk === "string") void command("install", apk)
                  }}
                >
                  安装 APK
                </button>
              </div>
              <form
                class="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (text()) {
                    void command("text", text())
                    setText("")
                  }
                }}
              >
                <input
                  class="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-ui-sm"
                  value={text()}
                  onInput={(event) => setText(event.currentTarget.value)}
                  placeholder="向设备输入文本"
                />
                <button class="rounded-md bg-interactive-base px-3 text-ui-xs text-white" disabled={busy() || !text()}>
                  发送
                </button>
              </form>
              <div class="flex gap-2">
                <input
                  class="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-ui-xs"
                  value={packageId()}
                  onInput={(event) => setPackageId(event.currentTarget.value)}
                  placeholder="Android applicationId"
                />
                <button
                  class="rounded-md border border-border px-2 text-ui-xs"
                  disabled={busy() || !packageId()}
                  onClick={() => void command("launch", packageId())}
                >
                  启动 App
                </button>
              </div>
              <div class="flex gap-2">
                <input
                  class="h-8 min-w-0 flex-1 rounded-md border border-border bg-surface px-2 text-ui-xs"
                  value={permissionName()}
                  onInput={(event) => setPermissionName(event.currentTarget.value)}
                  placeholder="android.permission.CAMERA"
                />
                <button
                  class="rounded-md border border-border px-2 text-ui-xs"
                  disabled={busy() || !packageId() || !permissionName()}
                  onClick={() => void command("permission", "grant", packageId(), permissionName())}
                >
                  授权
                </button>
                <button
                  class="rounded-md border border-border px-2 text-ui-xs"
                  disabled={busy() || !packageId() || !permissionName()}
                  onClick={() => void command("permission", "revoke", packageId(), permissionName())}
                >
                  撤销
                </button>
              </div>
              <div class="flex flex-wrap gap-2">
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("rotate", "90")}
                >
                  旋转 90°
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("rotate", "auto")}
                >
                  自动方向
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy() || !selected().startsWith("emulator-")}
                  onClick={() => void command("shutdown")}
                >
                  关闭模拟器
                </button>
              </div>
              <div class="flex gap-2">
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("ax")}
                >
                  无障碍树
                </button>
                <button
                  class="rounded-md border border-border px-2 py-1 text-ui-xs"
                  disabled={busy()}
                  onClick={() => void command("logcat")}
                >
                  Logcat
                </button>
              </div>
              <Show when={diagnostics()}>
                <pre class="max-h-48 overflow-auto rounded-md bg-surface p-2 text-ui-xs text-foreground-subtle">
                  {diagnostics()}
                </pre>
              </Show>
            </Show>
            <Show when={state()?.sdk}>
              <div class="flex items-center gap-2 text-ui-xs text-foreground-subtlest">
                <div class="min-w-0 flex-1 break-all">SDK: {state()?.sdk}</div>
                <button
                  class="shrink-0 rounded-md border border-border px-2 py-1"
                  onClick={async () => {
                    const root = await api()?.openDirectoryPicker?.({
                      title: "选择 Android SDK 根目录",
                      defaultPath: state()?.sdk ?? undefined,
                    })
                    if (typeof root !== "string") return
                    try {
                      const next = await api()?.androidEmulatorSetSdkPath?.(root)
                      if (next) {
                        setState(next)
                        publishAndroidEmulatorStatus(next)
                        setSelected("")
                      }
                    } catch (error) {
                      showToast({ title: "Android SDK 路径无效", description: String(error) })
                    }
                  }}
                >
                  更改 SDK
                </button>
              </div>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  )
}
