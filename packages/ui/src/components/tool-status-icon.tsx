import type { ToolPart } from "@novaway/sdk/v2"
import { useI18n } from "../context/i18n"
import { Icon } from "./icon"

export type ToolStatusTone = "active" | "done" | "error"

export function toolStatusTone(status: ToolPart["state"]["status"]): ToolStatusTone {
  if (status === "error") return "error"
  return status === "completed" ? "done" : "active"
}

const labels = {
  active: "ui.tool.status.running",
  done: "ui.tool.status.completed",
  error: "ui.tool.status.failed",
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
    </span>
  )
}
