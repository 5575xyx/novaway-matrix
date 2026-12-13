import { expect, test } from "bun:test"
import { editorBundleLoader } from "./bundle-loader"

test("failed editor preload does not poison later mounts", async () => {
  let attempts = 0
  const load = editorBundleLoader(async () => {
    if (++attempts === 1) throw new Error("offline")
    return "ready"
  })
  const preload = load()
  expect(load()).toBe(preload)
  await expect(preload).rejects.toThrow("offline")
  const retry = load()
  expect(load()).toBe(retry)
  expect(await retry).toBe("ready")
  expect(load()).toBe(retry)
  expect(attempts).toBe(2)
})
