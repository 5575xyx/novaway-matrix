// Scrcpy protocol v2.4 stream implementation derived from stablyai/orca (MIT), adapted for NovaWay.
import type { ChildProcess } from "node:child_process"
import { spawn } from "node:child_process"
import { connect, type Socket } from "node:net"
import { randomBytes } from "node:crypto"
import { RelayFrameBuffer } from "./relay-frame-buffer"
import {
  pushScrcpyServerArgs,
  scrcpyForwardArgs,
  scrcpyRemoveForwardArgs,
  startScrcpyServerArgs,
  SCRCPY_DEVICE_JAR_PATH,
} from "./scrcpy-server-deploy"
import {
  parseScrcpyVideoFrames,
  parseScrcpyVideoMeta,
  type ScrcpyVideoFrame,
  type ScrcpyVideoMeta,
} from "./scrcpy-video-frame-parser"

type AndroidSdkPaths = { adb: string }
type AndroidCommandRunner = (program: string, args: string[]) => Promise<{ stdout: string }>

// Handshake and server options must match the pinned scrcpy protocol version.

const DEVICE_NAME_BYTES = 64
const DUMMY_BYTE = 1
const DYNAMIC_FORWARD_PORT = 0

export type ScrcpyStreamCallbacks = {
  onMeta: (meta: ScrcpyVideoMeta) => void
  onFrame: (frame: ScrcpyVideoFrame) => void
  onError: (message: string) => void
  onClose: () => void
}

export type ScrcpyStreamOptions = {
  runner: AndroidCommandRunner
  sdk: AndroidSdkPaths
  serial: string
  localJarPath: string
  localPort?: number
  maxSize?: number
}

export type ScrcpyControlTarget = {
  // Touch positions must carry this size; the server drops events sized for another frame.
  videoSize(): { width: number; height: number } | null
  sendControl(message: Buffer): boolean
  /** True when the server can add a UHID keyboard without changing the device's keyboard configuration. */
  readonly uhidKeyboard?: boolean
}

// `am get-config` names the keyboard type (`-qwerty-`, or `-nokeys-` without a hardware keyboard).
const UHID_KEYBOARD_PROBE = "test -r /dev/uhid -a -w /dev/uhid && am get-config"

