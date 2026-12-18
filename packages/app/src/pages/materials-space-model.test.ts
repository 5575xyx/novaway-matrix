import { describe, expect, test } from "bun:test"
import type { Part } from "@novaway/sdk/v2"
import {
  collectMaterialsAssets,
  filterMaterialsAssets,
  materialsDirectories,
  mergeMaterialsAssets,
} from "./materials-space-model"

const source = {
  directory: "E:/workspace",
  sessionID: "session-1",
  sessionTitle: "Quarterly report",
  messageID: "message-1",
  createdAt: 100,
  role: "user" as const,
}

describe("materials space asset model", () => {
  test("indexes user attachments as references without copying their content", () => {
    const assets = collectMaterialsAssets({
      ...source,
      parts: [
        {
          id: "part-1",
          type: "file",
          mime: "application/pdf",
          filename: "brief.pdf",
          url: "data:application/pdf;base64,private-payload",
          source: { type: "file", path: "E:/workspace/brief.pdf", text: { value: "", start: 0, end: 0 } },
        } as Part,
      ],
    })
    expect(assets).toEqual([
      expect.objectContaining({
        kind: "uploaded",
        name: "brief.pdf",
        path: "E:/workspace/brief.pdf",
        mime: "application/pdf",
      }),
    ])
    expect(JSON.stringify(assets)).not.toContain("private-payload")
  })

  test("indexes completed write-tool targets and excludes unrelated tool calls", () => {
    const generated = collectMaterialsAssets({
      ...source,
      role: "assistant",
      parts: [
        { id: "read", type: "tool", tool: "read", state: { status: "completed", input: { filePath: "ignored.txt" } } },
        {
          id: "write",
          type: "tool",
          tool: "write",
          state: { status: "completed", input: { filePath: "reports/final.docx" } },
        },
        {
          id: "failed",
          type: "tool",
          tool: "write",
          state: { status: "error", input: { filePath: "reports/broken.docx" } },
        },
        {
          id: "delete",
          type: "tool",
          tool: "apply_patch",
          state: {
            status: "completed",
            input: { patchText: "*** Begin Patch\n*** Delete File: reports/old.docx\n*** End Patch" },
          },
        },
      ] as unknown as Part[],
    })
    expect(generated).toEqual([
      expect.objectContaining({
        kind: "generated",
        name: "final.docx",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    ])
  })

  test("indexes files attached to a completed tool as generated artifacts", () => {
    const generated = collectMaterialsAssets({
      ...source,
      role: "assistant",
      parts: [
        {
          id: "office-export",
          type: "tool",
          tool: "office_export",
          state: {
            status: "completed",
            input: {},
            output: "Created report.pdf",
            title: "Export document",
            metadata: {},
            time: { start: 10, end: 20 },
            attachments: [
              {
                id: "output-file",
                type: "file",
                mime: "application/pdf",
                filename: "report.pdf",
                url: "file://report.pdf",
                source: { type: "file", path: "E:/workspace/report.pdf", text: { value: "", start: 0, end: 0 } },
              },
            ],
          },
        } as unknown as Part,
      ],
    })
    expect(generated).toEqual([
      expect.objectContaining({ kind: "generated", name: "report.pdf", path: "E:/workspace/report.pdf" }),
    ])
  })

  test("indexes assistant-generated file parts and excludes incomplete assistant replies", () => {
    const generated = collectMaterialsAssets({
      ...source,
      role: "assistant",
      parts: [
        { id: "generated-file", type: "file", mime: "text/plain", filename: "summary.txt", url: "file://summary" },
      ] as Part[],
    })
    expect(generated).toEqual([
      expect.objectContaining({ kind: "generated", name: "summary.txt", sourcePartID: "generated-file" }),
    ])
  })

  test("deduplicates by stable asset identity and sorts newest first", () => {
    const [old, recent] = collectMaterialsAssets({
      ...source,
      parts: [
        { id: "old", type: "file", mime: "text/plain", filename: "old.txt", url: "file://old" },
        { id: "recent", type: "file", mime: "text/plain", filename: "new.txt", url: "file://new" },
      ] as Part[],
    })
    expect(mergeMaterialsAssets([old!], [old!, { ...recent!, createdAt: 200 }])).toEqual([
      expect.objectContaining({ id: recent!.id, createdAt: 200 }),
      expect.objectContaining({ id: old!.id }),
    ])
  })

  test("filters by source kind, file name, and conversation metadata", () => {
    const assets = [
      {
        id: "a",
        kind: "uploaded" as const,
        name: "brief.pdf",
        mime: "application/pdf",
        directory: "E:/work",
        sessionID: "s1",
        sessionTitle: "Planning",
        messageID: "m1",
        createdAt: 10,
      },
      {
        id: "b",
        kind: "generated" as const,
        name: "plan.docx",
        mime: "application/docx",
        directory: "E:/work",
        sessionID: "s2",
        sessionTitle: "Launch",
        messageID: "m2",
        createdAt: 20,
      },
    ]
    expect(filterMaterialsAssets(assets, "  LAUNCH ", "all").map((asset) => asset.id)).toEqual(["b"])
    expect(filterMaterialsAssets(assets, "", "uploaded").map((asset) => asset.id)).toEqual(["a"])
    expect(filterMaterialsAssets(assets, "", "all", "E:/work").map((asset) => asset.id)).toEqual(["b", "a"])
    expect(materialsDirectories(assets)).toEqual(["E:/work"])
  })
})

test("combines type with source, workspace and search without changing the catalog", () => {
  const assets = [
    "note.md",
    "brief.PDF",
    "demo.pptx",
    "sales.csv",
    "attachment",
    "home.html",
    "app.ts",
    "archive.zip",
  ].map((name, i) => ({
    ...source,
    id: name,
    name,
    kind: "uploaded" as const,
    mime: i === 4 ? "image/png" : "application/octet-stream",
  }))
  for (const [index, category] of (
    ["document", "pdf", "slides", "sheet", "image", "web", "code", "other"] as const
  ).entries()) {
    expect(filterMaterialsAssets(assets, "quarterly", "uploaded", source.directory, category)).toEqual([assets[index]!])
  }
  expect(filterMaterialsAssets(assets, "", "generated", "all", "pdf")).toEqual([])
  expect(filterMaterialsAssets(assets, "", "all", "other", "pdf")).toEqual([])
  expect(filterMaterialsAssets(assets, "sales", "all", "all", "pdf")).toEqual([])
})

test("reindexing preserves favorites and skips unchanged entries", () => {
  const item = { ...source, id: "p", kind: "uploaded" as const, name: "notes.md", mime: "text/plain" }
  const saved = { ...item, favorite: true }
  expect(mergeMaterialsAssets([saved], [{ ...item }])[0]).toBe(saved)
  expect(mergeMaterialsAssets([saved], [{ ...item, sessionTitle: "Updated" }])[0]).toEqual({
    ...saved,
    sessionTitle: "Updated",
  })
})

test("library sorts copies by saved time, numeric file name and size without mutating the catalog", () => {
  const items = ["part10.txt", "part2.txt", "part1.txt"].map((name, index) => ({
    ...source,
    name,
    id: name,
    mime: "text/plain",
    kind: "uploaded" as const,
    size: [10, 20, 5][index]!,
    savedAt: 100 + index,
  }))
  const sorted = (order: "newest" | "oldest" | "largest" | "smallest" | "byName") =>
    filterMaterialsAssets(items, "", "all", "all", "all", order).map((item) => item.name)
  expect(sorted("newest")[0]).toBe("part1.txt")
  expect(sorted("oldest")[0]).toBe("part10.txt")
  expect(sorted("largest")[0]).toBe("part2.txt")
  expect(sorted("smallest")[0]).toBe("part1.txt")
  expect(sorted("byName")).toEqual(["part1.txt", "part2.txt", "part10.txt"])
  expect(items[0]!.name).toBe("part10.txt")
})

test("library combines search terms, phrases, file paths and exact tags", () => {
  const item = {
    ...source,
    kind: "generated" as const,
    name: "launch plan.docx",
    mime: "application/octet-stream",
    id: "entry",
    path: "reports/final/launch plan.docx",
  }
  const match = (query: string) =>
    filterMaterialsAssets([item], query, "all", "all", "all", "newest", () => ({
      folder: "Review",
      tags: ["Team Lead", "市场"],
    }))
  expect(match('review final "launch plan" #"Team Lead" ＃市场')).toEqual([item])
  expect(match("#Team")).toEqual([])
  expect(match('"plan launch"')).toEqual([])
  expect(match("review missing")).toEqual([])
  expect(match("   ")).toEqual([item])
})
