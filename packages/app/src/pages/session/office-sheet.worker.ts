import { bytesToBase64 } from "./office-preview-utils"
import { csvFromRows, parseCsvRows, xlsxFromRows } from "./office-spreadsheet"
import { checkOfficeOverwrite } from "./office-overwrite"
import type { OfficeCheck, SheetResult, SheetTask } from "./office-sheet-task"

async function processSheet(task: SheetTask | OfficeCheck): Promise<SheetResult> {
  if (task.kind === "check") return { kind: "checked", problem: await checkOfficeOverwrite(task.source, task.output) }
  if (task.kind === "import") return { kind: "import", rows: parseCsvRows(task.text) }
  const bytes = task.kind === "csv" ? new TextEncoder().encode(csvFromRows(task.rows)) : await xlsxFromRows(task.rows)
  return { kind: "export", content: bytesToBase64(bytes) }
}

globalThis.onmessage = (event: MessageEvent<SheetTask>) => {
  void processSheet(event.data).then(
    (result) => globalThis.postMessage(result),
    () => globalThis.postMessage({ kind: "error" }),
  )
}
