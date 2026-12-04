import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { installStorage } from "./install-storage"
import { hasStorageOverrides, migrationRequest, runStorageMigration, storagePointer } from "./storage-migration"

test("copies legacy data and Chromium profile before committing an independent runtime location", () => {
  fixture((input, parent) => {
    const target = join(parent, "NovaWay Data")
    const db = join(input.home, ".local", "share", "novaway", "novaway.db")
    put(db, "database")
    put(`${db}-wal`, "wal")
    put(join(input.desktop, "Partitions", "webview", "Cookies"), "cookies")
    put(join(input.desktop, "novaway", "state-file"), "state")
    put(join(input.desktop, "lockfile"), "running-instance")
    put(join(input.desktop, "novaway.settings"), '{"theme":"dark","resource-management.paths":"legacy"}')
    put(migrationRequest(input.desktop), target)
    expect(runStorageMigration({ ...input, env: { XDG_STATE_HOME: input.desktop } })).toBe(true)
    expect(readFileSync(storagePointer(input.desktop), "utf8")).toBe(target)
    expect(readFileSync(db, "utf8")).toBe("database")
    expect(readFileSync(join(target, "data", "novaway", "novaway.db-wal"), "utf8")).toBe("wal")
    expect(readFileSync(join(target, "state", "novaway", "state-file"), "utf8")).toBe("state")
    expect(readFileSync(join(target, "desktop", "Partitions", "webview", "Cookies"), "utf8")).toBe("cookies")
    expect(JSON.parse(readFileSync(join(target, "desktop", "novaway.settings"), "utf8"))).toEqual({ theme: "dark" })
    expect(existsSync(join(target, "desktop", "lockfile"))).toBe(false)
    const profile = installStorage({
      ...input,
      exe: join(parent, "NovaWay.exe"),
      legacyDesktop: input.desktop,
      appId: "ai.novaway.desktop",
      onUnavailable: () => {},
    })
    expect(profile?.session).toBe(profile?.desktop)
    expect(profile?.desktop).toBe(join(target, "desktop"))
    expect(runStorageMigration(input)).toBe(false)
  })
})

test("only the inherited legacy state location is treated as a default", () => {
  fixture((input, parent) => {
    expect(hasStorageOverrides({ XDG_STATE_HOME: input.desktop }, input.desktop)).toBe(false)
    expect(hasStorageOverrides({ XDG_STATE_HOME: join(parent, "custom-state") }, input.desktop)).toBe(true)
    expect(hasStorageOverrides({ XDG_STATE_HOME: input.desktop, NOVAWAY_DB: ":memory:" }, input.desktop)).toBe(true)
  })
})

test("links between migrated folders resolve to the new profile", () => {
  fixture((input, parent) => {
    const target = join(parent, "NovaWay Data")
    const data = join(input.home, ".local", "share", "novaway", "assets")
    const config = join(input.home, ".config", "novaway")
    put(join(data, "asset"), "original")
    mkdirSync(config, { recursive: true })
    symlinkSync(data, join(config, "assets"), "junction")
    put(migrationRequest(input.desktop), target)
    expect(runStorageMigration(input)).toBe(true)
    put(join(data, "asset"), "changed in old profile")
    expect(readFileSync(join(target, "config", "novaway", "assets", "asset"), "utf8")).toBe("original")
  })
})

test("an invalid stored profile leaves source untouched and never commits a destination", () => {
  fixture((input, parent) => {
    const target = join(parent, "NovaWay Data")
    const settings = join(input.desktop, "novaway.settings")
    put(settings, "invalid settings file")
    put(migrationRequest(input.desktop), target)
    expect(() => runStorageMigration(input)).toThrow()
    expect(existsSync(storagePointer(input.desktop))).toBe(false)
    expect(existsSync(migrationRequest(input.desktop))).toBe(false)
    expect(existsSync(target)).toBe(false)
    expect(readdirSync(parent).some((name) => name.startsWith(".novaway-migration-"))).toBe(false)
    expect(readFileSync(settings, "utf8")).toBe("invalid settings file")
  })
})

test("rejects migrating into a source folder or overwriting another profile", () => {
  fixture((input, parent) => {
    put(migrationRequest(input.desktop), join(input.desktop, "nested"))
    expect(() => runStorageMigration(input)).toThrow("outside existing NovaWay")
    const target = join(parent, "used")
    put(join(target, "keep"), "other profile")
    put(migrationRequest(input.desktop), target)
    expect(() => runStorageMigration(input)).toThrow("Destination already exists")
    expect(readFileSync(join(target, "keep"), "utf8")).toBe("other profile")
  })
})

function put(file: string, value: string) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, value)
}

function fixture(run: (input: Parameters<typeof runStorageMigration>[0], parent: string) => void) {
  const parent = resolve(mkdtempSync(join(tmpdir(), "novaway-storage-migration-")))
  try {
    run({ home: join(parent, "home"), desktop: join(parent, "legacy"), env: {} }, parent)
  } finally {
    if (dirname(parent) === resolve(tmpdir())) rmSync(parent, { recursive: true, force: true })
  }
}
