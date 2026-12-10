// Scrcpy server is distributed under Apache-2.0 by Genymobile; version is pinned with protocol.
import { createWriteStream } from "node:fs"
import { mkdir, rename, rm, stat } from "node:fs/promises"
import { dirname, join } from "node:path"
import { get } from "node:https"
import { pipeline } from "node:stream/promises"
import type { IncomingMessage } from "node:http"
import { app } from "electron"
import { SCRCPY_SERVER_VERSION } from "./scrcpy-server-deploy"

const DOWNLOAD_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_SERVER_VERSION}/scrcpy-server-v${SCRCPY_SERVER_VERSION}`
const MIN_VALID_BYTES = 10_000
let downloadInFlight: Promise<string> | undefined

export async function ensureScrcpyServerJar(): Promise<string> {
  const destination = join(app.getPath("userData"), "scrcpy", `scrcpy-server-v${SCRCPY_SERVER_VERSION}.jar`)
  try {
    if ((await stat(destination)).size >= MIN_VALID_BYTES) return destination
  } catch {}
  if (!downloadInFlight) {
    downloadInFlight = download(destination).finally(() => {
      downloadInFlight = undefined
    })
  }
  return downloadInFlight
}

async function download(destination: string): Promise<string> {
  await mkdir(dirname(destination), { recursive: true })
  const temporary = `${destination}.download`
  try {
    await requestToFile(DOWNLOAD_URL, temporary)
    if ((await stat(temporary)).size < MIN_VALID_BYTES) throw new Error("Downloaded Scrcpy server is incomplete")
    await rename(temporary, destination)
    return destination
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

function requestToFile(url: string, destination: string, redirects = 0): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error("Too many redirects downloading Scrcpy server"))
    const request = get(url, (response: IncomingMessage) => {
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400 && response.headers.location) {
        const next = new URL(response.headers.location, url)
        response.resume()
        if (next.protocol !== "https:") return reject(new Error("Refusing insecure Scrcpy server redirect"))
        requestToFile(next.toString(), destination, redirects + 1).then(resolve, reject)
        return
      }
      if (status !== 200) {
        response.resume()
        return reject(new Error(`Scrcpy server download failed (HTTP ${status})`))
      }
      pipeline(response, createWriteStream(destination)).then(resolve, reject)
    })
    request.on("error", reject)
    request.setTimeout(30_000, () => request.destroy(new Error("Scrcpy server download timed out")))
  })
}
