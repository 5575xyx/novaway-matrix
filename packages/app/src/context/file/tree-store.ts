import { createStore, produce, reconcile } from "solid-js/store"
import type { FileNode } from "@novaway/sdk/v2"

type DirectoryState = {
  expanded: boolean
  loaded?: boolean
  loading?: boolean
  error?: string
  children?: string[]
}

type TreeStoreOptions = {
  scope: () => string
  normalizeDir: (input: string) => string
  list: (input: string, signal: AbortSignal) => Promise<FileNode[]>
  onError: (message: string) => void
}

export function createFileTreeStore(options: TreeStoreOptions) {
  const [tree, setTree] = createStore<{
    node: Record<string, FileNode>
    dir: Record<string, DirectoryState>
  }>({
    node: {},
    dir: { "": { expanded: true } },
  })

  const inflight = new Map<string, { controller: AbortController; promise: Promise<void> }>()

  const cancel = () => {
    for (const request of inflight.values()) request.controller.abort()
    inflight.clear()
  }

  const reset = () => {
    cancel()
    setTree("node", reconcile({}))
    setTree("dir", reconcile({}))
    setTree("dir", "", { expanded: true })
  }

  const ensureDir = (path: string) => {
    if (tree.dir[path]) return
    setTree("dir", path, { expanded: false })
  }

  const listDir = (input: string, opts?: { force?: boolean }) => {
    const dir = options.normalizeDir(input)
    ensureDir(dir)

    const current = tree.dir[dir]
    if (!opts?.force && current?.loaded) return Promise.resolve()

    const pending = inflight.get(dir)
    if (pending) return pending.promise

    setTree(
      "dir",
      dir,
      produce((draft) => {
        draft.loading = true
        draft.error = undefined
      }),
    )

    const directory = options.scope()
    const controller = new AbortController()

    const promise = options
      .list(dir, controller.signal)
      .then((nodes) => {
        if (controller.signal.aborted || options.scope() !== directory) return
        const prevChildren = tree.dir[dir]?.children ?? []
        const nextChildren = nodes.map((node) => node.path)
        const nextTypes = new Map(nodes.map((node) => [node.path, node.type]))
        const removed = new Set(
          prevChildren.filter((path) => tree.node[path]?.type === "directory" && nextTypes.get(path) !== "directory"),
        )
        const inRemovedTree = (path: string) => {
          const slash = path.indexOf("/", dir ? dir.length + 1 : 0)
          return removed.has(slash < 0 ? path : path.slice(0, slash))
        }
        if (removed.size) {
          for (const [path, request] of inflight) {
            if (!inRemovedTree(path)) continue
            request.controller.abort()
            inflight.delete(path)
          }
          setTree(
            "dir",
            produce((draft) => {
              for (const path of Object.keys(draft)) {
                if (inRemovedTree(path)) delete draft[path]
              }
            }),
          )
        }

        setTree(
          "node",
          produce((draft) => {
            for (const child of prevChildren) {
              if (nextTypes.has(child)) continue
              delete draft[child]
            }

            if (removed.size) {
              for (const key of Object.keys(draft)) {
                if (inRemovedTree(key)) delete draft[key]
              }
            }

            for (const node of nodes) {
              draft[node.path] = node
            }
          }),
        )

        setTree(
          "dir",
          dir,
          produce((draft) => {
            draft.loaded = true
            draft.loading = false
            draft.children = nextChildren
          }),
        )
      })
      .catch((e) => {
        if (controller.signal.aborted || options.scope() !== directory) return
        setTree(
          "dir",
          dir,
          produce((draft) => {
            draft.loading = false
            draft.error = e.message
          }),
        )
        options.onError(e.message)
      })
      .finally(() => {
        if (inflight.get(dir)?.controller === controller) inflight.delete(dir)
      })

    inflight.set(dir, { controller, promise })
    return promise
  }

  const expandDir = (input: string) => {
    const dir = options.normalizeDir(input)
    ensureDir(dir)
    setTree("dir", dir, "expanded", true)
    void listDir(dir)
  }

  const collapseDir = (input: string) => {
    const dir = options.normalizeDir(input)
    ensureDir(dir)
    setTree("dir", dir, "expanded", false)
  }

  const dirState = (input: string) => {
    const dir = options.normalizeDir(input)
    return tree.dir[dir]
  }

  const children = (input: string) => {
    const dir = options.normalizeDir(input)
    const ids = tree.dir[dir]?.children
    if (!ids) return []
    const out: FileNode[] = []
    for (const id of ids) {
      const node = tree.node[id]
      if (node) out.push(node)
    }
    return out
  }

  return {
    listDir,
    expandDir,
    collapseDir,
    dirState,
    children,
    node: (path: string) => tree.node[path],
    isLoaded: (path: string) => Boolean(tree.dir[path]?.loaded),
    reset,
    cancel,
  }
}
