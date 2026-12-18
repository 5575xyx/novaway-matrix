import { lazy, Match, Show, Suspense, Switch } from "solid-js"
import { useLanguage } from "@/context/language"
import type { OfficeFilePreviewProps } from "@/pages/session/office-file-preview"

const OfficeFilePreview = lazy(() =>
  import("@/pages/session/office-file-preview").then((module) => ({ default: module.OfficeFilePreview })),
)
import { OfficePreviewFailureState } from "@/pages/session/office-preview-failure"
import { OfficeRibbonBar, OfficeRibbonProvider } from "@/pages/session/office-ribbon"
import { isImagePreviewPath, isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import { fileMediaPreviewSource, getFileMediaPreviewFormat } from "@/pages/session/file-preview-media"
export {
  FILE_MEDIA_PREVIEW_MAX_BYTES,
  fileMediaPreviewSource,
  getFileMediaPreviewFormat,
} from "@/pages/session/file-preview-media"
export type { FileMediaPreviewKind } from "@/pages/session/file-preview-media"

/** 预览分片下载期间的占位：与数据加载中的样式保持一致，避免出现空白跳变。 */
function OfficePreviewLoading(props: { label: string }) {
  return (
    <div class="nw-loading-lines" role="status" aria-label={props.label}>
      <i />
      <i />
      <i />
      <i />
      <i />
    </div>
  )
}

export function FilePreviewBinaryContent(props: {
  path: () => string | undefined
  loaded: () => boolean
  loading: () => boolean
  error: () => string | undefined
  onRetry?: () => void
  officeFailure: () => Parameters<typeof OfficePreviewFailureState>[0]["failure"] | undefined
  officeBase64: () => string | undefined
  imageBase64: () => string | undefined
  mediaUrl: () => string | undefined
  mediaFailure: () => string | undefined
  onMediaError?: () => void
  officePreviewProps: Omit<OfficeFilePreviewProps, "path" | "base64">
  editing: () => boolean
  loadingLabel: string
  imageKey?: object
  onSaveImage?: OfficeFilePreviewProps["onSaveImage"]
}) {
  const language = useLanguage()
  const showOffice = () => props.loaded() && !!props.path() && isOfficePreviewPath(props.path())
  const showImage = () => props.loaded() && !!props.path() && isImagePreviewPath(props.path())
  const media = () => getFileMediaPreviewFormat(props.path())
  const mediaUrl = () => fileMediaPreviewSource(props.mediaUrl())

  return (
    <Switch>
      <Match when={props.error() && !props.loading()}>
        <div class="nw-panel-state" role="alert">
          <span>{props.error()}</span>
          <Show when={props.onRetry}>
            <button type="button" class="nw-panel-action" onClick={() => props.onRetry?.()}>
              {language.t("run.action.retry")}
            </button>
          </Show>
        </div>
      </Match>
      <Match when={showImage() && props.imageBase64()}>
        <Suspense fallback={<OfficePreviewLoading label={props.loadingLabel} />}>
          <OfficeFilePreview
            path={props.path()!}
            base64={props.imageBase64()!}
            imageKey={props.imageKey}
            onSaveImage={props.onSaveImage}
          />
        </Suspense>
      </Match>
      <Match when={props.loaded() && media()}>
        <Switch>
          <Match when={props.mediaFailure()}>
            {(failure) => (
              <div class="p-3 text-12-regular text-critical-base" role="alert">
                {failure()}
              </div>
            )}
          </Match>
          <Match when={mediaUrl()}>
            {(url) => (
              <div class="flex h-full min-h-0 items-center justify-center overflow-auto bg-background p-6">
                {media()?.kind === "video" ? (
                  <video
                    controls
                    playsinline
                    preload="metadata"
                    class="max-h-full max-w-full rounded-lg"
                    src={url()}
                    onError={() => props.onMediaError?.()}
                  >
                    {language.t("session.files.mediaUnsupported")}
                  </video>
                ) : (
                  <audio
                    controls
                    preload="metadata"
                    class="w-full max-w-2xl"
                    src={url()}
                    onError={() => props.onMediaError?.()}
                  >
                    {language.t("session.files.mediaUnsupported")}
                  </audio>
                )}
              </div>
            )}
          </Match>
          <Match when={true}>
            <div class="p-3 text-12-regular text-foreground-subtle">{props.loadingLabel}...</div>
          </Match>
        </Switch>
      </Match>
      <Match when={showOffice()}>
        <Switch>
          <Match when={props.officeFailure()}>{(failure) => <OfficePreviewFailureState failure={failure()} />}</Match>
          <Match when={props.officeBase64()}>
            {(value) => (
              <OfficeRibbonProvider>
                <OfficeRibbonBar />
                <Suspense fallback={<OfficePreviewLoading label={props.loadingLabel} />}>
                  <OfficeFilePreview path={props.path()!} base64={value()} {...props.officePreviewProps} />
                </Suspense>
              </OfficeRibbonProvider>
            )}
          </Match>
          <Match when={true}>
            <OfficePreviewLoading label={props.loadingLabel} />
          </Match>
        </Switch>
      </Match>
      <Match when={props.loaded()}>
        <div class="flex h-full items-center justify-center px-6 text-12-regular text-foreground-subtle">
          {language.t("session.files.binaryContent")}
        </div>
      </Match>
      <Match when={props.loading()}>
        <OfficePreviewLoading label={props.loadingLabel} />
      </Match>
    </Switch>
  )
}
