import { describe, expect, test } from "bun:test"
import { commandCatalogPatch, upsertCommandRegistration } from "./command"

describe("commandCatalogPatch", () => {
  const save = { id: "file.save", title: "Save", keybind: "mod+s", category: "File", slash: "save" }
  const catalog = { [save.id]: { ...save, description: "Write file" } }

  test("switching active files does not rewrite unchanged shortcut metadata", () => {
    expect(commandCatalogPatch(catalog, [
      { ...save, description: "Write file", disabled: true, onSelect: () => {} },
      { id: "project.1", title: "Project", hidden: true },
    ])).toBeUndefined()
    expect(commandCatalogPatch(catalog, [])).toBeUndefined()
  })

  test("updates titles and clears removed fields, preserving the last visible alias", () => {
    const changed = { ...save, title: "保存" }
    const patch = commandCatalogPatch(catalog, [changed, { ...save, hidden: true }])
    expect(patch?.[save.id]?.title).toBe("保存")
    expect(patch?.[save.id]?.description).toBeUndefined()
    expect(patch?.[save.id]).not.toHaveProperty("id")
    expect(commandCatalogPatch(catalog, [changed, { ...catalog[save.id]!, id: "suggested.file.save" }])).toBeUndefined()
    expect(commandCatalogPatch(catalog, [{ ...catalog[save.id]!, keybind: "f2" }])?.[save.id]?.keybind).toBe("f2")
  })
})

describe("upsertCommandRegistration", () => {
  test("replaces keyed registrations", () => {
    const one = () => [{ id: "one", title: "One" }]
    const two = () => [{ id: "two", title: "Two" }]

    const next = upsertCommandRegistration([{ key: "layout", options: one }], { key: "layout", options: two })

    expect(next).toHaveLength(1)
    expect(next[0]?.options).toBe(two)
  })

  test("keeps unkeyed registrations additive", () => {
    const one = () => [{ id: "one", title: "One" }]
    const two = () => [{ id: "two", title: "Two" }]

    const next = upsertCommandRegistration([{ options: one }], { options: two })

    expect(next).toHaveLength(2)
    expect(next[0]?.options).toBe(two)
    expect(next[1]?.options).toBe(one)
  })
})
