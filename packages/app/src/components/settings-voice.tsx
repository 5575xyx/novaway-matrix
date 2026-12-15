import type { Config } from "@novaway/sdk/v2/client"
import { Button } from "@novaway/ui/button"
import { Select } from "@novaway/ui/select"
import { Switch } from "@novaway/ui/switch"
import { TextField } from "@novaway/ui/text-field"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from "solid-js"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { PromptVoiceDictation } from "./prompt-voice-dictation"
import { SettingsGroup, SettingsPage, SettingsRow } from "./settings-parts"
import { downloadVoiceModel, voiceModelReady, VOICE_MODELS, type VoiceModelDownloadStatus } from "./voice-models"
import { detectVoiceAcceleration, type VoiceAcceleration } from "./voice-capabilities"
import {
  clearVoiceSettingsStorage,
  readVoiceSettingsStorage,
  writeVoiceSettingsStorage,
} from "./voice-settings-storage"

const LANGUAGES = [
  { value: "zh-CN", label: "中文（普通话）" },
  { value: "en-US", label: "English (US)" },
  { value: "ja-JP", label: "日本語" },
  { value: "ko-KR", label: "한국어" },
] as const

type NativeVoiceModel = {
  id: string
  label: string
  family: string
  languages: readonly string[]
  sizeBytes: number
  fileName: string
  downloaded: boolean
  bytes: number
}

