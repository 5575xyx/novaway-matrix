import { describe, expect, test } from "bun:test"
import type { Agent, Model, ProviderListResponse } from "@novaway/sdk/v2/client"
import { createStore } from "solid-js/store"
import { directoryKey, normalizeAgentList, normalizeProviderList, projectProviderOverride } from "./utils"

const agent = (name = "build") =>
  ({
    name,
    mode: "primary",
    permission: {},
    options: {},
  }) as Agent

describe("normalizeAgentList", () => {
  test("keeps array payloads", () => {
    expect(normalizeAgentList([agent("build"), agent("docs")])).toEqual([agent("build"), agent("docs")])
  })

  test("wraps a single agent payload", () => {
    expect(normalizeAgentList(agent("docs"))).toEqual([agent("docs")])
  })

  test("extracts agents from keyed objects", () => {
    expect(
      normalizeAgentList({
        build: agent("build"),
        docs: agent("docs"),
      }),
    ).toEqual([agent("build"), agent("docs")])
  })

  test("drops invalid payloads", () => {
    expect(normalizeAgentList({ name: "AbortError" })).toEqual([])
    expect(normalizeAgentList([{ name: "build" }, agent("docs")])).toEqual([agent("docs")])
  })
})

describe("projectProviderOverride", () => {
  const global = { provider: { local: { name: "Local", options: { timeout: 1000 } } }, disabled_providers: ["a"] }

  test("shares an inherited catalog despite unrelated local changes or different object order", () => {
    const config = createStore({
      model: "local/example",
      provider: { local: { options: { timeout: 1000 }, name: "Local" } },
      disabled_providers: ["a"],
    })[0]
    expect(projectProviderOverride(config, global)).toBe(false)
    expect(projectProviderOverride({ provider: {} }, {})).toBe(false)
  })

  test("keeps project provider settings and allow/deny lists isolated", () => {
    expect(projectProviderOverride({ ...global, enabled_providers: [] }, global)).toBe(true)
    expect(projectProviderOverride({ ...global, disabled_providers: [] }, global)).toBe(true)
    const provider = { local: { name: "Local", options: { timeout: 2000 } } }
    expect(projectProviderOverride({ ...global, provider }, global)).toBe(true)
  })
})

describe("normalizeProviderList", () => {
  const catalog = (name: string): ProviderListResponse => ({
    connected: ["local"],
    default: { local: "test" },
    all: [
      {
        id: "local",
        source: "config",
        name: "Local",
        env: [],
        options: {},
        models: { test: { id: "test", name, status: "active" } as Model },
      },
    ],
  })

  test("filters deprecated models without changing the server response", () => {
    const input = catalog("Original")
    input.all[0]!.models.old = { id: "old", status: "deprecated" } as Model
    const result = normalizeProviderList(input)
    expect(result.connected).toEqual(["local"])
    expect(result.default).toEqual({ local: "test" })
    expect(Object.keys(result.all[0]!.models)).toEqual(["test"])
    expect(input.all[0]!.models.old?.status).toBe("deprecated")
    expect(result.all[0]!.models.test).toBe(input.all[0]!.models.test)
  })

  test("replaces a catalog as one snapshot even when provider and model IDs stay the same", () => {
    const input = catalog("First")
    const first = normalizeProviderList(input)
    const [state, set] = createStore({ provider: first })
    expect(first.all[0]).toBe(input.all[0])
    expect(state.provider).toBe(first)
    const next = normalizeProviderList(catalog("Second"))
    set("provider", next)
    expect(state.provider).toBe(next)
    expect(state.provider.all[0]!.models.test?.name).toBe("Second")
    expect(first.all[0]!.models.test?.name).toBe("First")
  })
})

describe("directoryKey", () => {
  test("normalizes slashes", () => {
    expect(String(directoryKey("C:\\Repos\\sst\\NovaWay"))).toBe("C:/Repos/sst/NovaWay")
    expect(String(directoryKey("C:/Repos/sst/NovaWay"))).toBe("C:/Repos/sst/NovaWay")
  })

  test("preserves backslashes in posix paths", () => {
    expect(String(directoryKey("/tmp/foo\\bar"))).toBe("/tmp/foo\\bar")
  })

  test("trims trailing slashes without breaking roots", () => {
    expect(String(directoryKey("C:/Repos/sst/NovaWay/"))).toBe("C:/Repos/sst/NovaWay")
    expect(String(directoryKey("C:/"))).toBe("C:/")
    expect(String(directoryKey("/"))).toBe("/")
  })
})
