import { useSessionIdentity } from "@/context/session-identity"
import { createResource, createSignal, For, lazy, Show, Suspense } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import { Dialog } from "@novaway/ui/dialog"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { showToast } from "@novaway/ui/toast"
import { useDialog } from "@novaway/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useOfficeAgent } from "@/pages/session/office-agent-context"
import {
  findSavedOfficeArtifact,
  officeArtifactKind,
  type OfficeArtifact,
  type OfficeSlide,
} from "@/pages/session/office-artifact"
import {
  isRealPptxTemplate,
  officePptTemplateDescription,
  officePptTemplateName,
} from "@/pages/session/office-ppt-template-catalog"
import { bytesToBase64 } from "@/pages/session/office-preview-utils"
import type { OfficePptTemplateChoice } from "@/pages/session/office-export"
import type { OfficeAssetContent } from "@/pages/session/office-ppt-template-fill"
import { createOfficeSlideRevisionPrompt } from "@/pages/session/office-slide-revise"

const PptxFilePreview = lazy(() =>
  import("@/pages/session/pptx-file-preview").then((module) => ({ default: module.PptxFilePreview })),
)
const OfficeSlideEditor = lazy(() =>
  import("@/pages/session/office-slide-editor").then((module) => ({ default: module.OfficeSlideEditor })),
)
const OfficeDataEditor = lazy(() =>
  import("@/pages/session/office-data-editor").then((module) => ({ default: module.OfficeDataEditor })),
)
const OfficeDesignEditor = lazy(() =>
  import("@/pages/session/office-design-editor").then((module) => ({ default: module.OfficeDesignEditor })),
)
const OfficeWebEditor = lazy(() =>
  import("@/pages/session/office-web-editor").then((module) => ({ default: module.OfficeWebEditor })),
)
const OfficePptTemplateGallery = lazy(() =>
  import("@/components/office-ppt-template-gallery").then((module) => ({ default: module.OfficePptTemplateGallery })),
)

function OfficeEditorLoading() {
  const language = useLanguage()
  return (
    <div role="status" class="p-4 text-12-regular text-foreground-subtle">
      {language.t("common.loading")}
    </div>
  )
}

