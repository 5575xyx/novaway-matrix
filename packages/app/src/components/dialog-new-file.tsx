import { createMemo, createSignal, For, Show } from "solid-js"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { showToast } from "@novaway/ui/toast"
import { useDialog } from "@novaway/ui/context/dialog"
import { Icon } from "@novaway/ui/icon"
import { FileIcon } from "@novaway/ui/file-icon"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useFile } from "@/context/file"
import { formatGroups, resolveNewFile } from "./new-file-model"

/**
 * 新建文件（「+ 新建」浮层）。
 *
 * 按「Office 文档 / 文本与网页 / 代码与数据」分组。文本类走 `file.write`
 * 直接落字符串；docx / xlsx / pptx / pdf 走 `office.document.create`。
 *
 * 创建完由调用方打开成右侧标签，用户看到的就是一个可以直接编辑的视图。
 */

export function DialogNewFile(props: {
  onCreate: (path: string) => void
  onOpenExternal: (paths: string[]) => void
  directory?: string
}) {
  const dialog = useDialog()
  const sdk = useSDK()
  const file = useFile()
  const platform = usePlatform()

  const labels: Record<string, string> = { docx: "文字文档", xlsx: "电子表格", pptx: "演示文稿", pdf: "PDF" }
  const groups = formatGroups()
  const [query, setQuery] = createSignal("")
  const choices = createMemo(() => {
    const term = query().trim().toLowerCase().replace(/^\./, "")
    if (!term) return groups
    return groups.flatMap((group) => {
      const items = group.items.filter((item) =>
        [item.id, item.extension, item.label, labels[item.id] ?? "", group.label].some((label) =>
          label.toLowerCase().includes(term),
        ),
      )
      return items.length ? [{ ...group, items }] : []
    })
  })
  const workspaceDirectory = sdk.directory.replace(/\\/g, "/").replace(/\/$/, "")
  const [directory, setDirectory] = createSignal(props.directory ?? sdk.directory)
  const [name, setName] = createSignal("")
  const [body, setBody] = createSignal("")
  const hints: Record<string, string> = {
    docx: "输入正文，使用 # 标记小标题",
    xlsx: "粘贴表格，以制表符或逗号分列",
    pptx: "输入首页要点，每行一条",
    pdf: "输入单页 A4 内容，长行自动折行",
  }
  const [extension, setExtension] = createSignal("md")
  const [browsing, setBrowsing] = createSignal(false)
  const [creating, setCreating] = createSignal(false)
  const [error, setError] = createSignal("")
  const externalDirectory = createMemo(() => {
    const selected = directory().trim().replace(/\\/g, "/").replace(/\/$/, "")
    return (
      (/^[A-Za-z]:\//.test(selected) || selected.startsWith("/")) &&
      selected !== workspaceDirectory &&
      !selected.startsWith(`${workspaceDirectory}/`)
    )
  })
  const resolved = createMemo(() => resolveNewFile(name().trim(), extension().trim().replace(/^\./, "")))
  const selectedFormat = () => resolved().format
  // The PDF writer creates one A4 page and does not paginate overflowing lines.
  const initialContent = createMemo(() => {
    if (selectedFormat()?.id !== "pdf") return body()
    return body()
      .trim()
      .split(/\r?\n/)
      .flatMap((line) => line.match(/.{1,38}/gu) ?? [""])
      .join("\n")
  })
  const pdfOverflow = () => selectedFormat()?.id === "pdf" && initialContent().split("\n").length > 32
  const finalPath = createMemo(() => {
    const value = name().trim()
    const suffix = extension().trim().replace(/^\./, "")
    if (value.length === 0 || /[\\/]/.test(value) || !suffix || /[\\/.]/.test(suffix)) return ""
    const selected = directory().trim().replace(/\\/g, "/").replace(/\/$/, "")
    const filename = resolved().filename
    if (/^[A-Za-z]:\//.test(selected) || selected.startsWith("/")) {
      if (selected === workspaceDirectory) return filename
      if (selected.startsWith(`${workspaceDirectory}/`))
        return `${selected.slice(workspaceDirectory.length + 1)}/${filename}`
      return `${selected}/${filename}`
    }
    const relative = selected.replace(/^\.\//, "")
    return relative ? `${relative}/${filename}` : filename
  })

  const chooseDirectory = async () => {
    if (!platform.openDirectoryPickerDialog || browsing()) return
    setBrowsing(true)
    try {
      const picked = await platform.openDirectoryPickerDialog({ title: "选择新文件保存位置", multiple: false })
      const selected = Array.isArray(picked) ? picked[0] : picked
      if (!selected) return
      setDirectory(selected)
      setError("")
    } finally {
      setBrowsing(false)
    }
  }

  const submit = async () => {
    if (creating() || pdfOverflow()) return
    const target = finalPath()
    if (!target) {
      setError(
        !name().trim()
          ? "先给文件起个名字"
          : /[\\/]/.test(name().trim())
            ? "文件名不能包含路径分隔符"
            : "请输入有效的保存位置",
      )
      return
    }
    setError("")
    setCreating(true)
    try {
      const external = externalDirectory()
      if (external && !platform.writeLocalFileText) throw new Error("工作区外保存需要桌面版")
      const isNativeBinary = selectedFormat()?.binary
      if (external && isNativeBinary) throw new Error("Office 和 PDF 文件目前只能创建在工作区内")
      if (isNativeBinary) {
        const title = (target.split(/[\\/]/).pop() ?? target).replace(/\.[^.]+$/, "")
        const result = await sdk.client.office.document.create({
          directory: sdk.directory,
          path: target,
          title,
          body: initialContent(),
        })
        if (!result.data?.path) throw new Error("未收到文件创建结果")
      } else if (external) {
        const ok = await platform.writeLocalFileText!(target, selectedFormat()?.template ?? "")
        if (!ok) throw new Error("无法写入所选位置")
      } else {
        await file.write(target, selectedFormat()?.template ?? "")
      }
      dialog.close()
      props.onCreate(external ? target : file.normalize(target))
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setError(message)
      showToast({ variant: "error", title: "新建失败", description: message })
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog
      class="wb-dialog new-file-dialog"
      title="新建文件"
      footer={
        <>
          <button
            type="button"
            data-component="new-file-open-external"
            class="mr-auto flex items-center gap-2 text-13-medium text-foreground-subtle hover:text-foreground"
            title="从电脑中选择并打开一个或多个文件"
            onClick={() => {
              if (!platform.openFilePickerDialog) {
                setError("打开外部文件需要桌面版")
                return
              }
              void platform.openFilePickerDialog({ title: "打开外部文件", multiple: true }).then((picked) => {
                const paths = Array.isArray(picked) ? picked : picked ? [picked] : []
                if (!paths.length) return
                dialog.close()
                props.onOpenExternal(paths)
              })
            }}
          >
            <Icon name="folder" size="small" />
            打开外部文件
          </button>
          <Button variant="secondary" onClick={() => dialog.close()}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={
              creating() ||
              pdfOverflow() ||
              finalPath().length === 0 ||
              (externalDirectory() && selectedFormat()?.binary) ||
              !extension().trim() ||
              /[\\/.]/.test(extension().trim().replace(/^\./, ""))
            }
            onClick={() => void submit()}
          >
            {creating() ? "创建中…" : "创建并打开"}
          </Button>
        </>
      }
    >
      <div data-wb="new-file">
        <div class="flex flex-col gap-3">
          <div class="flex flex-col gap-2">
            <label class="text-14-medium text-foreground">文件名</label>
            <div class="flex h-10 items-center rounded-[8px] border border-border bg-surface px-3 focus-within:border-interactive-focus">
              <input
                class="min-w-0 flex-1 bg-transparent text-14-regular text-foreground placeholder:text-foreground-subtle outline-none"
                type="text"
                data-action="new-file-name"
                aria-label="文件名"
                value={name()}
                placeholder="输入文件名"
                autofocus
                onInput={(event) => {
                  setName(event.currentTarget.value)
                  if (error()) setError("")
                }}
                onBlur={() => {
                  const current = resolved()
                  if (!current.format || current.base === name().trim() || !current.base) return
                  setExtension(current.filename.slice(current.base.length + 1))
                  setName(current.base)
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.isComposing) void submit()
                }}
              />
              <span class="shrink-0 text-12-regular text-foreground-subtlest">.</span>
              <input
                class="w-16 bg-transparent text-12-regular text-foreground-subtlest outline-none"
                aria-label="文件扩展名"
                value={extension()}
                onInput={(event) => setExtension(event.currentTarget.value.replace(/[\\/\\\\]/g, ""))}
              />
            </div>
          </div>
          <div class="flex flex-col gap-2">
            <label class="text-14-medium text-foreground">保存位置</label>
            <div class="flex items-center gap-2">
              <input
                class="h-10 min-w-0 flex-1 rounded-[8px] border border-border bg-surface px-3 text-13-regular text-foreground-subtle outline-none focus:border-interactive-focus"
                value={directory()}
                aria-label="保存位置"
                onInput={(event) => setDirectory(event.currentTarget.value)}
              />
              <Button
                variant="secondary"
                disabled={!platform.openDirectoryPickerDialog || browsing()}
                onClick={() => void chooseDirectory()}
              >
                <Icon name="folder" size="small" />
                选择文件夹
              </Button>
            </div>
          </div>
          <Show when={finalPath()}>
            <span class="text-12-regular text-foreground-subtle [overflow-wrap:anywhere]">将创建：{finalPath()}</span>
          </Show>
          <Show when={externalDirectory() && selectedFormat()?.binary}>
            <span class="text-11-regular text-critical-base">Office 和 PDF 文件目前只能创建在工作区内</span>
          </Show>
          <Show when={!extension().trim() || /[\\/.]/.test(extension().trim().replace(/^\./, ""))}>
            <span class="text-11-regular text-critical-base">请输入不带点号的文件扩展名</span>
          </Show>
          <Show when={error()}>
            <span class="text-12-regular text-critical-base">{error()}</span>
          </Show>
          <Show when={pdfOverflow()}>
            <span role="alert" class="text-12-regular text-critical-base">
              内容超出单页 A4，请精简到 32 行以内，或新建文字文档后导出 PDF。
            </span>
          </Show>
        </div>
        <label class="wb-search">
          <Icon name="magnifying-glass" size="small" />
          <input
            type="search"
            aria-label="筛选文件格式"
            placeholder="搜索格式或扩展名"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <For
          each={choices()}
          fallback={
            <p role="status" class="text-13-regular text-foreground-subtle">
              没有匹配的文件格式
            </p>
          }
        >
          {(group) => (
            <fieldset>
              <legend>{group.label}</legend>
              <div data-wb="formats">
                <For each={group.items}>
                  {(item) => (
                    <button
                      type="button"
                      data-action={`new-file-format-${item.id}`}
                      title={[item.label + ` (.${item.extension})`, item.hint].filter(Boolean).join(" — ")}
                      aria-pressed={selectedFormat()?.id === item.id}
                      class="flex min-w-0 items-center gap-2 text-left"
                      onClick={() => {
                        setName(resolved().base)
                        setExtension(item.extension)
                      }}
                    >
                      <FileIcon node={{ path: `file.${item.extension}`, type: "file" }} class="size-5 shrink-0" />
                      <span class="min-w-0 break-words text-13-medium text-foreground">
                        {labels[item.id] ?? item.label}
                      </span>
                    </button>
                  )}
                </For>
              </div>
              <Show when={group.id === "office" && selectedFormat()?.binary}>
                <label class="mt-2 flex flex-col gap-1 text-13-medium text-foreground">
                  初始内容（可选）
                  <textarea
                    aria-label="初始内容"
                    rows={2}
                    class="w-full resize-y rounded-lg border border-border bg-surface px-3 py-2 text-13-regular outline-none focus:border-interactive-focus"
                    placeholder={hints[selectedFormat()!.id]}
                    value={body()}
                    onInput={(event) => setBody(event.currentTarget.value)}
                  />
                </label>
              </Show>
            </fieldset>
          )}
        </For>
      </div>
    </Dialog>
  )
}
