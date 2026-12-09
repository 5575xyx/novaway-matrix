import { describe, expect, test } from "bun:test"
import { APICallError } from "ai"
import { MessageV2 } from "../../src/session/message-v2"
import { SubagentRun } from "../../src/session/subagent-run"
import { ProviderID } from "../../src/provider/schema"

describe("session.subagent-run", () => {
  test("detects only non-empty HTTP proxy environment values", () => {
    expect(SubagentRun.hasHttpProxyEnv({ HTTPS_PROXY: "https://proxy.example" })).toBe(true)
    expect(SubagentRun.hasHttpProxyEnv({ http_proxy: "  " })).toBe(false)
    expect(SubagentRun.hasHttpProxyEnv({})).toBe(false)
  })

  test("formats a safe gateway failure diagnostic", () => {
    const error = MessageV2.fromError(
      new APICallError({
        message: "Forbidden",
        url: "https://gateway.example/v1/chat/completions?token=private-token",
        requestBodyValues: { messages: ["private prompt"] },
        statusCode: 403,
        responseHeaders: { "cf-ray": "ray-test-LAX" },
        responseBody: "gateway blocked the request",
        isRetryable: false,
      }),
      { providerID: ProviderID.make("gateway") },
    )
    const failure = SubagentRun.requestFailure({
      error,
      model: { providerID: "gateway", modelID: "model-x" },
      httpProxyEnvConfigured: false,
    })

    expect(failure.message).toContain("gateway/model-x")
    expect(failure.message).toContain("httpProxyEnv=not-configured")
    expect(failure.message).toContain("HTTP 403")
    expect(failure.message).toContain("ray-test-LAX")
    expect(failure.message).toContain("https://gateway.example/v1/chat/completions")
    expect(failure.message).not.toContain("private-token")
    expect(failure.message).not.toContain("?")
    expect(failure.message).not.toContain("private prompt")
  })

  test("classifies an HTML 403 as an upstream edge denial without exposing its body", () => {
    const error = MessageV2.fromError(
      new APICallError({
        message: "Forbidden",
        url: "https://gateway.example/v1/chat/completions",
        requestBodyValues: { messages: ["private prompt"] },
        statusCode: 403,
        responseHeaders: { "cf-ray": "ray-edge-LAX", "content-type": "text/html" },
        responseBody: "<!doctype html><html><title>private edge diagnostic</title></html>",
        isRetryable: false,
      }),
      { providerID: ProviderID.make("gateway") },
    )
    const failure = SubagentRun.requestFailure({
      error,
      model: { providerID: "gateway", modelID: "model-x" },
      httpProxyEnvConfigured: false,
    })

    expect(failure.message).toContain("HTML 403 denial")
    expect(failure.message).toContain("not automatically retried")
    expect(failure.message).toContain("ray-edge-LAX")
    expect(failure.message).not.toContain("private edge diagnostic")
  })

  test("extracts the last assistant text part as the dispatch result", () => {
    expect(
      SubagentRun.extractText([
        { type: "text", text: "first" },
        { type: "reasoning", text: "hidden reasoning" },
        { type: "text", text: "final report" },
      ]),
    ).toBe("final report")
    expect(SubagentRun.extractText([])).toBe("")
  })

  test("selects the first explicitly resolved model candidate", () => {
    const inherited = { providerID: "gateway", modelID: "parent-model" }
    const configured = { providerID: "profile", modelID: "profile-model" }
    const override = { providerID: "explicit", modelID: "explicit-model" }

    expect(SubagentRun.resolveModel(override, configured, inherited)).toBe(override)
    expect(SubagentRun.resolveModel(undefined, configured, inherited)).toBe(configured)
    expect(SubagentRun.resolveModel(undefined, undefined, inherited)).toBe(inherited)
  })
})
