import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { Switch } from "@novaway/ui/switch"
import { For, Show, createSignal, onCleanup, onMount } from "solid-js"
import { useLanguage } from "@/context/language"
import { useGlobalSync } from "@/context/global-sync"
import { showToast } from "@novaway/ui/toast"
import { SettingsGroup, SettingsPage, SettingsRow } from "./settings-parts"
import { publishAndroidEmulatorStatus } from "@/pages/session/android-emulator-status-event"

type EmulatorStatus = {
  enabled: boolean
  openingMode: "last-used" | "ask" | "specific"
  defaultDevice: string
  lastUsedDevice: string
  available: boolean
  emulatorAvailable?: boolean
  sdk: string | null
  devices: Array<{ id: string; state: string; details: string }>
  avds: string[]
  error: string | null
  sdkRoot?: string | null
  sdkManagerAvailable?: boolean
}

type SdkPackageStatus = {
  sdkRoot: string | null
  sdkManagerAvailable: boolean
  installedPackages: string[]
  availablePackages: string[]
  recommendedAbi: "x86_64" | "arm64-v8a"
  error?: string
}

const api = () => window.api

export const SettingsAndroidEmulator = () => {
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const [status, setStatus] = createSignal<EmulatorStatus>()
  const [sdkPackages, setSdkPackages] = createSignal<SdkPackageStatus>()
  const [sdkPackageLoading, setSdkPackageLoading] = createSignal(false)
  const [selectedPackages, setSelectedPackages] = createSignal<string[]>([
    "platform-tools",
    "emulator",
    "platforms;android-37",
  ])
  const [acceptLicenses, setAcceptLicenses] = createSignal(false)
  const [installJobId, setInstallJobId] = createSignal<string>()
  const [installLog, setInstallLog] = createSignal<string[]>([])
  const [installBusy, setInstallBusy] = createSignal(false)
  const [cancelRequested, setCancelRequested] = createSignal(false)
  const [avdName, setAvdName] = createSignal("NovaWay_Pixel_API37")
  const [avdImage, setAvdImage] = createSignal("")
  const [avdDevice, setAvdDevice] = createSignal("pixel_2")
  const [avdBusy, setAvdBusy] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const saveStatus = (next: EmulatorStatus) => {
    setStatus(next)
    publishAndroidEmulatorStatus(next)
  }
  const agentSkillEnabled = () =>
    !(globalSync.data.config.skills?.disabled ?? []).includes("android-emulator_android-testing")
  const emulatorRuntimeReady = () =>
    sdkPackages()?.installedPackages.includes("platform-tools") && sdkPackages()?.installedPackages.includes("emulator")
  const knownSdkPackages = () => [
    ...new Set([...(sdkPackages()?.availablePackages ?? []), ...(sdkPackages()?.installedPackages ?? [])]),
  ]
  const apiLevels = () => {
    const discovered = knownSdkPackages().flatMap((item) => {
      const match = /^platforms;android-(\d{2,3})$/.exec(item)
      return match ? [Number(match[1])] : []
    })
    if (!sdkPackages()?.availablePackages.length) discovered.push(37, 36, 35)
    return [...new Set(discovered)].sort((a, b) => b - a)
  }
  const platformOptions = () =>
    apiLevels().map((apiLevel) => ({
      id: `platforms;android-${apiLevel}`,
      label: language.t("settings.emulator.platformOption" as never, { api: String(apiLevel) }),
    }))
  const systemImageOptions = () => {
    const recommendedAbi = sdkPackages()?.recommendedAbi ?? "x86_64"
    const fallback = apiLevels().flatMap((apiLevel) => [
      `system-images;android-${apiLevel};google_apis;${recommendedAbi}`,
      `system-images;android-${apiLevel};google_apis;${recommendedAbi === "x86_64" ? "arm64-v8a" : "x86_64"}`,
      `system-images;android-${apiLevel};google_apis_playstore;x86_64`,
    ])
    const discovered = knownSdkPackages().filter((item) =>
      /^system-images;android-\d{2,3};(google_apis|google_apis_playstore);(x86_64|arm64-v8a)$/.test(item),
    )
    const packageIds = discovered.length || sdkPackages()?.availablePackages.length ? discovered : fallback
    return [...new Set(packageIds)]
      .sort((a, b) => {
        const apiA = Number(a.match(/android-(\d{2,3})/)?.[1] ?? 0)
        const apiB = Number(b.match(/android-(\d{2,3})/)?.[1] ?? 0)
        if (apiA !== apiB) return apiB - apiA
        const abiA = a.endsWith(recommendedAbi) ? 0 : 1
        const abiB = b.endsWith(recommendedAbi) ? 0 : 1
        return abiA - abiB || a.localeCompare(b)
      })
      .map((id) => {
        const match = /^system-images;android-(\d{2,3});(google_apis|google_apis_playstore);(x86_64|arm64-v8a)$/.exec(
          id,
        )
        return {
          id,
          abi: match?.[3] ?? "x86_64",
          label: `${language.t(match?.[2] === "google_apis_playstore" ? ("settings.emulator.googlePlayImage" as never) : ("settings.emulator.googleApisImage" as never))} · API ${match?.[1] ?? "?"} · ${match?.[3] ?? "x86_64"}`,
        }
      })
  }
  const installedSystemImages = () =>
    sdkPackages()?.installedPackages.filter((item) => systemImageOptions().some((option) => option.id === item)) ?? []
  const refreshSdkPackages = async (root = status()?.sdkRoot ?? status()?.sdk ?? null) => {
    const getPackages = api()?.androidEmulatorSdkPackageStatus
    if (!getPackages) return
    setSdkPackageLoading(true)
    try {
      const next = await getPackages(root)
      setSdkPackages(next)
      const catalog = new Set([...next.availablePackages, ...next.installedPackages])
      const fallbackPlatforms = next.availablePackages.length
        ? []
        : [37, 36, 35].map((level) => `platforms;android-${level}`)
      const knownPlatforms = [
        ...new Set([...fallbackPlatforms, ...catalog].filter((item) => /^platforms;android-\d{2,3}$/.test(item))),
      ].sort((a, b) => Number(b.match(/android-(\d+)/)?.[1] ?? 0) - Number(a.match(/android-(\d+)/)?.[1] ?? 0))
      setSelectedPackages((current) => {
        const filtered = current.filter(
          (item) =>
            ["platform-tools", "emulator"].includes(item) || !next.availablePackages.length || catalog.has(item),
        )
        if (!filtered.some((item) => item.startsWith("platforms;android-")) && knownPlatforms[0])
          filtered.push(knownPlatforms[0])
        return filtered
      })
      const installedImages = systemImageOptions()
        .map((item) => item.id)
        .filter((item) => next.installedPackages.includes(item))
      if (!installedImages.includes(avdImage())) setAvdImage(installedImages[0] ?? "")
    } catch (error) {
      setSdkPackages({
        sdkRoot: root,
        sdkManagerAvailable: false,
        installedPackages: [],
        availablePackages: [],
        recommendedAbi: "x86_64",
        error: String(error),
      })
    } finally {
      setSdkPackageLoading(false)
    }
  }
  const refresh = async () => {
    const getStatus = api()?.androidEmulatorStatus
    if (!getStatus) return
    setBusy(true)
    try {
      const next = await getStatus()
      saveStatus(next)
      await refreshSdkPackages(next.sdkRoot ?? next.sdk)
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setBusy(false)
    }
  }
  onMount(() => {
    void refresh()
    const unsubscribe = api()?.onAndroidEmulatorSdkInstallProgress?.((event) => {
      if (event.jobId !== installJobId()) return
      setInstallLog((lines) => [...lines.slice(-79), event.line])
    })
    onCleanup(() => unsubscribe?.())
  })
  const togglePackage = (packageId: string, checked: boolean) => {
    setSelectedPackages((packages) =>
      checked ? [...new Set([...packages, packageId])] : packages.filter((item) => item !== packageId),
    )
  }
  const installSdkPackages = async () => {
    const install = api()?.androidEmulatorInstallSdkPackages
    if (!install || !acceptLicenses() || selectedPackages().length === 0) return
    const jobId = `android-sdk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setInstallJobId(jobId)
    setInstallLog([])
    setInstallBusy(true)
    setCancelRequested(false)
    try {
      saveStatus(await install(jobId, selectedPackages(), true))
      await refreshSdkPackages()
      showToast({ title: language.t("settings.emulator.installSuccess" as never), variant: "success" })
    } catch (error) {
      if (cancelRequested())
        showToast({ title: language.t("settings.emulator.installCancelled" as never), variant: "success" })
      else {
        setInstallLog((lines) => [...lines, String(error)])
        showToast({ title: String(error), variant: "error" })
      }
      await refreshSdkPackages()
    } finally {
      setInstallBusy(false)
      setCancelRequested(false)
      setInstallJobId(undefined)
      setAcceptLicenses(false)
      await refresh()
    }
  }
  const cancelSdkInstall = async () => {
    const jobId = installJobId()
    if (!jobId) return
    const cancelled = await api()?.androidEmulatorCancelSdkInstall?.(jobId)
    if (cancelled) setCancelRequested(true)
  }
  const updateEnabled = async (enabled: boolean) => {
    const setter = api()?.androidEmulatorSetEnabled
    if (!setter) return
    setBusy(true)
    try {
      saveStatus(await setter(enabled))
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setBusy(false)
    }
  }
  const updateOpeningPreferences = async (
    mode: "last-used" | "ask" | "specific",
    defaultDevice = status()?.defaultDevice ?? "",
  ) => {
    const setter = api()?.androidEmulatorSetOpeningPreferences
    if (!setter) return
    setBusy(true)
    try {
      saveStatus(await setter(mode, defaultDevice))
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setBusy(false)
    }
  }
  const locateSdk = async () => {
    const picker = api()?.openDirectoryPicker
    const setter = api()?.androidEmulatorSetSdkPath
    if (!picker || !setter) return
    const root = await picker({
      title: language.t("settings.emulator.chooseSdkFolder" as never),
      defaultPath: status()?.sdk ?? undefined,
    })
    if (typeof root !== "string") return
    setBusy(true)
    try {
      const next = await setter(root)
      saveStatus(next)
      await refreshSdkPackages(next.sdkRoot ?? next.sdk)
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setBusy(false)
    }
  }
  const clearSdk = async () => {
    const setter = api()?.androidEmulatorSetSdkPath
    if (!setter) return
    setBusy(true)
    try {
      const next = await setter(null)
      saveStatus(next)
      await refreshSdkPackages(next.sdkRoot ?? next.sdk)
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setBusy(false)
    }
  }
  const createAvd = async () => {
    const create = api()?.androidEmulatorCreateAvd
    const image = avdImage()
    if (!create || !image) return
    setAvdBusy(true)
    try {
      const next = await create(avdName().trim(), image, avdDevice())
      saveStatus(next)
      await refreshSdkPackages(next.sdkRoot ?? next.sdk)
      showToast({ title: `Virtual device ${avdName().trim()} created`, variant: "success" })
    } catch (error) {
      showToast({ title: String(error), variant: "error" })
    } finally {
      setAvdBusy(false)
    }
  }
  const openAndroidLicenseTerms = () => {
    const url = "https://developer.android.com/studio/terms"
    if (api()?.openLink) api()?.openLink?.(url)
    else window.open(url, "_blank", "noopener,noreferrer")
  }
  const openAndroidStudio = () => {
    const url = "https://developer.android.com/studio"
    if (api()?.openLink) api()?.openLink?.(url)
    else window.open(url, "_blank", "noopener,noreferrer")
  }

  return (
    <SettingsPage
      icon="smartphone"
      sections={{
        device: language.t("settings.jump.device"),
        install: language.t("settings.jump.install"),
        agent: language.t("settings.jump.agent"),
      }}
      title={language.t("settings.emulator.title" as never)}
      description={language.t("settings.emulator.description" as never)}
    >
      <SettingsGroup anchor="device">
        <SettingsRow
          label={language.t("settings.emulator.enabled" as never)}
          description={language.t("settings.emulator.enabledDescription" as never)}
          control={
            <Switch
              checked={status()?.enabled ?? true}
              disabled={busy() || !api()?.androidEmulatorSetEnabled}
              onChange={updateEnabled}
            />
          }
        />
        <SettingsRow
          label={language.t("settings.emulator.availability" as never)}
          description={
            status()?.enabled === false
              ? language.t("settings.emulator.disabledStatus" as never)
              : status()?.available
                ? language.t("settings.emulator.sdkReady" as never)
                : language.t("settings.emulator.sdkMissing" as never)
          }
          control={
            <div class="flex items-center gap-2">
              <span
                class="rounded-full px-2.5 py-1 text-11-medium"
                classList={{
                  "bg-surface-success-base/15 text-text-success-base":
                    status()?.enabled !== false && status()?.available,
                  "bg-surface-warning-base/15 text-text-warning-base":
                    status()?.enabled !== false && !status()?.available,
                  "bg-surface/60 text-foreground-subtle": status()?.enabled === false,
                }}
              >
                {status()
                  ? status()?.enabled === false
                    ? language.t("settings.emulator.disabled" as never)
                    : status()?.available
                      ? language.t("settings.emulator.ready" as never)
                      : language.t("settings.emulator.notReady" as never)
                  : language.t("common.loading")}
              </span>
              <Button
                size="small"
                variant="secondary"
                disabled={busy()}
                onClick={() => void refresh()}
                aria-label={language.t("settings.emulator.refresh" as never)}
              >
                <Icon name="refresh" class={busy() ? "animate-spin" : ""} />
              </Button>
            </div>
          }
          detail={
            <div class="flex flex-col gap-2 rounded-lg bg-background/70 p-3 text-12-regular text-foreground-subtle">
              <div>
                <span class="text-foreground">{language.t("settings.emulator.sdkLabel" as never)}</span>{" "}
                {status()?.sdk ?? language.t("settings.emulator.sdkNotConfigured" as never)}
              </div>
              <div>
                {language.t("settings.emulator.devicesAndAvds" as never, {
                  devices: status()?.devices.length ?? 0,
                  avds: status()?.avds.length ?? 0,
                })}
              </div>
              <Show when={status()?.available}>
                <div>
                  {language.t("settings.emulator.emulatorBinary" as never)}{" "}
                  {status()?.emulatorAvailable ? "✓" : language.t("settings.emulator.missing" as never)}
                </div>
              </Show>
              <Show when={status()?.error}>
                <div class="text-text-warning-base">{status()?.error}</div>
              </Show>
              <Show when={status()?.avds.length}>
                <div>
                  {language.t("settings.emulator.availableAvds" as never)} {status()?.avds.join("、")}
                </div>
              </Show>
            </div>
          }
        />
        <SettingsRow
          label={language.t("settings.emulator.sdkLocation" as never)}
          description={language.t("settings.emulator.sdkLocationDescription" as never)}
          control={
            <div class="flex gap-2">
              <Button
                size="small"
                variant="secondary"
                disabled={busy() || !api()?.openDirectoryPicker}
                onClick={() => void locateSdk()}
              >
                {language.t("settings.emulator.locateSdk" as never)}
              </Button>
              <Show when={status()?.sdk}>
                <Button size="small" variant="ghost" disabled={busy()} onClick={() => void clearSdk()}>
                  {language.t("settings.emulator.clear" as never)}
                </Button>
              </Show>
            </div>
          }
        />
        <SettingsRow
          label={language.t("settings.emulator.openingMode" as never)}
          description={language.t("settings.emulator.openingModeDescription" as never)}
          control={
            <select
              class="h-8 w-full rounded-md border border-border bg-background px-2 text-12-regular text-foreground sm:w-56"
              value={status()?.openingMode ?? "last-used"}
              disabled={busy() || status()?.enabled === false || !api()?.androidEmulatorSetOpeningPreferences}
              onChange={(event) =>
                void updateOpeningPreferences(event.currentTarget.value as "last-used" | "ask" | "specific")
              }
            >
              <option value="last-used">{language.t("settings.emulator.openingLastUsed" as never)}</option>
              <option value="ask">{language.t("settings.emulator.openingAsk" as never)}</option>
              <option value="specific">{language.t("settings.emulator.openingSpecific" as never)}</option>
            </select>
          }
        />
        <Show when={status()?.openingMode === "specific"}>
          <SettingsRow
            label={language.t("settings.emulator.defaultDevice" as never)}
            description={language.t("settings.emulator.defaultDeviceDescription" as never)}
            control={
              <select
                class="h-8 w-full rounded-md border border-border bg-background px-2 text-12-regular text-foreground sm:w-56"
                value={status()?.defaultDevice ?? ""}
                disabled={busy() || status()?.enabled === false || !api()?.androidEmulatorSetOpeningPreferences}
                onChange={(event) => void updateOpeningPreferences("specific", event.currentTarget.value)}
              >
                <option value="">{language.t("settings.emulator.chooseDevice" as never)}</option>
                <For each={status()?.devices.filter((device) => device.state === "device") ?? []}>
                  {(device) => <option value={device.id}>{device.id}</option>}
                </For>
              </select>
            }
          />
        </Show>
      </SettingsGroup>

      <SettingsGroup anchor="install">
        <SettingsRow
          label={language.t("settings.emulator.installTitle" as never)}
          description={language.t("settings.emulator.installDescription" as never)}
          control={
            <Button size="small" variant="secondary" onClick={openAndroidStudio}>
              <Icon name="link" />
              {language.t("settings.emulator.downloadAndroidStudio" as never)}
            </Button>
          }
          detail={
            <ol class="list-decimal space-y-1.5 pl-5 text-12-regular leading-5 text-foreground-subtle">
              <li>{language.t("settings.emulator.stepOne" as never)}</li>
              <li>{language.t("settings.emulator.stepTwo" as never)}</li>
              <li>{language.t("settings.emulator.stepThree" as never)}</li>
            </ol>
          }
        />
        <SettingsRow
          label={language.t("settings.emulator.sdkPackages" as never)}
          description={language.t("settings.emulator.sdkPackagesDescription" as never)}
          control={
            <Button
              size="small"
              variant="secondary"
              disabled={busy() || installBusy() || sdkPackageLoading() || !api()?.androidEmulatorSdkPackageStatus}
              onClick={() => void refreshSdkPackages()}
            >
              <Icon name="refresh" class={sdkPackageLoading() ? "animate-spin" : ""} />{" "}
              {language.t("settings.emulator.sdkManagerRefresh" as never)}
            </Button>
          }
          detail={
            <div class="flex flex-col gap-3 rounded-lg bg-background/70 p-3 text-12-regular text-foreground-subtle">
              <div>
                {language.t("settings.emulator.sdkTarget" as never)}{" "}
                <span class="text-foreground">
                  {status()?.sdkRoot ?? status()?.sdk ?? language.t("settings.emulator.sdkNotConfigured" as never)}
                </span>
              </div>
              <Show when={sdkPackageLoading()}>
                <div>{language.t("settings.emulator.sdkManagerChecking" as never)}</div>
              </Show>
              <Show when={sdkPackages()?.error}>
                <div class="text-text-warning-base">{sdkPackages()?.error}</div>
              </Show>
              <Show when={sdkPackages() && !sdkPackages()?.sdkManagerAvailable}>
                <div class="text-text-warning-base">{language.t("settings.emulator.sdkManagerMissing" as never)}</div>
              </Show>
              <Show when={sdkPackages()?.sdkManagerAvailable}>
                <div class="flex flex-col gap-2">
                  <div class="font-medium text-foreground">
                    {language.t("settings.emulator.sdkComponents" as never)}{" "}
                    <span class="font-normal text-foreground-subtle">
                      {language.t("settings.emulator.packageSelectionLimit" as never)}
                    </span>
                  </div>
                  <For
                    each={[
                      { id: "platform-tools", label: language.t("settings.emulator.platformTools" as never) },
                      { id: "emulator", label: language.t("settings.emulator.emulatorPackage" as never) },
                      ...platformOptions(),
                    ]}
                  >
                    {(item) => (
                      <label class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedPackages().includes(item.id)}
                          disabled={
                            installBusy() || (!selectedPackages().includes(item.id) && selectedPackages().length >= 8)
                          }
                          onChange={(event) => togglePackage(item.id, event.currentTarget.checked)}
                        />
                        {item.label}
                        {sdkPackages()?.installedPackages.includes(item.id) ? (
                          <span class="text-text-success-base">
                            {language.t("settings.emulator.installed" as never)}
                          </span>
                        ) : null}
                      </label>
                    )}
                  </For>
                  <div class="font-medium text-foreground">{language.t("settings.emulator.systemImage" as never)}</div>
                  <For each={systemImageOptions()}>
                    {(item) => (
                      <label class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedPackages().includes(item.id)}
                          disabled={
                            installBusy() || (!selectedPackages().includes(item.id) && selectedPackages().length >= 8)
                          }
                          onChange={(event) => togglePackage(item.id, event.currentTarget.checked)}
                        />
                        {item.label}
                        {item.abi === sdkPackages()?.recommendedAbi
                          ? language.t("settings.emulator.recommendedAbi" as never)
                          : ""}
                        {sdkPackages()?.installedPackages.includes(item.id) ? (
                          <span class="text-text-success-base">
                            {language.t("settings.emulator.installed" as never)}
                          </span>
                        ) : null}
                      </label>
                    )}
                  </For>
                  <Show when={sdkPackages()?.installedPackages.length}>
                    <div>Installed packages: {sdkPackages()?.installedPackages.join(", ")}</div>
                  </Show>
                  <label class="mt-1 flex items-start gap-2 text-foreground">
                    <input
                      type="checkbox"
                      checked={acceptLicenses()}
                      disabled={installBusy()}
                      onChange={(event) => setAcceptLicenses(event.currentTarget.checked)}
                    />
                    <span>
                      {language.t("settings.emulator.acceptLicense" as never)}{" "}
                      <button type="button" class="text-text-info-base underline" onClick={openAndroidLicenseTerms}>
                        {language.t("settings.emulator.licenseTerms" as never)}
                      </button>
                      . {language.t("settings.emulator.licenseDownloadNote" as never)}
                    </span>
                  </label>
                  <div class="flex gap-2">
                    <Button
                      size="small"
                      variant="primary"
                      disabled={
                        installBusy() || sdkPackageLoading() || !acceptLicenses() || selectedPackages().length === 0
                      }
                      onClick={() => void installSdkPackages()}
                    >
                      {installBusy()
                        ? language.t("settings.emulator.installing" as never)
                        : language.t("settings.emulator.installSelected" as never)}
                    </Button>
                    <Show when={installBusy()}>
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={cancelRequested()}
                        onClick={() => void cancelSdkInstall()}
                      >
                        {cancelRequested()
                          ? language.t("settings.emulator.cancellingInstall" as never)
                          : language.t("settings.emulator.cancelInstall" as never)}
                      </Button>
                    </Show>
                  </div>
                </div>
              </Show>
              <Show when={installLog().length > 0}>
                <pre class="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-background p-2 font-mono text-11-regular">
                  {installLog().join("\n")}
                </pre>
              </Show>
              <div class="mt-2 border-t border-border/60 pt-3">
                <div class="mb-2 font-medium text-foreground">{language.t("settings.emulator.createAvd" as never)}</div>
                <div class="flex flex-wrap gap-2">
                  <input
                    class="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2 text-12-regular text-foreground"
                    value={avdName()}
                    onInput={(event) => setAvdName(event.currentTarget.value)}
                    aria-label={language.t("settings.emulator.avdName" as never)}
                    placeholder="NovaWay_Pixel_API35"
                  />
                  <select
                    class="h-8 rounded-md border border-border bg-background px-2 text-12-regular text-foreground"
                    value={avdImage()}
                    onChange={(event) => setAvdImage(event.currentTarget.value)}
                  >
                    <option value="">{language.t("settings.emulator.chooseSystemImage" as never)}</option>
                    <For each={installedSystemImages()}>
                      {(image) => (
                        <option value={image}>
                          {systemImageOptions().find((item) => item.id === image)?.label ?? image}
                        </option>
                      )}
                    </For>
                  </select>
                  <select
                    class="h-8 rounded-md border border-border bg-background px-2 text-12-regular text-foreground"
                    value={avdDevice()}
                    onChange={(event) => setAvdDevice(event.currentTarget.value)}
                  >
                    <option value="pixel_2">
                      {language.t("settings.emulator.pixelProfile" as never, { number: "2" })}
                    </option>
                    <option value="pixel_4">
                      {language.t("settings.emulator.pixelProfile" as never, { number: "4" })}
                    </option>
                    <option value="pixel_5">
                      {language.t("settings.emulator.pixelProfile" as never, { number: "5" })}
                    </option>
                    <option value="pixel_6">
                      {language.t("settings.emulator.pixelProfile" as never, { number: "6" })}
                    </option>
                    <option value="pixel_7">
                      {language.t("settings.emulator.pixelProfile" as never, { number: "7" })}
                    </option>
                  </select>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={
                      avdBusy() ||
                      installBusy() ||
                      sdkPackageLoading() ||
                      !avdImage() ||
                      !emulatorRuntimeReady() ||
                      !api()?.androidEmulatorCreateAvd ||
                      !installedSystemImages().length
                    }
                    onClick={() => void createAvd()}
                  >
                    {avdBusy()
                      ? language.t("settings.emulator.creating" as never)
                      : language.t("settings.emulator.create" as never)}
                  </Button>
                </div>
                <Show when={!emulatorRuntimeReady()}>
                  <div class="mt-2">{language.t("settings.emulator.installRuntimeFirst" as never)}</div>
                </Show>
                <Show when={!installedSystemImages().length}>
                  <div class="mt-2">{language.t("settings.emulator.installImageFirst" as never)}</div>
                </Show>
                <Show when={status()?.avds.length}>
                  <div class="mt-2">
                    {language.t("settings.emulator.availableAvdsList" as never, {
                      avds: status()?.avds.join(", ") ?? "",
                    })}
                  </div>
                </Show>
              </div>
            </div>
          }
        />
      </SettingsGroup>
      <SettingsGroup anchor="agent">
        <SettingsRow
          label={language.t("settings.emulator.agentControl" as never)}
          description={language.t("settings.emulator.agentControlDescription" as never)}
          control={
            <span
              class="rounded-full px-2.5 py-1 text-11-medium"
              classList={{
                "bg-surface-success-base/15 text-text-success-base": agentSkillEnabled(),
                "bg-surface/60 text-foreground-subtle": !agentSkillEnabled(),
              }}
            >
              {agentSkillEnabled()
                ? language.t("settings.emulator.agentSkillEnabled" as never)
                : language.t("settings.emulator.agentSkillDisabled" as never)}
            </span>
          }
          detail={
            <div class="flex flex-col gap-2 text-12-regular text-foreground-subtle">
              <div>{language.t("settings.emulator.agentSkillDetail" as never)}</div>
              <div class="grid gap-1 sm:grid-cols-2">
                <code class="rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono">
                  adb devices -l
                </code>
                <code class="rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono">
                  adb -s &lt;serial&gt; install -r app.apk
                </code>
                <code class="rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono">
                  adb -s &lt;serial&gt; shell input tap x y
                </code>
                <code class="rounded-md border border-border/60 bg-background/60 px-2 py-1 font-mono">
                  adb -s &lt;serial&gt; logcat -d -t 500
                </code>
              </div>
              <div>{language.t("settings.emulator.agentSkillToggleHint" as never)}</div>
            </div>
          }
        />
      </SettingsGroup>
    </SettingsPage>
  )
}
