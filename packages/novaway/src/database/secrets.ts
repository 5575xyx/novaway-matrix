/**
 * 数据库密码的本地加密存储。
 *
 * 不引入 keytar（原生模块，11MB 且需要 ABI 匹配）：改用
 * **AES-256-GCM + 安装期随机密钥**。密钥文件权限设为 0600，
 * 与连接配置分开存放，备份连接配置时不会连带泄露密码。
 *
 * 这不能防御「攻击者已能以你的用户身份读取任意文件」的场景，
 * 但能避免密码以明文躺在便于随手分享的配置文件里。
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { Flock } from "@novaway/core/util/flock"
import fs from "node:fs/promises"
import path from "node:path"

const ALGORITHM = "aes-256-gcm"
const VERSION = "v1"

const keyFile = (dir: string) => path.join(dir, "secret.key")

async function loadKey(dir: string, create: boolean): Promise<Buffer> {
  // Lock before reading on first use: another writer may have opened the file
  // exclusively but not finished writing its 32 bytes yet.
  await using _ = create
    ? await Flock.acquire("database-key", { dir, timeoutMs: 15_000, baseDelayMs: 10, maxDelayMs: 150 })
    : undefined
  const file = keyFile(dir)
  const raw = await fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw new Error("无法读取数据库密钥，请检查文件权限。")
    return undefined
  })
  if (raw !== undefined) {
    const key = Buffer.from(raw.trim(), "base64")
    if (key.length !== 32 || key.toString("base64") !== raw.trim()) {
      throw new Error("数据库密钥损坏，请从备份恢复 secret.key。")
    }
    return key
  }
  if (!create) throw new Error("数据库密钥缺失，请从备份恢复 secret.key。")
  const key = randomBytes(32)
  await fs.writeFile(file, key.toString("base64"), { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error
  })
  return loadKey(dir, false)
}

/** 加密成 `v1:<iv>:<tag>:<cipher>` 的单行字符串。 */
export async function encryptSecret(dir: string, plain: string, create = true) {
  if (!plain) return ""
  const key = await loadKey(dir, create)
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(":")
}

/** Never silently retry with an empty password when authentication of stored data fails. */
export async function decryptSecret(dir: string, value: string | undefined) {
  if (!value) return ""
  const key = await loadKey(dir, false)
  const parts = value.split(":")
  const invalid = new Error("数据库凭据无法解密，请检查密钥备份或重新填写凭据。")
  if (parts.length !== 4 || parts[0] !== VERSION) throw invalid
  const iv = Buffer.from(parts[1], "base64")
  const tag = Buffer.from(parts[2], "base64")
  const ciphertext = Buffer.from(parts[3], "base64")
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) throw invalid
  if ([iv, tag, ciphertext].some((part, index) => part.toString("base64") !== parts[index + 1])) throw invalid
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
  } catch {
    throw invalid
  }
}
