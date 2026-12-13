import { expect, spyOn, test } from "bun:test"
import JSZip from "jszip"
import { createSlideShapeReader } from "./office-ppt-template-fill"

test("rapid slide changes share a single archive and discard stale shapes", async () => {
  const file = Bun.file("public/assets/office-ppt-templates/pptx/swiss-grid/template.pptx")
  const bytes = new Uint8Array(await file.arrayBuffer())
  const load = spyOn(JSZip, "loadAsync")
  try {
    const owner = new AbortController()
    const page = new AbortController()
    const read = createSlideShapeReader("auto", bytes, owner.signal)
    const old = read("cover", { pageIndex: 0, totalPages: 3 }, page.signal)
    page.abort()
    const current = read("overview", { pageIndex: 1, totalPages: 3 })
    expect(await old).toEqual([])
    expect((await current).length).toBeGreaterThan(0)
    expect((await read("cover")).length).toBeGreaterThan(0)
    expect(load).toHaveBeenCalledTimes(1)
    owner.abort()
    expect(await read("data")).toEqual([])
  } finally {
    load.mockRestore()
  }
})
