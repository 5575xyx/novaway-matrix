import type { RevisionSource } from "./materials-space-revision"
import { MaterialsOfficeEditor, officeFormats, newOfficeFile, type OfficeFormat } from "./materials-space-office-editor"
import { MaterialsEditor } from "./materials-space-editor"
import { MaterialsDetails } from "./materials-space-details"
import { SaveMaterials } from "./materials-space-save"
import { RenameCopy } from "./materials-space-rename"
import {
  formatCopySize,
  updateCopy,
  writeCopyContent,
  listCopies,
  readCopy,
  saveCopy,
  deleteCopy,
  type LocalCopy,
  type LibraryDocument,
  documentFile,
} from "./materials-space-copies"
import { moveMaterials, OrganizeMaterials, readLabels, forgetCopyLabels } from "./materials-space-labels"
import { MaterialsCover } from "./materials-space-cover"
import { recentMaterials, recordMaterials, downloadMaterials } from "./materials-space-actions"
import { MaterialsPreview } from "./materials-space-preview"
import { createSignal, createMemo, For, Show, onMount, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import type { Part } from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { FileIcon } from "@novaway/ui/file-icon"
import { showToast } from "@novaway/ui/toast"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import "./materials-space.css"
import {
  categories,
  orders,
  materialTime,
  type MaterialOrder,
  type Category,
  filterMaterialsAssets,
  mergeMaterialsAssets,
  materialsDirectories,
  type MaterialsAsset,
} from "./materials-space-model"
import { createMaterialsHistory } from "./materials-space-history"
import { dispatchMaterialsAttach, type MaterialsTarget } from "./materials-space-events"
import {
  indexMaterialsAssets,
  isMaterialsAssetHidden,
  forgetMaterialsAssets,
  toggleMaterialsFavorite,
  materialsAssets,
  restoreMaterialsAsset,
} from "./materials-space-store"

function attachmentPart(parts: Part[], id: string) {
  for (const part of parts) {
    if (part.type === "file" && part.id === id) return part
    if (part.type === "tool" && part.state.status === "completed") {
      const found = part.state.attachments?.find((item) => item.id === id)
      if (found) return found
    }
  }
}

export function MaterialsSpacePage(props: {
  archive?: { sessions: { id: string; directory: string; title: string }[]; back: () => void }
  onBack: () => void
  onOpenFile: (asset: MaterialsAsset) => void
  onOpenSession: (asset: MaterialsAsset) => void
  target: MaterialsTarget
}) {
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const options = (signal = controller.signal) => ({
    throwOnError: true as const,
    signal: AbortSignal.any([controller.signal, signal, AbortSignal.timeout(20000)]),
  })
  const [history, setHistory] = createStore({ loading: false, more: false, failed: false })
  const archive = props.archive
  const scope = new Set(archive?.sessions.map((session) => session.id))
  const [scanned, setScanned] = createSignal<MaterialsAsset[]>([])
  const scan = createMaterialsHistory({
    signal: controller.signal,
    index: (items) => {
      indexMaterialsAssets(items)
      if (archive) setScanned((current) => mergeMaterialsAssets(current, items))
    },
    list: async (cursor) => {
      if (archive) return { sessions: archive.sessions }
      const result = await globalSDK.client.experimental.session.list({ roots: true, limit: 8, cursor }, options())
      return { sessions: result.data, next: Number(result.response.headers.get("x-next-cursor")) }
    },
    messages: async (session, before) => {
      const result = await globalSDK.client.session.messages(
        { directory: session.directory, sessionID: session.id, limit: 24, before },
        options(),
      )
      return { messages: result.data, next: result.response.headers.get("x-next-cursor") ?? undefined }
    },
  })
  const loadHistory = async (retry = false) => {
    if (history.loading) return
    setHistory("loading", true)
    const result = await scan(retry).catch(() => ({ failed: true, more: false }))
    if (result && !controller.signal.aborted) setHistory({ ...result, loading: false })
  }
  onMount(() => void loadHistory())
  const [view, setView] = createStore<{
    order: MaterialOrder
    renaming?: MaterialsAsset
    importing: string
    category: Category
    mode: "grid" | "list"
    unsaved: boolean
    copies: boolean
    sessionFilter: string
    folder: string
    tag: string
    details?: MaterialsAsset
    dragging?: string[]
    drop?: string
    organizing?: string[]
    recent: boolean
    favorites: boolean
    hide: boolean
    query: string
    kind: "all" | "uploaded" | "generated" | "device"
    directory: string
    selected: string[]
    busy?: string
    recentlyRemoved: MaterialsAsset[]
  }>({
    category: "all",
    importing: "",
    order: "newest",
    mode: "list",
    copies: false,
    sessionFilter: "",
    folder: "",
    tag: "",
    unsaved: false,
    recent: false,
    favorites: false,
    hide: false,
    query: "",
    kind: "all",
    directory: "all",
    selected: [],
    recentlyRemoved: [],
  })
  const [copies, setCopies] = createSignal<LocalCopy[]>([])
  const totalSize = createMemo(() => formatCopySize(copies().reduce((sum, item) => sum + item.size, 0)))
  const saved = createMemo(() => new Map(copies().map((item) => [item.id, item] as const)))
  const [batch, setBatch] = createSignal<MaterialsAsset[]>()
  const [preview, setPreview] = createSignal<{ asset: MaterialsAsset; blob: Blob; local: boolean }>()
  const error = () => showToast({ variant: "error", title: language.t("sidebar.library.storageError") })
  onMount(() => void listCopies().then(setCopies).catch(error))
  const archiveItems = createMemo(() => {
    if (!archive) return materialsAssets()
    const indexed = materialsAssets().filter((item) => scope.has(item.sessionID))
    return mergeMaterialsAssets(
      scanned().filter((item) => !isMaterialsAssetHidden(item.id)),
      indexed,
    )
  })
  const localItems = createMemo(() => (archive ? copies().filter((item) => scope.has(item.sessionID)) : copies()))
  const catalog = createMemo(() => (view.copies ? localItems() : archiveItems()))
  const source = async (
    asset: MaterialsAsset,
    destination?: MaterialsTarget,
    cover = false,
    signal = controller.signal,
    cache?: Map<string, Part[]>,
  ): Promise<Blob | string> => {
    if (asset.sourcePartID) {
      const messageKey = JSON.stringify([asset.directory, asset.sessionID, asset.messageID])
      const parts =
        cache?.get(messageKey) ??
        (await globalSDK.client.session
          .message(
            { sessionID: asset.sessionID, messageID: asset.messageID, directory: asset.directory },
            options(signal),
          )
          .then((result) => result.data.parts)
          .catch((e) => {
            if (!asset.path) throw e
          }))
      if (cache && parts) {
        cache.clear()
        cache.set(messageKey, parts)
      }
      const part = parts && attachmentPart(parts, asset.sourcePartID)
      if (part?.url && /^(data|blob):/.test(part.url)) {
        const response = await fetch(part.url, options(signal))
        if (!response.ok) throw Error("Attachment unavailable")
        return response.blob()
      }
    }
    if (!asset.path) throw Error("Missing file")
    const path = asset.path.replaceAll("\\", "/")
    const root = asset.directory.replaceAll("\\", "/").replace(/\/$/, "")
    const relative = (
      root.match(/^[A-Za-z]:/) ? path.toLowerCase().startsWith(root.toLowerCase() + "/") : path.startsWith(root + "/")
    )
      ? path.slice(root.length + 1)
      : path
    if (cover && (/^(?:[A-Za-z]:|\/)/.test(relative) || relative.split("/").includes("..")))
      throw Error("Outside workspace")
    if (
      destination &&
      asset.directory === destination.targetDirectory &&
      !/^[A-Za-z]:\//.test(relative) &&
      !relative.startsWith("/") &&
      !relative.split("/").includes("..")
    )
      return relative
    const result = await globalSDK.client.file.read(
      { directory: asset.directory, path: relative, encoding: "base64" },
      options(signal),
    )
    if (!result.data.content && result.data.type !== "text") throw Error("Missing bytes")
    const bytes =
      result.data.encoding === "base64"
        ? Uint8Array.from(atob(result.data.content), (c) => c.charCodeAt(0))
        : result.data.content
    return new Blob([bytes], { type: result.data.mimeType || asset.mime })
  }
  const [recent, setRecent] = createSignal(recentMaterials())
  const mark = (id: string, local: boolean, remove = false) => {
    const key = (local ? "copy:" : "chat:") + id
    const rest = recent().filter((item) => item !== key)
    const next = remove ? rest : [key, ...rest].slice(0, 200)
    setRecent(next)
    recordMaterials(next)
  }
  const [office, setOffice] = createSignal<{ copy: LocalCopy; blob: Blob }>()
  const [editor, setEditor] = createSignal<LocalCopy & { document: LibraryDocument }>()
  const [revision, setRevision] = createSignal<{ previous: RevisionSource; version: number }>()
  const replace = (next: RevisionSource, previous?: RevisionSource) => {
    setCopies((items) => items.map((row) => (row.id === next.copy.id ? next.copy : row)))
    setRevision(previous ? { previous, version: next.copy.savedAt } : undefined)
    if (next.copy.document) {
      setEditor({ ...next.copy, document: next.copy.document })
      return
    }
    setOffice(next)
  }
  const undo = (item: LocalCopy) => {
    const entry = revision()
    if (!entry || entry.previous.copy.id !== item.id || saved().get(item.id)?.savedAt !== entry.version) return
    return async () => {
      if (view.busy) return
      setView("busy", item.id)
      const last = entry.previous
      const restored = await writeCopyContent(item, last.blob, last.copy.document).catch(() => undefined)
      setView("busy", undefined)
      if (!restored) {
        error()
        return
      }
      replace({ copy: restored, blob: last.blob })
    }
  }
  const inspect = async (asset: MaterialsAsset, local: boolean) => {
    if (view.busy) return
    setView("busy", asset.id)
    const copy = local && saved().get(asset.id)
    if (copy && copy.document) {
      setView("busy", undefined)
      mark(asset.id, true)
      setEditor({ ...copy, document: copy.document })
      return
    }
    const blob = await (local ? readCopy(asset.id) : source(asset)).catch(() => undefined)
    setView("busy", undefined)
    if (controller.signal.aborted) return
    if (!blob || typeof blob === "string")
      return showToast({ variant: "error", title: language.t("sidebar.materialsAttachFailed") })
    mark(asset.id, local)
    if (copy && copy.id.startsWith("local:office:") && !archive) {
      setOffice({ copy, blob })
      return
    }
    setPreview({ asset, blob, local })
  }
  const save = async (asset: MaterialsAsset, blob: Blob) => {
    if (view.busy) return
    setView("busy", asset.id)
    const item = await saveCopy(asset, blob).catch(() => undefined)
    setView("busy", undefined)
    if (!item) return error()
    setCopies((current) => [item, ...current.filter((row) => row.id !== asset.id)])
    setPreview(undefined)
    setView({ ...reset, copies: true })
  }
  const editCopy = async (id: string, patch: { name: string } | { favorite: boolean }) => {
    if (view.busy) return false
    setView("busy", id)
    const updated = await updateCopy(id, patch).catch(() => undefined)
    setView("busy", undefined)
    if (!updated) {
      error()
      return false
    }
    setCopies((items) => items.map((item) => (item.id === id ? updated : item)))
    if ("name" in patch) setView({ query: "", selected: [] })
    return true
  }
  const importFiles = async (files: File[]) => {
    if (view.busy || !files.length) return
    const added: LocalCopy[] = []
    const failed: string[] = []
    setView("busy", "import")
    for (const [index, file] of files.entries()) {
      if (controller.signal.aborted) break
      setView("importing", index + 1 + " / " + files.length)
      const item = await saveCopy(
        {
          id: "local:" + crypto.randomUUID(),
          name: file.name,
          mime: file.type || "application/octet-stream",
          createdAt: Date.now(),
          directory: "",
          sessionID: "",
          messageID: "",
          sessionTitle: language.t("sidebar.library.device"),
          kind: "uploaded",
        },
        file,
      ).catch(() => undefined)
      if (item) added.push(item)
      else failed.push(file.name)
    }
    setView({ busy: undefined, importing: "" })
    if (added.length) {
      setCopies((items) => [...added, ...items])
      setView({ ...reset, copies: true })
    }
    if (failed.length)
      showToast({ variant: "error", title: language.t("sidebar.library.storageError"), description: failed.join(", ") })
  }
  const erase = async (asset: MaterialsAsset) => {
    if (view.busy || !window.confirm(language.t("sidebar.library.confirm", { name: asset.name }))) return
    setView("busy", asset.id)
    const done = await deleteCopy(asset.id).then(
      () => true,
      () => false,
    )
    setView("busy", undefined)
    if (!done) return error()
    mark(asset.id, true, true)
    try {
      setLabels(forgetCopyLabels(asset.id))
    } catch {
      error()
    }
    setView({ folder: "", tag: "" })
    setCopies((current) => current.filter((row) => row.id !== asset.id))
    setView("selected", (ids) => ids.filter((id) => id !== asset.id))
    setPreview(undefined)
  }
  const attach = async (asset: MaterialsAsset, destination: MaterialsTarget, local: boolean, instruction?: string) => {
    const data = await (local ? readCopy(asset.id) : source(asset, destination))
    if (controller.signal.aborted) return false
    const payload = { ...destination, instruction, url: "", filename: asset.name, mime: asset.mime }
    if (typeof data === "string") return dispatchMaterialsAttach({ ...payload, path: data, directory: asset.directory })
    return dispatchMaterialsAttach({
      ...payload,
      file: new File([data], asset.name, { type: data.type || asset.mime }),
    })
  }
  const [labels, setLabels] = createSignal(readLabels())
  const key = (id: string) => (view.copies ? "copy:" : "chat:") + id
  const label = (asset: MaterialsAsset) => labels()[key(asset.id)]
  const groups = createMemo(() =>
    catalog()
      .map(label)
      .filter((group) => !!group),
  )
  const folders = createMemo(() =>
    [
      ...new Set(
        groups()
          .map((item) => item.folder)
          .filter(Boolean),
      ),
    ].sort(),
  )
  const tags = createMemo(() => [...new Set(groups().flatMap((item) => item.tags))].sort())
  const counts = createMemo(() => {
    const tally = new Map<string, number>()
    for (const group of groups()) if (group.folder) tally.set(group.folder, (tally.get(group.folder) ?? 0) + 1)
    return tally
  })
  const endDrag = () => setView({ dragging: undefined, drop: undefined })
  const drop = (event: DragEvent, folder: string) => {
    const ids = view.dragging
    if (!ids?.length) return
    event.preventDefault()
    event.stopPropagation()
    endDrag()
    try {
      const next = moveMaterials(ids, folder)
      setLabels(next)
      setView({ selected: [], folder: view.folder && !folders().includes(view.folder) ? "" : view.folder })
      showToast({ title: language.t("sidebar.library.moved", { count: ids.length }) })
    } catch {
      error()
    }
  }
  const filtered = createMemo(() =>
    filterMaterialsAssets(
      catalog().filter(
        (a) =>
          (!view.sessionFilter || view.sessionFilter === a.sessionID) &&
          (view.kind !== "device" || !a.sessionID) &&
          (view.kind !== "uploaded" || !!a.sessionID) &&
          (!view.unsaved || !saved().has(a.id)) &&
          (!view.favorites || a.favorite) &&
          (!view.folder || label(a)?.folder === view.folder) &&
          (!view.tag || label(a)?.tags.includes(view.tag)),
      ),
      view.query,
      view.kind === "device" ? "all" : view.kind,
      view.directory,
      view.category,
      view.order,
      label,
    ),
  )
  const rows = createMemo(() => {
    if (!view.recent) return filtered()
    const prefix = view.copies ? "copy:" : "chat:"
    const items = new Map(filtered().map((item) => [prefix + item.id, item]))
    return recent()
      .map((key) => items.get(key))
      .filter((item): item is MaterialsAsset => !!item)
  })
  const download = async () => {
    if (view.busy) return
    const local = view.copies
    const items = rows().filter((item) => selected().has(item.id))
    setView("busy", "zip")
    const result = await downloadMaterials(
      items,
      (item) => (local ? readCopy(item.id) : source(item)),
      controller.signal,
    ).catch((error: unknown) => (error instanceof RangeError ? ("limit" as const) : ("error" as const)))
    setView("busy", undefined)
    if (controller.signal.aborted) return
    if (Array.isArray(result)) {
      if (local === view.copies)
        setView(
          "selected",
          result.filter((id) => rows().some((row) => row.id === id)),
        )
      if (!result.length) return
    }
    showToast({
      variant: "error",
      title: language.t(result === "limit" ? "sidebar.library.zipLimit" : "sidebar.library.zipError"),
    })
  }
  const selected = createMemo(() => new Set(view.selected))
  const selectedSize = createMemo(() =>
    formatCopySize(copies().reduce((sum, item) => (selected().has(item.id) ? sum + item.size : sum), 0)),
  )
  const remove = (items: MaterialsAsset[]) => {
    const ids = new Set(items.map((item) => item.id))
    forgetMaterialsAssets(ids)
    setView("selected", (current) => current.filter((id) => !ids.has(id)))
    setView("recentlyRemoved", (current) => [...items, ...current.filter((item) => !ids.has(item.id))].slice(0, 3000))
  }
  const reuse = async (assets: MaterialsAsset[], instruction?: string) => {
    if (view.busy || !assets.length) return
    const destination = { ...props.target }
    const localCopy = view.copies
    const failed: string[] = []
    for (const asset of assets) {
      if (controller.signal.aborted) return
      setView("busy", asset.id)
      if (!(await attach(asset, destination, localCopy, instruction).catch(() => false))) {
        failed.push(asset.id)
        continue
      }
      mark(asset.id, localCopy)
    }
    setView("busy", undefined)
    if (controller.signal.aborted) return
    if (!failed.length) return props.onBack()
    setView("selected", failed)
    showToast({ variant: "error", title: language.t("sidebar.materialsAttachFailed") })
  }
  const local = async (file: File) => {
    if (view.busy) return
    setView("busy", "local")
    const added = await dispatchMaterialsAttach({
      ...props.target,
      file,
      filename: file.name,
      mime: file.type,
      url: "",
    }).catch(() => false)
    setView("busy", undefined)
    if (added) {
      setPreview(undefined)
      return props.onBack()
    }
    showToast({ variant: "error", title: language.t("sidebar.materialsAttachFailed") })
  }
  const templates = [
    { id: "todo", ext: "md" },
    { id: "minutes", ext: "docx" },
    { id: "brief", ext: "pptx" },
    { id: "plan", ext: "xlsx" },
  ] as const
  const starter = (id: LibraryDocument["template"] | "blank", title: string) => {
    const document: LibraryDocument = {
      template: id === "blank" ? "plan" : id,
      title,
      rows:
        id === "todo"
          ? language
              .t("sidebar.library.tasks")
              .split("、")
              .map((text) => ["", text])
          : id === "brief"
            ? language
                .t("sidebar.library.sections")
                .split("、")
                .map((text) => [text, ""])
            : id === "page"
              ? [["", ""]]
              : [
                  id === "blank" ? ["A", "B", "C", "D"] : language.t("sidebar.library.columns").split(","),
                  ["", "", "", ""],
                ],
    }
    return { blob: documentFile(document), document, ext: document.template === "plan" ? ".csv" : ".md" }
  }
  const create = async (
    id: LibraryDocument["template"] | "blank" | OfficeFormat | "minutes",
    format?: OfficeFormat,
  ) => {
    if (view.busy || archive) return
    setView("busy", "create")
    const title = language.t(`sidebar.library.${id}`)
    const sections =
      id === "minutes"
        ? language.t("sidebar.library.agenda").split("、")
        : id === "brief"
          ? language.t("sidebar.library.sections").split("、")
          : id === "plan"
            ? language.t("sidebar.library.columns").split(",")
            : []
    const officeFile = async (type: OfficeFormat) =>
      newOfficeFile(type, title, sections)
        .then((blob) => ({ blob, ext: "." + type, document: undefined }))
        .catch(() => undefined)
    const file =
      id === "minutes"
        ? await officeFile("docx")
        : id === "docx" || id === "pptx" || id === "xlsx"
          ? await officeFile(id)
          : format
            ? await officeFile(format)
            : starter(id, title)
    if (!file) {
      setView("busy", undefined)
      showToast({ variant: "error", title: language.t("sidebar.library.editorError") })
      return
    }
    const ext = file.ext
    const blob = file.blob
    const document = file.document
    const names = new Set(copies().map((item) => item.name))
    let name = title + ext
    for (let n = 2; names.has(name); n++) name = title + " (" + n + ")" + ext
    const copy = await saveCopy(
      {
        id: (document ? "local:" : "local:office:") + crypto.randomUUID(),
        name,
        mime: blob.type,
        createdAt: Date.now(),
        directory: "",
        sessionID: "",
        messageID: "",
        sessionTitle: language.t("sidebar.library.createdLocal"),
        kind: "uploaded",
      },
      blob,
      document,
    ).catch(() => undefined)
    setView("busy", undefined)
    if (!copy) {
      error()
      return
    }
    setCopies((items) => [copy, ...items])
    setView({ ...reset, copies: true })
    mark(copy.id, true)
    if (!document) {
      setOffice({ copy, blob })
      return
    }
    setEditor({ ...copy, document })
  }
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" })
  const reset = {
    order: "newest",
    sessionFilter: "",
    folder: "",
    tag: "",
    unsaved: false,
    recent: false,
    favorites: false,
    query: "",
    kind: "all",
    directory: "all",
    category: "all",
    selected: [] as string[],
  } as const
  const categoryFormat = () => (view.category === "sheet" ? "xlsx" : view.category === "slides" ? "pptx" : "docx")
  let importer!: HTMLInputElement
  let picker!: HTMLInputElement
  return (
    <main class="library min-h-0 min-w-0 flex-1 overflow-y-auto text-foreground text-ui-sm">
      <Show when={office()} keyed>
        {(item) => (
          <MaterialsOfficeEditor
            copy={item.copy}
            blob={item.blob}
            onSave={(copy) => setCopies((items) => items.map((row) => (row.id === copy.id ? copy : row)))}
            onBack={() => {
              setRevision(undefined)
              setOffice(undefined)
            }}
            undo={undo(item.copy)}
            onReplace={replace}
            busy={!!view.busy}
            onAttach={(copy, instruction) => void reuse([copy], instruction)}
          />
        )}
      </Show>
      <Show when={editor()} keyed>
        {(item) => (
          <MaterialsEditor
            copy={item}
            document={item.document}
            onBack={() => {
              setRevision(undefined)
              setEditor(undefined)
            }}
            onSave={(copy) => setCopies((items) => items.map((row) => (row.id === copy.id ? copy : row)))}
            undo={undo(item)}
            onReplace={replace}
            busy={!!view.busy}
            onAttach={(copy, instruction) => void reuse([copy], instruction)}
          />
        )}
      </Show>
      <div hidden={!!editor() || !!office()} class="mx-auto max-w-[1440px]">
        <div class="flex flex-wrap items-center gap-3">
          <IconButton
            icon="arrow-left"
            variant="ghost"
            aria-label={language.t(archive ? "sidebar.archiveBack" : "sidebar.backToTasks")}
            onClick={archive?.back ?? props.onBack}
          />
          <h1 class="font-semibold" style={{ "font-size": "24px" }}>
            {language.t("sidebar.materials")}
          </h1>
          <span class="lib-count">{rows().length}</span>
          <span class="flex-1" />
          <label class="lib-search flex items-center gap-2 rounded-full border border-border px-4 h-9 focus-within:border-foreground">
            <Icon name="magnifying-glass" size="small" />
            <input
              type="search"
              class="min-w-0 flex-1 bg-transparent outline-none"
              aria-label={language.t("sidebar.materialsSearch")}
              placeholder={language.t("sidebar.materialsSearch")}
              value={view.query}
              onInput={(e) => setView({ query: e.currentTarget.value, selected: [] })}
            />
          </label>
          <Show when={!archive}>
            <input
              type="file"
              ref={importer}
              hidden
              multiple
              data-library-import
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? [])
                event.currentTarget.value = ""
                void importFiles(files)
              }}
            />
            <Button variant="secondary" disabled={!!view.busy} onClick={() => importer.click()}>
              {view.importing || language.t("sidebar.library.import")}
            </Button>
            <input
              hidden
              ref={picker}
              type="file"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0]
                if (file) void local(file)
                e.currentTarget.value = ""
              }}
            />
            <button class="lib-tab" onClick={() => picker.click()}>
              <Icon name="plus" size="small" />
              {language.t("sidebar.library.upload")}
            </button>
            <details
              class="lib-create"
              onFocusOut={(e) => {
                if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)))
                  e.currentTarget.open = false
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") e.currentTarget.open = false
              }}
            >
              <summary class="lib-add flex items-center gap-1 rounded-full px-4 h-9">
                <Icon name="plus" size="small" />
                {language.t("common.create")}
              </summary>
              <div>
                <For each={[...officeFormats, "page", "blank", "todo", "brief", "plan"] as const}>
                  {(id) => (
                    <button
                      disabled={!!view.busy}
                      onClick={(e) => {
                        e.currentTarget.closest("details")?.removeAttribute("open")
                        void create(id)
                      }}
                    >
                      {language.t(`sidebar.library.${id}`)}{" "}
                      <small>
                        {id === "plan" || id === "blank"
                          ? "CSV"
                          : id === "brief" || id === "todo" || id === "page"
                            ? "MD"
                            : id.toUpperCase()}
                      </small>
                    </button>
                  )}
                </For>
              </div>
            </details>
          </Show>
        </div>
        <Show when={archive}>
          {(context) => (
            <div class="flex gap-2 items-center text-ui-sm mt-4 text-foreground-subtle">
              <Icon name="archive" size="small" />
              <button class="shrink-0 underline" onClick={context().back}>
                {language.t("sidebar.archiveRecords")}
              </button>
              <span>/</span>
              <span class="truncate">
                {context().sessions.length === 1
                  ? context().sessions[0]!.title
                  : language.t("sidebar.archiveScope", { count: context().sessions.length })}
              </span>
            </div>
          )}
        </Show>
        <div class="lib-nav flex flex-wrap items-center gap-1 mt-5">
          <button class="lib-tab" aria-pressed={!view.copies} onClick={() => setView({ ...reset, copies: false })}>
            {language.t("sidebar.library.history")}
          </button>
          <button class="lib-tab" aria-pressed={view.copies} onClick={() => setView({ ...reset, copies: true })}>
            {language.t("sidebar.library.copies")} · {localItems().length}
          </button>
          <div class="lib-types">
            <For each={categories}>
              {(category) => (
                <button
                  class="lib-tab"
                  aria-pressed={view.category === category}
                  onClick={() => setView({ category, selected: [] })}
                >
                  {category === "all"
                    ? language.t("sidebar.materialsFilter.all")
                    : language.t(`sidebar.library.${category}`)}
                </button>
              )}
            </For>
          </div>
          <div class="lib-display">
            <select
              aria-label={language.t("sidebar.library.sort")}
              class="h-8 max-w-44 rounded-lg border border-border bg-background px-2 text-ui-xs"
              value={view.recent ? "recent" : view.order}
              onChange={(e) => setView({ recent: false, order: e.currentTarget.value as MaterialOrder })}
            >
              <Show when={view.recent}>
                <option value="recent">{language.t("sidebar.library.recent")}</option>
              </Show>
              <For each={view.copies ? orders : orders.slice(0, 3)}>
                {(order) => <option value={order}>{language.t(`sidebar.library.${order}`)}</option>}
              </For>
            </select>
            <For each={["list", "grid"] as const}>
              {(mode) => (
                <button
                  class="lib-tab"
                  aria-label={language.t(`sidebar.library.${mode}`)}
                  aria-pressed={view.mode === mode}
                  onClick={() => setView("mode", mode)}
                >
                  <Show when={mode === "grid"} fallback={<Icon name="bullet-list" size="small" />}>
                    <span class="lib-grid-icon" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                  </Show>
                </button>
              )}
            </For>
          </div>
        </div>
        <Show
          when={
            !archive &&
            !view.copies &&
            !view.folder &&
            !view.tag &&
            !view.unsaved &&
            !view.recent &&
            !view.favorites &&
            !view.hide &&
            !view.query &&
            view.category === "all" &&
            view.kind === "all" &&
            view.directory === "all"
          }
        >
          <div class="flex items-center gap-2 mt-7 text-foreground-subtle">
            {language.t("sidebar.library.start")}
            <IconButton
              icon="close-small"
              size="small"
              variant="ghost"
              aria-label={language.t("common.close")}
              onClick={() => setView("hide", true)}
            />
          </div>
          <div class="lib-office-formats">
            <For each={officeFormats}>
              {(format) => (
                <button data-create-office={format} disabled={!!view.busy} onClick={() => void create(format)}>
                  <FileIcon node={{ path: "new." + format, type: "file" }} class="size-7 shrink-0" />
                  <span>{language.t(`sidebar.library.${format}`)}</span>
                  <small>{format.toUpperCase()}</small>
                </button>
              )}
            </For>
          </div>
          <div class="lib-templates">
            <For each={templates}>
              {(item) => {
                const name = () => language.t(`sidebar.library.${item.id}`)
                return (
                  <button
                    disabled={!!view.busy}
                    onClick={() => void create(item.id, item.ext === "md" ? undefined : item.ext)}
                  >
                    <div class="lib-cover" data-template={item.id} aria-hidden="true">
                      <div>
                        <strong>{name()}</strong>
                        <i />
                        <i />
                        <i />
                      </div>
                    </div>
                    <div class="mt-2 font-medium">
                      {name()} <small class="text-foreground-subtle">{item.ext.toUpperCase()}</small>
                    </div>
                  </button>
                )
              }}
            </For>
          </div>
          <p class="text-ui-xs text-foreground-subtle mt-3">{language.t("sidebar.library.hint")}</p>
        </Show>
        <div class="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <For each={["all", "uploaded", "generated"] as const}>
            {(kind) => (
              <button class="lib-tab" aria-pressed={view.kind === kind} onClick={() => setView({ kind, selected: [] })}>
                {language.t(`sidebar.materialsFilter.${kind}`)}
              </button>
            )}
          </For>
          <Show when={view.copies && !archive}>
            <button
              class="lib-tab"
              aria-pressed={view.kind === "device"}
              onClick={() => setView({ kind: "device", selected: [] })}
            >
              {language.t("sidebar.library.device")}
            </button>
          </Show>
          <span class="flex-1" />
          <button
            class="lib-tab"
            aria-pressed={view.recent}
            onClick={() => setView({ recent: !view.recent, selected: [] })}
          >
            {language.t("sidebar.library.recent")}
          </button>
          <button
            class="lib-tab"
            aria-pressed={view.favorites}
            onClick={() => setView({ favorites: !view.favorites, selected: [] })}
          >
            {language.t("sidebar.library.favorites")}
          </button>
          <Show when={!view.copies && saved().size}>
            <button
              class="lib-tab"
              aria-pressed={view.unsaved}
              onClick={() => setView({ unsaved: !view.unsaved, selected: [] })}
            >
              {language.t("sidebar.library.unsaved")}
            </button>
          </Show>
          <Show when={archive && archive.sessions.length > 1}>
            <select
              aria-label={language.t("sidebar.archiveSources")}
              class="h-8 max-w-44 rounded-lg border border-border bg-background px-2 text-ui-xs"
              value={view.sessionFilter}
              onChange={(e) => setView({ sessionFilter: e.currentTarget.value, selected: [] })}
            >
              <option value="">{language.t("sidebar.archiveSources")}</option>
              <For each={archive?.sessions}>
                {(session) => <option value={session.id}>{session.title || session.id}</option>}
              </For>
            </select>
          </Show>
          <Show when={folders().length || view.folder}>
            <select
              class="h-8 max-w-40 rounded-lg border border-border bg-background px-2 text-ui-xs"
              aria-label={language.t("sidebar.library.allFolders")}
              value={view.folder}
              onChange={(e) => setView({ folder: e.currentTarget.value, selected: [] })}
            >
              <option value="">{language.t("sidebar.library.allFolders")}</option>
              <For each={folders()}>{(name) => <option value={name}>{name}</option>}</For>
            </select>
          </Show>
          <Show when={tags().length || view.tag}>
            <select
              class="h-8 max-w-40 rounded-lg border border-border bg-background px-2 text-ui-xs"
              aria-label={language.t("sidebar.library.allTags")}
              value={view.tag}
              onChange={(e) => setView({ tag: e.currentTarget.value, selected: [] })}
            >
              <option value="">{language.t("sidebar.library.allTags")}</option>
              <For each={tags()}>{(name) => <option value={name}>{name}</option>}</For>
            </select>
          </Show>
          <select
            aria-label={language.t("sidebar.materialsWorkspaceFilter")}
            class="h-8 max-w-full rounded-lg border border-border bg-background px-2 text-ui-xs"
            value={view.directory}
            onChange={(e) => setView({ directory: e.currentTarget.value, selected: [] })}
          >
            <option value="all">{language.t("sidebar.materialsAllWorkspaces")}</option>
            <For each={materialsDirectories(catalog())}>{(item) => <option value={item}>{item}</option>}</For>
          </select>
          <Show when={rows().length}>
            <label class="flex items-center gap-2 text-ui-xs">
              <input
                type="checkbox"
                checked={rows().every((a) => selected().has(a.id))}
                onChange={(e) => setView("selected", e.currentTarget.checked ? rows().map((a) => a.id) : [])}
              />
              {language.t("sidebar.materialsSelectVisible")}
            </label>
          </Show>
          <Show when={view.selected.length}>
            <Show when={!view.copies}>
              <Button
                variant="secondary"
                size="small"
                disabled={!!view.busy}
                onClick={() => setBatch(rows().filter((item) => selected().has(item.id)))}
              >
                {language.t("sidebar.library.batchSave")}
              </Button>
            </Show>
            <Show when={view.copies}>
              <span class="text-ui-xs text-foreground-subtle">{selectedSize()}</span>
            </Show>
            <Button
              variant="secondary"
              size="small"
              disabled={!!view.busy}
              onClick={() => setView("organizing", view.selected.map(key))}
            >
              {language.t("sidebar.library.organize")}
            </Button>
            <Button variant="secondary" size="small" disabled={!!view.busy} onClick={() => void download()}>
              {view.busy === "zip" ? language.t("common.loading") : language.t("sidebar.library.zip")}
            </Button>
            <Button
              variant="secondary"
              size="small"
              disabled={!!view.busy}
              onClick={() => void reuse(rows().filter((asset) => selected().has(asset.id)))}
            >
              {language.t("sidebar.library.addMany", { count: view.selected.length })}
            </Button>
            <Show when={!view.copies}>
              <Button
                variant="ghost"
                size="small"
                disabled={!!view.busy}
                onClick={() => remove(rows().filter((item) => selected().has(item.id)))}
              >
                {language.t("sidebar.materialsRemoveSelected", { count: view.selected.length })}
              </Button>
            </Show>
          </Show>
        </div>
        <div class="flex flex-wrap items-center gap-2 mt-3 text-ui-xs text-foreground-subtle" role="status">
          <Show
            when={view.copies || history.loading}
            fallback={
              <>
                <Show when={history.failed}>
                  {language.t("sidebar.library.failed")}
                  <Button size="small" variant="ghost" onClick={() => void loadHistory(true)}>
                    {language.t("sidebar.library.retry")}
                  </Button>
                </Show>
                <Show when={history.more}>
                  <Button size="small" variant="secondary" onClick={() => void loadHistory()}>
                    {language.t("sidebar.library.more")}
                  </Button>
                </Show>
              </>
            }
          >
            {view.copies
              ? language.t("sidebar.library.storage", {
                  size: archive ? formatCopySize(localItems().reduce((sum, item) => sum + item.size, 0)) : totalSize(),
                }) +
                " · " +
                language.t("sidebar.library.copyHint")
              : language.t("sidebar.library.scanning")}
          </Show>
        </div>
        <Show when={view.recentlyRemoved.length > 0}>
          <div class="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle">
            <span>{language.t("sidebar.materialsRemovedUndo")}</span>
            <For each={view.recentlyRemoved}>
              {(asset) => (
                <Button
                  variant="ghost"
                  size="small"
                  onClick={() => {
                    restoreMaterialsAsset(asset)
                    setView("recentlyRemoved", (current) => current.filter((item) => item.id !== asset.id))
                  }}
                >
                  {asset.name} · {language.t("sidebar.materialsUndo")}
                </Button>
              )}
            </For>
          </div>
        </Show>
        <Show when={folders().length}>
          <div
            class="lib-folders bg-background"
            data-dragging={!!view.dragging}
            aria-label={language.t("sidebar.library.dragHint")}
          >
            <For each={[...folders(), ""]}>
              {(folder) => (
                <button
                  type="button"
                  data-lib-folder={folder}
                  data-over={view.drop === folder}
                  aria-pressed={!!folder && view.folder === folder}
                  disabled={!folder && !view.dragging}
                  title={folder || language.t("sidebar.library.unfile")}
                  onClick={() => {
                    if (folder) setView({ folder: view.folder === folder ? "" : folder, selected: [] })
                  }}
                  onDragOver={(event) => {
                    if (!view.dragging) return
                    event.preventDefault()
                    event.stopPropagation()
                    if (event.dataTransfer) event.dataTransfer.dropEffect = "move"
                    setView("drop", folder)
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setView("drop", undefined)
                  }}
                  onDrop={(event) => drop(event, folder)}
                >
                  <Icon name={folder ? "folder" : "arrow-left"} size="small" />
                  <span class="truncate">{folder || language.t("sidebar.library.unfile")}</span>
                  <Show when={folder}>
                    <small>{counts().get(folder)}</small>
                  </Show>
                </button>
              )}
            </For>
            <Show when={!view.dragging}>
              <small>{language.t("sidebar.library.dragHint")}</small>
            </Show>
          </div>
        </Show>
        <div class="mt-4 lib-results" data-mode={view.mode}>
          <Show
            when={rows().length}
            fallback={
              <div class="py-20 text-center text-ui-sm text-foreground-subtle">
                <Show
                  when={
                    view.sessionFilter ||
                    view.folder ||
                    view.tag ||
                    view.unsaved ||
                    view.recent ||
                    view.favorites ||
                    view.query ||
                    view.kind !== "all" ||
                    view.category !== "all" ||
                    view.directory !== "all"
                  }
                  fallback={
                    view.copies
                      ? language.t(archive ? "sidebar.archiveNoCopies" : "sidebar.library.noCopies")
                      : history.loading || history.failed
                        ? null
                        : language.t(archive ? "sidebar.archiveNoFiles" : "sidebar.materialsEmpty")
                  }
                >
                  {language.t("sidebar.materialsNoMatches")}{" "}
                  <Button variant="ghost" onClick={() => setView(reset)}>
                    {language.t("sidebar.library.reset")}
                  </Button>
                </Show>
                <Show
                  when={
                    !archive &&
                    (view.category === "document" || view.category === "sheet" || view.category === "slides")
                  }
                >
                  <div class="mt-4">
                    <Button variant="secondary" disabled={!!view.busy} onClick={() => void create(categoryFormat())}>
                      ＋ {language.t(`sidebar.library.${categoryFormat()}`)}
                    </Button>
                  </div>
                </Show>
              </div>
            }
          >
            <For each={rows()}>
              {(asset) => (
                <article
                  draggable={!view.busy}
                  data-selected={selected().has(asset.id)}
                  onDragStart={(event) => {
                    if (view.busy || !event.dataTransfer) return
                    event.dataTransfer.setData("application/x-novaway-library", "move")
                    event.dataTransfer.effectAllowed = "move"
                    setView("dragging", selected().has(asset.id) ? view.selected.map(key) : [key(asset.id)])
                  }}
                  onDragEnd={endDrag}
                  class="group flex items-center gap-3 border-b border-border px-2 py-3 hover:bg-surface/60"
                >
                  <Show when={view.mode === "grid"}>
                    <MaterialsCover
                      asset={asset}
                      read={() => (view.copies ? readCopy(asset.id) : source(asset, undefined, true))}
                      open={() => void inspect(asset, view.copies)}
                    />
                  </Show>
                  <input
                    type="checkbox"
                    aria-label={language.t("sidebar.materialsSelect", { title: asset.name })}
                    checked={selected().has(asset.id)}
                    onChange={(event) =>
                      setView("selected", (current) =>
                        event.currentTarget.checked
                          ? [...new Set([...current, asset.id])]
                          : current.filter((id) => id !== asset.id),
                      )
                    }
                  />
                  <FileIcon node={{ path: asset.path || asset.name, type: "file" }} class="size-8 shrink-0" />
                  <button
                    type="button"
                    class="min-w-0 flex-1 text-left"
                    onClick={() => void inspect(asset, view.copies)}
                  >
                    <span class="block truncate text-ui-sm font-medium text-foreground">{asset.name}</span>
                    <span class="mt-1 block truncate text-ui-xs text-foreground-subtle">
                      {asset.sessionID
                        ? [language.t(`sidebar.materialsFilter.${asset.kind}`), asset.sessionTitle || asset.directory]
                            .filter(Boolean)
                            .join(" · ")
                        : language.t("sidebar.library.device")}{" "}
                      · {date.format(new Date(materialTime(asset)))}
                      {"size" in asset && typeof asset.size === "number" && " · " + formatCopySize(asset.size)}
                    </span>
                    <Show when={label(asset)}>
                      {(item) => (
                        <span class="mt-1 block truncate text-ui-xs text-foreground-subtle">
                          {[item().folder, ...item().tags.map((tag) => "#" + tag)].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </Show>
                  </button>
                  <div class="lib-actions flex flex-wrap items-center gap-1">
                    <Show when={!view.copies && saved().get(asset.id)}>
                      {(copy) => (
                        <Button
                          size="small"
                          variant="ghost"
                          disabled={!!view.busy}
                          onClick={() => void inspect(copy(), true)}
                        >
                          {language.t("sidebar.library.openCopy")}
                        </Button>
                      )}
                    </Show>
                    <IconButton
                      icon="sidebar"
                      variant="ghost"
                      size="small"
                      aria-label={language.t("sidebar.library.details")}
                      disabled={!!view.busy}
                      onClick={() => setView("details", asset)}
                    />
                    <Show when={view.copies}>
                      <IconButton
                        icon="pencil-line"
                        size="small"
                        variant="ghost"
                        aria-label={language.t("sidebar.library.rename")}
                        disabled={!!view.busy}
                        onClick={() => setView("renaming", asset)}
                      />
                    </Show>
                    <button
                      class="lib-star"
                      disabled={!!view.busy}
                      aria-pressed={!!asset.favorite}
                      aria-label={language.t(asset.favorite ? "sidebar.library.unstar" : "sidebar.library.star")}
                      onClick={() => {
                        if (view.favorites) setView("selected", (ids) => ids.filter((id) => id !== asset.id))
                        if (view.copies) return void editCopy(asset.id, { favorite: !asset.favorite })
                        toggleMaterialsFavorite(asset.id)
                      }}
                    >
                      {asset.favorite ? "★" : "☆"}
                    </button>
                    <Button variant="secondary" size="small" disabled={!!view.busy} onClick={() => void reuse([asset])}>
                      {view.busy === asset.id ? language.t("common.loading") : language.t("sidebar.materialsAddToChat")}
                    </Button>
                  </div>
                </article>
              )}
            </For>
          </Show>
        </div>
        <Show when={view.details} keyed>
          {(asset) => {
            const close = () => setView("details", undefined)
            return (
              <MaterialsDetails
                item={asset}
                copy={saved().get(asset.id)}
                local={view.copies}
                group={label(asset)}
                close={close}
                preview={() => {
                  close()
                  void inspect(asset, view.copies)
                }}
                openFile={() => {
                  close()
                  props.onOpenFile(asset)
                }}
                openSource={() => {
                  close()
                  props.onOpenSession(asset)
                }}
                remove={() => {
                  close()
                  remove([asset])
                }}
                organize={() => setView({ details: undefined, organizing: [key(asset.id)] })}
                filterFolder={(folder) => setView({ details: undefined, folder, selected: [] })}
                filterTag={(tag) => setView({ details: undefined, tag, selected: [] })}
              />
            )
          }}
        </Show>
        <Show when={batch()} keyed>
          {(items) => (
            <SaveMaterials
              items={items}
              read={(asset, signal, cache) => source(asset, undefined, false, signal, cache)}
              onUpdate={(next, pending) => {
                setCopies(next)
                setView("selected", pending)
              }}
              onClose={() => setBatch(undefined)}
              onView={() => {
                setBatch(undefined)
                setView({ ...reset, copies: true })
              }}
            />
          )}
        </Show>
        <Show when={view.renaming} keyed>
          {(asset) => (
            <RenameCopy
              name={asset.name}
              onSave={(name) => editCopy(asset.id, { name })}
              onClose={() => setView("renaming", undefined)}
            />
          )}
        </Show>
        <Show when={view.organizing} keyed>
          {(ids) => (
            <OrganizeMaterials
              ids={ids}
              folders={folders()}
              labels={labels()}
              onClose={() => setView("organizing", undefined)}
              onSave={(next) => {
                setLabels(next)
                setView({ folder: "", tag: "", selected: [] })
              }}
            />
          )}
        </Show>
        <Show when={preview()} keyed>
          {(item) => (
            <MaterialsPreview
              asset={item.asset}
              blob={item.blob}
              saved={item.local}
              onEdit={
                item.local && !archive
                  ? () => {
                      const copy = saved().get(item.asset.id)
                      if (!copy) return
                      setPreview(undefined)
                      setOffice({ copy, blob: item.blob })
                    }
                  : undefined
              }
              existing={saved().has(item.asset.id)}
              busy={!!view.busy}
              onClose={() => setPreview(undefined)}
              onAttach={() =>
                void local(new File([item.blob], item.asset.name, { type: item.blob.type || item.asset.mime }))
              }
              onDelete={() => void erase(item.asset)}
              onSave={() => void save(item.asset, item.blob)}
            />
          )}
        </Show>
        <p class="mt-5 text-ui-xs text-foreground-subtle">{language.t("sidebar.materialsDescription")}</p>
      </div>
    </main>
  )
}
