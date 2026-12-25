import type { ToolPart } from "@novaway/sdk/v2"
import { useI18n } from "../context/i18n"
import { Icon } from "./icon"

export type ToolStatusTone = "active" | "done" | "error" | "mixed"

export function toolStatusTone(status: ToolPart["state"]["status"]): ToolStatusTone {
  if (status === "error") return "error"
  return status === "completed" ? "done" : "active"
}

export function toolStatusGroupTone(
  statuses: readonly ToolPart["state"]["status"][],
  busy = false,
): ToolStatusTone {
  if (busy || statuses.some((status) => status === "pending" || status === "running")) return "active"

  const hasError = statuses.some((status) => status === "error")
  const hasCompleted = statuses.some((status) => status === "completed")
  if (hasError && hasCompleted) return "mixed"
  return hasError ? "error" : "done"
}

const labels = {
  active: "ui.tool.status.running",
  done: "ui.tool.status.completed",
  error: "ui.tool.status.failed",
  mixed: "ui.tool.status.partial",
} as const

// Keep the layers mounted so a live update can cross-fade without moving the title.
export function ToolStatusIcon(props: { tone: ToolStatusTone }) {
  const i18n = useI18n()
  return (
    <span data-slot="tool-status-icon" data-tone={props.tone} role="img" aria-label={i18n.t(labels[props.tone])}>
      <span data-slot="tool-status-active-layer">
        <Icon name="lu-loader" size="small" />
      </span>
      <span data-slot="tool-status-done-layer">
        <Icon name="lu-check" size="small" />
      </span>
      <span data-slot="tool-status-error-layer">
        <Icon name="lu-x" size="small" />
      </span>
      <span data-slot="tool-status-mixed-layer">
        <Icon name="lu-circle" size="small" />
      </span>
    </span>
  )
}
