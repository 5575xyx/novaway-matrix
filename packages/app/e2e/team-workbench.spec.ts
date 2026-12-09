import { expect, test } from "@playwright/test"
import { resolve } from "node:path"

function workspaceRootSlug() {
  return Buffer.from(resolve(process.cwd(), "..", ".."), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

function parseRecord(value: string | null) {
  const parsed: unknown = JSON.parse(value ?? "{}")
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  return Object.fromEntries(Object.entries(parsed))
}

test.describe("员工与团队目录入口", () => {
  test("团队导航直接打开员工与团队目录，不再经过空的执行记录页", async ({ page }) => {
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url())
      const json = (value: unknown) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) })
      if (url.pathname === "/expert-center/teams") return json([])
      if (url.pathname === "/expert-center/experts") return json([])
      return route.continue()
    })

    await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
    const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
    await expect(sidebar).toBeVisible({ timeout: 60_000 })
    await sidebar.getByRole("button", { name: /Teams|团队/ }).click()
    const directory = page.locator('[data-component="expert-directory"]')
    await expect(directory).toBeVisible({ timeout: 15_000 })
    await expect(directory.getByRole("heading", { name: /AI organization|AI 组织/ })).toBeVisible()
    await expect(page.locator('[data-action="workbench-manual-launch"]')).toHaveCount(0)
    await expect(page.locator('[data-action="workbench-open-executors"]')).toHaveCount(0)
  })

  test("目录保持紧凑，并保留员工与团队管理能力", async ({ page }) => {
    test.setTimeout(120_000)
    const employees: Array<Record<string, unknown>> = []
    const teams: Array<Record<string, unknown>> = []
    await page.route("**/*", async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const json = (value: unknown) =>
        route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) })
      if (url.pathname === "/agent" && request.method() === "GET") return json([])
      if (url.pathname === "/team/profile/profile-growth" && request.method() === "GET") {
        const profile = teams.find((item) => item.id === "profile-growth")
        return json({
          profile,
          members: [
            { employeeID: "employee-growth-planner", name: "增长策划", job: "build", role: "captain", order: 0 },
          ],
        })
      }
      if (url.pathname === "/team/profile/profile-growth" && request.method() === "PATCH") {
        const payload = request.postDataJSON()
        const profile = teams.find((item) => item.id === "profile-growth")
        if (profile) Object.assign(profile, payload)
        return json({
          profile,
          members: [
            { employeeID: "employee-growth-planner", name: "增长策划", job: "build", role: "captain", order: 0 },
          ],
        })
      }
      if (url.pathname === "/team/profile" && request.method() === "POST") {
        const payload = request.postDataJSON()
        const profile = {
          id: "profile-growth",
          name: payload.name,
          captainMember: payload.captain,
          memberCount: payload.members.length,
          memberPreview: [{ name: employees[0]?.name, role: "captain" }],
          capabilities: [],
          autoEligible: false,
          version: 1,
          updatedAt: 0,
        }
        teams.push(profile)
        return json(profile)
      }
      if (url.pathname === "/team/profile") return json(teams)
      if (url.pathname === "/expert-center/teams") return json(teams)
      if (url.pathname === "/expert-center/experts")
        return json(
          employees.map((employee) => ({
            id: employee.id,
            name: employee.name,
            capabilities: employee.skills,
            available: !employee.archived,
          })),
        )
      if (url.pathname === "/team" && request.method() === "GET") return json([])
      if (url.pathname === "/team/employee" && request.method() === "GET") return json(employees)
      if (url.pathname === "/team/employee" && request.method() === "POST") {
        const payload = parseRecord(request.postData())
        const employee = {
          id: "employee-growth-planner",
          name: payload.name,
          job: payload.job,
          model: payload.model,
          skills: payload.skills,
          prompt: payload.prompt,
          tier: payload.tier,
          archived: false,
        }
        employees.push(employee)
        return json(employee)
      }
      if (url.pathname === "/kernel/capabilities")
        return json({ features: [{ id: "team_orchestration", enabled: true }] })
      if (url.pathname === "/run" && request.method() === "GET") return json([])
      return route.continue()
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
    const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
    await expect(sidebar).toBeVisible({ timeout: 60_000 })
    await sidebar.getByRole("button", { name: /Teams|团队/ }).click()
    const region = page.getByRole("region", { name: /Teams|团队/ })
    await expect(region).toBeVisible({ timeout: 15_000 })
    const directory = region.locator('[data-component="expert-directory"]')
    await expect(directory).toBeVisible({ timeout: 15_000 })
    await expect(directory.locator('[data-action="expert-directory-add-expert"]')).toHaveCount(0)
    await expect(directory.locator('[data-action="expert-directory-manage"]')).toHaveCount(1)
    await page.locator('[data-action="expert-directory-manage"]').click()
    await page.getByRole("button", { name: /Manage dispatch employees|管理执行员工/ }).click()
    const employeeDialog = page.getByRole("dialog", {
      name: /Organization management · Dispatch employees|组织管理 · 执行员工/,
    })
    await expect(employeeDialog).toBeVisible()
    const employeeName = employeeDialog.getByRole("textbox", { name: /Employee name|员工名称/ })
    await employeeName.fill("增长策划")
    await employeeDialog.getByPlaceholder(/技能覆盖|Skill overrides/i).fill("用户洞察, SEO")
    await employeeDialog.getByPlaceholder(/职责补充|Extra duty/i).fill("负责增长方案和复盘")
    await employeeDialog.getByRole("combobox", { name: /Execution tier|执行档位/ }).selectOption("standard")
    const createEmployee = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/team/employee" && request.method() === "POST",
    )
    await employeeName.press("Enter")
    const employeeRequest = await createEmployee
    const employeeBody = parseRecord(employeeRequest.postData())
    expect(employeeBody.name).toBe("增长策划")
    expect(employeeBody.skills).toEqual(["用户洞察", "SEO"])
    expect(employeeBody.prompt).toBe("负责增长方案和复盘")
    expect(employeeBody.tier).toBe("standard")
    await expect(employeeDialog.getByText("增长策划", { exact: true })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(employeeDialog).toBeHidden()
    await expect(page.locator('[data-executor-kind="expert"]').filter({ hasText: "增长策划" })).toBeVisible()

    await page.locator('[data-action="expert-directory-create-team"]').click()
    const profileDialog = page.getByRole("dialog", { name: /Create team|创建团队/ })
    const teamName = profileDialog.getByRole("textbox", { name: /Name|模板名称/, exact: true })
    await expect(teamName).toBeFocused()
    await teamName.fill("增长研究团")
    await profileDialog.getByRole("checkbox", { name: "增长策划" }).check()
    await profileDialog.getByRole("combobox", { name: /Captain|队长/ }).selectOption("employee-growth-planner")
    const createTeam = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/team/profile" && request.method() === "POST",
    )
    await profileDialog.getByRole("button", { name: /Create template|创建模板/ }).click()
    expect((await createTeam).postDataJSON()).toMatchObject({
      name: "增长研究团",
      captain: "employee-growth-planner",
      members: [{ employeeID: "employee-growth-planner" }],
    })
    await expect(profileDialog).toBeHidden()
    const teamCard = page.locator('[data-executor-kind="team"]').filter({ hasText: "增长研究团" })
    await expect(teamCard).toBeVisible()
    await teamCard.getByText("增长研究团", { exact: true }).click()
    const details = page.getByRole("complementary")
    await details.getByRole("button", { name: /Edit team|编辑团队/ }).click()
    const editDialog = page.getByRole("dialog", { name: /Edit team|编辑团队/ })
    await expect(editDialog.getByRole("textbox", { name: /Name|名称|模板名称/ })).toHaveValue("增长研究团")
    const updateProfile = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/team/profile/profile-growth" && request.method() === "PATCH",
    )
    await editDialog.getByRole("button", { name: /Save|保存/ }).click()
    expect((await updateProfile).postDataJSON()).toMatchObject({
      name: "增长研究团",
      captain: "employee-growth-planner",
      members: [{ employeeID: "employee-growth-planner" }],
    })
    await expect(editDialog).toBeHidden()
  })
})
