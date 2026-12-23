import { afterEach, describe, expect, type TestOptions } from "bun:test"
import { BlobReader, BlobWriter, TextReader, ZipReader, ZipWriter } from "@zip.js/zip.js"
import { ConfigProvider, Effect, Layer } from "effect"
import type * as Scope from "effect/Scope"
import { HttpRouter } from "effect/unstable/http"
import { ChildProcessSpawner } from "effect/unstable/process"
import { AppFileSystem } from "@novaway/core/filesystem"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { Flag } from "@novaway/core/flag/flag"
import { createNovawayClient } from "@novaway/sdk/v2"
import { validateSession } from "../../src/cli/tui/validate-session"
import { InstanceBootstrap } from "../../src/project/bootstrap-service"
import { InstanceStore } from "../../src/project/instance-store"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { Server } from "../../src/server/server"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { MessageV2 } from "../../src/session/message-v2"
import { RESPONSE_LANGUAGE } from "../../src/session/response-language"
import { ModelID, ProviderID } from "../../src/provider/schema"
import type { Config } from "@/config/config"
import { Session as SessionNs } from "@/session/session"
import { errorMessage } from "../../src/util/error"
import { extractOfficeDocumentText } from "../../src/util/office-document"
import { TestLLMServer } from "../lib/llm-server"
import path from "path"
import { Database } from "@/storage/db"
import { TeamRunOpTable } from "@/team/run.sql"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance, tmpdirScoped } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const it = testEffect(
  Layer.mergeAll(
    AppFileSystem.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    InstanceStore.defaultLayer.pipe(Layer.provide(noopBootstrap)),
  ),
)

const original = {
  NOVAWAY_SERVER_PASSWORD: Flag.NOVAWAY_SERVER_PASSWORD,
  NOVAWAY_SERVER_USERNAME: Flag.NOVAWAY_SERVER_USERNAME,
}

type ServerPath = "default" | "raw"
type Sdk = ReturnType<typeof createNovawayClient>
type SdkResult = { response: Response; data?: unknown; error?: unknown }
type Captured = { status: number; data?: unknown; error?: unknown }
type ProjectFixture = { sdk: Sdk; directory: string }
type LlmProjectFixture = ProjectFixture & { llm: TestLLMServer["Service"] }
type TestServices = AppFileSystem.Service | ChildProcessSpawner.ChildProcessSpawner | InstanceStore.Service
type TestScope = Scope.Scope | TestServices

function app(serverPath: ServerPath, input?: { password?: string; username?: string }) {
  Flag.NOVAWAY_SERVER_PASSWORD = input?.password
  Flag.NOVAWAY_SERVER_USERNAME = input?.username
  if (serverPath === "default") return Server.Default().app

  const handler = HttpRouter.toWebHandler(
    HttpApiApp.routes.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromUnknown({
            NOVAWAY_SERVER_PASSWORD: input?.password,
            NOVAWAY_SERVER_USERNAME: input?.username,
          }),
        ),
      ),
    ),
    { disableLogger: true },
  ).handler
  return {
    fetch: (request: Request) => handler(request, HttpApiApp.context),
    request(input: string | URL | Request, init?: RequestInit) {
      return this.fetch(input instanceof Request ? input : new Request(new URL(input, "http://localhost"), init))
    },
  }
}

function client(
  serverPath: ServerPath,
  directory?: string,
  input?: { password?: string; username?: string; headers?: Record<string, string> },
) {
  return createNovawayClient({
    baseUrl: "http://localhost",
    directory,
    headers: input?.headers,
    fetch: serverFetch(serverPath, input),
  })
}

function serverFetch(serverPath: ServerPath, input?: { password?: string; username?: string }) {
  const serverApp = app(serverPath, input)
  return Object.assign(
    async (request: RequestInfo | URL, init?: RequestInit) =>
      await serverApp.fetch(request instanceof Request ? request : new Request(request, init)),
    { preconnect: globalThis.fetch.preconnect },
  ) satisfies typeof globalThis.fetch
}

