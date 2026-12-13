import { readdir } from "node:fs/promises"
import { join } from "node:path"

type Feed = { version: string; files: { url: string; size: number; sha512: string }[] }

// Each builder emits a single-architecture feed with the same name. Never let
// artifact download order decide which architecture gets published.
export async function stageDesktopRelease(root: string, version: string) {
  const feeds = new Map<string, Feed>()
  const verified = new Set<string>()
  const assets = new Set<string>()
  for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || !entry.name.startsWith("desktop-")) continue
    const dir = join(root, entry.name)
    const names = await readdir(dir)
    const metadata = names.filter((name) => /^latest(?:-[\w-]+)?\.yml$/.test(name))
    if (!metadata.length) throw new Error(`Missing update metadata: ${entry.name}`)
    for (const name of names.filter((name) => name.startsWith("novaway-desktop-"))) {
      if (assets.has(name)) throw new Error(`Duplicate desktop asset: ${name}`)
      if (!Bun.file(join(dir, name)).size) throw new Error(`Empty desktop asset: ${name}`)
      assets.add(name)
    }
    for (const name of metadata) {
      const feed = Bun.YAML.parse(await Bun.file(join(dir, name)).text()) as Feed
      if (feed.version !== version || !Array.isArray(feed.files) || !feed.files.length) {
        throw new Error(`Invalid version or empty feed: ${entry.name}/${name}`)
      }
      for (const file of feed.files) {
        if (!file.url.startsWith("novaway-desktop-") || !names.includes(file.url)) {
          throw new Error(`Missing desktop asset: ${file.url}`)
        }
        if (verified.has(file.url)) throw new Error(`Duplicate update entry: ${file.url}`)
        verified.add(file.url)
        const asset = Bun.file(join(dir, file.url))
        const hash = new Bun.CryptoHasher("sha512")
        for await (const chunk of asset.stream()) hash.update(chunk)
        if (asset.size !== file.size || hash.digest("base64") !== file.sha512) {
          throw new Error(`Desktop asset integrity mismatch: ${file.url}`)
        }
      }
      const existing = feeds.get(name)
      if (existing) existing.files.push(...feed.files)
      else feeds.set(name, feed)
    }
  }
  if (!feeds.size) throw new Error("No desktop update feeds")
  // Require actual updater payloads in the right feed, not just files on disk.
  const required = {
    "latest.yml": ["win-x64.exe", "win-arm64.exe"],
    "latest-mac.yml": ["mac-x64.zip", "mac-arm64.zip"],
    "latest-linux.yml": ["linux-x86_64.AppImage"],
  }
  for (const [name, targets] of Object.entries(required)) {
    for (const target of targets) {
      if (!feeds.get(name)?.files.some((file) => file.url === `novaway-desktop-${target}`)) {
        throw new Error(`Missing update target: ${name}/${target}`)
      }
    }
  }
  for (const target of ["mac-x64.dmg", "mac-arm64.dmg", "linux-amd64.deb", "linux-x86_64.rpm"]) {
    const name = `novaway-desktop-${target}`
    if (!assets.has(name)) throw new Error(`Missing installer: ${name}`)
  }
  for (const [name, feed] of feeds) {
    // JSON is a YAML subset. Preserve the builder's release notes and legacy fields.
    await Bun.write(join(root, name), JSON.stringify(feed, null, 2) + "\n")
  }
}

if (import.meta.main) {
  const version = process.env.NOVAWAY_VERSION
  if (!version) throw new Error("NOVAWAY_VERSION is required")
  await stageDesktopRelease(join(import.meta.dir, "../dist"), version)
}
