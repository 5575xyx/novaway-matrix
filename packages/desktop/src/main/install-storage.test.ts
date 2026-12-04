import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { installStorage } from "./install-storage"

test("fresh installs use a sibling profile and retain it after changing install directories", () => {
  fixture((input, root) => {
    mkdirSync(input.legacyDesktop, { recursive: true })
    writeFileSync(join(input.legacyDesktop, "installer-theme"), "dark")
    const first = installStorage(input)
    if (!first) throw new Error("Expected a new profile")
    expect(first.desktop.startsWith(join(root, "Apps", "NovaWay Data"))).toBe(true)
    expect(first.env.TEMP).toBe(first.env.TMP)
    expect(readFileSync(join(input.legacyDesktop, "storage-root"), "utf8")).toBe(dirname(first.desktop))
    expect(installStorage({ ...input, exe: join(root, "Other", "NovaWay.exe") })).toEqual(first)
    rmdirSync(first.desktop)
    expect(() => installStorage(input)).toThrow()
  })
})

test("a fresh installer choice is pinned without replacing an existing profile", () => {
  fixture((input, root) => {
    const data = join(root, "Custom Data")
    mkdirSync(data)
    mkdirSync(input.legacyDesktop, { recursive: true })
    writeFileSync(join(input.legacyDesktop, "storage-install-location"), data)
    const profile = installStorage(input)
    expect(profile?.desktop).toBe(join(data, "desktop"))
    writeFileSync(join(input.legacyDesktop, "storage-install-location"), join(root, "Other Data"))
    expect(installStorage(input)).toEqual(profile)
  })
})

test("an invalid installer choice does not silently use another directory", () => {
  fixture((input, root) => {
    const data = join(root, "Used Data")
    mkdirSync(data)
    writeFileSync(join(data, "keep.txt"), "user file")
    mkdirSync(input.legacyDesktop, { recursive: true })
    writeFileSync(join(input.legacyDesktop, "storage-install-location"), data)
    expect(() => installStorage(input)).toThrow("no longer empty")
    expect(readFileSync(join(data, "keep.txt"), "utf8")).toBe("user file")
    expect(() => readFileSync(join(input.legacyDesktop, "storage-root"))).toThrow()
  })
})

test("legacy data and explicit overrides are not redirected", () => {
  fixture((input) => {
    expect(installStorage({ ...input, env: { NOVAWAY_CONFIG_DIR: "custom" } })).toBeUndefined()
    const config = join(input.home, ".config", "novaway")
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, "config.json"), "{}")
    expect(installStorage(input)).toBeUndefined()
    mkdirSync(input.legacyDesktop, { recursive: true })
    writeFileSync(join(input.legacyDesktop, "novaway.settings"), "{}")
    rmSync(join(config, "config.json"))
    expect(installStorage(input)).toBeUndefined()
  })
})

test("unavailable sibling storage is reported without pinning a new profile", () => {
  fixture((input, root) => {
    mkdirSync(join(root, "Apps"))
    writeFileSync(join(root, "Apps", "NovaWay Data"), "not a directory")
    const failures: string[] = []
    expect(installStorage({ ...input, onUnavailable: (path) => failures.push(path) })).toBeUndefined()
    expect(failures).toHaveLength(1)
    expect(() => readFileSync(join(input.legacyDesktop, "storage-root"))).toThrow()
  })
})

function fixture(run: (input: Parameters<typeof installStorage>[0], root: string) => void) {
  const root = resolve(mkdtempSync(join(tmpdir(), "novaway-install-storage-")))
  try {
    run(
      {
        exe: join(root, "Apps", "NovaWay", "NovaWay.exe"),
        home: join(root, "home"),
        appId: "ai.novaway.desktop",
        legacyDesktop: join(root, "appdata", "ai.novaway.desktop"),
        env: {},
        onUnavailable: (_root, error) => {
          throw error
        },
      },
      root,
    )
  } finally {
    if (dirname(root) === resolve(tmpdir())) rmSync(root, { recursive: true, force: true })
  }
}
