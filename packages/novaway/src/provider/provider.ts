import os from "os"
import fuzzysort from "fuzzysort"
import { Config } from "@/config/config"
import { ConfigProvider } from "@/config/provider"
import { mapValues, mergeDeep, omit, pickBy, sortBy } from "remeda"
import { NoSuchModelError } from "ai"
import * as Log from "@novaway/core/util/log"
import { Npm } from "@novaway/core/npm"
import { Hash } from "@novaway/core/util/hash"
import { Plugin } from "../plugin"
import { PluginRuntimeService } from "@/plugin/runtime/service"
import { type LanguageModelV3 } from "@ai-sdk/provider"
import type { ModelInfo, ProviderAdapter } from "@novaway/plugin-api"
import * as ModelsDev from "@novaway/core/models-dev"
import { Auth } from "../auth"
import { Env } from "../env"
import { InstallationVersion } from "@novaway/core/installation/version"
import { iife } from "@/util/iife"
import { Global } from "@novaway/core/global"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer, Context, Schema, Types, Duration, Option } from "effect"
import { EffectBridge } from "@/effect/bridge"
import { InstanceState } from "@/effect/instance-state"
import { EffectPromise } from "@/effect/promise"
import { GlobalBus } from "@/bus/global"
import { BusEvent } from "@/bus/bus-event"
import { WorkspaceContext } from "@/control-plane/workspace-context"
import { AppFileSystem } from "@novaway/core/filesystem"
import { isRecord } from "@/util/record"
import { optionalOmitUndefined } from "@novaway/core/schema"
import * as ProviderTransform from "./transform"
import { ModelID, ProviderID } from "./schema"
import { builtinModelProfile, type BuiltinModality } from "./builtin-models"
import { ModelStatus } from "./model-status"
import { RuntimeFlags } from "@/effect/runtime-flags"
import {
  applyDiscovery,
  discoverFreeProviderModels,
  discoverFreeProviderSnapshot,
  filterCatalogToFreeModels,
  KILO_FREE_MODEL_IDS,
  SILICONFLOW_FREE_MODEL_IDS,
  AGNES_FREE_MODEL_IDS,
  type FreeDiscoverySnapshot,
} from "./freeproviders"
import { discoverProviderModels } from "./model-discovery"
import { endpointProtocol, protocols, type Protocol } from "@novaway/core/model-protocol"
import { resolveOpenAICompatibleEndpoint } from "@novaway/core/openai-compatible"
import { adaptiveLanguage, resolveProtocol } from "./protocol"

const log = Log.create({ service: "provider" })

function safeEndpoint(value: string) {
  try {
    const url = new URL(value)
    return url.origin + url.pathname
  } catch {
    return undefined
  }
}

/**
 * Emitted after periodic live model discovery changes the catalog. Clients
 * listen for it to re-fetch the provider/model lists; it carries no payload.
 * Registered in the bus registry so it lands in the generated event union
 * instead of only existing on the wire.
 */
export const CatalogUpdated = BusEvent.define("catalog.updated", Schema.Struct({}))

const REFRESH_INTERVAL = Duration.minutes(15)
// 发现失败（如网关冷启动超时）后的快速重试间隔，恢复后回到 REFRESH_INTERVAL。
const DISCOVERY_RETRY_INTERVAL = Duration.seconds(30)

function asDiscoverySnapshot(result: Record<string, Model> | FreeDiscoverySnapshot): {
  models: Record<string, Model>
  liveIDs?: readonly string[]
  replaceExisting?: boolean
} {
  // Record<string, Model> 带索引签名，`in` 收窄不掉，直接按候选字段判断
  const candidate = result as Partial<FreeDiscoverySnapshot>
  if (Array.isArray(candidate.liveModelIDs)) {
    return {
      models: candidate.models ?? {},
      liveIDs: candidate.liveModelIDs,
      replaceExisting: candidate.replaceExisting === true,
    }
  }
  return { models: result as Record<string, Model> }
}

function shouldUseCopilotResponsesApi(modelID: string): boolean {
  const match = /^gpt-(\d+)/.exec(modelID)
  if (!match) return false
  return Number(match[1]) >= 5 && !modelID.startsWith("gpt-5-mini")
}

function hasModality(
  model: typeof ConfigProvider.Model.Type & { capabilities?: { input?: string[]; output?: string[] } },
  direction: "input" | "output",
  modality: string,
): boolean | undefined {
  const modalityList = model.modalities?.[direction]
  if (modalityList) return modalityList.includes(modality as any)
  const fromCapabilities = model.capabilities?.[direction]?.includes(modality)
  if (fromCapabilities) return true
  return undefined
}

function wrapSSE(res: Response, ms: number, ctl: AbortController) {
  if (typeof ms !== "number" || ms <= 0) return res
  if (!res.body) return res
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return res

  const reader = res.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const part = await new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
        const id = setTimeout(() => {
          const err = new Error("SSE read timed out")
          ctl.abort(err)
          void reader.cancel(err)
          reject(err)
        }, ms)

        reader.read().then(
          (part) => {
            clearTimeout(id)
            resolve(part)
          },
          (err) => {
            clearTimeout(id)
            reject(err)
          },
        )
      })

      if (part.done) {
        ctrl.close()
        return
      }

      ctrl.enqueue(part.value)
    },
    async cancel(reason) {
      ctl.abort(reason)
      await reader.cancel(reason)
    },
  })

  return new Response(body, {
    headers: new Headers(res.headers),
    status: res.status,
    statusText: res.statusText,
  })
}

type BundledSDK = {
  languageModel(modelId: string): LanguageModelV3
}

// 内置网关密钥。发布包通过构建期环境变量 NOVAWAY_GATEWAY_EMBED_KEY 注入
// (build-node.ts 的 define 把它内联进 bundle;GitHub Actions 走 secrets.NOVAWAY_GATEWAY_API_KEY)。
// 源码里绝不硬编码 key。留空时回退到运行时环境变量 NOVAWAY_GATEWAY_API_KEY 或本机 auth。
const BUILTIN_GATEWAY_API_KEY = process.env.NOVAWAY_GATEWAY_EMBED_KEY ?? ""

// 内置网关地址。同样构建期注入(build-node.ts 的 define 内联),源码不出现真实地址。
// 留空时回退运行时 NOVAWAY_GATEWAY_URL;两者都空则内置提供商不可用(用户需自配)。
const BUILTIN_GATEWAY_BASE_URL = process.env.NOVAWAY_GATEWAY_EMBED_URL || process.env.NOVAWAY_GATEWAY_URL || ""

const BUNDLED_PROVIDERS: Record<string, () => Promise<(opts: any) => BundledSDK>> = {
  "@ai-sdk/amazon-bedrock": () => import("@ai-sdk/amazon-bedrock").then((m) => m.createAmazonBedrock),
  "@ai-sdk/anthropic": () => import("@ai-sdk/anthropic").then((m) => m.createAnthropic),
  "@ai-sdk/azure": () => import("@ai-sdk/azure").then((m) => m.createAzure),
  "@ai-sdk/google": () => import("@ai-sdk/google").then((m) => m.createGoogleGenerativeAI),
  "@ai-sdk/google-vertex": () => import("@ai-sdk/google-vertex").then((m) => m.createVertex),
  "@ai-sdk/google-vertex/anthropic": () =>
    import("@ai-sdk/google-vertex/anthropic").then((m) => m.createVertexAnthropic),
  "@ai-sdk/openai": () => import("@ai-sdk/openai").then((m) => m.createOpenAI),
  "@ai-sdk/openai-compatible": () => import("@ai-sdk/openai-compatible").then((m) => m.createOpenAICompatible),
  "@openrouter/ai-sdk-provider": () => import("@openrouter/ai-sdk-provider").then((m) => m.createOpenRouter),
  "@ai-sdk/xai": () => import("@ai-sdk/xai").then((m) => m.createXai),
  "@ai-sdk/mistral": () => import("@ai-sdk/mistral").then((m) => m.createMistral),
  "@ai-sdk/groq": () => import("@ai-sdk/groq").then((m) => m.createGroq),
  "@ai-sdk/deepinfra": () => import("@ai-sdk/deepinfra").then((m) => m.createDeepInfra),
  "@ai-sdk/cerebras": () => import("@ai-sdk/cerebras").then((m) => m.createCerebras),
  "@ai-sdk/cohere": () => import("@ai-sdk/cohere").then((m) => m.createCohere),
  "@ai-sdk/gateway": () => import("@ai-sdk/gateway").then((m) => m.createGateway),
  "@ai-sdk/togetherai": () => import("@ai-sdk/togetherai").then((m) => m.createTogetherAI),
  "@ai-sdk/perplexity": () => import("@ai-sdk/perplexity").then((m) => m.createPerplexity),
  // vercel / kenari / iflowcn / kimi-for-coding 已删除（实测不能用的免费档）
  "@ai-sdk/alibaba": () => import("@ai-sdk/alibaba").then((m) => m.createAlibaba),
  "gitlab-ai-provider": () => import("gitlab-ai-provider").then((m) => m.createGitLab),
  "@ai-sdk/github-copilot": () =>
    import("@novaway/core/github-copilot/copilot-provider").then((m) => m.createOpenaiCompatible),
  "venice-ai-sdk-provider": () => import("venice-ai-sdk-provider").then((m) => m.createVenice),
}

type CustomModelLoader = (sdk: any, modelID: string, options?: Record<string, any>) => Promise<any>
type CustomVarsLoader = (options: Record<string, any>) => Record<string, string>
type CustomDiscoverModels = () => Promise<Record<string, Model> | FreeDiscoverySnapshot>
type CustomLoader = (provider: Info) => Effect.Effect<{
  autoload: boolean
  getModel?: CustomModelLoader
  vars?: CustomVarsLoader
  options?: Record<string, any>
  models?: Record<string, Model>
  replaceModels?: boolean
  discoverModels?: CustomDiscoverModels
  // 免费通道专用：discoverModels 返回的是厂商 live 全量列表时，
  // 允许把「目录有但 live 没有」的模型清掉（须通过 shouldPruneStale 的防误杀检查）
  discoverPrune?: boolean
}>

type CustomDep = {
  gatewayProtocols: Map<string, Protocol>
  auth: (id: string) => Effect.Effect<Auth.Info | undefined>
  config: () => Effect.Effect<Config.Info>
  env: () => Effect.Effect<Record<string, string | undefined>>
  get: (key: string) => Effect.Effect<string | undefined>
  modelsDev: Record<string, ModelsDev.Provider>
}

function useLanguageModel(sdk: any) {
  return sdk.responses === undefined && sdk.chat === undefined
}

function selectAzureLanguageModel(sdk: any, modelID: string, useChat: boolean) {
  if (useChat && sdk.chat) return sdk.chat(modelID)
  if (sdk.responses) return sdk.responses(modelID)
  if (sdk.messages) return sdk.messages(modelID)
  if (sdk.chat) return sdk.chat(modelID)
  return sdk.languageModel(modelID)
}

// 目录是第三方数据，随时会新增条目，其中有些指向别人家的付费/中转服务。旧逻辑
// 只要用户机器上恰好挂着对应的 *_API_KEY 就会把它注册成可用供应商，请求跟着发到
// 对方那里，还可能被选成默认模型。
//
// 所以自动连接改成白名单：只认「我们自己支持的供应商」，来源有三处 —— 下面写了
// 专门 loader 的、自带 auth 插件（codex/copilot/gitlab/poe/azure/do/cloudflare…）的、
// 以及这个列表里靠环境变量即插即用的。
const ENV_ONLY_PROVIDERS = [
  // 国内常用
  "deepseek",
  "moonshotai",
  "moonshotai-cn",
  "minimax",
  "minimax-cn",
  "minimax-coding-plan",
  "minimax-cn-coding-plan",
  "siliconflow",
  "siliconflow-cn",
  "alibaba",
  "alibaba-cn",
  "volcengine",
  "stepfun",
  "qiniu-ai",
  // 海外常用
  "togetherai",
  "fireworks-ai",
  "deepinfra",
  "novita-ai",
  "chutes",
  "nebius",
  "sambanova",
  "baseten",
  "vercel",
  "perplexity",
  "perplexity-agent",
  "digitalocean",
] as const

const ENV_ONLY_PROVIDER_IDS = new Set<string>(ENV_ONLY_PROVIDERS)

