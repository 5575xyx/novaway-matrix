import { useSessionIdentity } from "@/context/session-identity"
import { batch, createEffect, createMemo, on, onCleanup, untrack } from "solid-js"
import { createStore, produce, reconcile } from "solid-js/store"
import { createSimpleContext } from "@novaway/ui/context"
import { showToast } from "@novaway/ui/toast"
import { useParams } from "@solidjs/router"
import { getFilename } from "@novaway/core/util/path"
import { officeFormatOf } from "@novaway/core/office/engine/formats"
import { useSDK } from "./sdk"
import { useSync } from "./sync"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { createPathHelpers } from "./file/path"
import { approxBytes, createFileContentCache } from "./file/content-cache"
import { createFileViewCache } from "./file/view-cache"
import { createFileTreeStore } from "./file/tree-store"
import { getFileMediaPreviewFormat } from "@/pages/session/file-preview-media"
import { isImagePreviewPath } from "@/pages/session/office-preview-utils"
import * as RecentFiles from "./file/recent-files"
import { invalidateFromWatcher, isPreviewRefreshPath, nextMediaRevision, nextPreviewRevision } from "./file/watcher"
import {
  selectionFromLines,
  type FileState,
  type FileSelection,
  type FileViewState,
  type SelectedLineRange,
} from "./file/types"

export type { FileSelection, SelectedLineRange, FileViewState, FileState }
export { selectionFromLines }
export { getFileContentBytesTotal, getFileContentEntryCount } from "./file/content-cache"

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  return fallback
}

