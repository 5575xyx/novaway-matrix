import { describe, expect, test } from "bun:test"
import { dispatchFollowup, shouldQueueFollowup } from "./session-followup"

test("a lost acknowledgement is reconciled by the original message ID without resending", async () => {
  const records = new Map<string, string>()
  const sends: string[] = []
  const checks: string[] = []
  const input = {
    sessionID: "session",
    id: "queued",
    storage: {
      getItem: (key: string) => records.get(key) ?? null,
      setItem: (key: string, value: string) => { records.set(key, value) },
    },
    allocate: () => "dispatched",
    send: async (id: string) => {
      sends.push(id)
      throw new Error("connection lost")
    },
    received: async (id: string) => {
      checks.push(id)
      return checks.length > 1
    },
  }
  await expect(dispatchFollowup(input)).rejects.toThrow("connection lost")
  expect(await dispatchFollowup(input)).toBe(false)
  expect(await dispatchFollowup(input)).toBe(true)
  expect(await dispatchFollowup(input)).toBe(true)
  expect(sends).toEqual(["dispatched"])
  expect(checks).toEqual(["dispatched", "dispatched"])
})

describe("shouldQueueFollowup", () => {
  test("idle: neither mode queues", () => {
    // 空闲时两种模式没有区别，都要立刻发出去。
    expect(shouldQueueFollowup({ mode: "queue", live: false })).toBe(false)
    expect(shouldQueueFollowup({ mode: "steer", live: false })).toBe(false)
  })

  test("running + queue queues", () => {
    expect(shouldQueueFollowup({ mode: "queue", live: true })).toBe(true)
  })

  test("running + steer sends immediately", () => {
    // 这条是这次修复的核心：默认模式下发送必须走 steer，
    // 而不是像以前那样"设置写着引导、行为却是排队"。
    expect(shouldQueueFollowup({ mode: "steer", live: true })).toBe(false)
  })
})
