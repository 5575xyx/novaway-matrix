import { expect, test } from "bun:test"
import { createImportRegistry, encodeKnowledgeFiles } from "./knowledge-import"

test("import reservations survive page changes and never replace an active job", () => {
  const imports = createImportRegistry()
  expect(imports.start("server/a", "docs")).toBeTrue()
  expect(imports.start("server/a", "other")).toBeFalse()
  expect(imports.start("server/b", "other")).toBeTrue()
  imports.settle("server/a", "job1")
  imports.clear("server/a")
  expect(imports.current("server/a")).toEqual({ collectionID: "docs", jobID: "job1" })
  imports.clear("server/a", "job1")
  expect(imports.start("server/a", "other")).toBeTrue()
  imports.settle("server/a", "job2")
  imports.clear("server/a", "job1")
  expect(imports.current("server/a")?.jobID).toBe("job2")
  imports.clear("server/b")
  expect(imports.current("server/b")).toBeUndefined()
})

test("sequential file import preserves binary bytes, empty files and order", async () => {
  const files = [new File([new Uint8Array([0, 255, 128])], "binary"), new File([], "empty")]
  expect(await encodeKnowledgeFiles(files, new AbortController().signal)).toEqual([
    { name: "binary", data: "AP+A" },
    { name: "empty", data: "" },
  ])
})

test("an aborted file batch cannot continue reading or return a partial upload", async () => {
  const controller = new AbortController()
  const pending = encodeKnowledgeFiles([new File(["one"], "first"), new File(["two"], "second")], controller.signal)
  controller.abort()
  await expect(pending).rejects.toThrow()
})