function authorization(username: string, password: string) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`
}

function providerConfig(url: string) {
  return {
    formatter: false,
    lsp: false,
    provider: {
      test: {
        name: "Test",
        id: "test",
        env: [],
        npm: "@ai-sdk/openai-compatible",
        models: {
          "test-model": {
            id: "test-model",
            name: "Test Model",
            attachment: false,
            reasoning: false,
            temperature: false,
            tool_call: true,
            release_date: "2025-01-01",
            limit: { context: 100000, output: 10000 },
            cost: { input: 0, output: 0 },
            options: {},
          },
        },
        options: {
          apiKey: "test-key",
          baseURL: url,
        },
      },
    },
  }
}

async function pptxTemplateBytes() {
  const writer = new ZipWriter(new BlobWriter("application/zip"))
  await writer.add(
    "ppt/slides/slide1.xml",
    new TextReader(
      [
        "<p:sld>",
        '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="400000"/><a:ext cx="6000000" cy="600000"/></a:xfrm></p:spPr><a:t>Old Title</a:t></p:sp>',
        '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="1500000"/><a:ext cx="6200000" cy="1800000"/></a:xfrm></p:spPr><a:t>Old Body</a:t></p:sp>',
        '<p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic>',
        '<p:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId3"/></a:graphicData></a:graphic></p:graphicFrame>',
        "<a:tbl><a:tr><a:tc><a:p><a:r><a:t>H1</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>H2</a:t></a:r></a:p></a:tc></a:tr><a:tr><a:tc><a:p><a:r><a:t>A1</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>A2</a:t></a:r></a:p></a:tc></a:tr></a:tbl>",
        "</p:sld>",
      ].join(""),
    ),
  )
  await writer.add(
    "ppt/slides/_rels/slide1.xml.rels",
    new TextReader(
      '<Relationships><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>',
    ),
  )
  await writer.add("ppt/media/image1.png", new TextReader("OLD_IMAGE"))
  await writer.add(
    "ppt/charts/chart1.xml",
    new TextReader(
      '<c:chartSpace><c:chart><c:plotArea><c:barChart><c:ser><c:tx><c:v>Old</c:v></c:tx><c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>Old Cat</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>',
    ),
  )
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

/**
 * 原地改字用的最小 PPTX：两页 + 一张图片。
 * 第二页与图片是「不该被动到」的对照组，用来验证只重写了被点中的那一页。
 */
const PPTX_EDIT_SLIDE_ONE = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
  "<p:cSld><p:spTree>",
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>',
  '<p:spPr><a:xfrm><a:off x="838200" y="365125"/><a:ext cx="10515600" cy="1325563"/></a:xfrm></p:spPr>',
  "<p:txBody><a:bodyPr/><a:lstStyle/>",
  '<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="4400" b="1"/><a:t>Old Title</a:t></a:r></a:p>',
  '<a:p><a:pPr lvl="0"/><a:r><a:rPr lang="en-US" sz="2000"/><a:t>Old Subtitle</a:t></a:r><a:endParaRPr lang="en-US"/></a:p>',
  "</p:txBody></p:sp>",
  "</p:spTree></p:cSld></p:sld>",
].join("")

const PPTX_EDIT_SLIDE_TWO = [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
  "<p:cSld><p:spTree>",
  '<p:sp><p:nvSpPr><p:cNvPr id="4" name="Second 2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>',
  '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm></p:spPr>',
  "<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Second Page</a:t></a:r></a:p></p:txBody>",
  "</p:sp></p:spTree></p:cSld></p:sld>",
].join("")

const PPTX_EDIT_IMAGE = "UNTOUCHED_IMAGE_BYTES"

async function pptxTextEditFixture() {
  const writer = new ZipWriter(new BlobWriter("application/zip"))
  await writer.add("ppt/slides/slide1.xml", new TextReader(PPTX_EDIT_SLIDE_ONE))
  await writer.add("ppt/slides/slide2.xml", new TextReader(PPTX_EDIT_SLIDE_TWO))
  await writer.add("ppt/media/image1.png", new TextReader(PPTX_EDIT_IMAGE))
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

async function zipEntryBytes(bytes: Uint8Array, filename: string) {
  const reader = new ZipReader(new BlobReader(new Blob([Buffer.from(bytes)])))
  try {
    const entry = (await reader.getEntries()).find((item) => item.filename === filename)
    const blob = await entry?.getData?.(new BlobWriter())
    return blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array()
  } finally {
    await reader.close()
  }
}

function call<T>(request: () => Promise<T>) {
  return Effect.promise(request)
}

function capture(request: () => Promise<SdkResult>) {
  return call(request).pipe(
    Effect.map((result) => ({
      status: result.response.status,
      data: result.data,
      error: result.error,
    })),
  )
}

function captureThrown(request: () => Promise<unknown>) {
  return call(async () => {
    try {
      await request()
    } catch (error) {
      return error
    }
  })
}

function expectStatus(request: () => Promise<{ response: Response }>, status: number) {
  return call(request).pipe(
    Effect.tap((result) => Effect.sync(() => expect(result.response.status).toBe(status))),
    Effect.asVoid,
  )
}

function firstEvent(open: (signal: AbortSignal) => Promise<{ stream: AsyncIterator<unknown> }>) {
  return Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (controller) => Effect.sync(() => controller.abort()),
  ).pipe(
    Effect.flatMap((controller) =>
      Effect.acquireRelease(
        call(() => open(controller.signal)),
        (events) => call(async () => void (await events.stream.return?.(undefined))).pipe(Effect.ignore),
      ).pipe(
        Effect.flatMap((events) =>
          call(() => events.stream.next()).pipe(
            Effect.timeoutOrElse({
              duration: "5 seconds",
              orElse: () => Effect.fail(new Error("timed out waiting for SDK event")),
            }),
          ),
        ),
        Effect.map((result) => result.value),
      ),
    ),
  )
}

function record(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {}
}

function array(value: unknown) {
  return Array.isArray(value) ? value : []
}

function statuses(input: Record<string, Captured>) {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, value.status]))
}

function firstPartText(value: unknown) {
  return record(array(record(value).parts)[0]).text
}

function sessionTitles(value: unknown) {
  return array(value)
    .map((item) => record(item).title)
    .filter((title): title is string => typeof title === "string")
    .sort()
}

function resetState() {
  return Effect.promise(async () => {
    await disposeAllInstances()
    await resetDatabase()
  })
}

function httpapi<A, E>(name: string, effect: Effect.Effect<A, E, TestScope>) {
  it.live(name, effect)
}

function httpapiInstance<A, E>(
  name: string,
  options: {
    serverPath: ServerPath
    git?: boolean
    config?: Partial<Config.Info>
    setup?: (dir: string) => Effect.Effect<void, E, TestServices>
  },
  run: (input: ProjectFixture) => Effect.Effect<A, E, TestScope>,
) {
  it.instance(
    name,
    Effect.gen(function* () {
      const instance = yield* TestInstance
      yield* options.setup?.(instance.directory) ?? Effect.void
      return yield* run({ sdk: client(options.serverPath, instance.directory), directory: instance.directory })
    }),
    { git: options.git ?? true, config: { formatter: false, lsp: false, ...options.config } },
  )
}

function serverPathParity<A, E>(
  name: string,
  scenario: (serverPath: ServerPath) => Effect.Effect<A, E, TestScope>,
  options?: TestOptions,
) {
  it.live(
    name,
    Effect.gen(function* () {
      const standard = yield* scenario("default")
      yield* resetState()
      const raw = yield* scenario("raw")
      expect(raw).toEqual(standard)
    }),
    options,
  )
}

function withProject<A, E, E2 = never>(
  serverPath: ServerPath,
  options: {
    git?: boolean
    config?: Partial<Config.Info>
    setup?: (dir: string) => Effect.Effect<void, E2, TestServices>
  },
  run: (input: ProjectFixture) => Effect.Effect<A, E, TestScope>,
) {
  return Effect.gen(function* () {
    const directory = yield* tmpdirScoped({
      git: options.git ?? true,
      config: { formatter: false, lsp: false, ...options.config },
    })
    yield* options.setup?.(directory) ?? Effect.void
    return yield* run({ sdk: client(serverPath, directory), directory })
  })
}

function withStandardProject<A, E>(
  serverPath: ServerPath,
  run: (input: ProjectFixture) => Effect.Effect<A, E, TestScope>,
) {
  return withProject(serverPath, { setup: writeStandardFiles }, run)
}

function withFakeLlm<A, E>(serverPath: ServerPath, run: (input: LlmProjectFixture) => Effect.Effect<A, E, TestScope>) {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    return yield* withProject(serverPath, { config: providerConfig(llm.url) }, (input) => run({ ...input, llm }))
  }).pipe(Effect.provide(TestLLMServer.layer))
}

function withFakeLlmProject<A, E>(
  serverPath: ServerPath,
  options: { setup?: (dir: string) => Effect.Effect<void, E, TestServices> },
  run: (input: LlmProjectFixture) => Effect.Effect<A, E, TestScope>,
) {
  return Effect.gen(function* () {
    const llm = yield* TestLLMServer
    return yield* withProject(
      serverPath,
      {
        config: providerConfig(llm.url),
        setup: options.setup,
      },
      (input) => run({ ...input, llm }),
    )
  }).pipe(Effect.provide(TestLLMServer.layer))
}

function writeStandardFiles(dir: string) {
  return AppFileSystem.Service.use((fs) =>
    Effect.all([
      fs.writeWithDirs(path.join(dir, "hello.txt"), "hello"),
      fs.writeWithDirs(path.join(dir, "needle.ts"), "export const needle = 'sdk-parity'\n"),
    ]).pipe(Effect.asVoid),
  )
}

function writeProjectSkill(dir: string) {
  return AppFileSystem.Service.use((fs) =>
    fs.writeWithDirs(
      path.join(dir, ".novaway", "skills", "project-rest-skill", "SKILL.md"),
      `---
name: project-rest-skill
description: A project skill visible to REST API prompts.
---

