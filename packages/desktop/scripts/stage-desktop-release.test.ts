import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stageDesktopRelease } from "./stage-desktop-release"

test("release feeds retain both architectures and reject stale or corrupted assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "nw-release-"))
  try {
    const names = ["x64", "arm64"].map((arch) => `novaway-desktop-win-${arch}.exe`)
    const targets = [
      ["latest.yml", names[0]],
      ["latest.yml", names[1]],
      ["latest-mac.yml", "novaway-desktop-mac-x64.zip", "novaway-desktop-mac-x64.dmg"],
      ["latest-mac.yml", "novaway-desktop-mac-arm64.zip", "novaway-desktop-mac-arm64.dmg"],
      ["latest-linux.yml", "novaway-desktop-linux-x86_64.AppImage", "novaway-desktop-linux-amd64.deb"],
    ]
    for (const [index, [metadata, url, extra]] of targets.entries()) {
      if (index === 4) await expect(stageDesktopRelease(root, "1.2.3")).rejects.toThrow("Missing update target")
      const dir = join(root, `desktop-${index}`)
      const sha512 = new Bun.CryptoHasher("sha512").update(url).digest("base64")
      await Bun.write(join(dir, url), url)
      if (extra) await Bun.write(join(dir, extra), extra)
      await Bun.write(join(dir, metadata), JSON.stringify({
        version: "1.2.3", releaseNotes: "release", files: [{ url, size: url.length, sha512 }],
      }))
    }
    await expect(stageDesktopRelease(root, "1.2.3")).rejects.toThrow("Missing installer")
    expect(await Bun.file(join(root, "latest.yml")).exists()).toBeFalse()
    const rpm = join(root, "desktop-4", "novaway-desktop-linux-x86_64.rpm")
    await Bun.write(rpm, "")
    await expect(stageDesktopRelease(root, "1.2.3")).rejects.toThrow("Empty desktop asset")
    await Bun.write(rpm, "rpm")
    await stageDesktopRelease(root, "1.2.3")
    const feed = await Bun.file(join(root, "latest.yml")).json()
    expect(feed.files.map((file: { url: string }) => file.url)).toEqual(names)
    expect(feed.releaseNotes).toBe("release")
    await expect(stageDesktopRelease(root, "1.2.4")).rejects.toThrow("Invalid version")
    await Bun.write(join(root, "desktop-1", names[1]), "x".repeat(names[1].length))
    await expect(stageDesktopRelease(root, "1.2.3")).rejects.toThrow("integrity mismatch")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