function newScid(): string {
  // scrcpy expects a signed 32-bit scid formatted as eight hex digits.
  return (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0")
}

export class ScrcpyStreamSession implements ScrcpyControlTarget {
  private server: ChildProcess | null = null
  private videoSocket: Socket | null = null
  private controlSocket: Socket | null = null
  private readonly pendingVideo = new RelayFrameBuffer()
  private metaSeen = false
  private currentVideoSize: { width: number; height: number } | null = null
  private headerStripped = false
  private closed = false
  private readonly ready: Promise<void>
  private resolveReady: (() => void) | null = null
  private rejectReady: ((error: Error) => void) | null = null
  uhidKeyboard = false

  private constructor(
    private readonly options: ScrcpyStreamOptions,
    private readonly callbacks: ScrcpyStreamCallbacks,
    private readonly scid: string,
    private port: number,
  ) {
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
  }

  static async start(options: ScrcpyStreamOptions, callbacks: ScrcpyStreamCallbacks): Promise<ScrcpyStreamSession> {
    const scid = newScid()
    const port = options.localPort ?? DYNAMIC_FORWARD_PORT
    const session = new ScrcpyStreamSession(options, callbacks, scid, port)
    try {
      await session.deploy()
      session.spawnServer()
      session.connectSockets()
      await session.ready
    } catch (error) {
      session.close()
      throw error
    }
    return session
  }

  private async deploy(): Promise<void> {
    const { runner, sdk, serial, localJarPath } = this.options
    // Probed once per session, next to the push, so key presses never spawn anything. Only a device
    // that already has a hardware keyboard gets one: attaching the first would change its keyboard
    // configuration and restart activities that don't handle it. Output, not exit status, decides,
    // since adb shell before Android 7 always exits 0.
    const [push, uhid] = await Promise.all([
      runner(sdk.adb, pushScrcpyServerArgs(serial, localJarPath, SCRCPY_DEVICE_JAR_PATH)),
      runner(sdk.adb, ["-s", serial, "shell", UHID_KEYBOARD_PROBE])
        .then((result) => /-qwerty-/.test(result.stdout))
        .catch(() => false),
    ])
    void push
    this.uhidKeyboard = uhid
    const forward = await runner(sdk.adb, scrcpyForwardArgs(serial, this.port, this.scid))
    if (this.port === DYNAMIC_FORWARD_PORT) {
      const allocated = Number.parseInt(forward.stdout.trim(), 10)
      if (!Number.isFinite(allocated) || allocated <= 0) {
        throw new Error("adb did not return a local scrcpy port")
      }
      this.port = allocated
    }
  }

  private spawnServer(): void {
    const { sdk, serial, maxSize } = this.options
    // The command runner's timeout is unsuitable for the long-running server.
    this.server = spawn(
      sdk.adb,
      startScrcpyServerArgs(serial, { scid: this.scid, maxSize, maxFps: 30, videoBitRate: 4_000_000 }),
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    )
    let serverLog = ""
    const capture = (chunk: Buffer): void => {
      serverLog += chunk.toString()
    }
    this.server.stdout?.on("data", capture)
    this.server.stderr?.on("data", capture)
    this.server.on("error", (error) => this.fail(error.message))
    this.server.on("exit", (code) => {
      if (!this.metaSeen) {
        this.fail("scrcpy server exited before the video stream started")
        return
      }
      this.close()
    })
  }

  private connectSockets(): void {
    this.openVideoSocket(0)
  }

  // adb can accept TCP before scrcpy is ready; require its dummy byte before connecting control.
  private openVideoSocket(attempt: number): void {
    if (this.closed) {
      return
    }
    const socket = connect(this.port, "127.0.0.1")
    // error and close can both fire; settle once to avoid duplicate retry chains.
    let settled = false
    const retry = (): void => {
      if (settled || this.closed) {
        return
      }
      settled = true
      socket.destroy()
      if (attempt >= 100) {
        this.fail("scrcpy video stream did not start")
        return
      }
      setTimeout(() => this.openVideoSocket(attempt + 1), 100)
    }
    socket.once("data", (chunk: Buffer) => {
      if (settled) {
        return
      }
      settled = true
      socket.setTimeout(0)
      this.videoSocket = socket
      socket.on("data", (next: Buffer) => this.handleVideoChunk(next))
      socket.on("error", (error) => this.fail(error.message))
      this.handleVideoChunk(chunk)
      this.openControlSocket()
    })
    socket.once("error", retry)
    socket.once("close", retry)
    // Retry accepted connections that never deliver the readiness byte.
    socket.setTimeout(2000, retry)
  }

  private openControlSocket(): void {
    if (this.closed) {
      return
    }
    const socket = connect(this.port, "127.0.0.1")
    // Touch messages are tiny; Nagle would hold them back behind unacknowledged writes.
    socket.setNoDelay(true)
    socket.on("error", () => {})
    socket.on("close", () => {
      if (this.controlSocket === socket) {
        this.controlSocket = null
      }
    })
    // Device messages (UHID keyboard LED reports, clipboard) are unused; reading them keeps them from backing up.
    socket.on("data", () => {})
    this.controlSocket = socket
  }

  private handleVideoChunk(chunk: Buffer): void {
    const buffer = this.pendingVideo
    if (chunk.length > 0) {
      // Socket chunks and emitted frames must not share mutable pending storage.
      buffer.append(Buffer.from(chunk))
    }
    // The first socket carries a 1-byte readiness marker + the 64-byte device name.
    if (!this.headerStripped) {
      const headerLen = DUMMY_BYTE + DEVICE_NAME_BYTES
      if (buffer.length < headerLen) {
        return
      }
      buffer.discard(headerLen)
      this.headerStripped = true
    }
    let shouldResolveReady = false
    if (!this.metaSeen) {
      if (buffer.length < 12) {
        return
      }
      const meta = parseScrcpyVideoMeta(buffer.peek(12))!
      this.metaSeen = true
      this.currentVideoSize = { width: meta.width, height: meta.height }
      this.callbacks.onMeta(meta)
      shouldResolveReady = true
      buffer.discard(12)
    }
    // Route malformed frames through session teardown instead of throwing from the data listener.
    let frames: ScrcpyVideoFrame[]
    try {
      frames = parseScrcpyVideoFrames(buffer)
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error))
      return
    }
    if (shouldResolveReady) {
      this.resolveReady?.()
      this.resolveReady = null
      this.rejectReady = null
    }
    for (const frame of frames) {
      this.callbacks.onFrame(frame)
    }
  }

  videoSize(): { width: number; height: number } | null {
    return this.currentVideoSize
  }

  // Returns false once the control socket is gone so callers can fall back to adb.
  sendControl(message: Buffer): boolean {
    const socket = this.controlSocket
    if (this.closed || !socket || socket.destroyed) {
      return false
    }
    socket.write(message)
    return true
  }

  private fail(message: string): void {
    if (this.closed) {
      return
    }
    this.rejectReady?.(new Error(message))
    this.resolveReady = null
    this.rejectReady = null
    this.callbacks.onError(message)
    this.close()
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.videoSocket?.destroy()
    this.controlSocket?.destroy()
    this.server?.kill()
    void this.options
      .runner(this.options.sdk.adb, scrcpyRemoveForwardArgs(this.options.serial, this.port))
      .catch(() => {})
    this.callbacks.onClose()
  }
}