export const { use: useFile, provider: FileProvider } = createSimpleContext({
  name: "File",
  gate: false,
  init: () => {
    const sdk = useSDK()
    const platform = usePlatform()
    useSync()
    const params = useSessionIdentity(useParams)
    const language = useLanguage()
    const layout = useLayout()

    const scope = createMemo(() => sdk.directory)
    const path = createPathHelpers(scope)
    const tabs = layout.tabs(() => `${params.dir}${params.id ? "/" + params.id : ""}`)

    // 项目目录之外的文件:服务端接口有工作区边界读不到,桌面端用主进程本地读写
    // 当「纯文件阅读器/编辑器」用;网页端没有本地通道,仍走服务端(会得到越界报错)。
    // 注意 normalize() 会把项目内绝对路径剥成相对路径 —— 相对路径(无盘符/非根起头)
    // 本身就是"在项目内"的标志;剥不掉根的绝对路径才是项目外的。
    const isExternalFile = (file: string) => {
      if (!/^[A-Za-z]:/.test(file) && !file.startsWith("\\\\") && !file.startsWith("/")) return false
      const root = (scope() ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
      if (!root) return false
      const target = file.replace(/\\/g, "/").toLowerCase()
      return target !== root && !target.startsWith(`${root}/`)
    }

    /**
     * 最近打开过的文件。
     *
     * 按工作区共享到 RecentFiles：会话侧在这里写入，外壳侧的侧栏文件树也读同一份。
     */
    const rememberRecent = (file: string) => RecentFiles.rememberRecent(scope() ?? "", file)

    const inflight = new Map<string, Promise<void>>()
    const [revision, setRevision] = createStore<Record<string, number>>({})
    const [previewRevision, setPreviewRevision] = createStore<Record<string, number>>({})
    const [store, setStore] = createStore<{
      file: Record<string, FileState>
    }>({
      file: {},
    })

    const tree = createFileTreeStore({
      scope,
      normalizeDir: path.normalizeDir,
      list: (dir, signal) => sdk.client.file.list({ path: dir }, { signal }).then((x) => x.data ?? []),
      onError: (message) => {
        showToast({
          variant: "error",
          title: language.t("toast.file.listFailed.title"),
          description: message,
        })
      },
    })

    /**
     * 仍然打开的标签页对应的文件路径。
     *
     * 这些是「必须留住内容」的集合：用户随时会切回来，内容一旦被逐出，
     * 预览就是一片空白（而且没有任何东西会再把它拉回来）。
     */
    const pinnedPaths = () => {
      const set = new Set<string>()
      for (const tab of tabs.all()) {
        const target = path.pathFromTab(tab)
        if (target) set.add(target)
      }
      return set
    }

    const openPaths = createMemo(pinnedPaths)
    const evict = (file: string) =>
      setStore(
        "file",
        produce((files) => {
          delete files[file]
        }),
      )
    const contents = createFileContentCache((file) => openPaths().has(file) || !!store.file[file]?.loading, evict)
    createEffect(
      on(
        openPaths,
        (current, previous) => {
          contents.trim()
          if (!previous) return
          for (const file of previous) {
            if (current.has(file)) continue
            if (revision[file] !== undefined)
              setRevision(
                produce((values) => {
                  delete values[file]
                }),
              )
            if (previewRevision[file] !== undefined)
              setPreviewRevision(
                produce((values) => {
                  delete values[file]
                }),
              )
          }
        },
        { defer: true },
      ),
    )

    let controller = new AbortController()
    const refreshes = new Map<string, ReturnType<typeof setTimeout> | undefined>()
    const reset = () => {
      for (const timer of refreshes.values()) if (timer !== undefined) clearTimeout(timer)
      refreshes.clear()
      controller.abort()
      inflight.clear()
      contents.clear()
    }
    createEffect(
      on(scope, () => {
        reset()
        controller = new AbortController()
        batch(() => {
          setStore("file", reconcile({}))
          setRevision(reconcile({}))
          setPreviewRevision(reconcile({}))
          tree.reset()
        })
      }),
    )
    const viewCache = createFileViewCache()
    const view = createMemo(() => viewCache.load(scope(), params.id))

    const ensure = (file: string) => {
      if (!file) return
      if (store.file[file]) return
      setStore("file", file, { path: file, name: getFilename(file) })
    }

    const setLoading = (file: string) => {
      setStore(
        "file",
        file,
        produce((draft) => {
          draft.loading = true
          draft.error = undefined
        }),
      )
    }

    const setLoaded = (file: string, content: FileState["content"]) => {
      setStore(
        "file",
        file,
        produce((draft) => {
          draft.loaded = true
          draft.loading = false
          draft.error = undefined
          draft.content = content
        }),
      )
      contents.touch(file, content ? approxBytes(content) : 0)
      untrack(() => contents.trim(file))
    }

    const setLoadError = (file: string, message: string) => {
      setStore(
        "file",
        file,
        produce((draft) => {
          draft.loading = false
          draft.error = message
        }),
      )
      const content = store.file[file]?.content
      contents.touch(file, content ? approxBytes(content) : 0)
      untrack(() => contents.trim(file))
      showToast({
        variant: "error",
        title: language.t("toast.file.loadFailed.title"),
        description: message,
      })
    }

    const load = (input: string, options?: { force?: boolean; background?: boolean }) => {
      const file = path.normalize(input)
      if (!file) return Promise.resolve()

      const directory = scope()
      const signal = controller.signal
      const key = `${directory}\n${file}`
      ensure(file)

      const current = store.file[file]
      if (getFileMediaPreviewFormat(file)) {
        setLoaded(file, { type: "binary", content: "", encoding: "base64" })
        if (!options?.background) rememberRecent(file)
        return Promise.resolve()
      }
      if (!options?.force && current?.loaded) return Promise.resolve()

      const pending = inflight.get(key)
      if (pending) return pending

      setLoading(file)

      // 项目外文件:桌面端走本地读取。二进制(Office/PDF/图片)不在文本通道读 ——
      // file-tabs 会用本地 base64 通道单独取,这里只把状态置为已加载让预览分支渲染。
      if (isExternalFile(file) && platform.readLocalFileText) {
        const binary = /\.(docx|pptx|xlsx|pdf|png|jpe?g|gif|webp|bmp|svg)$/i.test(file)
        const promise = (binary ? Promise.resolve("") : platform.readLocalFileText(file))
          .then((content) => {
            if (signal.aborted || scope() !== directory || inflight.get(key) !== promise) return
            if (content === null) {
              setLoadError(file, "无法读取该文件(可能不存在、过大或不是文本文件)")
              return
            }
            setLoaded(file, { type: "text", content })
            if (!options?.background) rememberRecent(file)
          })
          .catch((error) => {
            if (!signal.aborted && scope() === directory && inflight.get(key) === promise)
              setLoadError(file, errorMessage(error, language.t("error.chain.unknown")))
          })
          .finally(() => {
            if (inflight.get(key) === promise) inflight.delete(key)
          })
        inflight.set(key, promise)
        return promise
      }

      const promise = sdk.client.file
        .read({ path: file }, { signal })
        .then((x) => {
          if (signal.aborted || scope() !== directory || inflight.get(key) !== promise) return
          // SDK 不 reject，失败藏在 x.error 里。原来只取 x.data：越界被拒和「空的读成功」
          // 长成同一个 loaded 状态，聊天区那道 `?.error` 闸门永远等不到东西。
          if (x.error) {
            setLoadError(file, x.error.data.message || language.t("error.chain.unknown"))
            return
          }
          const content = x.data
          setLoaded(file, content)
          if (!options?.background) rememberRecent(file)
        })
        .catch((e) => {
          if (signal.aborted || scope() !== directory || inflight.get(key) !== promise) return
          setLoadError(file, errorMessage(e, language.t("error.chain.unknown")))
        })
        .finally(() => {
          if (inflight.get(key) === promise) inflight.delete(key)
        })

      inflight.set(key, promise)
      return promise
    }

    const write = async (input: string, content: string, expectedBaselineSha256?: string) => {
      const file = path.normalize(input)
      if (!file) return
      const signal = controller.signal
      const directory = scope()
      const saved = () => {
        if (signal.aborted || scope() !== directory) return
        inflight.delete(directory + "\n" + file)
        ensure(file)
        const current = store.file[file]?.content
        setLoaded(file, { ...(current ?? {}), type: "text", content })
      }
      // 项目外文件:桌面端写回本地,保存后与项目内文件保持同样的已加载状态。
      if (isExternalFile(file) && platform.writeLocalFileText) {
        const ok = await platform.writeLocalFileText(file, content, expectedBaselineSha256)
        if (!ok) throw new Error("保存失败：文件版本可能已变化或无法写入，请核对后重试。")
        return saved()
      }
      const result = await sdk.client.file.write({ path: file, content })
      if (result.error) {
        const error = result.error as { data?: { message?: unknown }; message?: unknown }
        const message =
          (typeof error.data?.message === "string" && error.data.message) ||
          (typeof error.message === "string" && error.message) ||
          "无法写入该文件"
        throw new Error(message)
      }
      saved()
    }

    const search = (query: string, dirs: "true" | "false") =>
      sdk.client.find.files({ query, dirs }).then(
        (x) => (x.data ?? []).map(path.normalize),
        () => [],
      )

    const discardClosed = (file: string) => {
      if (openPaths().has(file) || store.file[file]?.loading) return false
      contents.remove(file)
      evict(file)
      return true
    }
    const refreshFile = (file: string) => {
      if (refreshes.has(file) || discardClosed(file)) return
      const signal = controller.signal
      const key = scope() + "\n" + file
      // 合并连续写入。读取过程中收到的新通知需要在本次读取结束后再处理一次。
      const flush = () => {
        if (signal.aborted) return
        const pending = inflight.get(key)
        if (pending) {
          refreshes.set(file, undefined)
          void pending.then(flush, flush)
          return
        }
        refreshes.delete(file)
        if (discardClosed(file)) return
        if (getFileMediaPreviewFormat(file)) setRevision(file, nextMediaRevision(revision[file] ?? 0, true))
        if (isPreviewRefreshPath(file, officeFormatOf, isImagePreviewPath))
          setPreviewRevision(file, nextPreviewRevision(previewRevision[file] ?? 0, true))
        void load(file, { force: true, background: true })
      }
      refreshes.set(file, setTimeout(flush, 80))
    }

    const stop = sdk.event.listen((e) => {
      if (e.details.type !== "file.watcher.updated") return
      invalidateFromWatcher(e.details, {
        normalize: path.normalize,
        hasFile: (file) => Boolean(store.file[file]),
        isOpen: (file) => openPaths().has(file),
        loadFile: refreshFile,
        node: tree.node,
        isDirLoaded: tree.isLoaded,
        refreshDir: (dir) => {
          void tree.listDir(dir, { force: true })
        },
      })
    })

    const get = (input: string) => {
      const file = path.normalize(input)
      const state = store.file[file]
      const content = state?.content
      if (!content) return state
      contents.touch(file)
      return state
    }

    function withPath(input: string, action: (file: string) => unknown) {
      return action(path.normalize(input))
    }
    const scrollTop = (input: string) => withPath(input, (file) => view().scrollTop(file))
    const scrollLeft = (input: string) => withPath(input, (file) => view().scrollLeft(file))
    const selectedLines = (input: string) => withPath(input, (file) => view().selectedLines(file))
    const setScrollTop = (input: string, top: number) => withPath(input, (file) => view().setScrollTop(file, top))
    const setScrollLeft = (input: string, left: number) => withPath(input, (file) => view().setScrollLeft(file, left))
    const setSelectedLines = (input: string, range: SelectedLineRange | null) =>
      withPath(input, (file) => view().setSelectedLines(file, range))

    onCleanup(() => {
      stop()
      reset()
      tree.cancel()
      viewCache.clear()
    })

    return {
      ready: () => view().ready(),
      normalize: path.normalize,
      tab: path.tab,
      pathFromTab: path.pathFromTab,
      tree: {
        list: tree.listDir,
        refresh: (input: string) => tree.listDir(input, { force: true }),
        state: tree.dirState,
        children: tree.children,
        expand: tree.expandDir,
        collapse: tree.collapseDir,
        toggle(input: string) {
          if (tree.dirState(input)?.expanded) {
            tree.collapseDir(input)
            return
          }
          tree.expandDir(input)
        },
      },
      get,
      load,
      revision: (input: string) => revision[path.normalize(input)] ?? 0,
      previewRevision: (input: string) => previewRevision[path.normalize(input)] ?? 0,
      write,
      isExternal: isExternalFile,
      recent: () => RecentFiles.recent(scope() ?? ""),
      rememberRecent,
      forgetRecent: (file: string) => RecentFiles.forgetRecent(scope() ?? "", file),
      pinnedPaths,
      scrollTop,
      scrollLeft,
      setScrollTop,
      setScrollLeft,
      selectedLines,
      setSelectedLines,
      searchPaletteFiles: async (query: string, signal: AbortSignal) => {
        const result = await sdk.client.find.files({ query, dirs: "false" }, { signal, throwOnError: true })
        return result.data.map(path.normalize)
      },
      searchFiles: (query: string) => search(query, "false"),
      searchFilesAndDirectories: (query: string) => search(query, "true"),
    }
  },
})
