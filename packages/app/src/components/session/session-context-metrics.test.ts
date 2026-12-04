import { describe, expect, test } from "bun:test"
import type { Message } from "@novaway/sdk/v2/client"
import {
  getSessionCacheMetrics,
  getSessionContext,
  getSessionContextMetrics,
  getSessionTotalCost,
} from "./session-context-metrics"

const assistant = (
  id: string,
  tokens: { input: number; output: number; reasoning: number; read: number; write: number },
  cost: number,
  providerID = "openai",
  modelID = "gpt-4.1",
) => {
  return {
    id,
    role: "assistant",
    providerID,
    modelID,
    cost,
    tokens: {
      input: tokens.input,
      output: tokens.output,
      reasoning: tokens.reasoning,
      cache: {
        read: tokens.read,
        write: tokens.write,
      },
    },
    time: { created: 1 },
  } as unknown as Message
}

const user = (id: string) => {
  return {
    id,
    role: "user",
    cost: 0,
    time: { created: 1 },
  } as unknown as Message
}

describe("getSessionContextMetrics", () => {
  test("computes totals and usage from latest assistant with tokens", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }, 0.5),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]
    const providers = [
      {
        id: "openai",
        name: "OpenAI",
        models: {
          "gpt-4.1": {
            name: "GPT-4.1",
            limit: { context: 1000 },
          },
        },
      },
    ]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.totalCost).toBe(1.75)
    expect(metrics.context?.message.id).toBe("a2")
    expect(metrics.context?.total).toBe(500)
    expect(metrics.context?.usage).toBe(50)
    expect(metrics.context?.providerLabel).toBe("OpenAI")
    expect(metrics.context?.modelLabel).toBe("GPT-4.1")
  })

  test("computes the live context window without aggregating historical cost", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 30, output: 10, reasoning: 0, read: 5, write: 0 }, 0.5),
      assistant("a2", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1.25),
    ]
    const providers = [
      {
        id: "openai",
        models: {
          "gpt-4.1": { name: "GPT-4.1", limit: { context: 1000 } },
        },
      },
    ]

    const live = getSessionContext(messages, providers)
    const full = getSessionContextMetrics(messages, providers)

    expect(live?.message.id).toBe("a2")
    expect(live?.total).toBe(500)
    expect(live?.providerLabel).toBe(full.context?.providerLabel)
    expect(live?.modelLabel).toBe(full.context?.modelLabel)
    expect(live?.usage).toBe(full.context?.usage)
    expect(live?.budget).toEqual(full.context?.budget)
    expect(full.totalCost).toBe(1.75)
  })

  test("live context lookup does not iterate a large historical message list", () => {
    const history = Array.from({ length: 20_000 }, (_, index) => user(`u${index}`))
    history.push(assistant("latest", { input: 10, output: 2, reasoning: 0, read: 0, write: 0 }, 0))
    const visited: number[] = []
    const messages = new Proxy(history, {
      get(target, property, receiver) {
        if (property === "reduce") throw new Error("live warning must not aggregate historical costs")
        if (typeof property === "string" && /^\d+$/.test(property)) visited.push(Number(property))
        return Reflect.get(target, property, receiver)
      },
    })

    expect(getSessionContext(messages, [])?.message.id).toBe("latest")
    expect(visited).toEqual([history.length - 1])
  })

  test("aggregates historical cost only when the detail view requests it", () => {
    const messages = [
      user("u1"),
      assistant("a1", { input: 10, output: 2, reasoning: 0, read: 0, write: 0 }, 0.25),
      assistant("a2", { input: 20, output: 3, reasoning: 1, read: 2, write: 0 }, 0.75),
    ]
    expect(getSessionTotalCost(messages)).toBe(1)
  })

  test("derives Claude Code style warning/error/blocking thresholds", () => {
    const providers = [
      {
        id: "openai",
        models: {
          "gpt-4.1": {
            name: "GPT-4.1",
            limit: { context: 128_000, output: 32_000 },
          },
        },
      },
    ]
    const at = (total: number) =>
      getSessionContextMetrics(
        [assistant("a1", { input: total, output: 0, reasoning: 0, read: 0, write: 0 }, 0)],
        providers,
      ).context?.budget

    expect(at(90_000)).toMatchObject({
      effective: 108_000,
      autoCompact: 95_000,
      warning: 75_000,
      blocking: 105_000,
      percentLeft: 5,
      status: "warning",
    })
    expect(at(96_000)?.status).toBe("error")
    expect(at(106_000)?.status).toBe("blocking")
  })

  test("honours the user's compaction threshold and auto setting", () => {
    const providers = [
      {
        id: "openai",
        models: {
          "gpt-4.1": {
            name: "GPT-4.1",
            limit: { context: 128_000, output: 32_000 },
          },
        },
      },
    ]
    const at = (total: number, compaction?: Parameters<typeof getSessionContextMetrics>[2]) =>
      getSessionContextMetrics(
        [assistant("a1", { input: total, output: 0, reasoning: 0, read: 0, write: 0 }, 0)],
        providers,
        compaction,
      ).context?.budget

    expect(at(60_000)).toMatchObject({ autoCompact: 95_000, status: "normal" })
    expect(at(60_000, { threshold: 60_000 })).toMatchObject({ autoCompact: 60_000, status: "error" })
    expect(at(60_000, { threshold_percent: 50 })).toMatchObject({ autoCompact: 54_000, status: "error" })
    // Compaction cannot start past the blocking limit, so a huge threshold is capped.
    expect(at(60_000, { threshold: 500_000 })).toMatchObject({ autoCompact: 105_000, status: "normal" })
    // With auto compaction off the threshold moves up to the effective window.
    expect(at(100_000, { auto: false })).toMatchObject({ autoCompact: 108_000, status: "warning" })
  })

  test("preserves fallback labels and null usage when model metadata is missing", () => {
    const messages = [assistant("a1", { input: 40, output: 10, reasoning: 0, read: 0, write: 0 }, 0.1, "p-1", "m-1")]
    const providers = [{ id: "p-1", models: {} }]

    const metrics = getSessionContextMetrics(messages, providers)

    expect(metrics.context?.providerLabel).toBe("p-1")
    expect(metrics.context?.modelLabel).toBe("m-1")
    expect(metrics.context?.limit).toBeUndefined()
    expect(metrics.context?.usage).toBeNull()
  })

  test("recomputes when message array is mutated in place", () => {
    const messages = [assistant("a1", { input: 10, output: 10, reasoning: 10, read: 10, write: 10 }, 0.25)]
    const providers = [{ id: "openai", models: {} }]

    const one = getSessionContextMetrics(messages, providers)
    messages.push(assistant("a2", { input: 100, output: 20, reasoning: 0, read: 0, write: 0 }, 0.75))
    const two = getSessionContextMetrics(messages, providers)

    expect(one.context?.message.id).toBe("a1")
    expect(two.context?.message.id).toBe("a2")
    expect(two.totalCost).toBe(1)
  })

  test("returns empty metrics when inputs are undefined", () => {
    const metrics = getSessionContextMetrics(undefined, undefined)

    expect(metrics.totalCost).toBe(0)
    expect(metrics.context).toBeUndefined()
  })
})

describe("getSessionCacheMetrics", () => {
  test("aggregates cache read/write and computes hit rate from non-cached input", () => {
    const messages = [
      assistant("a1", { input: 300, output: 100, reasoning: 50, read: 25, write: 25 }, 1),
      assistant("a2", { input: 100, output: 40, reasoning: 10, read: 50, write: 0 }, 1),
      assistant("a3", { input: 0, output: 0, reasoning: 0, read: 0, write: 0 }, 0),
    ]

    const metrics = getSessionCacheMetrics(messages)

    expect(metrics.input).toBe(400)
    expect(metrics.cacheRead).toBe(75)
    expect(metrics.cacheWrite).toBe(25)
    expect(metrics.totalInput).toBe(500)
    expect(metrics.hitRate).toBe(0.15)
    expect(metrics.calls).toBe(2)
  })

  test("returns null hit rate when there is no usable token data", () => {
    const metrics = getSessionCacheMetrics([])

    expect(metrics.totalInput).toBe(0)
    expect(metrics.hitRate).toBeNull()
    expect(metrics.calls).toBe(0)
  })
})
