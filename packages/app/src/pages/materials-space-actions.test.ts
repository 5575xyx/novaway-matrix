import { expect, test } from "bun:test"
import { archiveName } from "./materials-space-actions"

test("archive paths are flat and unique on case-insensitive filesystems", () => {
  const used = new Set<string>()
  expect(archiveName("../notes.txt", used)).toBe("notes.txt")
  expect(archiveName("C:\\other\\NOTES.txt", used)).toBe("NOTES (2).txt")
  expect(archiveName("notes.txt", used)).toBe("notes (3).txt")
  expect(archiveName("CON.txt", used)).toBe("_CON.txt")
  expect(archiveName("..", used)).toBe("file")
  expect(archiveName("a:b?.png", used)).toBe("a_b_.png")
})