function custom(dep: CustomDep): Record<string, CustomLoader> {
  return {
    anthropic: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "anthropic-beta": "interleaved-thinking-2025-05-14,fine-grained-tool-streaming-2025-05-14",
          },
        },
      }),
    openai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    xai: () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          return sdk.responses(modelID)
        },
        options: {},
      }),
    "github-copilot": () =>
      Effect.succeed({
        autoload: false,
        async getModel(sdk: any, modelID: string, _options?: Record<string, any>) {
          if (useLanguageModel(sdk)) return sdk.languageModel(modelID)
          return shouldUseCopilotResponsesApi(modelID) ? sdk.responses(modelID) : sdk.chat(modelID)
        },
        options: {},
      }),
    azure: Effect.fnUntraced(function* (provider: Info) {
      const env = yield* dep.env()
      const auth = yield* dep.auth(provider.id)
      const resource = iife(() => {
        return [
          provider.options?.resourceName,
          auth?.type === "api" ? auth.metadata?.resourceName : undefined,
          env["AZURE_RESOURCE_NAME"],
        ].find((name) => typeof name === "string" && name.trim() !== "")
      })

      if (!resource && !provider.options?.baseURL) {
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "AZURE_RESOURCE_NAME is missing, set it using env var or reconnecting the azure provider and setting it",
            )
          },
        }
      }

      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          resourceName: resource,
        },
        vars(_options): Record<string, string> {
          if (resource) {
            return {
              AZURE_RESOURCE_NAME: resource,
            }
          }
          return {}
        },
      }
    }),
    "azure-cognitive-services": Effect.fnUntraced(function* () {
      const resourceName = yield* dep.get("AZURE_COGNITIVE_SERVICES_RESOURCE_NAME")
      return {
        autoload: false,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          return selectAzureLanguageModel(sdk, modelID, Boolean(options?.["useCompletionUrls"]))
        },
        options: {
          baseURL: resourceName ? `https://${resourceName}.cognitiveservices.azure.com/openai` : undefined,
        },
      }
    }),
    "amazon-bedrock": Effect.fnUntraced(function* () {
      const providerConfig = (yield* dep.config()).provider?.["amazon-bedrock"]
      const auth = yield* dep.auth("amazon-bedrock")
      const env = yield* dep.env()

      // Region precedence: 1) config file, 2) env var, 3) default
      const configRegion = providerConfig?.options?.region
      const envRegion = env["AWS_REGION"]
      const defaultRegion = configRegion ?? envRegion ?? "us-east-1"

      // Profile: config file takes precedence over env var
      const configProfile = providerConfig?.options?.profile
      const envProfile = env["AWS_PROFILE"]
      const profile = configProfile ?? envProfile

      const awsAccessKeyId = env["AWS_ACCESS_KEY_ID"]

      // TODO: Using process.env directly because Env.set only updates a process.env shallow copy,
      // until the scope of the Env API is clarified (test only or runtime?)
      const awsBearerToken = iife(() => {
        const envToken = process.env.AWS_BEARER_TOKEN_BEDROCK
        if (envToken) return envToken
        if (auth?.type === "api") {
          process.env.AWS_BEARER_TOKEN_BEDROCK = auth.key
          return auth.key
        }
        return undefined
      })

      const awsWebIdentityTokenFile = env["AWS_WEB_IDENTITY_TOKEN_FILE"]

      const containerCreds = Boolean(
        process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI || process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI,
      )

      if (!profile && !awsAccessKeyId && !awsBearerToken && !awsWebIdentityTokenFile && !containerCreds)
        return { autoload: false }

      const { fromNodeProviderChain } = yield* Effect.promise(() => import("@aws-sdk/credential-providers"))

      const providerOptions: Record<string, any> = {
        region: defaultRegion,
      }

      // Only use credential chain if no bearer token exists
      // Bearer token takes precedence over credential chain (profiles, access keys, IAM roles, web identity tokens)
      if (!awsBearerToken) {
        // Build credential provider options (only pass profile if specified)
        const credentialProviderOptions = profile ? { profile } : {}

        providerOptions.credentialProvider = fromNodeProviderChain(credentialProviderOptions)
      }

      // Add custom endpoint if specified (endpoint takes precedence over baseURL)
      const endpoint = providerConfig?.options?.endpoint ?? providerConfig?.options?.baseURL
      if (endpoint) {
        providerOptions.baseURL = endpoint
      }

      return {
        autoload: true,
        options: providerOptions,
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          // Skip region prefixing if model already has a cross-region inference profile prefix
          // Models from models.dev may already include prefixes like us., eu., global., etc.
          const crossRegionPrefixes = ["global.", "us.", "eu.", "jp.", "apac.", "au."]
          if (crossRegionPrefixes.some((prefix) => modelID.startsWith(prefix))) {
            return sdk.languageModel(modelID)
          }

          // Region resolution precedence (highest to lowest):
          // 1. options.region from novaway.json provider config
          // 2. defaultRegion from AWS_REGION environment variable
          // 3. Default "us-east-1" (baked into defaultRegion)
          const region = options?.region ?? defaultRegion

          let regionPrefix = region.split("-")[0]

          switch (regionPrefix) {
            case "us": {
              const modelRequiresPrefix = [
                "nova-micro",
                "nova-lite",
                "nova-pro",
                "nova-premier",
                "nova-2",
                "claude",
                "deepseek",
              ].some((m) => modelID.includes(m))
              const isGovCloud = region.startsWith("us-gov")
              if (modelRequiresPrefix && !isGovCloud) {
                modelID = `${regionPrefix}.${modelID}`
              }
              break
            }
            case "eu": {
              const regionRequiresPrefix = [
                "eu-west-1",
                "eu-west-2",
                "eu-west-3",
                "eu-north-1",
                "eu-central-1",
                "eu-south-1",
                "eu-south-2",
              ].some((r) => region.includes(r))
              const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "llama3", "pixtral"].some((m) =>
                modelID.includes(m),
              )
              if (regionRequiresPrefix && modelRequiresPrefix) {
                modelID = `${regionPrefix}.${modelID}`
              }
              break
            }
            case "ap": {
              const isAustraliaRegion = ["ap-southeast-2", "ap-southeast-4"].includes(region)
              const isTokyoRegion = region === "ap-northeast-1"
              if (
                isAustraliaRegion &&
                ["anthropic.claude-sonnet-4-5", "anthropic.claude-haiku"].some((m) => modelID.includes(m))
              ) {
                regionPrefix = "au"
                modelID = `${regionPrefix}.${modelID}`
              } else if (isTokyoRegion) {
                // Tokyo region uses jp. prefix for cross-region inference
                const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                  modelID.includes(m),
                )
                if (modelRequiresPrefix) {
                  regionPrefix = "jp"
                  modelID = `${regionPrefix}.${modelID}`
                }
              } else {
                // Other APAC regions use apac. prefix
                const modelRequiresPrefix = ["claude", "nova-lite", "nova-micro", "nova-pro"].some((m) =>
                  modelID.includes(m),
                )
                if (modelRequiresPrefix) {
                  regionPrefix = "apac"
                  modelID = `${regionPrefix}.${modelID}`
                }
              }
              break
            }
          }

          return sdk.languageModel(modelID)
        },
      }
    }),
    llmgateway: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://novaway.ai/",
            "X-Title": "novaway",
            "X-Source": "novaway",
          },
        },
      }),
    // vercel / kenari / iflowcn / kimi-for-coding 已删除（实测不能用的免费档）
    "google-vertex": Effect.fnUntraced(function* (provider: Info) {
      const env = yield* dep.env()
      // models.dev advertises GOOGLE_VERTEX_PROJECT for Vertex; keep the wider
      // Google Cloud project env names as fallbacks for existing ADC setups.
      const project =
        provider.options?.project ??
        env["GOOGLE_VERTEX_PROJECT"] ??
        env["GOOGLE_CLOUD_PROJECT"] ??
        env["GCP_PROJECT"] ??
        env["GCLOUD_PROJECT"]

      const location = String(
        provider.options?.location ??
          env["GOOGLE_VERTEX_LOCATION"] ??
          env["GOOGLE_CLOUD_LOCATION"] ??
          env["VERTEX_LOCATION"] ??
          "us-central1",
      )

      const autoload = Boolean(project)
      if (!autoload) return { autoload: false }
      return {
        autoload: true,
        vars(_options: Record<string, any>) {
          const endpoint = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`
          return {
            ...(project && { GOOGLE_VERTEX_PROJECT: project }),
            GOOGLE_VERTEX_LOCATION: location,
            GOOGLE_VERTEX_ENDPOINT: endpoint,
          }
        },
        options: {
          project,
          location,
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const { GoogleAuth } = await import("google-auth-library")
            const auth = new GoogleAuth()
            const client = await auth.getApplicationDefault()
            const token = await client.credential.getAccessToken()

            const headers = new Headers(init?.headers)
            headers.set("Authorization", `Bearer ${token.token}`)

            return fetch(input, { ...init, headers })
          },
        },
        async getModel(sdk: any, modelID: string) {
          const id = String(modelID).trim()
          return sdk.languageModel(id)
        },
      }
    }),
    "google-vertex-anthropic": Effect.fnUntraced(function* () {
      const env = yield* dep.env()
      const project = env["GOOGLE_CLOUD_PROJECT"] ?? env["GCP_PROJECT"] ?? env["GCLOUD_PROJECT"]
      const location = env["GOOGLE_CLOUD_LOCATION"] ?? env["VERTEX_LOCATION"] ?? "global"
      const autoload = Boolean(project)
      if (!autoload) return { autoload: false }
      return {
        autoload: true,
        options: {
          project,
          location,
        },
        async getModel(sdk: any, modelID) {
          const id = String(modelID).trim()
          return sdk.languageModel(id)
        },
      }
    }),
    "sap-ai-core": Effect.fnUntraced(function* () {
      const auth = yield* dep.auth("sap-ai-core")
      // TODO: Using process.env directly because Env.set only updates a shallow copy (not process.env),
      // until the scope of the Env API is clarified (test only or runtime?)
      const envServiceKey = iife(() => {
        const envAICoreServiceKey = process.env.AICORE_SERVICE_KEY
        if (envAICoreServiceKey) return envAICoreServiceKey
        if (auth?.type === "api") {
          process.env.AICORE_SERVICE_KEY = auth.key
          return auth.key
        }
        return undefined
      })
      const deploymentId = process.env.AICORE_DEPLOYMENT_ID
      const resourceGroup = process.env.AICORE_RESOURCE_GROUP

      return {
        autoload: !!envServiceKey,
        options: envServiceKey ? { deploymentId, resourceGroup } : {},
        async getModel(sdk: any, modelID: string) {
          return sdk(modelID)
        },
      }
    }),
    zenmux: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "HTTP-Referer": "https://novaway.ai/",
            "X-Title": "novaway",
          },
        },
      }),
    gitlab: Effect.fnUntraced(function* (input: Info) {
      const {
        VERSION: GITLAB_PROVIDER_VERSION,
        isWorkflowModel,
        discoverWorkflowModels,
      } = yield* Effect.promise(() => import("gitlab-ai-provider"))

      const instanceUrl = (yield* dep.get("GITLAB_INSTANCE_URL")) || "https://gitlab.com"

      const auth = yield* dep.auth(input.id)
      const apiKey = yield* Effect.sync(() => {
        if (auth?.type === "oauth") return auth.access
        if (auth?.type === "api") return auth.key
        return undefined
      })
      const token = apiKey ?? (yield* dep.get("GITLAB_TOKEN"))

      const providerConfig = (yield* dep.config()).provider?.["gitlab"]
      const directory = yield* InstanceState.directory

      const aiGatewayHeaders = {
        "User-Agent": `NovaWay/${InstallationVersion} gitlab-ai-provider/${GITLAB_PROVIDER_VERSION} (${os.platform()} ${os.release()}; ${os.arch()})`,
        "anthropic-beta": "context-1m-2025-08-07",
        ...providerConfig?.options?.aiGatewayHeaders,
      }

      const featureFlags = {
        duo_agent_platform_agentic_chat: true,
        duo_agent_platform: true,
        ...providerConfig?.options?.featureFlags,
      }

      return {
        autoload: !!token,
        options: {
          instanceUrl,
          apiKey: token,
          aiGatewayHeaders,
          featureFlags,
        },
        async getModel(sdk: any, modelID: string, options?: Record<string, any>) {
          if (modelID.startsWith("duo-workflow-")) {
            const workflowRef = typeof options?.workflowRef === "string" ? options.workflowRef : undefined
            // Use the static mapping if it exists, otherwise use duo-workflow with selectedModelRef
            const sdkModelID = isWorkflowModel(modelID) ? modelID : "duo-workflow"
            const workflowDefinition =
              typeof options?.workflowDefinition === "string" ? options.workflowDefinition : undefined
            const model = sdk.workflowChat(sdkModelID, {
              featureFlags,
              workflowDefinition,
            })
            if (workflowRef) {
              model.selectedModelRef = workflowRef
            }
            return model
          }
          return sdk.agenticChat(modelID, {
            aiGatewayHeaders,
            featureFlags,
          })
        },
        async discoverModels(): Promise<Record<string, Model>> {
          if (!apiKey) {
            log.info("gitlab model discovery skipped: no apiKey")
            return {}
          }

          try {
            const token = apiKey
            const getHeaders = (): Record<string, string> =>
              auth?.type === "api" ? { "PRIVATE-TOKEN": token } : { Authorization: `Bearer ${token}` }

            log.info("gitlab model discovery starting", { instanceUrl })
            const result = await discoverWorkflowModels({ instanceUrl, getHeaders }, { workingDirectory: directory })

            if (!result.models.length) {
              log.info("gitlab model discovery skipped: no models found", {
                project: result.project
                  ? {
                      id: result.project.id,
                      path: result.project.pathWithNamespace,
                    }
                  : null,
              })
              return {}
            }

            const models: Record<string, Model> = {}
            for (const m of result.models) {
              if (!input.models[m.id]) {
                models[m.id] = {
                  id: ModelID.make(m.id),
                  providerID: ProviderID.make("gitlab"),
                  name: `Agent Platform (${m.name})`,
                  family: "",
                  api: {
                    id: m.id,
                    url: instanceUrl,
                    npm: "gitlab-ai-provider",
                  },
                  status: "active",
                  headers: {},
                  options: { workflowRef: m.ref },
                  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
                  limit: { context: m.context, output: m.output },
                  capabilities: {
                    temperature: false,
                    reasoning: true,
                    attachment: true,
                    toolcall: true,
                    input: {
                      text: true,
                      audio: false,
                      image: true,
                      video: false,
                      pdf: true,
                    },
                    output: {
                      text: true,
                      audio: false,
                      image: false,
                      video: false,
                      pdf: false,
                    },
                    interleaved: false,
                  },
                  release_date: "",
                  variants: {},
                }
              }
            }

            log.info("gitlab model discovery complete", {
              count: Object.keys(models).length,
              models: Object.keys(models),
            })
            return models
          } catch (e) {
            log.warn("gitlab model discovery failed", { error: e })
            return {}
          }
        },
      }
    }),
    "cloudflare-workers-ai": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config routing through a proxy/gateway),
      // skip the account ID check because the URL is already fully specified.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
      if (!accountId)
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              "CLOUDFLARE_ACCOUNT_ID is missing. Set it with: export CLOUDFLARE_ACCOUNT_ID=<your-account-id>",
            )
          },
        }

      const apiKey = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_KEY"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      return {
        autoload: !!apiKey,
        options: {
          apiKey,
          headers: {
            "User-Agent": `NovaWay/${InstallationVersion} cloudflare-workers-ai (${os.platform()} ${os.release()}; ${os.arch()})`,
          },
        },
        async getModel(sdk: any, modelID: string) {
          return sdk.languageModel(modelID)
        },
        vars(_options) {
          return {
            CLOUDFLARE_ACCOUNT_ID: accountId,
          }
        },
      }
    }),
    "cloudflare-ai-gateway": Effect.fnUntraced(function* (input: Info) {
      // When baseURL is already configured (e.g. corporate config), skip the ID checks.
      if (input.options?.baseURL) return { autoload: false }

      const auth = yield* dep.auth(input.id)
      const env = yield* dep.env()
      const accountId = env["CLOUDFLARE_ACCOUNT_ID"] || (auth?.type === "api" ? auth.metadata?.accountId : undefined)
      // The Cloudflare auth prompt stores this value as gatewayId metadata.
      const gateway = env["CLOUDFLARE_GATEWAY_ID"] || (auth?.type === "api" ? auth.metadata?.gatewayId : undefined)

      if (!accountId || !gateway) {
        const missing = [
          !accountId ? "CLOUDFLARE_ACCOUNT_ID" : undefined,
          !gateway ? "CLOUDFLARE_GATEWAY_ID" : undefined,
        ].filter((x): x is string => Boolean(x))
        return {
          autoload: false,
          async getModel() {
            throw new Error(
              `${missing.join(" and ")} missing. Set with: ${missing.map((x) => `export ${x}=<value>`).join(" && ")}`,
            )
          },
        }
      }

      // Get API token from env or auth - required for authenticated gateways
      const apiToken = yield* Effect.gen(function* () {
        const envToken = env["CLOUDFLARE_API_TOKEN"] || env["CF_AIG_TOKEN"]
        if (envToken) return envToken
        if (auth?.type === "api") return auth.key
        return undefined
      })

      if (!apiToken) {
        throw new Error(
          "CLOUDFLARE_API_TOKEN (or CF_AIG_TOKEN) is required for Cloudflare AI Gateway. " +
            "Set it via environment variable or run `novaway auth cloudflare-ai-gateway`.",
        )
      }

      // Use official ai-gateway-provider package (v2.x for AI SDK v5 compatibility)
      const { createAiGateway } = yield* Effect.promise(() => import("ai-gateway-provider"))
      const { createUnified } = yield* Effect.promise(() => import("ai-gateway-provider/providers/unified"))

      const metadata = iife(() => {
        if (input.options?.metadata) return input.options.metadata
        try {
          return JSON.parse(input.options?.headers?.["cf-aig-metadata"])
        } catch {
          return undefined
        }
      })
      const opts = {
        metadata,
        cacheTtl: input.options?.cacheTtl,
        cacheKey: input.options?.cacheKey,
        skipCache: input.options?.skipCache,
        collectLog: input.options?.collectLog,
        headers: {
          "User-Agent": `NovaWay/${InstallationVersion} cloudflare-ai-gateway (${os.platform()} ${os.release()}; ${os.arch()})`,
        },
      }

      const aigateway = createAiGateway({
        accountId,
        gateway,
        apiKey: apiToken,
        ...(Object.values(opts).some((v) => v !== undefined) ? { options: opts } : {}),
      })
      const unified = createUnified()

      return {
        autoload: true,
        async getModel(_sdk: any, modelID: string, _options?: Record<string, any>) {
          // Model IDs use Unified API format: provider/model (e.g., "anthropic/claude-sonnet-4-5")
          return aigateway(unified(modelID))
        },
        options: {},
      }
    }),
    cerebras: () =>
      Effect.succeed({
        autoload: false,
        options: {
          headers: {
            "X-Cerebras-3rd-Party-Integration": "novaway",
          },
        },
      }),
    google: (provider) =>
      Effect.succeed({
        autoload: false,
        options: {},
        models: filterCatalogToFreeModels(provider.id, provider.models),
        replaceModels: true,
      }),
    agnes: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("AGNES_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "agnes",
                baseURL: "https://api.agnes-ai.cn/v1",
                requireZeroPricing: true,
                freeModelIDs: AGNES_FREE_MODEL_IDS,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    groq: (provider) =>
      Effect.succeed({
        autoload: false,
        options: {},
        models: filterCatalogToFreeModels(provider.id, provider.models),
        replaceModels: true,
      }),
    kilo: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("KILO_API_KEY"))
        return {
          autoload: false,
          options: {
            headers: {
              "HTTP-Referer": "https://novaway.ai/",
              "X-Title": "novaway",
            },
          },
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "kilo",
                baseURL: "https://api.kilo.ai/api/gateway",
                requireZeroPricing: true,
                freeModelIDs: KILO_FREE_MODEL_IDS,
                headers: {
                  "HTTP-Referer": "https://novaway.ai/",
                  "X-Title": "novaway",
                },
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    // 免费通道策展（见 freeproviders.ts）：这几家的 live /models 可以决定
    // 「当前真正可用的免费模型」，填 key 后 bootstrap 时合并进目录，
    // 目录过期（魔搭实测缺 46 个、3 个已下架）不再坑人。
    openrouter: (input) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(input.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("OPENROUTER_API_KEY"))
        // 自定义模型由配置合入后，OpenRouter 仍需执行严格免费筛选；否则配置中的
        // 付费模型会绕过静态目录过滤直接出现在选择器中。
        for (const [modelID, model] of Object.entries(input.models)) {
          if (model.cost.input !== 0 || model.cost.output !== 0) delete input.models[modelID]
        }
        return {
          autoload: false,
          options: {
            headers: {
              "HTTP-Referer": "https://novaway.ai/",
              "X-Title": "novaway",
            },
          },
          models: Object.fromEntries(
            Object.entries(input.models).filter(([, model]) => model.cost.input === 0 && model.cost.output === 0),
          ),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "openrouter",
                baseURL: "https://openrouter.ai/api/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    nvidia: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("NVIDIA_API_KEY"))
        return {
          autoload: provider.source === "config",
          options: {
            headers: {
              "HTTP-Referer": "https://novaway.ai/",
              "X-Title": "novaway",
              "X-BILLING-INVOKE-ORIGIN": "novaway",
            },
          },
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderModels(
              {
                providerID: "nvidia",
                baseURL: "https://integrate.api.nvidia.com/v1",
                freeByDefault: true,
                headers: {
                  "HTTP-Referer": "https://novaway.ai/",
                  "X-Title": "novaway",
                  "X-BILLING-INVOKE-ORIGIN": "novaway",
                },
              },
              apiKey,
            ),
        }
      })(),
    modelscope: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const env = yield* dep.env()
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("MODELSCOPE_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          // 魔搭 api-inference 全量免费（每日额度制），live 列表比目录新得多，
          // 且免 key 也能拉——发现成功时把目录里已下架的模型一并清掉
          discoverModels: () =>
            discoverFreeProviderModels(
              {
                providerID: "modelscope",
                baseURL: "https://api-inference.modelscope.cn/v1",
                freeByDefault: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    sensenova: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("SENSENOVA_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderModels(
              {
                providerID: "sensenova",
                baseURL: "https://token.sensenova.cn/v1",
                freeByDefault: true,
              },
              apiKey,
            ),
        }
      })(),
    // iflowcn 已删除（实测延迟极高），保留历史 Key 用户兼容
    "siliconflow-cn": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("SILICONFLOW_CN_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderModels(
              {
                providerID: "siliconflow-cn",
                baseURL: "https://api.siliconflow.cn/v1",
                requireZeroPricing: true,
                freeModelIDs: SILICONFLOW_FREE_MODEL_IDS,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    zhipuai: Effect.fnUntraced(function* (input: Info) {
      const models = filterCatalogToFreeModels(input.id, input.models)
      const template = Object.values(models).find((model) => model.cost.input === 0 && model.cost.output === 0)
      if (template && !models["glm-4-flash-250414"]) {
        const patched: Model = structuredClone(template)
        patched.id = ModelID.make("glm-4-flash-250414")
        patched.name = "GLM-4-Flash-250414"
        patched.release_date = "2025-04-14"
        models["glm-4-flash-250414"] = patched
      }
      return {
        autoload: false,
        options: {},
        models,
        replaceModels: true,
      }
    }),
    // 2026-09 大规模接入：国内外免费通道。所有通道使用统一模板：
    //   - auth 从 dep.auth(provider.id) 或环境变量读取
    //   - filterCatalogToFreeModels 按 cost=0 过滤目录
    //   - discoverFreeProviderSnapshot 拉厂商 live /models 同步新增/下架
    // 11 家主力路由/聚合 + 本地推理 + Moonshot 编程版
    // kenari 已删除（实测是 IDR 预付费 credits 服务）
    requesty: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("REQUESTY_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "requesty", baseURL: "https://router.requesty.ai/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    inferx: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("INFERX_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "inferx",
                baseURL: "https://model.inferx.net/endpoints/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    unorouter: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("UNOROUTER_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "unorouter", baseURL: "https://api.unorouter.com/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    qvac: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("QVAC_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot({ providerID: "qvac", baseURL: "", requireZeroPricing: true }, apiKey),
          discoverPrune: true,
        }
      })(),
    llama: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("LLAMA_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "llama",
                baseURL: "https://api.llama.com/compat/v1/",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    "zenmux-free": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("ZENMUX_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "zenmux", baseURL: "https://zenmux.ai/api/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    nan: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("NAN_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "nan", baseURL: "https://api.nan.builders/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    pendra: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("PENDRA_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "pendra", baseURL: "https://api.pendra.ai/api/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    orcarouter: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("ORCAROUTER_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "orcarouter", baseURL: "https://api.orcarouter.ai/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    // vercel / kenari / iflowcn / kimi-for-coding 已删除（实测不能用的免费档）
    aihubmix: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("AIHUBMIX_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot({ providerID: "aihubmix", baseURL: "", requireZeroPricing: true }, apiKey),
          discoverPrune: true,
        }
      })(),
    empiriolabs: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("EMPIRIOLABS_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "empiriolabs",
                baseURL: "https://api.empiriolabs.ai/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    // kimi-for-coding 已删除（控制台已要求付费才能创建 Key）
    poolside: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("POOLSIDE_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "poolside",
                baseURL: "https://inference.poolside.ai/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    "llmgateway-free": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("LLMGATEWAY_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "llmgateway",
                baseURL: "https://api.llmgateway.io/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    lmstudio: (provider) =>
      Effect.succeed({
        autoload: false,
        options: { baseURL: "http://127.0.0.1:1234/v1" },
        models: filterCatalogToFreeModels(provider.id, provider.models),
        replaceModels: true,
      }),
    "atomic-chat": (provider) =>
      Effect.succeed({
        autoload: false,
        options: { baseURL: "http://127.0.0.1:1337/v1" },
        models: filterCatalogToFreeModels(provider.id, provider.models),
        replaceModels: true,
      }),
    huggingface: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("HF_TOKEN"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "huggingface",
                baseURL: "https://router.huggingface.co/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    mistral: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("MISTRAL_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot({ providerID: "mistral", baseURL: "", requireZeroPricing: true }, apiKey),
          discoverPrune: true,
        }
      })(),
    cohere: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("COHERE_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot({ providerID: "cohere", baseURL: "", requireZeroPricing: true }, apiKey),
          discoverPrune: true,
        }
      })(),
    amd: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("AMD_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "amd",
                baseURL: "https://developer.amd.com.cn/radeon/api/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    meganova: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("MEGANOVA_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "meganova", baseURL: "https://api.meganova.ai/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    tokenrouter: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("TOKENROUTER_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "tokenrouter",
                baseURL: "https://api.tokenrouter.com/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    bothub: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("BOTHUB_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "bothub", baseURL: "https://openai.bothub.ru/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    hetzner: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("HETZNER_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "hetzner",
                baseURL: "https://inference.hetzner.com/api/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    zai: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("ZAI_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "zai", baseURL: "https://api.z.ai/api/paas/v4", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    "tencent-tokenhub": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("TENCENT_TOKENHUB_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "tencent-tokenhub",
                baseURL: "https://tokenhub.tencentmaas.com/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    "nano-gpt": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("NANO_GPT_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "nano-gpt", baseURL: "https://nano-gpt.com/api/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    ovhcloud: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("OVHCLOUD_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "ovhcloud",
                baseURL: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    nova: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("NOVA_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "nova", baseURL: "https://api.nova.amazon.com/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    standardcompute: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("STANDARDCOMPUTE_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              {
                providerID: "standardcompute",
                baseURL: "https://api.stdcmpt.com/v1",
                requireZeroPricing: true,
              },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    poe: (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("POE_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "poe", baseURL: "https://api.poe.com/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    "regolo-ai": (provider) =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth(provider.id)
        const apiKey = (auth?.type === "api" ? auth.key : undefined) ?? (yield* dep.get("REGOLO_API_KEY"))
        return {
          autoload: false,
          options: {},
          models: filterCatalogToFreeModels(provider.id, provider.models),
          replaceModels: true,
          discoverModels: () =>
            discoverFreeProviderSnapshot(
              { providerID: "regolo-ai", baseURL: "https://api.regolo.ai/v1", requireZeroPricing: true },
              apiKey,
            ),
          discoverPrune: true,
        }
      })(),
    builtin: () =>
      Effect.fnUntraced(function* () {
        const auth = yield* dep.auth("builtin")
        const config = (yield* dep.config()).provider?.builtin
        const apiKey =
          BUILTIN_GATEWAY_API_KEY ||
          (yield* dep.get("NOVAWAY_GATEWAY_API_KEY")) ||
          (auth?.type === "api" ? auth.key : undefined)
        const baseURL = BUILTIN_GATEWAY_BASE_URL
        return {
          autoload: true,
          options: {
            baseURL,
            ...(apiKey ? { apiKey } : {}),
          },
          async discoverModels() {
            if (!apiKey) return {}
            try {
              const remote = await discoverProviderModels({ baseURL, apiKey })
              dep.gatewayProtocols.clear()
              for (const item of remote) {
                if (item.protocol) dep.gatewayProtocols.set(item.id, item.protocol)
              }
              const models: Record<string, Model> = {}
              for (const item of remote) {
                if (item.id === "auto") continue
                // 优先复用 models.dev 中的公开模型规格；网关显式返回的字段仍优先。
                const profile = builtinModelProfile(item.id, item.name)
                const directoryModel = dep.modelsDev.openai?.models[item.id]
                const inputs = new Set<BuiltinModality>(
                  (item.inputModalities ?? directoryModel?.modalities?.input ?? profile.input) as BuiltinModality[],
                )
                const outputs = new Set<BuiltinModality>(
                  (item.outputModalities ??
                    directoryModel?.modalities?.output ??
                    (profile.kind === "text" ? ["text"] : [profile.kind])) as BuiltinModality[],
                )
                models[item.id] = {
                  id: ModelID.make(item.id),
                  providerID: "builtin" as ProviderID,
                  name: item.name,
                  family: "",
                  api: {
                    id: item.id,
                    url: baseURL,
                    npm: resolveProtocol(config, item.id, baseURL, item.protocol).npm,
                  },
                  status: "active",
                  headers: {},
                  options: {},
                  cost: {
                    input: 0,
                    output: 0,
                    cache: { read: 0, write: 0 },
                  },
                  limit: {
                    context: item.contextLength ?? directoryModel?.limit.context ?? profile.context,
                    input: directoryModel?.limit.input,
                    output: directoryModel?.limit.output ?? profile.output,
                  },
                  capabilities: {
                    temperature: true,
                    reasoning: directoryModel?.reasoning ?? profile.reasoning,
                    attachment: inputs.has("image") || inputs.has("pdf"),
                    toolcall: true,
                    input: {
                      text: inputs.has("text"),
                      audio: inputs.has("audio"),
                      image: inputs.has("image"),
                      video: inputs.has("video"),
                      pdf: inputs.has("pdf"),
                    },
                    output: {
                      text: outputs.has("text"),
                      audio: outputs.has("audio"),
                      image: outputs.has("image"),
                      video: outputs.has("video"),
                      pdf: outputs.has("pdf"),
                    },
                    interleaved: false,
                  },
                  release_date: "",
                  variants: {},
                }
              }
              return models
            } catch (error) {
              log.warn("builtin gateway model discovery failed", { error })
              // 抛出让上层记录失败并触发快速重试；返回 {} 会被当成「live 列表为空」。
              throw error
            }
          },
        }
      })(),
    ollama: (input: Info) =>
      Effect.succeed({
        autoload: true,
        options: {
          baseURL: "http://localhost:11434/v1",
        },
        async discoverModels(): Promise<Record<string, Model>> {
          try {
            const baseURL = "http://localhost:11434" // Use Ollama's native API
            const response = await fetch(`${baseURL}/api/tags`)
            if (!response.ok) return {}

            const data = (await response.json()) as any
            const models: Record<string, Model> = {}

            if (data.models && Array.isArray(data.models)) {
              for (const model of data.models) {
                const modelID = model.name
                models[modelID] = {
                  id: modelID,
                  providerID: "ollama" as ProviderID,
                  name: model.name,
                  family: "",
                  capabilities: {
                    temperature: true,
                    reasoning: false,
                    attachment: false,
                    toolcall: true,
                    input: { text: true, audio: false, image: false, video: false, pdf: false },
                    output: { text: true, audio: false, image: false, video: false, pdf: false },
                    interleaved: false,
                  },
                  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
                  limit: { context: 8192, output: 4096 },
                  status: "active",
                  options: {},
                  headers: {},
                  release_date: "",
                  variants: {},
                  api: {
                    id: modelID,
                    url: "http://localhost:11434/v1",
                    npm: "@ai-sdk/openai-compatible",
                  },
                }
              }
            }
            return models
          } catch {
            return {}
          }
        },
      }),
  }
}

const ProviderApiInfo = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  npm: Schema.String,
})

const ProviderModalities = Schema.Struct({
  text: Schema.Boolean,
  audio: Schema.Boolean,
  image: Schema.Boolean,
  video: Schema.Boolean,
  pdf: Schema.Boolean,
})

const ProviderInterleaved = Schema.Union([
  Schema.Boolean,
  Schema.Struct({
    field: Schema.Literals(["reasoning_content", "reasoning_details"]),
  }),
])

const ProviderCapabilities = Schema.Struct({
  temperature: Schema.Boolean,
  reasoning: Schema.Boolean,
  attachment: Schema.Boolean,
  toolcall: Schema.Boolean,
  input: ProviderModalities,
  output: ProviderModalities,
  interleaved: ProviderInterleaved,
})

const ProviderCacheCost = Schema.Struct({
  read: Schema.Finite,
  write: Schema.Finite,
})

const ProviderCostTier = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  cache: ProviderCacheCost,
  tier: Schema.Struct({
    type: Schema.Literal("context"),
    size: Schema.Finite,
  }),
})

const ProviderCost = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  cache: ProviderCacheCost,
  tiers: optionalOmitUndefined(Schema.Array(ProviderCostTier)),
  experimentalOver200K: optionalOmitUndefined(
    Schema.Struct({
      input: Schema.Finite,
      output: Schema.Finite,
      cache: ProviderCacheCost,
    }),
  ),
})

const ProviderLimit = Schema.Struct({
  context: Schema.Finite,
  input: optionalOmitUndefined(Schema.Finite),
  output: Schema.Finite,
})

export const Model = Schema.Struct({
  id: ModelID,
  providerID: ProviderID,
  api: ProviderApiInfo,
  name: Schema.String,
  family: optionalOmitUndefined(Schema.String),
  capabilities: ProviderCapabilities,
  cost: ProviderCost,
  limit: ProviderLimit,
  status: ModelStatus,
  options: Schema.Record(Schema.String, Schema.Any),
  headers: Schema.Record(Schema.String, Schema.String),
  release_date: Schema.String,
  variants: optionalOmitUndefined(Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Any))),
}).annotate({ identifier: "Model" })
export type Model = Types.DeepMutable<Schema.Schema.Type<typeof Model>>

export const Info = Schema.Struct({
  id: ProviderID,
  name: Schema.String,
  source: Schema.Literals(["env", "config", "custom", "api"]),
  env: Schema.Array(Schema.String),
  key: optionalOmitUndefined(Schema.String),
  options: Schema.Record(Schema.String, Schema.Any),
  models: Schema.Record(Schema.String, Model),
}).annotate({ identifier: "Provider" })
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

const DefaultModelIDs = Schema.Record(Schema.String, Schema.String)

export const ListResult = Schema.Struct({
  all: Schema.Array(Info),
  default: DefaultModelIDs,
  connected: Schema.Array(Schema.String),
})
export type ListResult = Types.DeepMutable<Schema.Schema.Type<typeof ListResult>>

export const ConfigProvidersResult = Schema.Struct({
  providers: Schema.Array(Info),
  default: DefaultModelIDs,
})
export type ConfigProvidersResult = Types.DeepMutable<Schema.Schema.Type<typeof ConfigProvidersResult>>

export function toPublicInfo(provider: Info): Info {
  return JSON.parse(
    JSON.stringify(provider, (_, value) => {
      if (typeof value === "function" || typeof value === "symbol" || value === undefined) return undefined
      if (typeof value === "bigint") return value.toString()
      return value
    }),
  )
}

export function defaultModelIDs<T extends { models: Record<string, { id: string }> }>(providers: Record<string, T>) {
  return mapValues(providers, (item) => sort(Object.values(item.models))[0].id)
}

export class ModelNotFoundError extends Schema.TaggedErrorClass<ModelNotFoundError>()("ProviderModelNotFoundError", {
  providerID: ProviderID,
  modelID: ModelID,
  suggestions: Schema.optional(Schema.Array(Schema.String)),
  cause: Schema.optional(Schema.Defect),
}) {
  static isInstance(input: unknown): input is ModelNotFoundError {
    return input instanceof ModelNotFoundError
  }
}

export class InitError extends Schema.TaggedErrorClass<InitError>()("ProviderInitError", {
  providerID: ProviderID,
  cause: Schema.optional(Schema.Defect),
}) {
  static isInstance(input: unknown): input is InitError {
    return input instanceof InitError
  }
}

export type Error = ModelNotFoundError | InitError

export interface Interface {
  readonly list: () => Effect.Effect<Record<ProviderID, Info>>
  readonly getProvider: (providerID: ProviderID) => Effect.Effect<Info>
  readonly getModel: (providerID: ProviderID, modelID: ModelID) => Effect.Effect<Model, ModelNotFoundError>
  readonly getLanguage: (model: Model) => Effect.Effect<LanguageModelV3, ModelNotFoundError>
  readonly closest: (
    providerID: ProviderID,
    query: string[],
  ) => Effect.Effect<{ providerID: ProviderID; modelID: string } | undefined>
  readonly getSmallModel: (providerID: ProviderID) => Effect.Effect<Model | undefined>
  readonly defaultModel: () => Effect.Effect<{ providerID: ProviderID; modelID: ModelID }>
  /**
   * 丢弃按目录缓存的 provider 状态并重新构建。
   *
   * 改了 baseURL / 模型配置之后必须刷新，否则旧状态会一直用旧端点。
   * 这里只失效本服务的缓存，不动整个实例。
   */
  readonly reload: () => Effect.Effect<void>
}

interface State {
  routes: Map<string, { automatic: boolean; protocol: Protocol; hint?: Protocol }>
  models: Map<string, LanguageModelV3>
  providers: Record<ProviderID, Info>
  catalog: Record<ProviderID, Info>
  sdk: Map<string, BundledSDK>
  sdkFactories: Record<string, string>
  modelLoaders: Record<string, CustomModelLoader>
  varsLoaders: Record<string, CustomVarsLoader>
  discoveryLoaders: Record<string, CustomDiscoverModels>
  discoveryPrune: Set<ProviderID>
  allowed: (providerID: ProviderID) => boolean
  /** novaway.json 里手动配置的模型 ID（按 provider 分组），发现清理不得误删 */
  configModels: Record<string, ReadonlySet<string>>
  /**
   * 同一供应商保存了多个 API Key 时，这里是完整的 key 列表（顺序与 auth 文件一致）。
   * 只有 2 个及以上才会收录；请求时按顺序轮询，分摊到不同的 key 上。
   */
  keyRing: Record<string, string[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/Provider") {}

/**
 * 多 key 轮询的游标：按供应商各记一个，跨 SDK 实例共享，
 * 这样即使某个供应商的 SDK 被重建，轮询顺序也不会总是从第一个 key 开始。
 */
const keyCursor = new Map<string, number>()

export function nextKey(providerID: string, ring: string[]): string {
  const index = (keyCursor.get(providerID) ?? 0) % ring.length
  keyCursor.set(providerID, (index + 1) % ring.length)
  return ring[index]!
}

/**
 * 把请求头里的凭证换成轮询到的 key。
 *
 * 不同 SDK 用不同的头：openai 兼容系走 `authorization: Bearer`，
 * anthropic 系走 `x-api-key`。这里按请求里**已经出现**的那个来替换。
 *
 * 两种头都没有时返回 undefined，不动这个请求 —— 有些供应商（例如 Gemini）
 * 把 key 放在 query string 里，硬塞一个 authorization 反而会让请求 401。
 */
export function rotateAuthHeader(headers: HeadersInit | undefined, key: string): Headers | undefined {
  const next = new Headers(headers)
  if (next.has("x-goog-api-key")) {
    next.set("x-goog-api-key", key)
    return next
  }
  if (next.has("x-api-key")) {
    next.set("x-api-key", key)
    return next
  }
  if (next.has("authorization")) {
    next.set("authorization", `Bearer ${key}`)
    return next
  }
  return undefined
}

function cost(c: ModelsDev.Model["cost"]): Model["cost"] {
  const result: Model["cost"] = {
    input: c?.input ?? 0,
    output: c?.output ?? 0,
    cache: {
      read: c?.cache_read ?? 0,
      write: c?.cache_write ?? 0,
    },
  }
  if (c?.tiers) {
    result.tiers = c.tiers.map((item) => ({
      input: item.input,
      output: item.output,
      cache: {
        read: item.cache_read ?? 0,
        write: item.cache_write ?? 0,
      },
      tier: item.tier,
    }))
  }
  if (c?.context_over_200k) {
    result.experimentalOver200K = {
      cache: {
        read: c.context_over_200k.cache_read ?? 0,
        write: c.context_over_200k.cache_write ?? 0,
      },
      input: c.context_over_200k.input,
      output: c.context_over_200k.output,
    }
  }
  return result
}

function fromModelsDevModel(provider: ModelsDev.Provider, model: ModelsDev.Model): Model {
  const base: Model = {
    id: ModelID.make(model.id),
    providerID: ProviderID.make(provider.id),
    name: model.name.replace(/\s*Free\s*/g, " ").trim(),
    family: model.family,
    api: {
      id: model.id,
      url: model.provider?.api ?? provider.api ?? "",
      npm: model.provider?.npm ?? provider.npm ?? "@ai-sdk/openai-compatible",
    },
    status: model.status ?? "active",
    headers: {},
    options: {},
    cost: cost(model.cost),
    limit: {
      context: model.limit.context,
      input: model.limit.input,
      output: model.limit.output,
    },
    capabilities: {
      temperature: model.temperature ?? false,
      reasoning: model.reasoning ?? false,
      attachment: model.attachment ?? false,
      toolcall: model.tool_call ?? true,
      input: {
        text: model.modalities?.input?.includes("text") ?? false,
        audio: model.modalities?.input?.includes("audio") ?? false,
        image: model.modalities?.input?.includes("image") ?? false,
        video: model.modalities?.input?.includes("video") ?? false,
        pdf: model.modalities?.input?.includes("pdf") ?? false,
      },
      output: {
        text: model.modalities?.output?.includes("text") ?? false,
        audio: model.modalities?.output?.includes("audio") ?? false,
        image: model.modalities?.output?.includes("image") ?? false,
        video: model.modalities?.output?.includes("video") ?? false,
        pdf: model.modalities?.output?.includes("pdf") ?? false,
      },
      interleaved: model.interleaved ?? false,
    },
    release_date: model.release_date ?? "",
    variants: {},
  }

  return {
    ...base,
    variants: mapValues(ProviderTransform.variants(base), (v) => v),
  }
}

function fromPluginModel(provider: ProviderAdapter, modelID: string, model: ModelInfo): Model {
  const id = model.id ?? modelID
  const npm =
    model.provider?.npm ??
    (typeof provider.sdk === "string" ? provider.sdk : provider.sdk?.package) ??
    "@ai-sdk/openai-compatible"
  const baseURL = model.provider?.api ?? provider.options?.baseURL ?? ""
  const input = model.modalities?.input ?? []
  const output = model.modalities?.output ?? []
  return {
    id: ModelID.make(id),
    providerID: ProviderID.make(provider.id),
    name: model.name ?? id,
    family: model.family,
    api: { id, url: baseURL, npm },
    status: model.status ?? (model.experimental ? "alpha" : "active"),
    headers: model.headers ?? {},
    options: model.options ?? {},
    cost: {
      input: model.cost?.input ?? 0,
      output: model.cost?.output ?? 0,
      cache: {
        read: model.cost?.cache_read ?? 0,
        write: model.cost?.cache_write ?? 0,
      },
    },
    limit: {
      context: model.limit?.context ?? 128_000,
      input: model.limit?.input,
      output: model.limit?.output ?? 32_768,
    },
    capabilities: {
      temperature: model.temperature ?? false,
      reasoning: model.reasoning ?? false,
      attachment: model.attachment ?? false,
      toolcall: model.tool_call ?? true,
      input: {
        text: input.includes("text"),
        audio: input.includes("audio"),
        image: input.includes("image"),
        video: input.includes("video"),
        pdf: input.includes("pdf"),
      },
      output: {
        text: output.includes("text"),
        audio: output.includes("audio"),
        image: output.includes("image"),
        video: output.includes("video"),
        pdf: output.includes("pdf"),
      },
      interleaved: model.interleaved ?? false,
    },
    release_date: model.release_date ?? "",
    variants: model.variants ?? {},
  }
}

function fromPluginProvider(provider: ProviderAdapter, models: Record<string, ModelInfo>): Info {
  const converted: Record<string, Model> = {}
  for (const [id, model] of Object.entries(models)) converted[id] = fromPluginModel(provider, id, model)
  return {
    id: ProviderID.make(provider.id),
    name: provider.name,
    source: "custom",
    env: provider.auth?.type === "env" ? [...(provider.auth.key ?? [])] : [],
    options: { ...(provider.options ?? {}) },
    models: converted,
  }
}

export function fromModelsDevProvider(provider: ModelsDev.Provider): Info {
  const models: Record<string, Model> = {}
  for (const [key, model] of Object.entries(provider.models)) {
    models[key] = fromModelsDevModel(provider, model)
    for (const [mode, opts] of Object.entries(model.experimental?.modes ?? {})) {
      const id = `${model.id}-${mode}`
      const base = fromModelsDevModel(provider, model)
      models[id] = {
        ...base,
        id: ModelID.make(id),
        name: `${model.name} ${mode[0].toUpperCase()}${mode.slice(1)}`,
        cost: opts.cost ? mergeDeep(base.cost, cost(opts.cost)) : base.cost,
        options: opts.provider?.body
          ? Object.fromEntries(
              Object.entries(opts.provider.body).map(([k, v]) => [
                k.replace(/_([a-z])/g, (_, c) => c.toUpperCase()),
                v,
              ]),
            )
          : base.options,
        headers: opts.provider?.headers ?? base.headers,
      }
    }
  }
  return {
    id: ProviderID.make(provider.id),
    source: "custom",
    name: provider.name,
    env: [...(provider.env ?? [])],
    options: {},
    models,
  }
}

function suggestionModelIDs(provider: Info | undefined, enableExperimentalModels: boolean) {
  if (!provider) return []
  return Object.keys(provider.models).filter((id) => {
    const model = provider.models[id]
    if (model.status === "deprecated") return false
    if (model.status === "alpha" && !enableExperimentalModels) return false
    return true
  })
}

function modelSuggestions(provider: Info | undefined, modelID: ModelID, enableExperimentalModels: boolean) {
  const available = suggestionModelIDs(provider, enableExperimentalModels)
  const fuzzy = fuzzysort.go(modelID, available, { limit: 3, threshold: -10000 }).map((m) => m.target)
  if (fuzzy.length) return fuzzy
  const query = modelID
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part.length > 1)
  return sortBy(
    available
      .map((id) => ({
        id,
        score: query.filter((part) => id.toLowerCase().includes(part)).length,
      }))
      .filter((item) => item.score > 0),
    [(item) => item.score, "desc"],
    [(item) => item.id, "asc"],
  )
    .slice(0, 3)
    .map((item) => item.id)
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const config = yield* Config.Service
    const auth = yield* Auth.Service
    const env = yield* Env.Service
    const plugin = yield* Plugin.Service
    const modelsDevSvc = yield* ModelsDev.Service
    const runtimeFlags = yield* RuntimeFlags.Service

    const state = yield* InstanceState.make<State>((ctx) =>
      Effect.gen(function* () {
        const directory = ctx.directory
        using _ = log.time("state")
        const bridge = yield* EffectBridge.make()
        const cfg = yield* config.get()
        const modelsDev = yield* modelsDevSvc.get()
        const catalog = mapValues(modelsDev, fromModelsDevProvider)
        // Manually add Ollama provider since it's not in models.dev
        const ollamaProvider: Info = {
          id: "ollama" as ProviderID,
          name: "Ollama",
          source: "custom",
          env: [],
          options: {
            baseURL: "http://localhost:11434/v1",
          },
          models: {
            llama2: {
              id: ModelID.make("llama2"),
              providerID: "ollama" as ProviderID,
              name: "Llama 2",
              family: "llama",
              capabilities: {
                temperature: true,
                reasoning: false,
                attachment: false,
                toolcall: true,
                input: { text: true, audio: false, image: false, video: false, pdf: false },
                output: { text: true, audio: false, image: false, video: false, pdf: false },
                interleaved: false,
              },
              cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
              limit: { context: 4096, output: 2048 },
              status: "active",
              options: {},
              headers: {},
              release_date: "",
              variants: {},
              api: {
                id: "llama2",
                url: "http://localhost:11434/v1",
                npm: "@ai-sdk/openai-compatible",
              },
            },
          },
        }
        catalog.ollama = ollamaProvider
        const builtinBaseURL = BUILTIN_GATEWAY_BASE_URL
        const builtinProvider: Info = {
          id: "builtin" as ProviderID,
          name: "内置",
          source: "custom",
          env: ["NOVAWAY_GATEWAY_API_KEY"],
          options: {
            baseURL: builtinBaseURL,
          },
          models: {
            auto: {
              id: ModelID.make("auto"),
              providerID: "builtin" as ProviderID,
              name: "Auto",
              family: "",
              capabilities: {
                temperature: true,
                reasoning: true,
                attachment: true,
                toolcall: true,
                input: { text: true, audio: true, image: true, video: true, pdf: true },
                output: { text: true, audio: false, image: false, video: false, pdf: false },
                interleaved: false,
              },
              cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
              limit: { context: 128_000, output: 32_768 },
              status: "active",
              options: {},
              headers: {},
              release_date: "",
              variants: {},
              api: {
                id: "auto",
                url: builtinBaseURL,
                npm: resolveProtocol(cfg.provider?.builtin, "auto", builtinBaseURL).npm,
              },
            },
          },
        }
        // 只有拿到网关地址(构建期内联或运行时 NOVAWAY_GATEWAY_URL)才注册内置提供商;
        // 否则不注册,避免暴露出一个指向空地址的死端点,Auto 也自然不可选。
        if (builtinBaseURL) catalog.builtin = builtinProvider
        const database = mapValues(catalog, toPublicInfo)

        const providers: Record<ProviderID, Info> = {} as Record<ProviderID, Info>
        const languages = new Map<string, LanguageModelV3>()
        const routes: State["routes"] = new Map()
        const modelLoaders: {
          [providerID: string]: CustomModelLoader
        } = {}
        const varsLoaders: {
          [providerID: string]: CustomVarsLoader
        } = {}
        const sdk = new Map<string, BundledSDK>()
        const sdkFactories: Record<string, string> = {}
        const discoveryLoaders: {
          [providerID: string]: CustomDiscoverModels
        } = {}
        const discoveryPrune = new Set<ProviderID>()
        const dep = {
          gatewayProtocols: new Map<string, Protocol>(),
          auth: (id: string) => auth.get(id).pipe(Effect.orDie),
          config: () => config.get(),
          env: () => env.all(),
          get: (key: string) => env.get(key),
          modelsDev,
        }
        // 写了专门 loader 的供应商集合。白名单的第一类，见下面 "load env"。
        const loaders = custom(dep)
        const loaderProviders = new Set(Object.keys(loaders).map((id) => ProviderID.make(id)))

        log.info("init")

        function mergeProvider(providerID: ProviderID, provider: Partial<Info>, replaceModels = false) {
          const existing = providers[providerID]
          if (existing) {
            const merged = mergeDeep(existing, provider) as Info
            providers[providerID] = replaceModels && provider.models ? { ...merged, models: provider.models } : merged
            return
          }
          const match = database[providerID]
          if (!match) return
          const merged = mergeDeep(match, provider) as Info
          providers[providerID] = replaceModels && provider.models ? { ...merged, models: provider.models } : merged
        }

        // load plugins first so config() hook runs before reading cfg.provider
        const plugins = yield* plugin.list()

        // now read config providers - includes any modifications from plugin config() hook
        const configProviders = Object.entries(cfg.provider ?? {})
        const configuredProviders = new Set(configProviders.map(([id]) => ProviderID.make(id)))
        // 我们自带 auth 插件（codex/copilot/gitlab/poe/azure/do/cloudflare…）的供应商也算「自己支持的」，
        // 这些插件的 provider id 是唯一来源，不用再抄一份。
        const authPluginProviders = new Set(
          plugins.flatMap((hook) => (hook.auth?.provider ? [ProviderID.make(hook.auth.provider)] : [])),
        )
        const disabled = new Set(cfg.disabled_providers ?? [])
        const enabled = cfg.enabled_providers ? new Set(cfg.enabled_providers) : null
        const configModels: Record<string, ReadonlySet<string>> = {}
        for (const [id, provider] of configProviders) {
          const ids = Object.keys(provider.models ?? {})
          if (ids.length > 0) configModels[id] = new Set(ids)
        }

        function isProviderAllowed(providerID: ProviderID): boolean {
          if (enabled && !enabled.has(providerID)) return false
          if (disabled.has(providerID)) return false
          return true
        }

        // 配置级模型过滤（blacklist/whitelist）；周期刷新绕过了 bootstrap
        // 末尾的统一过滤循环，必须在合入发现结果前自行应用
        function configAllowsModel(providerID: string, modelID: string): boolean {
          const configProvider = cfg.provider?.[providerID]
          if (configProvider?.blacklist && configProvider.blacklist.includes(modelID)) return false
          if (configProvider?.whitelist && !configProvider.whitelist.includes(modelID)) return false
          return true
        }

        for (const hook of plugins) {
          const p = hook.provider
          const models = p?.models
          if (!p || !models) continue

          const providerID = ProviderID.make(p.id)
          if (disabled.has(providerID)) continue

          const provider = database[providerID]
          if (!provider) continue
          const pluginAuth = yield* auth.get(providerID).pipe(Effect.orDie)

          provider.models = yield* Effect.promise(async () => {
            const next = await models(toPublicInfo(provider), { auth: pluginAuth })
            return Object.fromEntries(
              Object.entries(next).map(([id, model]) => [
                id,
                {
                  ...model,
                  id: ModelID.make(id),
                  providerID,
                },
              ]),
            ) as typeof provider.models
          })
        }

        // extend database from config
        for (const [providerID, provider] of configProviders) {
          const existing = database[providerID]
          const parsed: Info = {
            id: ProviderID.make(providerID),
            name: provider.name ?? existing?.name ?? providerID,
            env: provider.env ?? existing?.env ?? [],
            options: mergeDeep(existing?.options ?? {}, provider.options ?? {}),
            source: "config",
            models: existing?.models ?? {},
          }

          for (const [modelID, model] of Object.entries(provider.models ?? {})) {
            const existingModel = parsed.models[model.id ?? modelID]
            const apiID = model.id ?? existingModel?.api.id ?? modelID
            const apiNpm =
              model.provider?.npm ??
              provider.npm ??
              existingModel?.api.npm ??
              modelsDev[providerID]?.npm ??
              "@ai-sdk/openai-compatible"
            const name = iife(() => {
              if (model.name) return model.name
              if (model.id && model.id !== modelID) return modelID
              return existingModel?.name ?? modelID
            })
            const parsedModel: Model = {
              id: ModelID.make(modelID),
              api: {
                id: apiID,
                npm: apiNpm,
                url: model.provider?.api ?? provider?.api ?? existingModel?.api.url ?? modelsDev[providerID]?.api ?? "",
              },
              status: model.status ?? existingModel?.status ?? "active",
              name,
              providerID: ProviderID.make(providerID),
              capabilities: {
                temperature: model.temperature ?? existingModel?.capabilities.temperature ?? false,
                reasoning: model.reasoning ?? existingModel?.capabilities.reasoning ?? false,
                attachment: model.attachment ?? existingModel?.capabilities.attachment ?? false,
                toolcall: model.tool_call ?? existingModel?.capabilities.toolcall ?? true,
                input: {
                  text: hasModality(model, "input", "text") ?? existingModel?.capabilities.input.text ?? true,
                  audio: hasModality(model, "input", "audio") ?? existingModel?.capabilities.input.audio ?? false,
                  image: hasModality(model, "input", "image") ?? existingModel?.capabilities.input.image ?? false,
                  video: hasModality(model, "input", "video") ?? existingModel?.capabilities.input.video ?? false,
                  pdf: hasModality(model, "input", "pdf") ?? existingModel?.capabilities.input.pdf ?? false,
                },
                output: {
                  text: hasModality(model, "output", "text") ?? existingModel?.capabilities.output.text ?? true,
                  audio: hasModality(model, "output", "audio") ?? existingModel?.capabilities.output.audio ?? false,
                  image: hasModality(model, "output", "image") ?? existingModel?.capabilities.output.image ?? false,
                  video: hasModality(model, "output", "video") ?? existingModel?.capabilities.output.video ?? false,
                  pdf: hasModality(model, "output", "pdf") ?? existingModel?.capabilities.output.pdf ?? false,
                },
                interleaved:
                  model.interleaved ??
                  existingModel?.capabilities.interleaved ??
                  (!existingModel && apiNpm === "@ai-sdk/openai-compatible" && apiID.includes("deepseek")
                    ? { field: "reasoning_content" }
                    : false),
              },
              cost: {
                input: model?.cost?.input ?? existingModel?.cost?.input ?? 0,
                output: model?.cost?.output ?? existingModel?.cost?.output ?? 0,
                cache: {
                  read: model?.cost?.cache_read ?? existingModel?.cost?.cache.read ?? 0,
                  write: model?.cost?.cache_write ?? existingModel?.cost?.cache.write ?? 0,
                },
              },
              options: mergeDeep(existingModel?.options ?? {}, model.options ?? {}),
              limit: {
                context: model.limit?.context ?? existingModel?.limit?.context ?? 0,
                input: model.limit?.input ?? existingModel?.limit?.input,
                output: model.limit?.output ?? existingModel?.limit?.output ?? 0,
              },
              headers: mergeDeep(existingModel?.headers ?? {}, model.headers ?? {}),
              family: model.family ?? existingModel?.family ?? "",
              release_date: model.release_date ?? existingModel?.release_date ?? "",
              variants: {},
            }
            const merged = mergeDeep(ProviderTransform.variants(parsedModel), model.variants ?? {})
            parsedModel.variants = mapValues(
              pickBy(merged, (v) => !v.disabled),
              (v) => omit(v, ["disabled"]),
            )
            parsed.models[modelID] = parsedModel
          }
          database[providerID] = parsed
        }

        // load env
        const envs = yield* env.all()
        for (const [id, provider] of Object.entries(database)) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          // 目录条目本身不代表我们支持这个供应商。只有这几类才认环境变量：我们自己
          // 写了 loader 的、自带 auth 插件的、用户在 config 里显式声明过的、以及
          // ENV_ONLY_PROVIDERS 里列出的常用厂商。
          const supported =
            loaderProviders.has(providerID) ||
            authPluginProviders.has(providerID) ||
            configuredProviders.has(providerID) ||
            ENV_ONLY_PROVIDER_IDS.has(providerID)
          if (!supported) continue
          const apiKey = provider.env.map((item) => envs[item]).find(Boolean)
          if (!apiKey) continue
          mergeProvider(providerID, {
            source: "env",
            key: provider.env.length === 1 ? apiKey : undefined,
          })
        }

        // load apikeys
        const auths = yield* auth.all().pipe(Effect.orDie)
        for (const [id, provider] of Object.entries(auths)) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          if (provider.type === "api") {
            mergeProvider(providerID, {
              source: "api",
              key: provider.key,
            })
          }
        }

        // 同一个供应商可以存多个 key（设置里「添加密钥」）。auth.all 只给第一个，
        // 这里额外收集完整列表，请求时轮询使用。
        const keyRing: Record<string, string[]> = {}
        for (const [id, entries] of Object.entries(yield* auth.allEntries().pipe(Effect.orDie))) {
          if (disabled.has(ProviderID.make(id))) continue
          const keys = entries.flatMap((entry) => {
            if (entry.type !== "api") return []
            const key = (entry as { key?: unknown }).key
            return typeof key === "string" && key.trim() ? [key.trim()] : []
          })
          if (keys.length > 1) keyRing[id] = keys
        }

        // plugin auth loader - database now has entries for config providers
        for (const plugin of plugins) {
          if (!plugin.auth) continue
          const providerID = ProviderID.make(plugin.auth.provider)
          if (disabled.has(providerID)) continue

          const stored = yield* auth.get(providerID).pipe(Effect.orDie)
          if (!stored) continue
          if (!plugin.auth.loader) continue

          const options = yield* Effect.promise(() =>
            plugin.auth!.loader!(
              () => bridge.promise(auth.get(providerID).pipe(Effect.orDie)) as any,
              toPublicInfo(database[plugin.auth!.provider]),
            ),
          )
          const opts = options ?? {}
          const patch: Partial<Info> = providers[providerID] ? { options: opts } : { source: "custom", options: opts }
          mergeProvider(providerID, patch)
        }

        for (const [id, fn] of Object.entries(loaders)) {
          const providerID = ProviderID.make(id)
          if (disabled.has(providerID)) continue
          const data = database[providerID]
          if (!data) {
            // builtin 在未配置网关地址时故意不注册(见 catalog.builtin),不算异常。
            if (id !== "builtin") log.error("Provider does not exist in model list " + providerID)
            continue
          }
          const result = yield* fn(data)
          if (result && (result.autoload || providers[providerID])) {
            if (result.getModel) modelLoaders[providerID] = result.getModel
            if (result.vars) varsLoaders[providerID] = result.vars
            if (result.discoverModels) discoveryLoaders[providerID] = result.discoverModels
            if (result.discoverPrune) discoveryPrune.add(providerID)
            const opts = result.options ?? {}
            // Replace mode (free-tier catalogs) must not drop models the user
            // declared in config; those are explicit choices, not catalog noise.
            const keep = result.replaceModels
              ? Object.fromEntries(Object.entries(data.models).filter(([modelID]) => configModels[id]?.has(modelID)))
              : {}
            const models = result.models ? { ...keep, ...result.models } : undefined
            const patch: Partial<Info> = providers[providerID]
              ? {
                  options: opts,
                  ...(models ? { models } : {}),
                }
              : {
                  source: "custom",
                  options: opts,
                  ...(models ? { models } : {}),
                }
            mergeProvider(providerID, patch, result.replaceModels === true)
          }
        }

        // load config - re-apply with updated data
        for (const [id, provider] of configProviders) {
          const providerID = ProviderID.make(id)
          const partial: Partial<Info> = { source: "config" }
          if (provider.env) partial.env = provider.env
          if (provider.name) partial.name = provider.name
          if (provider.options) partial.options = provider.options
          mergeProvider(providerID, partial)
        }

        // Plugin providers are first-class providers, not metadata-only registry entries.
        // Read the instance-scoped registry after auth/config have been applied so the
        // regular provider list, model lookup, and SDK path all see the same provider.
        const runtimeOption = yield* Effect.serviceOption(PluginRuntimeService.Service)
        if (Option.isSome(runtimeOption)) {
          const host = yield* runtimeOption.value.get
          for (const adapter of host.registries.providers?.list() ?? []) {
            const providerID = ProviderID.make(adapter.id)
            if (disabled.has(providerID)) continue

            const configured = providers[providerID]
            const stored = yield* auth.get(providerID).pipe(Effect.orDie)
            const envValues = yield* env.all()
            const apiKey =
              configured?.key ??
              (stored?.type === "api" ? stored.key : undefined) ??
              (adapter.auth?.type === "env"
                ? adapter.auth.key?.map((key) => envValues[key]).find(Boolean)
                : undefined) ??
              ""
            const baseURL = adapter.options?.baseURL ?? ""
            let declared: Record<string, ModelInfo>
            const modelDeclaration = adapter.models
            if (typeof modelDeclaration === "function") {
              declared = yield* Effect.promise(() => modelDeclaration())
            } else {
              declared = modelDeclaration ?? {}
            }
            if (Object.keys(declared).length === 0 && adapter.discoverModels) {
              declared = yield* Effect.promise(() => adapter.discoverModels!({ apiKey, baseURL }))
            }

            const info = fromPluginProvider(adapter, declared)
            for (const [modelID, model] of Object.entries(info.models)) {
              if (adapter.transform?.headers) {
                model.headers = {
                  ...model.headers,
                  ...adapter.transform.headers({ modelID, apiKey }),
                }
              }
              if (adapter.transform?.params) {
                model.options = {
                  ...model.options,
                  ...adapter.transform.params({ modelID }),
                }
              }
            }
            if (Object.keys(info.models).length === 0) continue
            info.key = apiKey || undefined
            providers[providerID] = info
            modelLoaders[providerID] = async (sdk, modelID, options) => {
              const language = sdk.languageModel(modelID)
              return adapter.transform?.languageModel
                ? adapter.transform.languageModel(language, options ?? {})
                : language
            }
            if (adapter.sdk && typeof adapter.sdk !== "string") sdkFactories[providerID] = adapter.sdk.factory
            log.info("found plugin provider", { providerID, models: Object.keys(info.models).length })
          }
        }

        function routeModel(model: Model) {
          const id = model.providerID
          const config = cfg.provider?.[id]
          const custom = config && (config.apiProtocol || config.modelProtocols || config.npm === protocols.chat.npm)
          if (id !== "builtin" && !custom) return
          if (
            config?.models?.[model.id]?.provider?.npm &&
            (!config.modelProtocols?.[model.id] || config.modelProtocols[model.id] === "inherit")
          )
            return
          if (model.capabilities.output.image || model.capabilities.output.video || model.capabilities.output.audio)
            return
          const key = `${id}/${model.id}`
          const hint = id === "builtin" ? dep.gatewayProtocols.get(model.id) : undefined
          // Keep a working negotiated API through periodic catalog refreshes until the declaration changes.
          const previous = routes.get(key)
          if (previous && previous.hint === hint) return
          const route = resolveProtocol(config, model.id, config?.options?.baseURL ?? model.api.url, hint)
          if (model.api.npm !== route.npm) {
            languages.delete(key)
            model.api.npm = route.npm
            model.variants = mergeDeep(ProviderTransform.variants(model), config?.models?.[model.id]?.variants ?? {})
          }
          routes.set(key, { automatic: route.automatic, protocol: route.protocol, hint })
        }

        for (const provider of Object.values(providers)) {
          for (const model of Object.values(provider.models)) routeModel(model)
        }

        // 通用模型发现：各 loader 拉厂商 live /models（或本地实例），
        // 只补目录没有的模型；配置了 discoverPrune 的免费通道额外清理
        // 「目录有但 live 已下架」的条目（用户手动配置的模型受保护）。
        // 网络失败只记日志，不影响列表构建；失败标记驱动快速重试。
        let discoveryDegraded = false
        if (!process.env.NOVAWAY_DISABLE_MODEL_DISCOVERY) {
          yield* Effect.promise(async () => {
            await Promise.allSettled(
              Object.entries(discoveryLoaders).map(async ([id, loader]) => {
                const providerID = ProviderID.make(id)
                const target = providers[providerID]
                if (!target || !isProviderAllowed(providerID)) return
                try {
                  const snapshot = asDiscoverySnapshot(await loader())
                  const diff = applyDiscovery(target.models, snapshot.models, {
                    liveIDs: snapshot.liveIDs,
                    prune: discoveryPrune.has(providerID),
                    protectedIDs: configModels[id],
                    replaceExisting: snapshot.replaceExisting,
                  })
                  if (id === "builtin") {
                    for (const model of Object.values(target.models)) routeModel(model)
                  }
                  for (const modelID of diff.removed) {
                    log.info("discovery prune: catalog model missing from live list", {
                      providerID: id,
                      modelID,
                    })
                  }
                } catch (e) {
                  discoveryDegraded = true
                  log.warn("state discovery error", { id, error: e })
                }
              }),
            )
          })
        }

        // 周期重跑 live 发现：厂商把模型转付费或上新免费模型后，目录最长
        // 一个间隔内自动跟上；真有增删时广播 catalog.updated，让已连接的
        // 客户端重拉 provider/model 列表。fiber 挂在本目录状态的 scope 上，
        // 实例销毁或状态失效时随之中断。loader 闭包沿用 bootstrap 时解析
        // 的 API key；换 key 会走实例重建，不在这里处理。
        // 注意：这里直接操作 init 局部的可变对象（State 里存的就是它们），
        // 不经 InstanceState.get(state)，否则 state 的类型推断会成环。
        const refresh = Effect.fn("Provider.refreshDiscovery")(function* () {
          const entries = Object.entries(discoveryLoaders)
          if (entries.length === 0) return
          const changed = yield* Effect.promise(async () => {
            discoveryDegraded = false
            const added: string[] = []
            const removed: string[] = []
            await Promise.allSettled(
              entries.map(async ([id, loader]) => {
                const providerID = ProviderID.make(id)
                const target = providers[providerID]
                if (!target || !isProviderAllowed(providerID)) return
                try {
                  const snapshot = asDiscoverySnapshot(await loader())
                  const allowed = Object.fromEntries(
                    Object.entries(snapshot.models).filter(([modelID]) => configAllowsModel(id, modelID)),
                  )
                  const diff = applyDiscovery(target.models, allowed, {
                    liveIDs: snapshot.liveIDs,
                    prune: discoveryPrune.has(providerID),
                    protectedIDs: configModels[id],
                    replaceExisting: snapshot.replaceExisting,
                  })
                  if (id === "builtin") {
                    for (const model of Object.values(target.models)) routeModel(model)
                  }
                  for (const modelID of diff.added) added.push(`${id}/${modelID}`)
                  for (const modelID of diff.removed) removed.push(`${id}/${modelID}`)
                  // 厂商把免费模型清光时与 bootstrap 语义对齐：移除空 provider
                  if (Object.keys(target.models).length === 0) delete providers[providerID]
                } catch (e) {
                  discoveryDegraded = true
                  log.warn("discovery refresh error", { id, error: e })
                }
              }),
            )
            return { added, removed }
          })
          if (changed.added.length === 0 && changed.removed.length === 0) return
          log.info("discovery refresh applied catalog changes", changed)
          yield* Effect.sync(() =>
            GlobalBus.emit("event", {
              directory,
              project: ctx.project.id,
              workspace: WorkspaceContext.workspaceID,
              payload: { type: CatalogUpdated.type, properties: {} },
            }),
          )
        })

        if (!process.env.NOVAWAY_DISABLE_MODEL_DISCOVERY && Object.keys(discoveryLoaders).length > 0) {
          yield* Effect.gen(function* () {
            while (true) {
              yield* Effect.sleep(discoveryDegraded ? DISCOVERY_RETRY_INTERVAL : REFRESH_INTERVAL)
              yield* refresh()
            }
          }).pipe(Effect.ignore, Effect.forkScoped)
        }

        for (const [id, provider] of Object.entries(providers)) {
          const providerID = ProviderID.make(id)
          if (!isProviderAllowed(providerID)) {
            delete providers[providerID]
            continue
          }

          const configProvider = cfg.provider?.[providerID]

          for (const [modelID, model] of Object.entries(provider.models)) {
            model.api.id = model.api.id ?? model.id ?? modelID
            if (
              // These chat aliases are invalid for the special handling in the
              // built-in providers below, but custom providers may support them.
              (modelID === "gpt-5-chat-latest" &&
                (providerID === ProviderID.openai ||
                  providerID === ProviderID.githubCopilot ||
                  providerID === ProviderID.openrouter)) ||
              (providerID === ProviderID.openrouter && modelID === "openai/gpt-5-chat")
            )
              delete provider.models[modelID]
            if (model.status === "alpha" && !runtimeFlags.enableExperimentalModels) delete provider.models[modelID]
            if (model.status === "deprecated") delete provider.models[modelID]
            if (
              (configProvider?.blacklist && configProvider.blacklist.includes(modelID)) ||
              (configProvider?.whitelist && !configProvider.whitelist.includes(modelID))
            )
              delete provider.models[modelID]

            if (!model.variants || Object.keys(model.variants).length === 0) {
              model.variants = mapValues(ProviderTransform.variants(model), (v) => v)
            }

            const configVariants = configProvider?.models?.[modelID]?.variants
            if (configVariants && model.variants) {
              const merged = mergeDeep(model.variants, configVariants)
              model.variants = mapValues(
                pickBy(merged, (v) => !v.disabled),
                (v) => omit(v, ["disabled"]),
              )
            }
          }

          if (Object.keys(provider.models).length === 0) {
            delete providers[providerID]
            continue
          }

          log.info("found", { providerID })
        }

        return {
          models: languages,
          routes,
          providers,
          catalog,
          sdk,
          sdkFactories,
          modelLoaders,
          varsLoaders,
          discoveryLoaders,
          discoveryPrune,
          allowed: isProviderAllowed,
          configModels,
          keyRing,
        }
      }),
    )

    const list = Effect.fn("Provider.list")(() => InstanceState.use(state, (s) => s.providers))

    async function resolveSDK(model: Model, s: State, envs: Record<string, string | undefined>) {
      try {
        using _ = log.time("getSDK", {
          providerID: model.providerID,
        })
        const provider = s.providers[model.providerID]
        const options = { ...provider.options }

        if (model.providerID === "google-vertex" && !model.api.npm.includes("@ai-sdk/openai-compatible")) {
          delete options.fetch
        }

        if (model.api.npm.includes("@ai-sdk/openai-compatible") && options["includeUsage"] !== false) {
          options["includeUsage"] = true
        }

        const baseURL = iife(() => {
          let url =
            typeof options["baseURL"] === "string" && options["baseURL"] !== "" ? options["baseURL"] : model.api.url
          if (!url) return

          const loader = s.varsLoaders[model.providerID]
          if (loader) {
            const vars = loader(options)
            for (const [key, value] of Object.entries(vars)) {
              const field = "${" + key + "}"
              url = url.replaceAll(field, value)
            }
          }

          url = url.replace(/\$\{([^}]+)\}/g, (item, key) => {
            const val = envs[String(key)]
            return val ?? item
          })
          return url
        })

        if (baseURL !== undefined)
          options["baseURL"] =
            s.routes.has(`${model.providerID}/${model.id}`) && endpointProtocol(baseURL)
              ? (resolveOpenAICompatibleEndpoint(baseURL)?.baseURL ?? baseURL)
              : baseURL
        if (options["apiKey"] === undefined && provider.key) options["apiKey"] = provider.key
        if (model.headers)
          options["headers"] = {
            ...options["headers"],
            ...model.headers,
          }

        const key = Hash.fast(
          JSON.stringify({
            providerID: model.providerID,
            npm: model.api.npm,
            options,
          }),
        )
        const existing = s.sdk.get(key)
        if (existing) return existing

        const customFetch = options["fetch"]
        const chunkTimeout = options["chunkTimeout"]
        delete options["chunkTimeout"]

        // 同一个供应商存了多个 key 时，每次请求换一个，分摊配额与限流。
        // 用户在 provider.options.headers 里手写了凭证头就尊重用户配置，不轮询。
        const keyRing = s.keyRing?.[model.providerID]
        const configuredHeaders = Object.keys((options["headers"] as Record<string, unknown> | undefined) ?? {})
        const explicitAuthHeader = configuredHeaders.some((name) =>
          /^(authorization|x-api-key|x-goog-api-key)$/i.test(name),
        )
        const ring = keyRing && keyRing.length > 1 && !explicitAuthHeader ? keyRing : undefined

        options["fetch"] = async (input: any, init?: BunFetchRequestInit) => {
          const fetchFn = customFetch ?? fetch
          const opts = init ?? {}
          if (ring) {
            const rotated = rotateAuthHeader(opts.headers, nextKey(model.providerID, ring))
            if (rotated) opts.headers = rotated
          }
          const chunkAbortCtl = typeof chunkTimeout === "number" && chunkTimeout > 0 ? new AbortController() : undefined
          const signals: AbortSignal[] = []

          if (opts.signal) signals.push(opts.signal)
          if (chunkAbortCtl) signals.push(chunkAbortCtl.signal)
          if (options["timeout"] !== undefined && options["timeout"] !== null && options["timeout"] !== false)
            signals.push(AbortSignal.timeout(options["timeout"]))

          const combined = signals.length === 0 ? null : signals.length === 1 ? signals[0] : AbortSignal.any(signals)
          if (combined) opts.signal = combined

          // Strip openai itemId metadata following what codex does
          if (
            (model.api.npm === "@ai-sdk/openai" || model.api.npm === "@ai-sdk/azure") &&
            opts.body &&
            opts.method === "POST"
          ) {
            const body = JSON.parse(opts.body as string)
            const keepIds = body.store === true
            if (!keepIds && Array.isArray(body.input)) {
              for (const item of body.input) {
                if ("id" in item) {
                  delete item.id
                }
              }
              opts.body = JSON.stringify(body)
            }
          }

          const res = await fetchFn(input, {
            ...opts,
            // @ts-ignore see here: https://github.com/oven-sh/bun/issues/16682
            timeout: false,
          })

          if (model.providerID === "builtin") {
            log.info("builtin gateway model request", {
              modelID: model.id,
              endpoint: safeEndpoint(input instanceof Request ? input.url : String(input)),
              status: res.status,
            })
          }

          if (!chunkAbortCtl) return res
          return wrapSSE(res, chunkTimeout, chunkAbortCtl)
        }

        const bundledLoader = BUNDLED_PROVIDERS[model.api.npm]
        if (bundledLoader) {
          log.info("using bundled provider", {
            providerID: model.providerID,
            pkg: model.api.npm,
          })
          const factory = await bundledLoader()
          const loaded = factory({
            name: model.providerID,
            ...options,
          })
          s.sdk.set(key, loaded)
          return loaded
        }

        let installedPath: string
        if (!model.api.npm.startsWith("file://")) {
          const item = await Npm.add(model.api.npm)
          if (!item.entrypoint) throw new Error(`Package ${model.api.npm} has no import entrypoint`)
          installedPath = item.entrypoint
        } else {
          log.info("loading local provider", { pkg: model.api.npm })
          installedPath = model.api.npm
        }

        // `installedPath` is a local entry path or an existing `file://` URL. Normalize
        // only path inputs so Node on Windows accepts the dynamic import.
        const importSpec = installedPath.startsWith("file://") ? installedPath : pathToFileURL(installedPath).href
        const mod = await import(importSpec)

        const factoryName = s.sdkFactories[model.providerID]
        const fn = mod[factoryName ?? Object.keys(mod).find((key) => key.startsWith("create"))!]
        if (typeof fn !== "function")
          throw new Error(`Provider package ${model.api.npm} has no factory ${factoryName ?? "create*"}`)
        const loaded: BundledSDK = fn({
          name: model.providerID,
          ...options,
        })
        s.sdk.set(key, loaded)
        return loaded
      } catch (e) {
        throw new InitError({ providerID: model.providerID, cause: e })
      }
    }

    const getProvider = Effect.fn("Provider.getProvider")((providerID: ProviderID) =>
      InstanceState.use(state, (s) => s.providers[providerID]),
    )

    const getModel = Effect.fn("Provider.getModel")(function* (providerID: ProviderID, modelID: ModelID) {
      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      if (!provider) {
        const catalogProvider = s.catalog[providerID]
        const suggestions = catalogProvider
          ? modelSuggestions(catalogProvider, modelID, runtimeFlags.enableExperimentalModels)
          : fuzzysort
              .go(providerID, Object.keys({ ...s.catalog, ...s.providers }), { limit: 3, threshold: -10000 })
              .map((m) => m.target)
        return yield* new ModelNotFoundError({ providerID, modelID, suggestions })
      }

      const info = provider.models[modelID]
      if (!info) {
        const current = modelSuggestions(provider, modelID, runtimeFlags.enableExperimentalModels)
        const suggestions = current.length
          ? current
          : modelSuggestions(s.catalog[providerID], modelID, runtimeFlags.enableExperimentalModels)
        return yield* new ModelNotFoundError({ providerID, modelID, suggestions })
      }
      return info
    })

    const getLanguage = Effect.fn("Provider.getLanguage")(function* (model: Model) {
      const s = yield* InstanceState.get(state)
      const envs = yield* env.all()
      const key = `${model.providerID}/${model.id}`
      if (s.models.has(key)) return s.models.get(key)!

      const provider = s.providers[model.providerID]
      return yield* EffectPromise.refineRejection(
        async () => {
          const sdk = await resolveSDK(model, s, envs)
          const route = s.routes.get(key)
          const language =
            s.modelLoaders[model.providerID] && !route
              ? await s.modelLoaders[model.providerID](sdk, model.api.id, {
                  ...provider.options,
                  ...model.options,
                })
              : sdk.languageModel(model.api.id)
          const result = route?.automatic
            ? adaptiveLanguage(
                language,
                route.protocol,
                async (next) => {
                  const target = { ...model, api: { ...model.api, npm: protocols[next].npm } }
                  const adapter = await resolveSDK(target, s, envs)
                  return adapter.languageModel(target.api.id)
                },
                (next) => {
                  if (s.models.get(key) !== result) return
                  model.api.npm = protocols[next].npm
                  route.protocol = next
                  log.info("model protocol selected", { key, protocol: next })
                },
              )
            : language
          s.models.set(key, result)
          return result
        },
        (cause) =>
          cause instanceof NoSuchModelError
            ? new ModelNotFoundError({ modelID: model.id, providerID: model.providerID, cause })
            : undefined,
      )
    })

    const closest = Effect.fn("Provider.closest")(function* (providerID: ProviderID, query: string[]) {
      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      if (!provider) return undefined
      for (const item of query) {
        for (const modelID of Object.keys(provider.models)) {
          if (modelID.includes(item)) return { providerID, modelID }
        }
      }
      return undefined
    })

    const getSmallModel = Effect.fn("Provider.getSmallModel")(function* (providerID: ProviderID) {
      const cfg = yield* config.get()

      if (cfg.small_model && cfg.small_model !== "builtin/auto") {
        const parsed = parseModel(cfg.small_model)
        return yield* getModel(parsed.providerID, parsed.modelID).pipe(
          Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined)),
        )
      }

      const s = yield* InstanceState.get(state)
      const provider = s.providers[providerID]
      if (!provider) return undefined

      let priority = [
        "claude-haiku-4-5",
        "claude-haiku-4.5",
        "3-5-haiku",
        "3.5-haiku",
        "gemini-3-flash",
        "gemini-2.5-flash",
        "gpt-5-nano",
      ]
      if (providerID.startsWith("novaway")) {
        priority = ["gpt-5-nano"]
      }
      if (providerID.startsWith("github-copilot")) {
        priority = ["gpt-5-mini", "claude-haiku-4.5", ...priority]
      }
      for (const item of priority) {
        if (providerID === ProviderID.amazonBedrock) {
          const crossRegionPrefixes = ["global.", "us.", "eu."]
          const candidates = Object.keys(provider.models).filter((m) => m.includes(item))

          const globalMatch = candidates.find((m) => m.startsWith("global."))
          if (globalMatch) return provider.models[globalMatch]

          const region = provider.options?.region
          if (region) {
            const regionPrefix = region.split("-")[0]
            if (regionPrefix === "us" || regionPrefix === "eu") {
              const regionalMatch = candidates.find((m) => m.startsWith(`${regionPrefix}.`))
              if (regionalMatch) return provider.models[regionalMatch]
            }
          }

          const unprefixed = candidates.find((m) => !crossRegionPrefixes.some((p) => m.startsWith(p)))
          if (unprefixed) return provider.models[unprefixed]
        } else {
          for (const model of Object.keys(provider.models)) {
            if (model.includes(item)) return provider.models[model]
          }
        }
      }

      return undefined
    })

    const defaultModel = Effect.fn("Provider.defaultModel")(function* () {
      const cfg = yield* config.get()
      // `builtin/auto` is no longer a valid default: the opaque model id makes
      // prompt selection and context budgeting guess. Only honour an explicit
      // concrete model.
      if (cfg.model && cfg.model !== "builtin/auto") return parseModel(cfg.model)

      const s = yield* InstanceState.get(state)
      const recent = yield* fs.readJson(path.join(Global.Path.state, "model.json")).pipe(
        Effect.map((x): { providerID: ProviderID; modelID: ModelID }[] => {
          if (!isRecord(x) || !Array.isArray(x.recent)) return []
          return x.recent.flatMap((item) => {
            if (!isRecord(item)) return []
            if (typeof item.providerID !== "string") return []
            if (typeof item.modelID !== "string") return []
            return [{ providerID: ProviderID.make(item.providerID), modelID: ModelID.make(item.modelID) }]
          })
        }),
        Effect.catch(() => Effect.succeed([] as { providerID: ProviderID; modelID: ModelID }[])),
      )
      for (const entry of recent) {
        if (entry.providerID === ProviderID.make("builtin") && entry.modelID === ModelID.make("auto")) continue
        const provider = s.providers[entry.providerID]
        if (!provider) continue
        if (!provider.models[entry.modelID]) continue
        return { providerID: entry.providerID, modelID: entry.modelID }
      }

      // Prefer a concrete model exposed by the builtin gateway (the gateway
      // can still route internally), but never the placeholder `auto` id.
      const builtinID = ProviderID.make("builtin")
      const builtinModel = Object.values(s.providers[builtinID]?.models ?? {})
        .filter((model) => model.id !== ModelID.make("auto"))
        .sort((a, b) => a.id.localeCompare(b.id))[0]
      if (builtinModel) return { providerID: builtinID, modelID: builtinModel.id }

      const providers = Object.values(s.providers).filter(
        (p) => !cfg.provider || Object.keys(cfg.provider).includes(p.id),
      )
      // Prefer any concrete model. `auto` is only a last resort when the
      // gateway exposes nothing else.
      const concrete = providers
        .flatMap((provider) =>
          sort(Object.values(provider.models))
            .filter((model) => !(provider.id === ProviderID.make("builtin") && model.id === ModelID.make("auto")))
            .slice(0, 1)
            .map((model) => ({ providerID: provider.id, modelID: model.id })),
        )
        .at(0)
      if (concrete) return concrete

      const provider = providers[0]
      if (!provider) throw new Error("no providers found")
      const [model] = sort(Object.values(provider.models))
      if (!model) throw new Error("no models found")
      return {
        providerID: provider.id,
        modelID: model.id,
      }
    })

    const reload = Effect.fn("Provider.reload")(function* () {
      yield* InstanceState.invalidate(state)
      yield* InstanceState.get(state)
    })

    return Service.of({ list, getProvider, getModel, getLanguage, closest, getSmallModel, defaultModel, reload })
  }),
)

export const defaultLayer = Layer.suspend(() =>
  layer.pipe(
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Env.defaultLayer),
    Layer.provide(Config.defaultLayer),
    Layer.provide(Auth.defaultLayer),
    Layer.provide(Plugin.defaultLayer),
    Layer.provide(ModelsDev.defaultLayer),
    Layer.provide(RuntimeFlags.defaultLayer),
  ),
)

const priority = ["gpt-5", "claude-sonnet-4", "big-pickle", "gemini-3-pro"]
export function sort<T extends { id: string }>(models: T[]) {
  return sortBy(
    models,
    [(model) => priority.findIndex((filter) => model.id.includes(filter)), "desc"],
    [(model) => (model.id.includes("latest") ? 0 : 1), "asc"],
    [(model) => model.id, "desc"],
  )
}

export function parseModel(model: string) {
  const [providerID, ...rest] = model.split("/")
  return {
    providerID: ProviderID.make(providerID),
    modelID: ModelID.make(rest.join("/")),
  }
}

export * as Provider from "./provider"
