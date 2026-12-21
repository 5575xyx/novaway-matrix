import { describe, expect, test } from "bun:test"
import { parseProtocol } from "@novaway/core/model-protocol"
import { parseRemoteProviderModels, resolveOpenAICompatibleEndpoint } from "@novaway/core/openai-compatible"

describe("OpenAI-compatible endpoint", () => {
  test("normalizes full native API paths while preserving proxy prefixes", () => {
    for (const path of ["responses", "messages", "models/model-a:streamGenerateContent"]) {
      expect(resolveOpenAICompatibleEndpoint("https://example.org/proxy/v1/" + path + "/")).toEqual({
        baseURL: "https://example.org/proxy/v1",
        modelsURL: "https://example.org/proxy/v1/models",
      })
    }
  })

  test("accepts supported gateway hints and native model catalogs", () => {
    expect(
      parseRemoteProviderModels({
        data: [
          { id: "a", supported_endpoints: ["/v1/responses", "/v1/chat/completions"] },
          { id: "b", api_type: "anthropic-messages", display_name: "B" },
          { id: "c", protocol: "untrusted-npm" },
        ],
      }),
    ).toEqual([
      { id: "a", name: "a", protocol: "responses" },
      { id: "b", name: "B", protocol: "anthropic" },
      { id: "c", name: "c" },
    ])
    expect(parseRemoteProviderModels({ models: [{ name: "models/g", displayName: "G" }] })).toEqual([
      { id: "g", name: "G", protocol: "gemini" },
    ])
  })

  test("maps gateway endpoint type names to bundled protocols", () => {
    expect(parseProtocol("openai")).toBe("chat")
    expect(parseProtocol("openai-response")).toBe("responses")
    expect(parseProtocol("openai-responses")).toBe("responses")
    expect(
      parseRemoteProviderModels({
        data: [
          { id: "chat-first", supported_endpoint_types: ["openai", "openai-response", "anthropic"] },
          { id: "responses-first", supported_endpoint_types: ["openai-response", "anthropic"] },
          { id: "anthropic-first", supported_endpoint_types: ["anthropic", "openai"] },
        ],
      }).map((model) => [model.id, model.protocol]),
    ).toEqual([
      ["chat-first", "chat"],
      ["responses-first", "responses"],
      ["anthropic-first", "anthropic"],
    ])
  })

  test("keeps a standard base URL", () => {
    expect(resolveOpenAICompatibleEndpoint("https://api.example.com/v1/")).toEqual({
      baseURL: "https://api.example.com/v1",
      modelsURL: "https://api.example.com/v1/models",
    })
  })

  test("normalizes standard chat and models URLs", () => {
    expect(resolveOpenAICompatibleEndpoint("https://api.example.com/v1/chat/completions")).toEqual({
      baseURL: "https://api.example.com/v1",
      modelsURL: "https://api.example.com/v1/models",
    })
    expect(resolveOpenAICompatibleEndpoint("https://api.example.com/v1/models")).toEqual({
      baseURL: "https://api.example.com/v1",
      modelsURL: "https://api.example.com/v1/models",
    })
  })

  test("normalizes SenseNova endpoints to the Token Plan API documented for NovaWay", () => {
    expect(resolveOpenAICompatibleEndpoint("https://api.sensenova.cn/v1/llm")).toEqual({
      baseURL: "https://token.sensenova.cn/v1",
      modelsURL: "https://token.sensenova.cn/v1/models",
    })
    expect(resolveOpenAICompatibleEndpoint("https://api.sensenova.cn/v1/llm/chat-completions")).toEqual({
      baseURL: "https://token.sensenova.cn/v1",
      modelsURL: "https://token.sensenova.cn/v1/models",
    })
    expect(resolveOpenAICompatibleEndpoint("https://token.sensenova.cn/v1")).toEqual({
      baseURL: "https://token.sensenova.cn/v1",
      modelsURL: "https://token.sensenova.cn/v1/models",
    })
  })

  test("rejects invalid and unsupported URLs", () => {
    expect(resolveOpenAICompatibleEndpoint("api.example.com/v1")).toBeUndefined()
    expect(resolveOpenAICompatibleEndpoint("file:///tmp/models")).toBeUndefined()
  })

  test("keeps SenseNova model output modalities", () => {
    const parsed = parseRemoteProviderModels({
      data: [
        {
          id: "sensenova-u1-fast",
          name: "SenseNova U1 Fast",
          input_modalities: ["text"],
          output_modalities: ["image"],
        },
      ],
    })
    expect(parsed).toEqual([
      {
        id: "sensenova-u1-fast",
        name: "SenseNova U1 Fast",
        inputModalities: ["text"],
        outputModalities: ["image"],
      },
    ])
  })
})