export const SettingsVoice: Component = () => {
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const [localVoiceConfig, setLocalVoiceConfig] = createSignal(readVoiceSettingsStorage())
  const config = createMemo(() => ({
    ...(globalSync.data.config as Config & { voice?: Record<string, unknown> }).voice,
    ...localVoiceConfig(),
  }))
  const [enabledOverride, setEnabledOverride] = createSignal<boolean>()
  const [saveError, setSaveError] = createSignal<string>()
  const enabled = createMemo(() => enabledOverride() ?? config().enabled === true)
  createEffect(() => {
    const override = enabledOverride()
    if (override !== undefined && config().enabled === override) setEnabledOverride(undefined)
  })
  const selectedLanguage = createMemo<string>(() => {
    const value = config().language
    return typeof value === "string" ? value : "zh-CN"
  })
  const mode = createMemo<"toggle" | "hold">(() => (config().mode === "hold" ? "hold" : "toggle"))
  const engine = createMemo<"browser" | "local">(() => (config().engine === "local" ? "local" : "browser"))
  const endpoint = createMemo(() =>
    typeof config().local_endpoint === "string" ? String(config().local_endpoint) : "",
  )
  const model = createMemo(() =>
    typeof config().local_model === "string"
      ? String(config().local_model)
      : endpoint().trim()
        ? "whisper-1"
        : "Xenova/whisper-tiny",
  )
  const update = (patch: Record<string, unknown>) => {
    const changingEnabled = typeof patch.enabled === "boolean"
    if (changingEnabled) {
      setEnabledOverride(patch.enabled as boolean)
      setSaveError(undefined)
    }
    const currentVoice = {
      ...config(),
      ...(enabledOverride() === undefined ? {} : { enabled: enabledOverride() }),
    }
    const nextVoice = { ...currentVoice, ...patch }
    setLocalVoiceConfig(nextVoice)
    writeVoiceSettingsStorage(nextVoice)
    const request = globalSync.updateConfig({ voice: nextVoice } as Config)
    let timer: number | undefined
    const timeout = new Promise<never>(
      (_, reject) => (timer = window.setTimeout(() => reject(new Error(language.t("settings.voice.timeout"))), 10_000)),
    )
    return Promise.race([request, timeout])
      .finally(() => window.clearTimeout(timer))
      .then((result) => {
        if (localVoiceConfig() !== nextVoice) return result
        setSaveError(undefined)
        clearVoiceSettingsStorage()
        setLocalVoiceConfig({})
        return result
      })
      .catch((cause) => {
        if (localVoiceConfig() !== nextVoice) return
        // Keep the local optimistic state so the user can still test the microphone
        // when the settings API is temporarily offline. The error remains visible
        // and the next successful config refresh will reconcile the persisted value.
        if (changingEnabled) setEnabledOverride(patch.enabled as boolean)
        setSaveError(cause instanceof Error ? cause.message : language.t("settings.voice.saveFailed"))
        return undefined
      })
  }
  const [downloads, setDownloads] = createSignal<Record<string, VoiceModelDownloadStatus>>({})
  const [nativeModels, setNativeModels] = createSignal<readonly NativeVoiceModel[]>([])
  const selectedModelLabel = () =>
    VOICE_MODELS.find((item) => item.id === model())?.label ??
    nativeModels().find((item) => item.id === model())?.label ??
    model()
  const [testTranscript, setTestTranscript] = createSignal("")
  const [acceleration, setAcceleration] = createSignal<VoiceAcceleration>("checking")
  onMount(() => {
    const removeDownloadProgressListener = window.api?.onNativeSpeechDownloadProgress?.((event) => {
      setDownloads((current) => ({
        ...current,
        [event.id]: {
          state: event.progress >= 100 ? "ready" : "downloading",
          type: "status",
          status: event.progress >= 100 ? "ready" : "downloading",
          progress: event.progress,
          device: "native-gpu",
        },
      }))
    })
    if (removeDownloadProgressListener) onCleanup(removeDownloadProgressListener)

    void (async () => {
      const nativeBackends = await window.api?.getNativeSpeechBackends?.().catch(() => undefined)
      if (nativeBackends?.some((backend) => backend.deviceType === "gpu")) {
        setAcceleration("native-gpu")
        return
      }
      setAcceleration(await detectVoiceAcceleration())
    })()
    const nativeModelsRequest = window.api?.getNativeSpeechModels?.()
    if (nativeModelsRequest) {
      void nativeModelsRequest.then((models) => {
        setNativeModels(models)
        setDownloads((current) => ({
          ...current,
          ...Object.fromEntries(
            models
              .filter((model) => model.downloaded)
              .map((model) => [model.id, { state: "ready", type: "status", status: "ready", device: "native-gpu" }]),
          ),
        }))
      })
    }
  })
  const modelStatus = (id: string): VoiceModelDownloadStatus =>
    downloads()[id] ?? { state: voiceModelReady(id) ? "ready" : "idle", type: "status", status: "idle" }
  const selectModel = (id: string) => update({ engine: "local", local_endpoint: undefined, local_model: id })
  const downloadModel = (id: string) => {
    if (voiceModelReady(id)) {
      selectModel(id)
      setDownloads((current) => ({
        ...current,
        [id]: { state: "ready", type: "status", status: "ready" },
      }))
      return
    }
    void downloadVoiceModel(id, (status) => setDownloads((current) => ({ ...current, [id]: status })))
      .then(() => selectModel(id))
      .catch(() => undefined)
  }
  const downloadNativeModel = (item: NativeVoiceModel) => {
    const api = window.api
    if (!api?.downloadNativeSpeechModel) return

    if (item.downloaded || modelStatus(item.id).state === "ready") {
      selectModel(item.id)
      setDownloads((current) => ({
        ...current,
        [item.id]: { state: "ready", type: "status", status: "ready", device: "native-gpu" },
      }))
      return
    }
    setDownloads((current) => ({
      ...current,
      [item.id]: { state: "downloading", type: "status", status: "downloading", device: "native-gpu" },
    }))

    void api
      .downloadNativeSpeechModel(item.id)
      .then(() => {
        setNativeModels((models) =>
          models.map((model) =>
            model.id === item.id ? { ...model, downloaded: true, bytes: model.sizeBytes } : model,
          ),
        )
        setDownloads((current) => ({
          ...current,
          [item.id]: { state: "ready", type: "status", status: "ready", device: "native-gpu" },
        }))
        selectModel(item.id)
      })
      .catch((cause) => {
        setDownloads((current) => ({
          ...current,
          [item.id]: {
            state: "error",
            type: "error",
            message: cause instanceof Error ? cause.message : language.t("settings.voice.failed"),
          },
        }))
      })
  }

  return (
    <SettingsPage
      icon="microphone"
      sections={{
        engine: language.t("settings.jump.engine"),
        acceleration: language.t("settings.jump.acceleration"),
        models: language.t("settings.jump.models"),
        test: language.t("settings.jump.test"),
      }}
      title={language.t("settings.voice.title")}
      description={language.t("settings.voice.description")}
    >
      <Show when={saveError()}>
        <div
          class="rounded-lg border border-critical-base/30 bg-critical-base/10 px-3 py-2 text-12-regular text-critical-base"
          role="alert"
        >
          {saveError()}
        </div>
      </Show>
      <SettingsGroup anchor="engine">
        <SettingsRow
          label={language.t("settings.voice.enabled.title")}
          description={language.t("settings.voice.permission")}
          control={
            <Switch checked={enabled()} onChange={(value) => update({ enabled: value })} hideLabel>
              {language.t("settings.voice.enabled.title")}
            </Switch>
          }
        />
        <SettingsRow
          layout="wide"
          label={language.t("settings.voice.engine.title")}
          description={
            engine() === "browser" ? language.t("settings.voice.browserHint") : language.t("settings.voice.localHint")
          }
          control={
            <div
              data-wb="segments"
              data-voice-choice="engine"
              role="group"
              aria-label={language.t("settings.voice.engine.title")}
            >
              <For each={["browser", "local"] as const}>
                {(value) => (
                  <button
                    type="button"
                    aria-pressed={engine() === value}
                    disabled={!enabled()}
                    onClick={() => engine() !== value && update({ engine: value })}
                  >
                    {language.t(`settings.voice.${value}` as const)}
                  </button>
                )}
              </For>
            </div>
          }
        />
        <SettingsRow
          label={language.t("settings.voice.language.title")}
          description={language.t("settings.voice.language.description")}
          control={
            <Select
              options={LANGUAGES.map((item) => ({ ...item }))}
              current={LANGUAGES.map((item) => ({ ...item })).find((item) => item.value === selectedLanguage())}
              value={(item) => item.value}
              label={(item) => item.label}
              onSelect={(item) => item && update({ language: item.value })}
              disabled={!enabled()}
              variant="secondary"
              size="small"
              triggerVariant="settings"
            />
          }
        />
        <SettingsRow
          layout="wide"
          label={language.t("settings.voice.mode.title")}
          description={language.t("settings.voice.mode.description")}
          control={
            <div
              data-wb="segments"
              data-voice-choice="mode"
              role="group"
              aria-label={language.t("settings.voice.mode.title")}
            >
              <For each={["toggle", "hold"] as const}>
                {(value) => (
                  <button
                    type="button"
                    aria-pressed={mode() === value}
                    disabled={!enabled()}
                    onClick={() => mode() !== value && update({ mode: value })}
                  >
                    {language.t(`settings.voice.${value}` as const)}
                  </button>
                )}
              </For>
            </div>
          }
        />
        <Show when={engine() === "local"}>
          <SettingsRow
            layout="wide"
            label={language.t("settings.voice.address")}
            description={language.t("settings.voice.addressHint")}
            control={
              <TextField
                label={language.t("settings.voice.endpoint.title")}
                hideLabel
                value={endpoint()}
                onChange={(value) => update({ local_endpoint: value })}
                placeholder="http://127.0.0.1:8080/v1/audio/transcriptions"
                spellcheck={false}
                autocorrect="off"
                autocomplete="off"
              />
            }
          />
          <Show
            when={endpoint().trim()}
            fallback={
              <SettingsRow
                label={language.t("settings.voice.current")}
                description={language.t("settings.voice.currentHint")}
                control={
                  <div class="max-w-full truncate rounded-md border border-border bg-background px-3 py-2 text-12-regular text-foreground">
                    {selectedModelLabel() || language.t("settings.voice.none")}
                  </div>
                }
              />
            }
          >
            <SettingsRow
              label={language.t("settings.voice.identifier")}
              description={language.t("settings.voice.identifierHint")}
              control={
                <TextField
                  label={language.t("settings.voice.identifier")}
                  hideLabel
                  value={model()}
                  onChange={(value) => update({ local_model: value })}
                  placeholder="whisper-1"
                  spellcheck={false}
                  autocorrect="off"
                  autocomplete="off"
                />
              }
            />
          </Show>
          <Show when={endpoint().trim()}>
            <div class="rounded-lg border border-warning-base/30 bg-surface-warning-base px-3 py-2 text-12-regular text-warning-base">
              {language.t("settings.voice.warning")}
            </div>
          </Show>
        </Show>
      </SettingsGroup>
      <SettingsGroup anchor="acceleration">
        <SettingsRow
          label={language.t("settings.voice.acceleration")}
          description={language.t("settings.voice.accelerationHint")}
          control={
            <span data-wb="voice-device">
              {acceleration() === "checking"
                ? language.t("settings.voice.checking")
                : acceleration() === "native-gpu"
                  ? "Native GPU"
                  : acceleration() === "webgpu"
                    ? "WebGPU"
                    : "CPU/WASM"}
            </span>
          }
        />
      </SettingsGroup>
      <div data-settings-anchor="models">
        <h3>{language.t("settings.voice.models")}</h3>
        <p class="mt-1 text-12-regular text-foreground-subtle">{language.t("settings.voice.modelsHint")}</p>
      </div>
      <SettingsGroup>
        <For each={VOICE_MODELS}>
          {(item) => {
            const status = () => modelStatus(item.id)
            const selected = () => engine() === "local" && model() === item.id && !endpoint()
            return (
              <SettingsRow
                layout="wide"
                label={item.label}
                description={language.t(`settings.voice.${item.summary}` as const)}
                control={
                  <Button
                    size="small"
                    data-voice-model
                    aria-pressed={selected()}
                    variant={selected() ? "secondary" : "ghost"}
                    disabled={status().state === "downloading"}
                    onClick={() => downloadModel(item.id)}
                  >
                    {status().state === "downloading"
                      ? typeof status().progress === "number"
                        ? `${Math.round(status().progress ?? 0)}%`
                        : language.t("settings.voice.downloading")
                      : status().state === "ready"
                        ? selected()
                          ? language.t("settings.voice.active")
                          : language.t("settings.voice.select")
                        : language.t("settings.voice.download")}
                  </Button>
                }
                detail={
                  <Show
                    when={
                      status().state === "downloading" ||
                      status().state === "error" ||
                      (status().state === "ready" && status().device)
                    }
                  >
                    <div class="text-12-regular text-foreground-subtle">
                      <Show when={status().state === "downloading"}>
                        <progress data-wb="download" max={100} value={status().progress} aria-label={item.label} />
                      </Show>
                      {status().state === "error"
                        ? status().message
                        : status().state === "ready" && status().device
                          ? status().device === "webgpu"
                            ? language.t("settings.voice.webgpu")
                            : language.t("settings.voice.cpu")
                          : language.t("settings.voice.cached")}
                    </div>
                  </Show>
                }
              />
            )
          }}
        </For>
      </SettingsGroup>
      <Show when={nativeModels().length > 0}>
        <div>
          <h3>{language.t("settings.voice.native")}</h3>
          <p class="mt-1 text-12-regular text-foreground-subtle">{language.t("settings.voice.nativeHint")}</p>
        </div>
        <SettingsGroup>
          <For each={nativeModels()}>
            {(item) => {
              const status = () => modelStatus(item.id)
              const selected = () => engine() === "local" && model() === item.id && !endpoint()
              const size = `${Math.round(item.sizeBytes / 1024 / 1024)} MB`
              return (
                <SettingsRow
                  layout="wide"
                  label={item.label}
                  description={`${item.family} · ${item.languages.join(", ")} · ${size}`}
                  control={
                    <Button
                      size="small"
                      data-voice-model
                      aria-pressed={selected()}
                      variant={selected() ? "secondary" : "ghost"}
                      disabled={status().state === "downloading"}
                      onClick={() => downloadNativeModel(item)}
                    >
                      {status().state === "downloading"
                        ? typeof status().progress === "number"
                          ? `${Math.round(status().progress ?? 0)}%`
                          : language.t("settings.voice.downloading")
                        : status().state === "error"
                          ? language.t("settings.voice.retry")
                          : status().state === "ready"
                            ? selected()
                              ? language.t("settings.voice.active")
                              : language.t("settings.voice.select")
                            : language.t("settings.voice.download")}
                    </Button>
                  }
                  detail={
                    <Show when={status().state === "downloading" || status().state === "error" || selected()}>
                      <div class="text-12-regular text-foreground-subtle">
                        <Show when={status().state === "downloading"}>
                          <progress data-wb="download" max={100} value={status().progress} aria-label={item.label} />
                        </Show>
                        {status().state === "error"
                          ? status().message
                          : status().state === "downloading"
                            ? language.t("settings.voice.saving")
                            : selected()
                              ? language.t("settings.voice.nativeActive")
                              : language.t("settings.voice.nativeReady")}
                      </div>
                    </Show>
                  }
                />
              )
            }}
          </For>
        </SettingsGroup>
      </Show>
      <SettingsGroup anchor="test">
        <SettingsRow
          layout="wide"
          label={language.t("settings.voice.test")}
          description={language.t("settings.voice.testHint")}
          control={
            <PromptVoiceDictation
              enabled={enabled()}
              language={selectedLanguage()}
              mode="toggle"
              engine={engine()}
              endpoint={endpoint()}
              model={model()}
              onText={(text) => setTestTranscript((current) => (current ? `${current} ${text}` : text))}
            />
          }
          detail={
            <Show when={testTranscript()}>
              <div class="rounded-lg bg-background px-3 py-2 text-12-regular text-foreground">{testTranscript()}</div>
            </Show>
          }
        />
      </SettingsGroup>
      <div class="rounded-xl border border-border bg-surface px-4 py-3">
        <div class="text-13-medium text-foreground">{language.t("settings.voice.runtime.title")}</div>
        <p class="mt-1 text-12-regular text-foreground-subtle">{language.t("settings.voice.runtime.description")}</p>
      </div>
    </SettingsPage>
  )
}
