import { createHash, randomUUID } from "node:crypto"
import { lstat, open, rename, rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

const CHUNK = 256 * 1024
const writes = new Map<string, Promise<boolean>>()

/** Serialize text and binary writers to the same destination, including across renderer windows. */
export function writeLocalFileAtomically(filePath: string, data: string | Buffer, expectedBaselineSha256?: string) {
  if (typeof data !== "string" && !Buffer.isBuffer(data)) return Promise.resolve(false)
  return enqueue(filePath, typeof data === "string" ? encode(data) : data, expectedBaselineSha256)
}

function enqueue(filePath: string, data: Buffer | Generator<Buffer>, expectedBaselineSha256?: string) {
  if (typeof filePath !== "string" || !filePath.trim()) return Promise.resolve(false)
  const target = resolve(filePath)
  const key = process.platform === "win32" ? target.toLowerCase() : target
  const previous = writes.get(key) ?? Promise.resolve(true)
  const pending = previous
    .then(() => replace(target, data, expectedBaselineSha256))
    .catch(() => false)
    .finally(() => {
      if (writes.get(key) === pending) writes.delete(key)
    })
  writes.set(key, pending)
  return pending
}

async function replace(target: string, data: Buffer | Generator<Buffer>, expected?: string) {
  if (expected !== undefined && !/^[0-9a-f]{64}$/i.test(expected)) return false
  const info = await inspect(target)
  // Replacing a link would silently detach it from the original file.
  if (info && (!info.isFile() || info.nlink > 1 || !(info.mode & 0o222))) return false
  const matches = async () => {
    if (expected === undefined) return true
    if (!info) return false
    const source = await open(target, "r")
    try {
      const hash = createHash("sha256")
      const chunk = Buffer.allocUnsafe(Math.min(CHUNK, info.size || 1))
      let offset = 0
      while (offset < info.size) {
        const result = await source.read(chunk, 0, Math.min(info.size - offset, chunk.length), offset)
        if (!result.bytesRead) return false
        hash.update(chunk.subarray(0, result.bytesRead))
        offset += result.bytesRead
      }
      return (await source.stat()).size === info.size && hash.digest("hex") === expected.toLowerCase()
    } finally {
      await source.close()
    }
  }
  if (!(await matches())) return false
  const temp = join(dirname(target), `.novaway-write-${randomUUID()}`)
  const handle = await open(temp, "wx", 0o600)
  let committed = false
  try {
    try {
      if (Buffer.isBuffer(data)) await handle.writeFile(data)
      else for (const chunk of data) await handle.writeFile(chunk)
      if (info && process.platform !== "win32") await handle.chmod(info.mode & 0o777)
      await handle.sync()
    } finally {
      await handle.close()
    }
    // External programs don't use our queue. Recheck after staging, just before replacement.
    if (!(await matches())) return false
    const latest = await inspect(target)
    if (
      latest?.dev !== info?.dev ||
      latest?.ino !== info?.ino ||
      latest?.mode !== info?.mode ||
      latest?.nlink !== info?.nlink ||
      latest?.size !== info?.size ||
      latest?.mtimeMs !== info?.mtimeMs ||
      latest?.ctimeMs !== info?.ctimeMs
    )
      return false
    await rename(temp, target)
    committed = true
    return true
  } finally {
    if (!committed) await rm(temp, { force: true }).catch(() => undefined)
  }
}

export function writeLocalFileBase64Atomically(filePath: string, data: string, expectedBaselineSha256?: string) {
  if (typeof data !== "string") return Promise.resolve(false)
  return enqueue(filePath, decode(data), expectedBaselineSha256)
}

// Leave the final quartet for padding validation, even across whitespace and chunk boundaries.
function* decode(data: string) {
  let tail = ""
  for (let start = 0; start < data.length; start += CHUNK) {
    const part = data.slice(start, start + CHUNK)
    // IPC exports normally contain no whitespace. Avoid concatenating and rescanning those blocks.
    if (!tail && start + CHUNK < data.length && !/[^A-Za-z0-9+/]/.test(part)) {
      yield Buffer.from(part, "base64")
      continue
    }
    const block = tail + part.replace(/\s/g, "")
    const end = Math.max(0, Math.floor((block.length - 1) / 4) * 4)
    tail = block.slice(end)
    if (!end) continue
    const body = block.slice(0, end)
    if (/[^A-Za-z0-9+/]/.test(body)) throw new Error("Invalid base64 data")
    yield Buffer.from(body, "base64")
  }
  const bytes = Buffer.from(tail, "base64")
  const canonical = bytes.toString("base64")
  if (tail !== canonical && tail !== canonical.replace(/=+$/, "")) throw new Error("Invalid base64 padding")
  if (bytes.length) yield bytes
}

async function inspect(target: string) {
  return await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
    return undefined
  })
}

function* encode(text: string) {
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    yield Buffer.from(text.slice(start, end), "utf8")
    start = end
  }
}