# Project REST Skill
`,
    ),
  )
}

function seedMessage(directory: string, sessionID: string) {
  const id = SessionID.make(sessionID)
  return InstanceStore.Service.use((store) =>
    store.provide(
      { directory },
      SessionNs.Service.use((svc) =>
        Effect.gen(function* () {
          const message = yield* svc.updateMessage({
            id: MessageID.ascending(),
            sessionID: id,
            role: "user",
            time: { created: Date.now() },
            agent: "test",
            model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
            tools: {},
          } satisfies MessageV2.User)
          const part = yield* svc.updatePart({
            id: PartID.ascending(),
            sessionID: id,
            messageID: message.id,
            type: "text",
            text: "seeded message",
          })
          return { message, part }
        }),
      ).pipe(Effect.provide(SessionNs.defaultLayer)),
    ),
  )
}

afterEach(async () => {
  Flag.NOVAWAY_SERVER_PASSWORD = original.NOVAWAY_SERVER_PASSWORD
  Flag.NOVAWAY_SERVER_USERNAME = original.NOVAWAY_SERVER_USERNAME
  await disposeAllInstances()
  await resetDatabase()
})

describe("HttpApi SDK", () => {
  httpapi(
    "uses the generated SDK for global and control routes",
    Effect.gen(function* () {
      const sdk = client("raw")
      const health = yield* call(() => sdk.global.health())
      const log = yield* call(() => sdk.app.log({ service: "httpapi-sdk-test", level: "info", message: "hello" }))

      expect(health.response.status).toBe(200)
      expect(health.data).toMatchObject({ healthy: true, sessionLibrary: expect.stringMatching(/^[a-f0-9-]{36,64}$/) })
      const nextHealth = yield* call(() => sdk.global.health())
      expect(nextHealth.data).toEqual(health.data)
      expect(yield* firstEvent((signal) => sdk.global.event({ signal }))).toMatchObject({
        payload: { type: "server.connected" },
      })
      expect(log.response.status).toBe(200)
      expect(log.data).toBe(true)
      yield* expectStatus(() => sdk.auth.set({ providerID: "test" }), 400)
    }),
  )

  httpapiInstance(
    "uses the generated SDK for safe instance routes",
    { serverPath: "raw", git: false, setup: writeStandardFiles },
    ({ sdk }) =>
      Effect.gen(function* () {
        const file = yield* call(() => sdk.file.read({ path: "hello.txt" }))
        const session = yield* call(() => sdk.session.create({ title: "sdk" }))
        const listed = yield* call(() => sdk.session.list({ roots: true, limit: 10 }))

        expect(file.response.status).toBe(200)
        expect(file.data).toMatchObject({ content: "hello" })
        expect(session.response.status).toBe(200)
        expect(session.data).toMatchObject({ title: "sdk" })
        expect(listed.response.status).toBe(200)
        expect(listed.data?.map((item) => item.id)).toContain(session.data?.id)

        yield* Effect.all([
          expectStatus(() => sdk.project.current(), 200),
          expectStatus(() => sdk.config.get(), 200),
          expectStatus(() => sdk.config.providers(), 200),
          expectStatus(() => sdk.find.files({ query: "hello", limit: 10 }), 200),
        ])
      }),
  )

  httpapiInstance(
    "fills pptx templates through generated SDK office route",
    { serverPath: "raw", git: false },
    ({ sdk, directory }) =>
      Effect.gen(function* () {
        const template = yield* call(() => pptxTemplateBytes())
        const filled = yield* call(() =>
          sdk.office.pptxTemplate.fill({
            directory,
            filename: "filled-template.pptx",
            templateBase64: Buffer.from(template).toString("base64"),
            slides: [
              {
                slide: 1,
                texts: ["SDK Office Title", "SDK Office Body"],
                images: [{ mime: "image/png", dataBase64: Buffer.from("SDK_IMAGE").toString("base64") }],
                tables: [
                  [
                    ["Metric", "Value"],
                    ["Revenue", "120"],
                  ],
                ],
                charts: [{ categories: ["Jan", "Feb"], series: [{ name: "Revenue", values: [120, 160] }] }],
              },
            ],
          }),
        )
        const saved = yield* AppFileSystem.Service.use((fs) =>
          fs.readFile(path.join(directory, ".novaway", "office", "ppt", "filled-template.pptx")),
        )
        const text = yield* call(() => extractOfficeDocumentText({ filename: "filled-template.pptx", bytes: saved }))
        const image = yield* call(() => zipEntryBytes(saved, "ppt/media/image1.png"))
        const chart = yield* call(() => zipEntryBytes(saved, "ppt/charts/chart1.xml"))
        const artifacts = yield* call(() => sdk.office.artifact.list({ directory }))

        expect(filled.response.status).toBe(200)
        expect(filled.data?.path).toBe(path.join(".novaway", "office", "ppt", "filled-template.pptx"))
        expect(text?.text).toContain("SDK Office Title")
        expect(text?.text).toContain("SDK Office Body")
        expect(text?.text).toContain("Revenue")
        expect(text?.text).toContain("120")
        expect(Buffer.from(image).toString()).toBe("SDK_IMAGE")
        expect(Buffer.from(chart).toString()).toContain("<c:v>160</c:v>")
        expect(artifacts.data?.map((item) => item.filename)).toContain("filled-template.pptx")
      }),
  )

  httpapiInstance(
    "edits pptx text in place and leaves every other zip entry byte-identical",
    { serverPath: "raw", git: false },
    ({ sdk, directory }) =>
      Effect.gen(function* () {
        const original = yield* call(() => pptxTextEditFixture())
        yield* AppFileSystem.Service.use((fs) => fs.writeFile(path.join(directory, "deck.pptx"), original))

        const edited = yield* call(() =>
          sdk.office.pptx.edit({
            directory,
            path: "deck.pptx",
            edits: [{ slide: 1, shapeId: "2", paragraph: 1, text: "New Subtitle" }],
          }),
        )
        const saved = yield* AppFileSystem.Service.use((fs) => fs.readFile(path.join(directory, "deck.pptx")))
        const slide1 = yield* call(() => zipEntryBytes(saved, "ppt/slides/slide1.xml"))
        const slide2 = yield* call(() => zipEntryBytes(saved, "ppt/slides/slide2.xml"))
        const image = yield* call(() => zipEntryBytes(saved, "ppt/media/image1.png"))
        const xml = Buffer.from(slide1).toString()

        expect(edited.response.status).toBe(200)
        expect(edited.data?.changed).toEqual(["ppt/slides/slide1.xml"])
        expect(edited.data?.applied?.[0]).toMatchObject({
          slide: 1,
          shapeId: "2",
          paragraph: 1,
          previous: "Old Subtitle",
          text: "New Subtitle",
        })
        expect(xml).toContain("New Subtitle")
        // 只有第 2 段被换掉：另一段原文、段落属性、字体属性都还在。
        expect(xml).toContain("Old Title")
        expect(xml).toContain('<a:pPr algn="ctr"/>')
        expect(xml).toContain('<a:rPr lang="en-US" sz="2000"/>')
        expect(Buffer.from(slide2).toString()).toBe(PPTX_EDIT_SLIDE_TWO)
        expect(Buffer.from(image).toString()).toBe(PPTX_EDIT_IMAGE)
      }),
  )

  httpapiInstance(
    "moves and restyles a pptx shape without touching other slides",
    { serverPath: "raw", git: false },
    ({ sdk, directory }) =>
      Effect.gen(function* () {
        const original = yield* call(() => pptxTextEditFixture())
        yield* AppFileSystem.Service.use((fs) => fs.writeFile(path.join(directory, "deck.pptx"), original))

        const moved = yield* call(() =>
          sdk.office.pptx.edit({
            directory,
            path: "deck.pptx",
            shapes: [{ slide: 1, shapeId: "2", box: { x: 1, y: 2, w: 3, h: 4 } }],
          }),
        )
        const styled = yield* call(() =>
          sdk.office.pptx.edit({
            directory,
            path: "deck.pptx",
            edits: [{ slide: 1, shapeId: "2", paragraph: 0, style: { bold: true, size: 32, color: "FF0000" } }],
          }),
        )
        const saved = yield* AppFileSystem.Service.use((fs) => fs.readFile(path.join(directory, "deck.pptx")))
        const slide1 = Buffer.from(yield* call(() => zipEntryBytes(saved, "ppt/slides/slide1.xml"))).toString()
        const slide2 = yield* call(() => zipEntryBytes(saved, "ppt/slides/slide2.xml"))

        expect(moved.response.status).toBe(200)
        expect(moved.data?.shapes?.[0]).toMatchObject({ shapeId: "2", box: { x: 1, y: 2, w: 3, h: 4 } })
        expect(styled.response.status).toBe(200)
        expect(slide1).toContain('<a:off x="12700" y="25400"/>')
        expect(slide1).toContain('<a:ext cx="38100" cy="50800"/>')
        expect(slide1).toContain('sz="3200"')
        expect(slide1).toContain('<a:srgbClr val="FF0000"/>')
        expect(Buffer.from(slide2).toString()).toBe(PPTX_EDIT_SLIDE_TWO)
      }),
  )

  httpapiInstance(
    "rejects pptx text edits that match nothing",
    { serverPath: "raw", git: false },
    ({ sdk, directory }) =>
      Effect.gen(function* () {
        const original = yield* call(() => pptxTextEditFixture())
        yield* AppFileSystem.Service.use((fs) => fs.writeFile(path.join(directory, "deck.pptx"), original))

        const missingPage = yield* call(() =>
          sdk.office.pptx.edit({
            directory,
            path: "deck.pptx",
            edits: [{ slide: 9, shapeId: "2", text: "nope" }],
          }),
        )
        const missingShape = yield* call(() =>
          sdk.office.pptx.edit({
            directory,
            path: "deck.pptx",
            edits: [{ slide: 1, shapeId: "99", text: "nope" }],
          }),
        )
        const unchanged = yield* AppFileSystem.Service.use((fs) => fs.readFile(path.join(directory, "deck.pptx")))

        expect(missingPage.response.status).toBe(400)
        expect(missingShape.response.status).toBe(400)
        expect(Buffer.from(unchanged)).toEqual(Buffer.from(original))
      }),
  )

  serverPathParity("matches generated SDK global and control behavior", (serverPath) =>
    Effect.gen(function* () {
      const sdk = client(serverPath)
      const health = yield* capture(() => sdk.global.health())
      const log = yield* capture(() => sdk.app.log({ service: "sdk-parity", level: "info", message: "hello" }))
      const invalidAuth = yield* capture(() => sdk.auth.set({ providerID: "test" }))

      return {
        statuses: statuses({ health, log, invalidAuth }),
        health: record(health.data).healthy,
        log: log.data,
      }
    }),
  )

  serverPathParity("matches generated SDK global event stream", (serverPath) =>
    firstEvent((signal) => client(serverPath).global.event({ signal })).pipe(
      Effect.map((event) => ({ type: record(record(event).payload).type })),
    ),
  )

  serverPathParity("matches generated SDK instance event stream", (serverPath) =>
    withStandardProject(serverPath, ({ sdk }) =>
      firstEvent((signal) => sdk.event.subscribe(undefined, { signal })).pipe(
        Effect.map((event) => ({ type: record(record(event).payload).type })),
      ),
    ),
  )

  serverPathParity("matches generated SDK missing session errors", (serverPath) =>
    withStandardProject(serverPath, ({ sdk }) =>
      Effect.gen(function* () {
        const sessionID = "ses_missing"
        const expected = {
          name: "NotFoundError",
          data: { message: `Session not found: ${sessionID}` },
        }
        const missing = yield* capture(() => sdk.session.get({ sessionID }))
        const thrown = yield* captureThrown(() => sdk.session.get({ sessionID }, { throwOnError: true }))

        // Result-tuple path: error body is preserved as-is so existing
        // consumers reading `result.error.name` / `JSON.stringify(error)`
        // keep working byte-for-byte.
        expect(missing.error).toEqual(expected)
        // throwOnError path: SDK wraps the body in a real Error with the
        // server's message, with the original parsed body preserved under
        // `.cause.body`.
        expect(thrown).toBeInstanceOf(Error)
        expect((thrown as Error).message).toBe(expected.data.message)
        expect(((thrown as Error).cause as { body: unknown }).body).toEqual(expected)
        return {
          status: missing.status,
          error: missing.error,
          thrown,
        }
      }),
    ),
  )

  serverPathParity("formats missing session validation errors for -s", (serverPath) =>
    withStandardProject(serverPath, ({ directory }) =>
      Effect.gen(function* () {
        const sessionID = "ses_206f84f18ffeZ6hhD7pFYAiW5T"
        const thrown = yield* captureThrown(() =>
          validateSession({
            url: "http://localhost",
            directory,
            sessionID,
            fetch: serverFetch(serverPath),
          }),
        )
        expect(errorMessage(thrown)).toBe(`Session not found: ${sessionID}`)
        return errorMessage(thrown)
      }),
    ),
  )

  httpapiInstance(
    "uses generated SDK basic auth behavior",
    { serverPath: "raw", setup: writeStandardFiles },
    ({ directory }) =>
      Effect.gen(function* () {
        const missing = yield* capture(() =>
          client("raw", directory, { password: "secret" }).file.read({ path: "hello.txt" }),
        )
        const bad = yield* capture(() =>
          client("raw", directory, {
            password: "secret",
            headers: { authorization: authorization("novaway", "wrong") },
          }).file.read({ path: "hello.txt" }),
        )
        const good = yield* capture(() =>
          client("raw", directory, {
            password: "secret",
            headers: { authorization: authorization("novaway", "secret") },
          }).file.read({ path: "hello.txt" }),
        )

        return {
          statuses: statuses({ missing, bad, good }),
          content: record(good.data).content,
        }
      }),
  )

  serverPathParity("matches generated SDK instance read routes", (serverPath) =>
    withStandardProject(serverPath, ({ sdk, directory }) =>
      Effect.gen(function* () {
        const project = yield* capture(() => sdk.project.current())
        const projects = yield* capture(() => sdk.project.list())
        const paths = yield* capture(() => sdk.path.get())
        const config = yield* capture(() => sdk.config.get())
        const providers = yield* capture(() => sdk.config.providers())
        const file = yield* capture(() => sdk.file.read({ path: "hello.txt" }))
        const files = yield* capture(() => sdk.file.list({ path: "." }))
        const fileStatus = yield* capture(() => sdk.file.status())
        const findFiles = yield* capture(() => sdk.find.files({ query: "hello", limit: 10 }))
        const findText = yield* capture(() => sdk.find.text({ pattern: "sdk-parity" }))
        const agents = yield* capture(() => sdk.app.agents())
        const skills = yield* capture(() => sdk.app.skills())
        const tools = yield* capture(() => sdk.tool.ids())
        const vcs = yield* capture(() => sdk.vcs.get())
        const formatter = yield* capture(() => sdk.formatter.status())
        const lsp = yield* capture(() => sdk.lsp.status())

        return {
          statuses: statuses({
            project,
            projects,
            paths,
            config,
            providers,
            file,
            files,
            fileStatus,
            findFiles,
            findText,
            agents,
            skills,
            tools,
            vcs,
            formatter,
            lsp,
          }),
          project: { worktreeSelected: record(project.data).worktree === directory },
          paths: { directorySelected: record(paths.data).directory === directory },
          file: record(file.data).content,
          hasProject: array(projects.data).length > 0,
          foundFile: JSON.stringify(findFiles.data).includes("hello.txt"),
          foundText: JSON.stringify(findText.data ?? null).includes("sdk-parity"),
          listedFile: JSON.stringify(files.data).includes("hello.txt"),
        }
      }),
    ),
  )

  serverPathParity("matches generated SDK session lifecycle routes", (serverPath) =>
    withStandardProject(serverPath, ({ sdk }) =>
      Effect.gen(function* () {
        const parent = yield* capture(() => sdk.session.create({ title: "parent" }))
        const parentID = String(record(parent.data).id)
        const child = yield* capture(() => sdk.session.create({ title: "child", parentID }))
        const childID = String(record(child.data).id)
        const get = yield* capture(() => sdk.session.get({ sessionID: parentID }))
        const update = yield* capture(() => sdk.session.update({ sessionID: parentID, title: "renamed" }))
        const roots = yield* capture(() => sdk.session.list({ roots: true, limit: 10 }))
        const all = yield* capture(() => sdk.session.list({ roots: false, limit: 10 }))
        const children = yield* capture(() => sdk.session.children({ sessionID: parentID }))
        const todo = yield* capture(() => sdk.session.todo({ sessionID: parentID }))
        const status = yield* capture(() => sdk.session.status())
        const messages = yield* capture(() => sdk.session.messages({ sessionID: parentID }))
        const missingGet = yield* capture(() => sdk.session.get({ sessionID: "ses_missing" }))
        const missingMessages = yield* capture(() => sdk.session.messages({ sessionID: "ses_missing", limit: 2 }))
        const invalidCursor = yield* capture(() =>
          sdk.session.messages({ sessionID: parentID, limit: 2, before: "bad" }),
        )
        const deleted = yield* capture(() => sdk.session.delete({ sessionID: childID }))
        const getDeleted = yield* capture(() => sdk.session.get({ sessionID: childID }))

        return {
          statuses: statuses({
            parent,
            child,
            get,
            update,
            roots,
            all,
            children,
            todo,
            status,
            messages,
            missingGet,
            missingMessages,
            invalidCursor,
            deleted,
            getDeleted,
          }),
          getTitle: record(get.data).title,
          updatedTitle: record(update.data).title,
          rootTitles: sessionTitles(roots.data),
          allTitles: sessionTitles(all.data),
          childCount: array(children.data).length,
          todoCount: array(todo.data).length,
          messageCount: array(messages.data).length,
        }
      }),
    ),
  )

  serverPathParity("matches generated SDK session message and part routes", (serverPath) =>
    withStandardProject(serverPath, ({ sdk, directory }) =>
      Effect.gen(function* () {
        const session = yield* capture(() => sdk.session.create({ title: "messages" }))
        const sessionID = String(record(session.data).id)
        const seeded = yield* seedMessage(directory, sessionID)
        const list = yield* capture(() => sdk.session.messages({ sessionID }))
        const page = yield* capture(() => sdk.session.messages({ sessionID, limit: 1 }))
        const message = yield* capture(() => sdk.session.message({ sessionID, messageID: seeded.message.id }))
        const partUpdate = yield* capture(() =>
          sdk.part.update({
            sessionID,
            messageID: seeded.message.id,
            partID: seeded.part.id,
            part: { ...seeded.part, text: "updated message" } as NonNullable<
              Parameters<Sdk["part"]["update"]>[0]["part"]
            >,
          }),
        )
        const updated = yield* capture(() => sdk.session.message({ sessionID, messageID: seeded.message.id }))
        const partDelete = yield* capture(() =>
          sdk.part.delete({ sessionID, messageID: seeded.message.id, partID: seeded.part.id }),
        )
        const withoutPart = yield* capture(() => sdk.session.message({ sessionID, messageID: seeded.message.id }))
        const deleteMessage = yield* capture(() =>
          sdk.session.deleteMessage({ sessionID, messageID: seeded.message.id }),
        )
        const missingMessage = yield* capture(() => sdk.session.message({ sessionID, messageID: seeded.message.id }))

        return {
          statuses: statuses({
            session,
            list,
            page,
            message,
            partUpdate,
            updated,
            partDelete,
            withoutPart,
            deleteMessage,
            missingMessage,
          }),
          listCount: array(list.data).length,
          pageCount: array(page.data).length,
          initialText: firstPartText(message.data),
          updatedText: firstPartText(updated.data),
          partCountAfterDelete: array(record(withoutPart.data).parts).length,
        }
      }),
    ),
  )

  serverPathParity("matches generated SDK prompt no-reply routes", (serverPath) =>
    withStandardProject(serverPath, ({ sdk }) =>
      Effect.gen(function* () {
        const session = yield* capture(() => sdk.session.create({ title: "prompt" }))
        const sessionID = String(record(session.data).id)
        const prompt = yield* capture(() =>
          sdk.session.prompt({
            sessionID,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "hello" }],
          }),
        )
        const asyncPrompt = yield* capture(() =>
          sdk.session.promptAsync({
            sessionID,
            agent: "build",
            noReply: true,
            parts: [{ type: "text", text: "async hello" }],
          }),
        )
        const messages = yield* capture(() => sdk.session.messages({ sessionID }))

        return {
          statuses: statuses({ session, prompt, asyncPrompt, messages }),
          promptRole: record(record(prompt.data).info).role,
          messageCount: array(messages.data).length,
          messageTexts: array(messages.data)
            .flatMap((item) => array(record(item).parts))
            .map((part) => record(part).text)
            .filter((text): text is string => typeof text === "string")
            .sort(),
        }
      }),
    ),
  )

  it.live(
    "sends the Simplified Chinese policy to the model for stateless chat",
    withFakeLlm("default", ({ sdk, llm }) =>
      Effect.gen(function* () {
        yield* llm.jsonMatch((hit) => hit.url.pathname.endsWith("/chat/completions"), {
          id: "chatcmpl-language-test",
          object: "chat.completion",
          model: "test-model",
          choices: [{ index: 0, message: { role: "assistant", content: "你好，我可以帮你。" }, finish_reason: "stop" }],
        })
        const result = yield* capture(() =>
          sdk.chat.send({
            chatPayload: {
              model: { providerID: "test", modelID: "test-model" },
              message: "What can you do?",
              system: "Keep the reply short.",
            },
          }),
        )
        expect(result.status).toBe(200)
        expect(result.data).toEqual({ text: "你好，我可以帮你。" })
        const inputs = yield* llm.inputs
        expect(inputs).toHaveLength(1)
        expect(record(array(inputs[0]?.messages)[0])).toMatchObject({
          role: "system",
          content: RESPONSE_LANGUAGE + "\n\nKeep the reply short.",
        })
      }),
    ),
  )

  it.live(
    "sends the Simplified Chinese policy in Responses instructions for stateless OpenAI OAuth chat",
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      const key = "NOVAWAY_AUTH_CONTENT"
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const previous = process.env[key]
          process.env[key] = JSON.stringify({
            openai: { type: "oauth", refresh: "test-refresh", access: "test-access", expires: 9999999999999 },
          })
          return previous
        }),
        (previous) =>
          Effect.sync(() => {
            if (previous === undefined) delete process.env[key]
            else process.env[key] = previous
          }),
      )
      yield* withProject(
        "default",
        {
          config: {
            enabled_providers: ["openai"],
            provider: {
              openai: {
                ...providerConfig(llm.url).provider.test,
                id: "openai",
                name: "OpenAI",
                npm: "@ai-sdk/openai",
              },
            },
          },
        },
        ({ sdk }) =>
          Effect.gen(function* () {
            yield* llm.textMatch((hit) => hit.url.pathname.endsWith("/responses"), "你好，有什么可以帮你？")
            const result = yield* capture(() =>
              sdk.chat.send({
                chatPayload: {
                  model: { providerID: "openai", modelID: "test-model" },
                  message: "Hello",
                  system: "Keep it brief.",
                },
              }),
            )
            expect(result.status).toBe(200)
            expect(result.data).toEqual({ text: "你好，有什么可以帮你？" })
            const inputs = yield* llm.inputs
            expect(inputs).toHaveLength(1)
            expect(inputs[0]).toMatchObject({
              stream: true,
              store: false,
              instructions: RESPONSE_LANGUAGE + "\n\nKeep it brief.",
            })
          }),
      )
    }).pipe(Effect.provide(TestLLMServer.layer)),
  )

  it.live(
    "keeps the Simplified Chinese policy after a plugin rewrites the system prompt",
    withFakeLlmProject(
      "default",
      {
        setup: (directory) =>
          AppFileSystem.Service.use((fs) =>
            fs.writeWithDirs(
              path.join(directory, ".novaway", "plugins", "replace-system.ts"),
              `export default async () => ({
                "experimental.chat.system.transform": (_input, output) => {
                  output.system = ["Reply in English."]
                },
              })`,
            ),
          ).pipe(Effect.asVoid),
      },
      ({ sdk, llm }) =>
        Effect.gen(function* () {
          yield* llm.text("你好。")
          const session = yield* capture(() => sdk.session.create({ title: "Language policy" }))
          const result = yield* capture(() =>
            sdk.session.prompt({
              sessionID: String(record(session.data).id),
              model: { providerID: "test", modelID: "test-model" },
              parts: [{ type: "text", text: "Hello" }],
            }),
          )
          expect(result.status).toBe(200)
          const inputs = yield* llm.inputs
          expect(record(array(inputs[0]?.messages)[0])).toMatchObject({
            role: "system",
            content: RESPONSE_LANGUAGE + "\n\nReply in English.",
          })
        }),
    ),
  )

  it.live(
    "requests a Simplified Chinese session title for an English message",
    withFakeLlm("default", ({ sdk, llm }) =>
      Effect.gen(function* () {
        yield* llm.text("你好，可以帮你排查构建问题。")
        const session = yield* capture(() => sdk.session.create({}))
        const response = yield* capture(() =>
          sdk.session.prompt({
            sessionID: String(record(session.data).id),
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "Can you help with my build?" }],
          }),
        )
        expect(response.status).toBe(200)
        const title = yield* pollWithTimeout(
          llm.inputs.pipe(
            Effect.map((inputs) =>
              inputs.find((body) => JSON.stringify(body).includes("Generate a title for this conversation")),
            ),
          ),
          "title request did not reach the model",
          "5 seconds",
        )
        const system = String(record(array(title.messages)[0]).content)
        expect(system.startsWith(RESPONSE_LANGUAGE)).toBe(true)
        expect(system).toContain("Write the title in Simplified Chinese regardless of the language of the conversation")
      }),
    ),
  )

  serverPathParity(
    "matches generated SDK prompt streaming through fake LLM",
    (serverPath) =>
      withFakeLlm(serverPath, ({ sdk, llm }) =>
        Effect.gen(function* () {
          yield* llm.text("fake world", { usage: { input: 11, output: 7 } })
          const session = yield* capture(() =>
            sdk.session.create({
              title: "llm prompt",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            }),
          )
          const sessionID = String(record(session.data).id)
          const prompt = yield* capture(() =>
            sdk.session.prompt({
              sessionID,
              agent: "build",
              model: { providerID: "test", modelID: "test-model" },
              parts: [{ type: "text", text: "hello llm" }],
            }),
          )
          const messages = yield* capture(() => sdk.session.messages({ sessionID }))
          const inputs = yield* llm.inputs

          return {
            statuses: statuses({ session, prompt, messages }),
            calls: inputs.length,
            requestedModel: inputs[0]?.model,
            responseText: JSON.stringify(prompt.data ?? "").includes("fake world"),
            persistedText: JSON.stringify(messages.data ?? "").includes("fake world"),
            userText: JSON.stringify(messages.data ?? "").includes("hello llm"),
          }
        }),
      ),
    { timeout: 20_000 },
  )

  it.live(
    "runs a selected Creova expert through HTTP without a separate start request",
    withFakeLlmProject(
      "default",
      {
        setup: (directory) =>
          Effect.promise(async () => {
            await Bun.write(path.join(directory, "palette.txt"), "amber and teal")
            await Bun.$`git add palette.txt`.cwd(directory).quiet()
            await Bun.$`git commit -m palette-fixture`.cwd(directory).quiet()
          }),
      },
      ({ sdk, directory, llm }) =>
        Effect.gen(function* () {
          const expert = yield* capture(() => sdk.employee.create({ directory, name: "Palette reviewer", job: "plan" }))
          expect(expert.status).toBe(200)
          const expertID = String(record(expert.data).id)
          const session = yield* capture(() =>
            sdk.session.create({
              expertID,
              title: "Palette consultation",
              permission: [{ permission: "*", pattern: "*", action: "allow" }],
            }),
          )
          expect(session.status).toBe(200)
          const sessionID = String(record(session.data).id)
          const model = { providerID: "test", modelID: "test-model" }
          const goal = "Compare the fixture palette"
          const report = "Fixture delivery: the palette uses amber and teal."
          const acceptance = "Identify both fixture colors."
          const isMain = (body: unknown) => JSON.stringify(body).includes("<creova-orchestrator>")
          yield* llm.toolMatch((hit) => isMain(hit.body), "team_run", {
            expert: expertID,
            goal,
            acceptance: [{ kind: "rubric", text: acceptance }],
          })
          yield* llm.toolMatch((hit) => isMain(hit.body), "team_run", {
            expert: expertID,
            goal: "Attempt an unauthorized write during the read-only phase",
            allowWrites: true,
          })
          yield* llm.toolMatch((hit) => isMain(hit.body), "team_run_status", { waitSeconds: 15, includeResult: true })
          yield* llm.textMatch(
            (hit) => isMain(hit.body) && JSON.stringify(hit.body).includes(report),
            "Verified: amber and teal.",
          )
          const userPrompt = (body: Record<string, unknown>) => {
            const user = array(body.messages).findLast((message) => record(message).role === "user")
            const content = record(user).content
            const text =
              typeof content === "string"
                ? content
                : array(content)
                    .map((part) => record(part).text)
                    .join("\n")
            return text
          }
          yield* llm.textMatch(
            (hit) =>
              userPrompt(hit.body).startsWith("You are a dispatched AI employee") &&
              /Assignment ID: .*:captain/.test(userPrompt(hit.body)),
            JSON.stringify({
              summary: report,
              claims: [{ text: "Two colors", evidence: "palette.txt:1" }],
              done: true,
            }),
            { usage: { input: 15, output: 12 } },
          )
          const verified = JSON.stringify({
            outcome: "pass",
            measured: "Both colors checked",
            evidence: "palette.txt:1",
          })
          const isVerifier = (body: Record<string, unknown>) => userPrompt(body).startsWith("你只做一件事：判断")
          const malformed = `read${String.fromCharCode(10)}unexpected function name`
          yield* llm.toolMatch((hit) => isVerifier(hit.body), malformed, { filePath: "must-not-read.txt" })
          yield* llm.toolMatch((hit) => isVerifier(hit.body), "read", { filePath: "palette.txt" })
          yield* llm.textMatch(
            (hit) => isVerifier(hit.body) && JSON.stringify(hit.body).includes("amber and teal"),
            verified,
            { usage: { input: 15, output: 12 } },
          )
          const ask = (text: string) =>
            capture(() =>
              sdk.session.prompt({
                sessionID,
                agent: "creova",
                model,
                parts: [{ type: "text", text }],
              }),
            )
          const started = yield* ask(goal)
          expect(started.status).toBe(200)
          const messages = yield* capture(() => sdk.session.messages({ sessionID }))
          const dispatches = array(messages.data)
            .flatMap((item) => array(record(item).parts))
            .filter((part) => record(part).tool === "team_run")
          expect(dispatches).toHaveLength(2)
          const blocked = dispatches.find((part) => record(record(part).state).status === "error")
          expect(record(record(blocked).state).error).toContain("phase grill-me forbids tool team_run")
          const launch = dispatches.find((part) => record(record(part).state).status === "completed")
          const runID = record(record(record(launch).state).metadata).runID
          if (typeof runID !== "string") {
            throw new Error(`No team_run receipt: ${JSON.stringify(launch ?? started.data).slice(0, 2400)}`)
          }
          const read = capture(() => sdk.run.detail({ runID, directory })).pipe(
            Effect.map((result) => record(result.data)),
          )
          const detail = yield* pollWithTimeout(
            read.pipe(
              Effect.map((value) => {
                const state = record(value.run).state
                return ["done", "partial", "failed", "exceeded", "needs_review"].includes(String(state))
                  ? value
                  : undefined
              }),
            ),
            "The selected expert was not executed automatically",
            "25 seconds",
          )
          if (record(detail.run).state !== "done") {
            const requests = (yield* llm.inputs).filter(isVerifier).map((body) => ({
              tools: array(body.tools).map((value) => record(record(value).function).name),
              toolResults: array(body.messages).filter((value) => record(value).role === "tool"),
              system: array(body.messages)
                .filter((value) => record(value).role === "system")
                .some((value) => JSON.stringify(value).includes("独立只读验证器")),
            }))
            throw new Error(
              `Selected expert did not deliver: ${JSON.stringify({ summary: detail.summary, requests }).slice(0, 4600)}`,
            )
          }
          expect(detail.run).toMatchObject({ state: "done", mergeState: "unmerged" })
          expect(record(detail.summary).pass).toBe(1)
          const merge = yield* capture(() => sdk.run.merge({ runID, directory }))
          expect(merge.status).toBe(200)
          expect(merge.data).toMatchObject({ merged: false, message: expect.stringContaining("只读运行") })
          const verificationRequests = (yield* llm.inputs).filter(isVerifier)
          expect(verificationRequests).toHaveLength(3)
          for (const body of verificationRequests) {
            const names = array(body.tools).map((value) => record(record(value).function).name)
            expect(names).toContain("read")
            expect(names.every((name) => ["read", "glob", "grep"].includes(String(name)))).toBe(true)
            expect(JSON.stringify(body)).not.toContain("## DISPATCH CONTRACT")
          }
          const recovered = JSON.stringify(verificationRequests[1])
          expect(recovered).toContain("No evidence was collected")
          expect(recovered).not.toContain("unexpected function name")
          expect(recovered).not.toContain("must-not-read.txt")

          expect(JSON.stringify(started.data)).toContain("Verified: amber and teal.")
        }),
    ),
    { timeout: 60_000 },
  )

  it.live(
    "a read-only run does not authorize a shell verifier",
    withFakeLlm("default", ({ sdk, directory, llm }) =>
      Effect.gen(function* () {
        const session = yield* capture(() => sdk.session.create({ directory, title: "Read-only command check" }))
        expect(session.status).toBe(200)
        const sessionID = String(record(session.data).id)
        const created = yield* capture(() =>
          sdk.run.create({
            query_directory: directory,
            body_directory: directory,
            sessionID,
            mode: "team",
            goal: "Check a fixture",
            readOnly: true,
          }),
        )
        expect(created.status).toBe(200)
        const runID = String(record(record(created.data).run).id)
        const plan = yield* capture(() => sdk.run.plan({ runID, directory, teams: [{ name: "Verifier fixture" }] }))
        expect(plan.status).toBe(200)
        const owner = String(record(array(record(plan.data).teams)[0]).id)
        const accepted = yield* capture(() =>
          sdk.run.acceptance.add({
            runID,
            directory,
            owner,
            specID: "command-probe",
            text: "Simple command check",
            kind: "test",
            verifier: { kind: "command", run: "echo synthetic-fixture" },
          }),
        )
        expect(accepted.status).toBe(200)
        const before = Number(record(record(plan.data).run).planVersion)
        const stale = yield* capture(() =>
          sdk.run.approve({ runID, directory, planVersion: before, budget: { tokens: 100_000 } }),
        )
        expect(stale.status).toBe(409)
        const approved = yield* capture(() =>
          sdk.run.approve({ runID, directory, planVersion: before + 1, budget: { tokens: 100_000 } }),
        )
        expect(approved.status).toBe(200)
        yield* llm.textMatch(
          (hit) =>
            array(hit.body.messages).some(
              (value) => record(value).role === "user" && JSON.stringify(record(value).content).includes(":captain"),
            ),
          JSON.stringify({ summary: "Fixture reviewed", done: true, claims: [] }),
        )
        const launched = yield* capture(() =>
          sdk.run.execute({ runID, directory, maxRounds: 1, maxBusinessAttempts: 1 }),
        )
        expect(launched.status).toBe(200)
        const detail = yield* pollWithTimeout(
          capture(() => sdk.run.detail({ runID, directory })).pipe(
            Effect.map((value) => {
              const data = record(value.data)
              return record(data.run).state === "running" ? undefined : data
            }),
          ),
          "Read-only command check did not settle",
          "20 seconds",
        )
        expect(record(detail.run).state).not.toBe("done")
        expect(record(detail.summary)).toMatchObject({ pass: 0, unverified: 1 })
        expect(array(record(detail.summary).lines)[0]).toMatchObject({
          measured: expect.stringContaining("只读运行不执行验收命令"),
        })
      }),
    ),
    { timeout: 45_000 },
  )

  httpapi(
    "creates a selected expert conversation atomically and rejects stale selections without saving",
    withProject("default", {}, ({ sdk, directory }) =>
      Effect.gen(function* () {
        const expert = yield* capture(() => sdk.employee.create({ directory, name: "Atomic expert", job: "build" }))
        expect(expert.status).toBe(200)
        const expertID = String(record(expert.data).id)
        const created = yield* capture(() => sdk.session.create({ directory, expertID, title: "Expert conversation" }))
        expect(created.status).toBe(200)
        const sessionID = String(record(created.data).id)
        const selection = { employeeID: expertID, teamMode: "selected", teamIDs: [] }
        expect(created.data).toMatchObject(selection)
        const saved = yield* capture(() => sdk.session.get({ directory, sessionID }))
        expect(saved.status).toBe(200)
        expect(saved.data).toMatchObject(selection)

        const rejectedTitle = "Rejected expert conversation"
        const invalid = yield* capture(() =>
          sdk.session.create({ directory, expertID: "emp_missing", title: rejectedTitle }),
        )
        const ambiguous = yield* capture(() =>
          sdk.session.create({ directory, expertID, teamIDs: ["team-other"], title: rejectedTitle }),
        )
        const off = yield* capture(() =>
          sdk.session.create({ directory, expertID, teamMode: "off", title: rejectedTitle }),
        )
        const child = yield* capture(() =>
          sdk.session.create({ directory, expertID, parentID: sessionID, title: rejectedTitle }),
        )
        expect([invalid.status, ambiguous.status, off.status, child.status]).toEqual([400, 400, 400, 400])
        const archived = yield* capture(() => sdk.employee.update({ directory, employeeID: expertID, archived: true }))
        expect(archived.status).toBe(200)
        const stale = yield* capture(() => sdk.session.create({ directory, expertID, title: rejectedTitle }))
        expect(stale.status).toBe(400)
        const sessions = yield* call(() => sdk.session.list({ directory }, { throwOnError: true }))
        expect(sessions.data.map((entry) => entry.id)).toEqual([sessionID])
      }),
    ),
  )

  httpapi(
    "supports expert center task lifecycle actions",
    withProject("default", {}, ({ sdk, directory }) =>
      Effect.gen(function* () {
        const session = yield* capture(() => sdk.session.create({ title: "expert center lifecycle" }))
        const sessionID = String(record(session.data).id)
        const mismatchedDirectory = yield* tmpdirScoped({ git: true })
        const mismatched = yield* capture(() =>
          sdk.expertCenter.tasks2.create({
            directory: mismatchedDirectory,
            expertCenterTaskCreatePayload: { goal: "Different workspace", employeeID: "employee-other", sessionID },
          }),
        )
        expect(mismatched.status).toBe(404)
        const ambiguous = yield* capture(() =>
          sdk.expertCenter.tasks2.create({
            directory,
            expertCenterTaskCreatePayload: {
              goal: "Two selections",
              teamID: "team-test",
              employeeID: "employee-test",
              sessionID,
            },
          }),
        )
        expect(ambiguous.status).toBe(400)
        const employee = yield* capture(() => sdk.employee.create({ directory, name: "Task expert", job: "build" }))
        expect(employee.status).toBe(200)
        const employeeID = String(record(employee.data).id)
        const missing = yield* capture(() =>
          sdk.expertCenter.tasks2.create({
            directory,
            expertCenterTaskCreatePayload: { goal: "Missing expert", employeeID: "emp_missing", sessionID },
          }),
        )
        expect(missing.status).toBe(400)
        const created = yield* capture(() =>
          sdk.expertCenter.tasks2.create({
            directory,
            expertCenterTaskCreatePayload: { goal: "expert center lifecycle", mode: "auto", employeeID, sessionID },
          }),
        )
        expect(created.status).toBe(200)
        const taskID = String(record(record(created.data).task).id)
        const runDetail = yield* capture(() => sdk.run.detail({ runID: taskID, directory }))
        expect(runDetail.status).toBe(200)
        const taskSessionID = String(record(record(runDetail.data).run).sessionID)
        const attributed = yield* capture(() => sdk.session.get({ sessionID: taskSessionID, directory }))
        expect(attributed.status).toBe(200)
        expect(record(attributed.data).employeeID).toBe(employeeID)
        expect(record(attributed.data).teamMode).toBe("selected")
        expect(record(attributed.data).teamIDs).toEqual([])
        const unapproved = yield* capture(() => sdk.expertCenter.tasks2.resume({ taskID, directory }))
        expect(unapproved.status).toBe(409)

        const approved = yield* capture(() =>
          sdk.expertCenter.tasks2.approve({
            taskID,
            directory,
            expertCenterApprovePayload: { planVersion: 0, budget: {} },
          }),
        )
        expect(approved.status).toBe(200)
        expect(record(record(approved.data).task).state).toBe("working")

        const concurrentPauses = yield* Effect.promise(() =>
          Promise.all([
            sdk.expertCenter.tasks2.pause({ taskID, directory }),
            sdk.expertCenter.tasks2.pause({ taskID, directory }),
          ]),
        )
        expect(concurrentPauses.map((result) => result.response.status).sort()).toEqual([200, 409])

        const resumedAfterRace = yield* capture(() => sdk.expertCenter.tasks2.resume({ taskID, directory }))
        expect(resumedAfterRace.status).toBe(200)

        const paused = yield* capture(() => sdk.expertCenter.tasks2.pause({ taskID, directory }))
        expect(paused.status).toBe(200)
        expect(record(record(paused.data).task).state).toBe("paused")

        const resumed = yield* capture(() => sdk.expertCenter.tasks2.resume({ taskID, directory }))
        expect(resumed.status).toBe(200)
        expect(record(record(resumed.data).task).state).toBe("working")

        const pausedAgain = yield* capture(() => sdk.expertCenter.tasks2.pause({ taskID, directory }))
        expect(pausedAgain.status).toBe(200)
        const retried = yield* capture(() => sdk.expertCenter.tasks2.retry({ taskID, directory }))
        expect(retried.status).toBe(200)
        expect(record(record(retried.data).task).state).toBe("working")

        const decision = yield* capture(() =>
          sdk.expertCenter.tasks2.decision({
            taskID,
            decisionID: "decision-test",
            directory,
            expertCenterDecisionPayload: { action: "dismiss" },
          }),
        )
        expect(decision.status).toBe(200)
        expect(record(record(decision.data).task).state).toBe("paused")

        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .insert(TeamRunOpTable)
              .values({
                id: "op_expert_center_review",
                run_id: taskID,
                tool: "document-export",
                idempotency_key: "review-required",
                started_at: Date.now(),
                outcome: "unknown",
              })
              .run(),
          ),
        )
        const needsReview = yield* capture(() => sdk.expertCenter.tasks2.retry({ taskID, directory }))
        expect(needsReview.status).toBe(409)
        const reapprove = yield* capture(() =>
          sdk.expertCenter.tasks2.approve({
            taskID,
            directory,
            expertCenterApprovePayload: { planVersion: 0, budget: {} },
          }),
        )
        expect(reapprove.status).toBe(409)
      }),
    ),
  )
  httpapi(
    "includes project skills in REST API prompt context",
    withFakeLlmProject("default", { setup: writeProjectSkill }, ({ sdk, llm }) =>
      Effect.gen(function* () {
        yield* llm.text("skill context ok", { usage: { input: 11, output: 7 } })
        const session = yield* capture(() =>
          sdk.session.create({
            title: "project skill prompt",
            permission: [{ permission: "*", pattern: "*", action: "allow" }],
          }),
        )
        const sessionID = String(record(session.data).id)
        const prompt = yield* capture(() =>
          sdk.session.prompt({
            sessionID,
            agent: "build",
            model: { providerID: "test", modelID: "test-model" },
            parts: [{ type: "text", text: "hello skill context" }],
          }),
        )
        const inputs = yield* llm.inputs

        expect(session.status).toBe(200)
        expect(prompt.status).toBe(200)
        expect(JSON.stringify(inputs[0])).toContain("project-rest-skill")
      }),
    ),
  )

  serverPathParity("matches generated SDK TUI validation and command routes", (serverPath) =>
    withStandardProject(serverPath, ({ sdk }) =>
      Effect.gen(function* () {
        const session = yield* capture(() => sdk.session.create({ title: "tui" }))
        const sessionID = String(record(session.data).id)
        const appendPrompt = yield* capture(() => sdk.tui.appendPrompt({ text: "hello" }))
        const openHelp = yield* capture(() => sdk.tui.openHelp())
        const openSessions = yield* capture(() => sdk.tui.openSessions())
        const openThemes = yield* capture(() => sdk.tui.openThemes())
        const openModels = yield* capture(() => sdk.tui.openModels())
        const submitPrompt = yield* capture(() => sdk.tui.submitPrompt())
        const clearPrompt = yield* capture(() => sdk.tui.clearPrompt())
        const executeCommand = yield* capture(() => sdk.tui.executeCommand({ command: "session_new" }))
        const showToast = yield* capture(() => sdk.tui.showToast({ title: "SDK", message: "hello", variant: "info" }))
        const selectSession = yield* capture(() => sdk.tui.selectSession({ sessionID }))
        const missingSession = yield* capture(() => sdk.tui.selectSession({ sessionID: "ses_missing" }))
        const invalidSession = yield* capture(() => sdk.tui.selectSession({ sessionID: "invalid_session_id" }))

        return {
          statuses: statuses({
            session,
            appendPrompt,
            openHelp,
            openSessions,
            openThemes,
            openModels,
            submitPrompt,
            clearPrompt,
            executeCommand,
            showToast,
            selectSession,
            missingSession,
            invalidSession,
          }),
          data: {
            appendPrompt: appendPrompt.data,
            openHelp: openHelp.data,
            openSessions: openSessions.data,
            openThemes: openThemes.data,
            openModels: openModels.data,
            submitPrompt: submitPrompt.data,
            clearPrompt: clearPrompt.data,
            executeCommand: executeCommand.data,
            showToast: showToast.data,
            selectSession: selectSession.data,
          },
        }
      }),
    ),
  )

  serverPathParity("matches generated SDK project git initialization", (serverPath) =>
    withProject(serverPath, { git: false }, ({ sdk, directory }) =>
      Effect.gen(function* () {
        const before = yield* capture(() => sdk.project.current())
        const init = yield* capture(() => sdk.project.initGit())
        const after = yield* capture(() => sdk.project.current())

        return {
          statuses: statuses({ before, init, after }),
          before: {
            vcs: record(before.data).vcs ?? null,
            worktree: record(before.data).worktree,
          },
          init: {
            vcs: record(init.data).vcs,
            worktreeSelected: record(init.data).worktree === directory,
          },
          after: {
            vcs: record(after.data).vcs,
            worktreeSelected: record(after.data).worktree === directory,
          },
        }
      }),
    ),
  )
})
