import { expect, test } from "bun:test"
import { sharePendingMarkdown } from "./markdown-pending"
import { stream } from "./markdown-stream"

test("overlapping stream snapshots parse unchanged rich content only once", async () => {
  const calls: string[] = []
  const gate = Promise.withResolvers<void>()
  const parse = sharePendingMarkdown(async (source) => {
    calls.push(source)
    await gate.promise
    return `rendered:${source}`
  })
  const prefix = "**Result**\n\n```js\nconst a = 1\n```\n\n"
  const snapshots = Array.from({ length: 20 }, (_, index) => `${prefix}\`\`\`js\n${"x\n".repeat(index + 1)}`)
  const blocks = snapshots.map((snapshot) => stream(snapshot, true))
  const renders = blocks.map((parts) => Promise.all(parts.map((part) => parse(part.src))))
  const finalSource = `${snapshots.at(-1)}\`\`\`\n`
  const final = parse(stream(finalSource, false)[0]!.src)
  gate.resolve()

  expect(await Promise.all(renders)).toEqual(blocks.map((parts) => parts.map((part) => `rendered:${part.src}`)))
  expect(await final).toBe(`rendered:${finalSource}`)
  expect(calls.filter((source) => source === prefix)).toHaveLength(1)
  expect(calls).toHaveLength(22)
})

test("a shared failure is not cached, and settled results are not retained", async () => {
  let calls = 0
  const parse = sharePendingMarkdown(async (source) => {
    if (++calls === 1) throw new Error("parser unavailable")
    return source
  })
  const pending = parse("same")
  expect(parse("same")).toBe(pending)
  await expect(pending).rejects.toThrow("parser unavailable")
  await expect(parse("same")).resolves.toBe("same")
  await expect(parse("same")).resolves.toBe("same")
  expect(calls).toBe(3)
})
