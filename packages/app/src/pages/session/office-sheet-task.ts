import type { OfficeSpreadsheetCell } from "./office-spreadsheet"

export type SheetTask = { kind: "import"; text: string } | { kind: "csv" | "xlsx"; rows: OfficeSpreadsheetCell[][] }
export type OfficeCheck = { kind: "check"; source: Uint8Array; output: Uint8Array }
export type SheetResult =
  | { kind: "checked"; problem?: string }
  | { kind: "import"; rows?: string[][] }
  | { kind: "export"; content: string }
  | { kind: "error" }

// One worker per operation. Closing the editor or cancelling a large ZIP must
// release the workbook immediately, even while the worker is busy in JSZip.
export async function runSheetTask(task: SheetTask | OfficeCheck, signal: AbortSignal) {
  signal.throwIfAborted()
  const worker = new Worker(new URL("./office-sheet.worker.ts", import.meta.url), { type: "module" })
  const job = Promise.withResolvers<SheetResult>()
  const cancel = () => job.reject(signal.reason)
  const fail = () =>
    job.reject(new Error(task.kind === "check" ? "无法核对 Office 文档完整性，未覆盖原文件。" : "表格处理失败"))
  const timeout = setTimeout(fail, 120_000)
  signal.addEventListener("abort", cancel, { once: true })
  worker.onerror = fail
  worker.onmessageerror = fail
  worker.onmessage = (event: MessageEvent<SheetResult>) => {
    if (event.data.kind === "error") return fail()
    job.resolve(event.data)
  }
  try {
    // postMessage snapshots the raw rows before returning, not the Solid proxies.
    worker.postMessage(task)
    return await job.promise
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener("abort", cancel)
    worker.terminate()
  }
}
