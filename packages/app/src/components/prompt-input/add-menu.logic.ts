export type PromptAddSubmenu = "workspace" | "team"

export const TEAM_PAGE_COMMAND = "team.open" as const

export function openPromptAddSubmenu(name: PromptAddSubmenu) {
  return name
}

export function closePromptAddSubmenu(current: PromptAddSubmenu | null, name: PromptAddSubmenu) {
  return current === name ? null : current
}

export function shouldShowTeamModeAddMenu(input: {
  inAddMenu?: boolean
  switchedOn: boolean
  teams: number
  employees: number
  active: boolean
  failed: boolean
}) {
  return (
    input.switchedOn && (!!input.inAddMenu || input.teams > 0 || input.employees > 0 || input.active || input.failed)
  )
}
