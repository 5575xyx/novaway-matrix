import { expect, test } from "bun:test"
import { createStopConfirmation } from "./stop-confirmation"

test("only waits for confirmation after acknowledgement and does not resend on timeout", () => {
  const phases: Array<string | undefined> = []
  const expired: string[] = []
  const jobs = new Set<() => void>()
  const controller = createStopConfirmation({
    onChange: (_, phase) => phases.push(phase),
    onTimeout: (id) => expired.push(id),
    schedule(run) {
      jobs.add(run)
      return () => jobs.delete(run)
    },
  })
  expect(controller.begin("a")).toBe(true)
  expect(controller.begin("a")).toBe(false)
  expect(jobs.size).toBe(0)
  controller.acknowledge("a")
  expect(phases).toEqual(["requesting", "waiting"])
  const expire = [...jobs][0]!
  expire()
  expire()
  expect(expired).toEqual(["a"])
  expect(phases).toEqual(["requesting", "waiting", undefined])
  expect(controller.begin("a")).toBe(true)
  controller.dispose()
})

test("idle can confirm the stop before its HTTP response and cancels an outstanding deadline", () => {
  const phases: Array<string | undefined> = []
  const jobs = new Set<() => void>()
  const controller = createStopConfirmation({
    onChange: (_, phase) => phases.push(phase),
    onTimeout: () => {
      throw new Error("Unexpected timeout")
    },
    schedule(run) {
      jobs.add(run)
      return () => jobs.delete(run)
    },
  })
  controller.begin("a")
  controller.clear("a")
  controller.acknowledge("a")
  expect(phases).toEqual(["requesting", undefined])
  controller.begin("b")
  controller.acknowledge("b")
  const expire = [...jobs][0]!
  controller.dispose()
  expire()
  expect(jobs.size).toBe(0)
})
