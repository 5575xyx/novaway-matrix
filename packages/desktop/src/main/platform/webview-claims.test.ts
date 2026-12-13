import { expect, test } from "bun:test"
import { createWebviewClaims } from "./webview-claims"

const id = (index: number) => `wv_000000000000${index.toString(36).padStart(14, "0")}`

test("claims a request once through the server timeout and never evicts a live claim", () => {
  let time = 0
  const claim = createWebviewClaims(() => time)
  expect(claim(id(0), 600_000)).toBe(true)
  for (let i = 1; i < 4096; i++) expect(claim(id(i), 30_000)).toBe(true)
  expect(claim(id(4096), 30_000)).toBe(false)
  time = 300_000
  expect(claim(id(4096), 30_000)).toBe(true)
  expect(claim(id(0), 600_000)).toBe(false)
  time = 605_000
  expect(claim(id(0), 600_000)).toBe(true)
})

test("rejects invalid input before consuming a claim", () => {
  const claim = createWebviewClaims()
  expect(claim("not-a-request-id", 30_000)).toBe(false)
  for (const timeout of [NaN, Infinity, 0, -1, 2_147_483_648]) expect(claim(id(1), timeout)).toBe(false)
  expect(claim(id(1), 30_000)).toBe(true)
  expect(claim(id(1), 60_000)).toBe(false)
})
