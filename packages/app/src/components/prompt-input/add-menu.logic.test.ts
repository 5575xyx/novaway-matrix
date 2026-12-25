import { describe, expect, test } from "bun:test"
import {
  closePromptAddSubmenu,
  openPromptAddSubmenu,
  shouldShowTeamModeAddMenu,
  TEAM_PAGE_COMMAND,
} from "./add-menu.logic"

describe("prompt add menu collaboration submenu", () => {
  test("hovering the collaboration row opens its submenu", () => {
    expect(openPromptAddSubmenu("team")).toBe("team")
  })

  test("leaving the collaboration row closes only its submenu", () => {
    expect(closePromptAddSubmenu("team", "team")).toBeNull()
    expect(closePromptAddSubmenu("workspace", "team")).toBe("workspace")
  })

  test("keeps the collaboration entry available while its catalog is loading or empty", () => {
    expect(
      shouldShowTeamModeAddMenu({
        inAddMenu: true,
        switchedOn: true,
        teams: 0,
        employees: 0,
        active: false,
        failed: false,
      }),
    ).toBe(true)
  })

  test("uses the existing team page command for the footer entry", () => {
    expect(TEAM_PAGE_COMMAND).toBe("team.open")
  })
})
