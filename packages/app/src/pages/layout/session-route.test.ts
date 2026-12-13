import { describe, expect, test } from "bun:test"
import { sessionIDFromRoutePath } from "./session-route"

describe("sessionIDFromRoutePath", () => {
  test("reads the current session from project and global-chat routes", () => {
    expect(sessionIDFromRoutePath("/YWJj/session/ses_project")).toBe("ses_project")
    expect(sessionIDFromRoutePath("/global-chat/session/ses_global")).toBe("ses_global")
  })

  test("returns no session for new-session and non-session routes", () => {
    expect(sessionIDFromRoutePath("/YWJj/session")).toBeUndefined()
    expect(sessionIDFromRoutePath("/YWJj/plugin-view/abc/view")).toBeUndefined()
  })
})
