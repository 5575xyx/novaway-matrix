import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeInstallerTheme } from "./installer-theme"

test("exports the latest effective theme separately for each desktop profile", () => {
  const root = mkdtempSync(join(tmpdir(), "novaway-installer-theme-"))
  try {
    const prod = join(root, "ai.novaway.desktop")
    const beta = join(root, "ai.novaway.desktop.beta")
    writeInstallerTheme(prod, "dark")
    writeInstallerTheme(beta, "light")
    expect(readFileSync(join(prod, "installer-theme"), "utf8")).toBe("dark")
    expect(readFileSync(join(beta, "installer-theme"), "utf8")).toBe("light")
    writeInstallerTheme(prod, "light")
    expect(readFileSync(join(prod, "installer-theme"), "utf8")).toBe("light")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