export function OfficeArtifactActions(input: {
  artifact: OfficeArtifact
  agent?: string
  generatedAt?: number
  sessionID: () => string | undefined
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const sdk = useSDK()
  const globalSDK = useGlobalSDK()
  const platform = usePlatform()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const params = useSessionIdentity(useParams)
  const office = useOfficeAgent()
  const [savedPath, setSavedPath] = createSignal("")
  const [restoringVersion, setRestoringVersion] = createSignal<string>()
  const artifacts = useQuery(() => ({
    queryKey: ["office-artifacts", sdk.directory],
    queryFn: () =>
      globalSDK.client.office.artifact.list({ directory: sdk.directory }).then((result) => result.data ?? []),
    enabled: sdk.directory !== "global-chat" && typeof input.generatedAt === "number",
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  }))
  const kind = () => officeArtifactKind(input.artifact, input.agent)
  const expectedFilename = () => {
    const extension =
      input.artifact.slides.length > 0
        ? ".pptx"
        : kind() === "data"
          ? ".xlsx"
          : kind() === "web"
            ? ".html"
            : kind() === "design"
              ? ".png"
              : ".docx"
    return `${input.artifact.filename.replace(/\.md$/i, "")}${extension}`
  }
  const persistedArtifact = () =>
    findSavedOfficeArtifact({
      artifacts: artifacts.data,
      kind: kind() === "design" ? "design" : kind(),
      filename: expectedFilename(),
      generatedAt: input.generatedAt,
    })
  const displayedSavedPath = () => savedPath() || persistedArtifact()?.path
  const [quality] = createResource(kind, async (artifactKind) =>
    (await import("./office-quality")).evaluateOfficeArtifactQuality(input.artifact, artifactKind),
  )
  const deliverablePath = () => {
    const saved = displayedSavedPath()
    if (saved) return saved
    if (input.artifact.slides.length > 0) return "artifact.pptx"
    if (kind() === "data") return "artifact.xlsx"
    if (kind() === "web") return "artifact.html"
    if (kind() === "design") return input.artifact.filename.replace(/\.md$/i, "") + ".png"
    return "artifact.docx"
  }
  /** 副标题只说「交付物是什么」：以前那句「已识别 N 页 PPT 大纲，可预览、复制或导出 PPTX」
      把三个按钮的名字又念了一遍，信息量为零。 */
  const deliverableSummary = () => {
    if (input.artifact.slides.length > 0) return `PPTX · ${input.artifact.slides.length} 页`
    if (kind() === "data") return "XLSX 表格"
    if (kind() === "web") return "HTML 网页"
    if (kind() === "design") return "PNG 视觉设计稿"
    return "DOCX 文档"
  }
  const pptTemplate = () => office.pptTemplate()
  const setPptTemplate = (template: OfficePptTemplateChoice) => office.selectPptTemplate(template)
  async function officeExportFile(artifact: OfficeArtifact, template = pptTemplate()) {
    const artifactKind = officeArtifactKind(artifact, input.agent)
    if (artifactKind === "data") {
      const spreadsheet = await import("./office-spreadsheet")
      return {
        filename: artifact.filename.replace(/\.md$/i, "") + ".xlsx",
        mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        bytes: await spreadsheet.xlsxFromRows(spreadsheet.parseOfficeMarkdownTable(artifact.body)),
      }
    }
    if (artifactKind === "web") return (await import("./office-export")).createOfficeHtmlExportFile(artifact)
    if (template && isRealPptxTemplate(template))
      return createPptxTemplateExportFile(artifact, template, {
        includeAnimations: office.pptAnimationEnabled(),
        includeNarration: office.pptNarrationEnabled(),
        readAsset: readOfficeAssetForExport,
      })
    return (await import("./office-export")).createOfficeExportFile(artifact, { pptTemplate: template })
  }
  const onArtifactSaved = (path: string) => {
    setSavedPath(path)
    void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
  }
  const actionButton =
    "group inline-flex items-center gap-1.5 rounded-[8px] border border-border bg-background px-2.5 py-1.5 text-12-medium text-foreground-subtle shadow-none outline-none transition-all duration-150 hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:text-interactive-base hover:shadow-[0_8px_22px_color-mix(in_srgb,var(--surface-interactive-base)_12%,transparent)] active:translate-y-0 active:scale-[0.98] active:border-interactive-active/60 active:bg-surface-interactive-base/15 focus-visible:border-interactive-focus/60 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/20"
  const primaryActionButton =
    "group inline-flex items-center gap-1.5 rounded-[8px] border border-interactive-base/40 bg-surface-interactive-weak px-2.5 py-1.5 text-12-medium text-interactive-base shadow-none outline-none transition-all duration-150 hover:-translate-y-px hover:border-interactive-hover/60 hover:bg-surface-interactive-weak-hover hover:shadow-[0_8px_24px_color-mix(in_srgb,var(--surface-interactive-base)_16%,transparent)] active:translate-y-0 active:scale-[0.98] active:bg-surface-interactive-base/25 focus-visible:border-interactive-focus/70 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/25 disabled:cursor-not-allowed disabled:translate-y-0 disabled:scale-100 disabled:opacity-60 disabled:shadow-none"
  const saveCurrentArtifact = () => {
    if (kind() === "design") {
      openArtifactEditor()
      return
    }
    save.mutate()
  }
  const save = useMutation(() => ({
    mutationFn: async () => {
      const file = await officeExportFile(input.artifact)
      const result = await globalSDK.client.office.artifact.save({
        directory: sdk.directory,
        kind: kind() === "design" ? "ppt" : kind(),
        filename: file.filename,
        mime: file.mime,
        contentBase64: bytesToBase64(file.bytes),
      })
      return result.data
    },
    onSuccess: (result) => {
      setSavedPath(result?.path ?? "")
      void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
      showToast({ title: "办公文件已保存", description: result?.path ?? ".novaway/office" })
    },
    onError: () => showToast({ title: "保存失败", description: "当前办公产物无法写入项目文件夹。" }),
  }))

  const saveWorkflow = useMutation(() => ({
    mutationFn: async () => {
      const scene =
        kind() === "ppt"
          ? "office-ppt"
          : kind() === "data"
            ? "office-data"
            : kind() === "design"
              ? "office-design"
              : kind() === "web"
                ? "office-web"
                : "office-document"
      const result = await globalSDK.client.office.platform.workflow.create({
        title: input.artifact.title,
        scene,
        prompt: `继续处理并完善以下办公产物，按需生成最终交付文件：\n\n${input.artifact.body}`,
        connectors: [],
        browser: { enabled: false },
        sourceSessionId: input.sessionID(),
      })
      return result.data
    },
    onSuccess: (result) => {
      showToast({ title: "已存为工作流", description: result?.title ?? "可在办公平台中再次运行" })
    },
    onError: () => showToast({ title: "保存工作流失败", description: "当前会话无法沉淀为工作流。" }),
  }))

  const fillTemplate = useMutation(() => ({
    mutationFn: async (file: File) => {
      const {
        fillOfficePptxTemplate,
        officePptxFillPlanFromArtifact,
        officePptxFillPlanSummary,
        officePptxTemplateFillFilename,
      } = await import("./office-template-fill")
      const slides = officePptxFillPlanFromArtifact(input.artifact)
      const result = await fillOfficePptxTemplate({
        client: globalSDK.client,
        directory: sdk.directory,
        filename: officePptxTemplateFillFilename(input.artifact),
        templateBytes: new Uint8Array(await file.arrayBuffer()),
        slides,
      })
      return { data: result.data, summary: officePptxFillPlanSummary(slides) }
    },
    onSuccess: (result) => {
      setSavedPath(result.data?.path ?? "")
      void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
      openSavedOfficeArtifact(result.data?.path)
      showToast({
        title: "PPTX 模板已套用",
        description: `${result.summary} · ${result.data?.path ?? ".novaway/office/ppt"}`,
      })
    },
    onError: () => showToast({ title: "套用模板失败", description: "请选择有效的 PPTX 模板文件后重试。" }),
  }))

  function openSavedOfficeArtifact(relativePath: string | undefined) {
    if (!relativePath || !platform.openPath) return
    void platform.openPath(`${sdk.directory.replace(/[\\/]+$/, "")}/${relativePath}`).catch(() => undefined)
  }

  function selectPptxTemplateFile() {
    if (typeof document === "undefined") return
    const inputElement = document.createElement("input")
    inputElement.type = "file"
    inputElement.accept = ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
    inputElement.addEventListener("change", () => {
      const file = inputElement.files?.[0]
      if (file) fillTemplate.mutate(file)
    })
    inputElement.click()
  }

  /**
   * 模板画廊：封面图直接铺出来挑，而不是在 60 行纯文字里猜「Swiss Grid」长什么样。
   * 「AI 自定义」和「上传自己的 .pptx」也收在同一个入口里。
   */
  function openTemplateGallery() {
    dialog.show(() => (
      <Suspense fallback={<OfficeEditorLoading />}>
        <OfficePptTemplateGallery
          current={pptTemplate()}
          busy={fillTemplate.isPending}
          onSelect={(template) => {
            setPptTemplate(template)
            dialog.close()
          }}
          onCustom={() => {
            dialog.close()
            openCustomTemplateDialog()
          }}
          onUpload={() => {
            dialog.close()
            selectPptxTemplateFile()
          }}
        />
      </Suspense>
    ))
  }

  async function openCustomTemplateDialog() {
    const { openCustomPptTemplateDialog } = await import("./office-custom-template")
    openCustomPptTemplateDialog({
      office,
      dialog,
      title: input.artifact.title,
    })
  }

  function openArtifactEditor() {
    const kindValue = kind()
    if (kindValue === "data") {
      dialog.show(
        () => (
          <Dialog title="表格编辑" class="w-full max-w-4xl mx-auto">
            <Suspense fallback={<OfficeEditorLoading />}>
              <OfficeDataEditor artifact={input.artifact} onClose={() => dialog.close()} onSaved={onArtifactSaved} />
            </Suspense>
          </Dialog>
        ),
        () => dialog.close(),
      )
      return
    }
    if (kindValue === "design") {
      dialog.show(
        () => (
          <Dialog title="视觉设计画布" class="w-full max-w-4xl mx-auto">
            <Suspense fallback={<OfficeEditorLoading />}>
              <OfficeDesignEditor artifact={input.artifact} onClose={() => dialog.close()} onSaved={onArtifactSaved} />
            </Suspense>
          </Dialog>
        ),
        () => dialog.close(),
      )
      return
    }
    if (kindValue === "web") {
      dialog.show(
        () => (
          <Dialog title="网页看板预览" class="w-full max-w-5xl mx-auto">
            <Suspense fallback={<OfficeEditorLoading />}>
              <OfficeWebEditor artifact={input.artifact} onClose={() => dialog.close()} onSaved={onArtifactSaved} />
            </Suspense>
          </Dialog>
        ),
        () => dialog.close(),
      )
    }
  }

  function openArtifactHistory() {
    const path = displayedSavedPath()
    if (!path) {
      showToast({ title: "暂无可查看版本", description: "请先保存到项目后再查看历史版本。" })
      return
    }
    void globalSDK.client.office.platform.artifact.list().then(
      (result) => {
        const versions = (result.data ?? [])
          .filter((artifact) => artifact.path === path)
          .sort((a, b) => Number(b.version) - Number(a.version))
        dialog.show(
          () => (
            <Dialog title={`产物版本：${input.artifact.title}`} class="w-full max-w-[620px] mx-auto">
              <div class="flex flex-col gap-2 px-6 pb-5">
                <Show
                  when={versions.length > 0}
                  fallback={<div class="text-12-regular text-foreground-subtle">当前文件还没有可恢复的历史版本。</div>}
                >
                  <For each={versions}>
                    {(artifact) => (
                      <div class="flex items-center justify-between gap-3 rounded-[8px] border border-border bg-background p-3">
                        <div class="min-w-0">
                          <div class="text-12-medium text-foreground">v{artifact.version}</div>
                          <div class="mt-0.5 truncate text-11-regular text-foreground-subtle">{artifact.path}</div>
                        </div>
                        <button
                          type="button"
                          class="h-8 shrink-0 rounded-[7px] border border-border px-2.5 text-11-medium text-foreground-subtle hover:text-interactive-base"
                          disabled={restoringVersion() !== undefined}
                          onClick={() => restoreArtifactVersion(artifact.id)}
                        >
                          {restoringVersion() === artifact.id ? "恢复中…" : "恢复"}
                        </button>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </Dialog>
          ),
          () => dialog.close(),
        )
      },
      () => showToast({ title: "读取历史版本失败", description: "请检查连接后重试。" }),
    )
  }

  function restoreArtifactVersion(id: string) {
    if (restoringVersion()) return
    setRestoringVersion(id)
    void globalSDK.client.office.platform.artifact.restore({ id }).then(
      () => {
        setRestoringVersion(undefined)
        dialog.close()
        showToast({ title: "已恢复版本", description: "历史版本已复制回工作区。" })
      },
      () => {
        setRestoringVersion(undefined)
        showToast({ title: "恢复版本失败", description: "请检查连接后重试。" })
      },
    )
  }

  function copyOfficeArtifact(artifact: OfficeArtifact) {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard
    if (!clipboard?.writeText) {
      showToast({ title: "复制失败", description: "当前环境无法写入剪贴板。" })
      return
    }

    void clipboard.writeText(artifact.body).then(
      () => showToast({ title: "办公产物已复制", description: "已复制不含记忆与进化建议的 Markdown 正文。" }),
      () => showToast({ title: "复制失败", description: "当前环境无法写入剪贴板。" }),
    )
  }

  async function downloadOfficeArtifact(artifact: OfficeArtifact, pptTemplate?: OfficePptTemplateChoice) {
    const office = useOfficeAgent()
    if (typeof document === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
      showToast({ title: "导出失败", description: "当前环境无法创建办公文件。" })
      return
    }

    let file
    try {
      file = await officeExportFile(artifact, pptTemplate)
    } catch (error) {
      showToast({ title: "导出失败", description: error instanceof Error ? error.message : "模板填充失败。" })
      return
    }
    downloadOfficeFile(file)
  }

  function downloadOfficeHtmlArtifact(artifact: OfficeArtifact) {
    if (typeof document === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
      showToast({ title: "导出失败", description: "当前环境无法创建办公文件。" })
      return
    }

    void import("./office-export")
      .then((module) => module.createOfficeHtmlExportFile(artifact))
      .then(downloadOfficeFile, (error) =>
        showToast({ title: "导出失败", description: error instanceof Error ? error.message : "HTML 文件生成失败。" }),
      )
  }

  function downloadOfficeFile(file: { bytes: Uint8Array; filename: string; mime: string }) {
    const body = file.bytes.buffer.slice(
      file.bytes.byteOffset,
      file.bytes.byteOffset + file.bytes.byteLength,
    ) as ArrayBuffer
    const url = URL.createObjectURL(new Blob([body], { type: file.mime }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = file.filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    showToast({ title: "办公文件已导出", description: file.filename })
  }

  /**
   * 「预览页」= 真的把要交付的那份 PPTX 渲染出来看。
   *
   * 以前这里是把 slide.content 逐行铺成文字：标题一行、要点几行，14 页的稿子
   * 看起来像 14 张便利贴 —— 用户没法从中判断「这页排出来是什么样」。现在直接把
   * 导出用的 OOXML 交给 pptx 渲染引擎（与文件预览同一个引擎、同一份版面），
   * 看到的就是打开 .pptx 会看到的东西，左侧还能翻缩略图。
   *
   * 渲染失败（模板填充异常 / 引擎不支持某种形状）时退回文本网格，不把用户卡死。
   */
  async function previewOfficeSlides(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    let base64 = ""
    try {
      const file = await officeExportFile(artifact, template)
      base64 = bytesToBase64(file.bytes)
    } catch {
      base64 = ""
    }

    if (!base64) {
      previewOfficeSlidesAsText(artifact)
      return
    }

    void dialog.show(() => (
      <Dialog title={`PPT 预览：${artifact.title}`} class="w-full max-w-[1180px] mx-auto">
        <div class="flex min-h-0 flex-col gap-3 px-4 pb-4">
          <div class="h-[74vh] min-h-0">
            <Suspense
              fallback={
                <div class="flex h-full items-center justify-center text-12-regular text-foreground-subtle">
                  {language.t("common.loading")}
                </div>
              }
            >
              <PptxFilePreview base64={base64} />
            </Suspense>
          </div>
          <div class="flex items-center justify-end gap-2">
            <button
              type="button"
              class="rounded-[8px] border border-border bg-background px-3 py-2 text-12-medium text-foreground-subtle transition-colors hover:bg-surface hover:text-foreground"
              onClick={() => {
                dialog.close()
                editOfficeSlides(artifact)
              }}
            >
              逐页编辑
            </button>
          </div>
        </div>
      </Dialog>
    ))
  }

  function previewOfficeSlidesAsText(artifact: OfficeArtifact) {
    void dialog.show(() => (
      <Dialog title={`PPT 页级预览：${artifact.title}`} class="w-full max-w-[860px] mx-auto">
        <div class="max-h-[72vh] overflow-auto p-6 pt-0">
          <div class="grid gap-3 md:grid-cols-2">
            <For each={artifact.slides}>
              {(slide) => (
                <div class="rounded-[8px] border border-border bg-surface/70 p-4">
                  <div class="flex items-start justify-between gap-3 border-b border-border pb-3">
                    <div class="min-w-0">
                      <div class="text-11-medium text-interactive-base">第 {slide.index} 页</div>
                      <div class="mt-1 truncate text-15-medium text-foreground">{slide.title}</div>
                    </div>
                    <Icon name="layout-bottom" size="small" class="shrink-0 text-foreground-subtlest" />
                  </div>
                  <div class="mt-3 flex flex-col gap-1.5">
                    <For each={slidePreviewLines(slide)}>
                      {(line) => <div class="text-12-regular leading-relaxed text-foreground-subtle">{line}</div>}
                    </For>
                    <Show when={slidePreviewLines(slide).length === 0}>
                      <div class="text-12-regular text-foreground-subtle">
                        暂无页面正文，建议继续让 AI 补充页面文案。
                      </div>
                    </Show>
                  </div>
                </div>
              )}
            </For>
          </div>
        </div>
      </Dialog>
    ))
  }

  function editOfficeSlides(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    void dialog.show(() => (
      <Suspense fallback={<OfficeEditorLoading />}>
        <OfficeSlideEditor
          artifact={artifact}
          template={template}
          assets={office.launchConfig()?.assets ?? []}
          readAsset={readOfficeAssetForExport}
          onCopy={(next) => copyOfficeArtifact(next)}
          onExport={(next) => void downloadOfficeArtifact(next, template)}
          onSave={(next) => void saveEditedOfficeArtifact(next)}
          onRevise={(slide, mode) => requestOfficeSlideRevision(slide, mode)}
        />
      </Suspense>
    ))
  }

  async function createPptxTemplateExportFile(
    artifact: OfficeArtifact,
    template: OfficePptTemplateChoice,
    options: {
      includeAnimations?: boolean
      includeNarration?: boolean
      readAsset?: (path: string) => Promise<OfficeAssetContent>
    },
  ) {
    const { createOfficeExportFileFromPptxTemplate } = await import("./office-ppt-template-fill")
    return createOfficeExportFileFromPptxTemplate(artifact, template, options)
  }

  async function readOfficeAssetForExport(file: string) {
    const isXlsx = /\.xlsx?$/i.test(file)
    const isImage = /\.(png|jpe?g|webp|gif)$/i.test(file)
    const isAudio = /\.(mp3|wav|m4a|aac)$/i.test(file)
    const needsBase64 = isXlsx || isImage || isAudio
    const result = await sdk.client.file.read({
      path: file,
      ...(needsBase64 ? { encoding: "base64" as const } : {}),
    })
    const data = result.data
    if (needsBase64 && data && typeof (data as { content?: unknown }).content === "string") {
      return { content: (data as { content: string }).content, encoding: "base64" as const }
    }
    if (typeof data === "string") return data
    if (data && typeof (data as { content?: unknown }).content === "string")
      return (data as { content: string }).content
    throw new Error(`无法读取素材：${file}`)
  }

  function requestOfficeSlideRevision(slide: OfficeSlide, mode: "polish" | "regenerate") {
    const prompt = createOfficeSlideRevisionPrompt(slide, mode)
    dialog.close()
    navigate(`/${params.dir}/session/${input.sessionID() ?? ""}?prompt=${encodeURIComponent(prompt)}&submit=1`)
  }

  async function saveEditedOfficeArtifact(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    try {
      const file = await officeExportFile(artifact, template)
      const result = await globalSDK.client.office.artifact.save({
        directory: sdk.directory,
        kind: officeArtifactKind(artifact, undefined) === "design" ? "ppt" : officeArtifactKind(artifact, undefined),
        filename: file.filename,
        mime: file.mime,
        contentBase64: bytesToBase64(file.bytes),
      })
      setSavedPath(result.data?.path ?? "")
      void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
      showToast({ title: "修改已保存", description: result.data?.path ?? ".novaway/office" })
    } catch (error) {
      showToast({
        title: "保存修改失败",
        description: error instanceof Error ? error.message : "当前修改无法写入项目文件夹。",
      })
    }
  }

  function slidePreviewLines(slide: OfficeSlide) {
    return slide.content
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 8)
  }

  return (
    // 交付卡片只回答一个问题：「这份东西叫什么、下一步做什么」。
    // 以前这里还挂着「质量：可交付 · 结构完整，可以导出或保存」——那句永远为真的话
    // 不提供任何决策信息，只占掉标题的位置。质量检查本身没删：只有真的查出问题时
    // 才以一行琥珀色提醒出现（见下面的 review 分支）。
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-border bg-surface/60 px-3 py-2">
      <div class="flex min-w-0 items-center gap-2">
        <div class="grid size-7 shrink-0 place-items-center rounded-[8px] border border-border bg-background">
          <FileIcon node={{ path: deliverablePath(), type: "file" }} />
        </div>
        <div class="min-w-0">
          <div class="truncate text-12-medium text-foreground">{input.artifact.title}</div>
          <div class="truncate text-11-regular text-foreground-subtle">{deliverableSummary()} · 对话产物</div>
          <Show when={displayedSavedPath()}>
            {(path) => (
              <div class="truncate text-10-regular text-success-base" title={path()}>
                已保存到项目：{path()}
              </div>
            )}
          </Show>
          <Show when={quality()?.status === "review"}>
            <div class="mt-0.5 truncate text-10-regular text-warning-base" title={quality()?.summary}>
              质量提醒：{quality()?.summary}
            </div>
          </Show>
        </div>
      </div>
      <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
        <Show when={input.artifact.slides.length > 0}>
          <button
            type="button"
            class="group inline-flex min-w-[168px] items-center justify-between gap-2 rounded-[8px] border border-border bg-background px-2.5 py-1.5 text-12-medium text-foreground outline-none transition-colors hover:border-interactive-hover/45 hover:bg-surface-interactive-weak focus-visible:border-interactive-focus/60 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/20"
            title={officePptTemplateDescription(pptTemplate())}
            onClick={openTemplateGallery}
          >
            <span class="text-11-regular text-foreground-subtle">模板</span>
            <span class="min-w-0 flex-1 truncate text-left">{officePptTemplateName(pptTemplate())}</span>
            <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtlest" />
          </button>
        </Show>
        <Show when={input.artifact.slides.length > 0}>
          <button type="button" class={actionButton} onClick={() => void previewOfficeSlides(input.artifact)}>
            <Icon name="layout-bottom" size="small" class="transition-transform duration-150 group-hover:scale-110" />
            <span>预览页</span>
          </button>
        </Show>
        <button type="button" class={primaryActionButton} disabled={save.isPending} onClick={saveCurrentArtifact}>
          <Icon
            name={save.isPending ? "status" : kind() === "design" ? "pencil-line" : "check"}
            size="small"
            class="transition-transform duration-150 group-hover:scale-110"
          />
          <span>
            {save.isPending
              ? "保存中"
              : kind() === "design"
                ? "编辑并保存 PNG"
                : kind() === "data"
                  ? "保存 XLSX 到项目"
                  : kind() === "web"
                    ? "保存 HTML 到项目"
                    : "保存到项目"}
          </span>
        </button>
        {/* 次级操作收进「⋯」：以前这里并排十二个按钮，谁都突出不了，常用的
            「预览 / 保存」反而要在一排里找。现在主行只留这两三个，其余按用途分组收起来。 */}
        <DropdownMenu placement="bottom-end" gutter={6}>
          <DropdownMenu.Trigger as={IconButton} icon="dot-grid" variant="ghost" aria-label="更多操作" />
          <DropdownMenu.Portal>
            <DropdownMenu.Content style={{ "min-width": "224px" }}>
              <Show when={kind() !== "design"}>
                <DropdownMenu.Item onSelect={() => downloadOfficeArtifact(input.artifact, pptTemplate())}>
                  <Icon name="download" size="small" />
                  <DropdownMenu.ItemLabel>
                    {input.artifact.slides.length > 0
                      ? "导出 PPTX"
                      : kind() === "data"
                        ? "导出 XLSX"
                        : kind() === "web"
                          ? "导出 HTML"
                          : "导出 DOCX"}
                  </DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </Show>
              <Show when={input.artifact.slides.length === 0 && kind() !== "web" && kind() !== "design"}>
                <DropdownMenu.Item onSelect={() => downloadOfficeHtmlArtifact(input.artifact)}>
                  <Icon name="code-lines" size="small" />
                  <DropdownMenu.ItemLabel>导出 HTML</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </Show>
              <Show when={input.artifact.slides.length > 0}>
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => editOfficeSlides(input.artifact)}>
                  <Icon name="pencil-line" size="small" />
                  <DropdownMenu.ItemLabel>逐页编辑</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={fillTemplate.isPending} onSelect={selectPptxTemplateFile}>
                  <Icon name="layout-bottom" size="small" />
                  <DropdownMenu.ItemLabel>
                    {fillTemplate.isPending ? "套版中" : "套用 PPTX 模板"}
                  </DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => office.setPptAnimationEnabled(!office.pptAnimationEnabled())}>
                  <Icon name="sliders" size="small" />
                  <DropdownMenu.ItemLabel>动画：{office.pptAnimationEnabled() ? "开" : "关"}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => office.setPptNarrationEnabled(!office.pptNarrationEnabled())}>
                  <Icon name="bubble-5" size="small" />
                  <DropdownMenu.ItemLabel>旁白：{office.pptNarrationEnabled() ? "开" : "关"}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </Show>
              <Show when={kind() === "data" || kind() === "design" || kind() === "web"}>
                <DropdownMenu.Item onSelect={openArtifactEditor}>
                  <Icon name="edit-small-2" size="small" />
                  <DropdownMenu.ItemLabel>
                    {kind() === "data" ? "编辑表格" : kind() === "design" ? "编辑设计" : "预览网页"}
                  </DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </Show>
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => copyOfficeArtifact(input.artifact)}>
                <Icon name="copy" size="small" />
                <DropdownMenu.ItemLabel>复制产物</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={!displayedSavedPath()} onSelect={openArtifactHistory}>
                <Icon name="archive" size="small" />
                <DropdownMenu.ItemLabel>
                  {displayedSavedPath() ? "历史版本" : "历史版本（先保存）"}
                </DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
              <DropdownMenu.Item disabled={saveWorkflow.isPending} onSelect={() => saveWorkflow.mutate()}>
                <Icon name="branch" size="small" />
                <DropdownMenu.ItemLabel>{saveWorkflow.isPending ? "保存中" : "存为工作流"}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </div>
    </div>
  )
}
