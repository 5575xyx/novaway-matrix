import { expect, test } from "bun:test"
import { restoreCookies } from "./cookie-restore"

const cookie: Electron.Cookie = {
  name: "session",
  value: "fixture",
  domain: "fixture.invalid",
  path: "/",
  sameSite: "lax",
  secure: true,
  httpOnly: true,
  session: true,
  hostOnly: true,
}
const current = () => true

test("invalid or expired credentials never authorize navigation", async () => {
  let calls = 0
  const target = {
    set: async () => {
      calls++
    },
  }
  const expired = { ...cookie, expirationDate: 1 }
  for (const input of [
    [],
    [expired],
    [cookie, { ...cookie, domain: "bad/path" }],
    [cookie, { ...cookie, expirationDate: NaN }],
  ]) {
    expect((await restoreCookies(target, input, current)).success).toBe(false)
  }
  expect(calls).toBe(0)
  expect(await restoreCookies(target, [expired, cookie], current)).toEqual({ success: true, setCount: 1 })
})

test("partial failure stops writes and releases session for retry", async () => {
  let calls = 0
  const target = {
    set: async () => {
      if (++calls === 2) throw new Error("private")
    },
  }
  const result = await restoreCookies(target, [cookie, cookie, cookie], current)
  expect(result.success).toBe(false)
  expect(JSON.stringify(result)).not.toContain("private")
  expect(calls).toBe(2)
  expect((await restoreCookies(target, [cookie], current)).success).toBe(true)
})

test("late native writes retain exclusive access but cannot continue after deadline", async () => {
  let time = 0
  let calls = 0
  const pending = Promise.withResolvers<void>()
  const target = {
    set: async () => {
      calls++
      await pending.promise
    },
  }
  const first = restoreCookies(target, [cookie, cookie], current, () => time)
  time = 5000
  expect((await restoreCookies(target, [cookie], current)).success).toBe(false)
  pending.resolve()
  expect((await first).success).toBe(false)
  expect(calls).toBe(1)
  expect((await restoreCookies(target, [cookie], () => false)).success).toBe(false)
  expect(calls).toBe(1)
  expect((await restoreCookies(target, [cookie], current)).success).toBe(true)
})
