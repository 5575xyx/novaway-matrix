import type { TeamSelectionValue } from "@/context/team-selection"

export function assertSessionUpdateSucceeded<T>(result: { data?: T; error?: unknown }) {
  if (result.error) throw result.error
  if (result.data === undefined) throw new Error("Session update returned no data")
}

export function teamModeDefault(enabled: boolean): "auto" | "off" {
  return enabled ? "auto" : "off"
}

export function teamModeCurrentSelection(input: {
  sessionID?: string
  optimistic?: { sessionID?: string; value: TeamSelectionValue }
  stored: TeamSelectionValue
}) {
  return input.optimistic && input.optimistic.sessionID === input.sessionID ? input.optimistic.value : input.stored
}
