import { expect, test } from "@playwright/test"
import { readFile } from "node:fs/promises"

test("organization management previews assignments before saving and can undo them", async ({ page }) => {
  const rows = Array.from({ length: 26 }, (_, index) => ({
    id: `agent:${index}`,
    name: `Researcher ${index}`,
    source: "custom",
    platform: false,
    assignment: {} as { department?: string },
  }))
  let revision = 0
  let writes = 0
  let undoAttempts = 0
  let batch: { id: string; count: number; undone: boolean } | undefined
  await page.route("**/settings/organization**", async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/undo")) {
      expect(batch?.undone).toBe(false)
      if (++undoAttempts === 1)
        return route.fulfill({ status: 409, json: { reason: "undo-conflict", ids: [rows[0].id] } })
      if (batch) batch.undone = true
      rows.forEach((row) => {
        row.assignment = {}
      })
      return route.fulfill({ json: { changed: 26, revision: ++revision } })
    }
    if (path.endsWith("/batch")) {
      const body = route.request().postDataJSON()
      expect(body).toMatchObject({
        revision,
        rosterVersion: "fixture",
        edits: rows.map((row) => ({ id: row.id, patch: { department: "research" } })),
      })
      writes++
      rows.forEach((row) => {
        row.assignment = { department: "research" }
      })
      batch = { id: body.batchID, count: rows.length, undone: false }
      return route.fulfill({ json: { changed: rows.length, revision: ++revision } })
    }
    return route.fulfill({
      json: {
        revision,
        rosterVersion: "fixture",
        departments: [{ id: "research", name: "Research", archived: false }],
        orphanAssignments: [
          {
            id: "agent:removed-plugin_role",
            assignment: { department: "research", position: "Historical analyst" },
          },
        ],
        rows,
        batches: batch ? [batch] : [],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const dialog = page.getByRole("dialog", { name: "Organization management" })
  await expect(dialog.getByRole("row")).toHaveCount(26)
  const department = dialog.getByRole("complementary", { name: "Department" })
  await expect(department.getByText("1 total")).toBeVisible()
  await expect(department.getByRole("button", { name: "All employees", exact: true })).toBeVisible()
  await expect(department.getByRole("button", { name: "Research", exact: true })).toBeVisible()
  await expect(dialog.getByText("Employees: 26")).toBeVisible()
  const orphanAssignments = dialog.getByText("Historical assignments without a current employee: 1")
  await orphanAssignments.click()
  await expect(dialog.getByText("agent:removed-plugin_role", { exact: true })).toBeVisible()
  await expect(
    dialog.getByText(
      "The employee may have been removed or renamed. These assignments are retained for audit and are never linked by name automatically.",
    ),
  ).toBeVisible()
  await expect(
    dialog.getByRole("button", { name: "Researcher 0", exact: true }).locator('img[alt=""]'),
  ).toHaveAttribute("src", /^data:image\/svg\+xml/)
  await expect(dialog.getByText("Showing 1–25 of 26")).toBeVisible()
  const roster = dialog.getByRole("region", { name: "Organization roster" })
  await roster.evaluate((element) => {
    element.scrollTop = 300
  })
  await expect.poll(() => roster.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  const header = roster.getByRole("columnheader", { name: "AI employees" })
  expect(
    await header.evaluate((element) => {
      const region = element.closest('[role="region"]')!
      return Math.abs(element.getBoundingClientRect().top - region.getBoundingClientRect().top)
    }),
  ).toBeLessThan(4)
  await dialog.getByRole("button", { name: "Next page" }).click()
  await expect.poll(() => roster.evaluate((element) => element.scrollTop)).toBe(0)
  await expect(dialog.getByText("Showing 26–26 of 26")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Next page" })).toBeDisabled()
  const search = dialog.getByRole("searchbox", { name: "Search name, position, or ID" })
  await search.fill("25  RESEARCHER")
  await expect(dialog.getByRole("row")).toHaveCount(2)
  await expect(dialog.getByText("Employees: 1", { exact: true })).toBeVisible()
  await expect(dialog.getByText("1 total", { exact: true })).toBeVisible()
  const download = page.waitForEvent("download")
  await dialog.getByRole("button", { name: "Export read-only roster" }).click()
  const file = await download
  expect(file.suggestedFilename()).toBe("novaway-organization-roster.json")
  const snapshot = JSON.parse(await readFile(await file.path(), "utf8"))
  expect(snapshot).toMatchObject({ format: "novaway-organization-roster-v1", revision: 0, total: 26, batches: [] })
  expect(snapshot.rows).toHaveLength(26)
  expect(snapshot.orphanAssignments).toEqual([
    {
      id: "agent:removed-plugin_role",
      assignment: { department: "research", position: "Historical analyst" },
    },
  ])
  expect(writes).toBe(0)
  await search.fill("no such employee")
  await expect(dialog.getByText("No employees match these filters.")).toBeVisible()
  await expect(dialog.getByText("26 in this view before filtering")).toBeVisible()
  await dialog.getByRole("button", { name: "Clear employee filters" }).click()
  await expect(search).toHaveValue("")
  await expect(dialog.getByText("Showing 1–25 of 26")).toBeVisible()

  const employee = dialog.getByRole("button", { name: "Researcher 0", exact: true })
  await employee.click()
  const employeeEditor = page.getByRole("dialog", { name: "Edit employee assignment" })
  const previewEmployee = employeeEditor.getByRole("button", { name: "Preview changes" })
  await expect(previewEmployee).toBeDisabled()
  await page.keyboard.press("Escape")
  await expect(employeeEditor).toBeHidden()
  await expect(employee).toBeFocused()
  await employee.click()
  await employeeEditor.getByRole("combobox", { name: "Department" }).selectOption("research")
  await employeeEditor.getByRole("textbox", { name: "Position" }).fill("Field researcher")
  await previewEmployee.click()
  await expect(employeeEditor).toBeHidden()
  const employeeReview = dialog.getByRole("region", { name: "Review 1 employee changes" })
  await expect(employeeReview).toBeFocused()
  await expect(employeeReview.getByText("Department: Unassigned → Research")).toBeVisible()
  await expect(employeeReview.getByText("Position: — → Field researcher")).toBeVisible()
  expect(writes).toBe(0)
  await employeeReview.getByRole("button", { name: "Cancel" }).click()

  const checkPage = dialog.getByRole("checkbox", { name: "Select current page" })
  await dialog.getByRole("checkbox", { name: "Researcher 0", exact: true }).check()
  await expect(checkPage).toHaveJSProperty("indeterminate", true)
  const batchTarget = dialog.getByRole("combobox", { name: "Target department" })
  const previewBatch = dialog.getByRole("button", { name: "Preview changes" })
  await expect(batchTarget.getByRole("option", { name: "Choose a target department" })).toHaveJSProperty(
    "selected",
    true,
  )
  await expect(previewBatch).toBeDisabled()
  await batchTarget.selectOption("")
  await expect(dialog.getByText("1 selected employees already have this assignment and will be skipped.")).toBeVisible()
  await expect(previewBatch).toBeDisabled()
  await dialog.getByRole("button", { name: "Clear selection" }).click()
  await expect(checkPage).toHaveJSProperty("indeterminate", false)
  await expect(batchTarget).toBeHidden()
  await dialog.getByRole("checkbox", { name: "Select current page" }).check()
  await expect(dialog.getByText("25 selected")).toBeVisible()
  await dialog.getByRole("button", { name: "Select all 26 matches" }).click()
  await dialog.getByRole("button", { name: "Next page" }).click()
  await expect(dialog.getByRole("checkbox", { name: "Researcher 25", exact: true })).toBeChecked()
  await search.fill("Researcher 2")
  await search.fill("Researcher 25")
  await expect(dialog.getByText("The view changed. Employee selections cleared: 26.")).toBeVisible()
  await expect(dialog.getByRole("checkbox", { name: "Researcher 25", exact: true })).not.toBeChecked()
  await expect(batchTarget).toBeHidden()
  await dialog.getByRole("button", { name: "Clear employee filters" }).click()
  await checkPage.check()
  await dialog.getByRole("button", { name: "Select all 26 matches" }).click()
  await dialog.getByRole("combobox", { name: "Target department" }).selectOption("research")
  await dialog.getByRole("button", { name: "Preview changes" }).click()
  await expect(dialog.getByText("Review 26 employee changes")).toBeVisible()
  expect(writes).toBe(0)
  await dialog.getByRole("button", { name: "Apply changes" }).click()
  await expect(dialog.getByText("Organization changes saved.")).toBeVisible()
  await expect(dialog.getByRole("cell", { name: "Research", exact: true })).toHaveCount(25)
  const history = dialog.getByRole("region", { name: "Change history" })
  await dialog.getByRole("button", { name: "Change history", exact: true }).click()
  await expect(history.getByRole("heading", { name: "Change history" })).toBeFocused()
  const undo = history.getByRole("button", { name: "Undo batch (26 employees)" })
  await undo.click()
  const undoEditor = page.getByRole("dialog", { name: "Confirm undo" })
  await expect(undoEditor.getByRole("button", { name: "Cancel" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(undoEditor).toBeHidden()
  expect(undoAttempts).toBe(0)
  await undo.click()
  const confirmUndo = undoEditor.getByRole("button", { name: "Confirm undo" })
  await confirmUndo.click()
  await expect(undoEditor.getByRole("alert")).toContainText("Researcher 0")
  expect(undoAttempts).toBe(1)
  await confirmUndo.click()
  await expect(undoEditor).toBeHidden()
  await expect(history.getByText("Undone", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("cell", { name: "Unassigned", exact: true })).toHaveCount(25)
  expect(writes).toBe(1)
})

test("a stale roster keeps the preview visible and requires an explicit reload", async ({ page }) => {
  let reads = 0
  let attempts = 0
  await page.route("**/settings/organization**", async (route) => {
    if (route.request().method() === "POST") {
      attempts++
      return route.fulfill({ status: 409, json: { reason: "roster-changed", ids: [] } })
    }
    reads++
    return route.fulfill({
      json: {
        revision: reads === 1 ? 0 : 1,
        rosterVersion: reads === 1 ? "before-change" : "after-change",
        departments: [{ id: "research", name: "Research", archived: false }],
        batches: [],
        rows: [
          {
            id: "agent:updated-elsewhere",
            name: "Updated elsewhere",
            source: "custom",
            platform: false,
            assignment: reads === 1 ? {} : { position: "Changed by another client" },
          },
        ],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const dialog = page.getByRole("dialog", { name: "Organization management" })
  await dialog.getByRole("checkbox", { name: "Updated elsewhere", exact: true }).check()
  await dialog.getByRole("combobox", { name: "Target department" }).selectOption("research")
  await dialog.getByRole("button", { name: "Preview changes" }).click()
  const preview = dialog.getByRole("region", { name: "Review 1 employee change" })
  await expect(preview).toBeVisible()
  await preview.getByRole("button", { name: "Apply changes" }).click()
  await expect(dialog.getByRole("alert")).toContainText("Could not save. The roster may have changed.")
  await expect(preview).toBeVisible()
  expect(attempts).toBe(1)
  await dialog.getByRole("alert").getByRole("button", { name: "Retry loading" }).click()
  await expect(dialog.getByRole("cell", { name: "Changed by another client" })).toBeVisible()
  await expect(preview).toBeHidden()
  expect(reads).toBe(2)
  expect(attempts).toBe(1)
})

test("classification preview separates verified suggestions from records requiring review", async ({ page }) => {
  let submitted = false
  await page.route("**/settings/organization**", async (route) => {
    if (route.request().method() === "POST") {
      expect(route.request().postDataJSON()).toMatchObject({
        revision: 0,
        rosterVersion: "fixture",
        suggestionLocale: "en",
        edits: [{ id: "agent:research", patch: { department: "research", position: "Field geographer" } }],
      })
      submitted = true
      return route.fulfill({ json: { changed: 1, revision: 1 } })
    }
    return route.fulfill({
      json: {
        revision: 0,
        rosterVersion: "fixture",
        departments: [],
        batches: [],
        rows: [
          {
            id: "agent:research",
            name: "Research role",
            source: "custom",
            platform: false,
            assignment: {},
            suggestion: {
              status: "suggested",
              reason: "verified-source-category",
              proposed: { department: "research", position: "Geographer" },
            },
          },
          {
            id: "agent:unknown",
            name: "Unknown role",
            source: "custom",
            platform: false,
            assignment: {},
            suggestion: { status: "review", reason: "insufficient-category-evidence", proposed: {} },
          },
        ],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const table = page.getByRole("table")
  await expect(table.getByRole("columnheader", { name: "Classification status" })).toBeVisible()
  await expect(table.getByRole("row", { name: /Research role/ }).getByRole("cell", { name: "Suggested" })).toBeVisible()
  await expect(
    table.getByRole("row", { name: /Unknown role/ }).getByRole("cell", { name: "Needs review" }),
  ).toBeVisible()
  await page.getByRole("button", { name: "Preview classification" }).click()
  const preview = page.getByRole("region", { name: "Preview classification" })
  await expect(preview.getByText("1 suggested")).toBeVisible()
  await expect(preview.getByText(/Research & Insights · Geographer/)).toBeVisible()
  await expect(preview.getByRole("button", { name: "Preview changes" })).toBeDisabled()
  await preview.getByRole("button", { name: "Select all 1 matches" }).click()
  await preview.getByRole("button", { name: "Preview changes" }).click()
  await page.getByRole("textbox", { name: "Target position" }).fill("Field geographer")
  await expect(page.getByText("Position: — → Field geographer")).toBeVisible()
  expect(submitted).toBe(false)
  await page.getByRole("button", { name: "Apply changes" }).click()
  await expect(page.getByText("Organization changes saved.")).toBeVisible()
  expect(submitted).toBe(true)
})

test("department management prevents archiving a department with assigned employees", async ({ page }) => {
  let revision = 4
  const department = { id: "research", name: "Research", archived: false }
  const row = {
    id: "agent:researcher",
    name: "Researcher",
    source: "custom",
    platform: false,
    assignment: { department: "research" },
  }
  let write: unknown
  await page.route("**/settings/organization**", async (route) => {
    if (route.request().method() === "PUT") {
      write = route.request().postDataJSON()
      department.name = route.request().postDataJSON().department.name
      return route.fulfill({ json: { changed: 1, revision: ++revision } })
    }
    return route.fulfill({
      json: {
        revision,
        rosterVersion: "fixture",
        departments: [department],
        rows: [row],
        batches: [],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const dialog = page.getByRole("dialog", { name: "Organization management" })
  await dialog.getByRole("button", { name: "Research", exact: true }).click()
  await dialog.getByRole("button", { name: "Edit department" }).click()
  const editor = page.getByRole("dialog", { name: "Edit department" })
  await expect(editor.getByRole("button", { name: "Archive empty department" })).toBeDisabled()
  await editor.getByRole("textbox", { name: "Department name" }).fill("Research & Insights")
  await editor.getByRole("button", { name: "Save department" }).click()
  await expect(editor).toBeHidden()
  await expect(dialog.getByText("Organization changes saved.")).toBeVisible()
  expect(write).toMatchObject({
    revision: 4,
    department: { id: "research", name: "Research & Insights", archived: false },
  })
})

test("organization roster failures show a retry action", async ({ page }) => {
  let attempts = 0
  await page.route("**/settings/organization**", async (route) => {
    attempts++
    if (attempts === 1) return route.fulfill({ status: 503, body: "temporarily unavailable" })
    return route.fulfill({
      json: {
        revision: 0,
        rosterVersion: "fixture",
        departments: [],
        rows: [],
        batches: [],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const dialog = page.getByRole("dialog", { name: "Organization management" })
  await expect(dialog.getByRole("alert")).toContainText("Could not load the organization roster.")
  await expect(dialog.getByRole("alert")).toContainText("HTTP 503")
  await dialog.getByRole("button", { name: "Retry loading" }).click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(dialog.getByRole("table")).toBeVisible()
  expect(attempts).toBe(2)
})

for (const total of [200, 1000]) {
  test(`organization manages ${total} records without rendering the full roster`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 })
    let reads = 0
    let writes = 0
    const rows = Array.from({ length: total }, (_, index) => ({
      id: `agent:synthetic-${index}`,
      name: `Capacity employee ${index}`,
      source: "custom",
      platform: false,
      assignment: {},
    }))
    await page.route(/\/settings\/organization(?:\/[^?]*)?(?:\?|$)/, (route) => {
      if (route.request().method() !== "GET") {
        writes++
        return route.fulfill({ status: 500 })
      }
      reads++
      return route.fulfill({
        json: {
          revision: 0,
          rosterVersion: "capacity-fixture",
          departments: [{ id: "research", name: "Research", archived: false }],
          rows,
          batches: [],
        },
      })
    })
    await page.goto("/e2e/fixtures/organization-management.html", { waitUntil: "commit" })
    await page.getByRole("button", { name: "Open organization" }).click()
    const dialog = page.getByRole("dialog", { name: "Organization management" })
    await expect(dialog.getByRole("row")).toHaveCount(26)
    const body = dialog.locator('[data-slot="dialog-body"]')
    expect(await body.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    const start = performance.now()
    const search = dialog.getByRole("searchbox", { name: "Search name, position, or ID" })
    await search.fill(`Capacity employee ${total - 1}`)
    await expect(dialog.getByRole("row")).toHaveCount(2)
    await search.clear()
    await dialog.getByRole("checkbox", { name: "Select current page" }).check()
    await dialog.getByRole("button", { name: `Select all ${total} matches` }).click()
    await dialog.getByRole("combobox", { name: "Target department" }).selectOption("research")
    await dialog.getByRole("button", { name: "Preview changes" }).click()
    await expect(dialog.getByText(`Review ${total} employee changes`)).toBeVisible()
    expect(reads).toBe(1)
    expect(writes).toBe(0)
    testInfo.annotations.push({
      type: "capacity",
      description: `${process.platform}/${process.arch}, 390x844, search + preview ${Math.round(performance.now() - start)} ms`,
    })
  })
}

test("department tree creates a grandchild, includes descendants and keeps the outer modal open on Escape", async ({
  page,
}) => {
  let revision = 1
  const departments: { id: string; name: string; archived: boolean; parentId?: string }[] = [
    { id: "engineering", name: "Engineering", archived: false },
    { id: "research", name: "Research", archived: false },
    { id: "platform-team", name: "Platform team", archived: false, parentId: "engineering" },
    ...Array.from({ length: 34 }, (_, index) => ({
      id: `unit-${index}`,
      name: `Unit ${index}`,
      archived: false,
      parentId: "engineering",
    })),
  ]
  await page.route("**/settings/organization**", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON()
      expect(body).toMatchObject({ revision, department: { name: "Release", parentId: "platform-team" } })
      departments.push(body.department)
      return route.fulfill({ json: { changed: 1, revision: ++revision } })
    }
    return route.fulfill({
      json: {
        revision,
        rosterVersion: "tree",
        departmentHierarchy: true,
        departments,
        batches: [],
        rows: [
          {
            id: "agent:developer",
            name: "Developer",
            source: "custom",
            platform: false,
            assignment: { department: "platform-team" },
          },
          {
            id: "agent:unit-specialist",
            name: "Unit specialist",
            source: "custom",
            platform: false,
            assignment: { department: "unit-33" },
          },
        ],
      },
    })
  })
  await page.goto("/e2e/fixtures/organization-management.html")
  await page.getByRole("button", { name: "Open organization" }).click()
  const dialog = page.getByRole("dialog", { name: "Organization management" })
  await dialog.getByRole("button", { name: "Engineering", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Developer" })).toBeVisible()
  const toggle = dialog.getByRole("button", { name: "Toggle Engineering subdepartments" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(dialog.getByRole("button", { name: "Platform team", exact: true })).toBeHidden()
  const tree = dialog.getByRole("navigation", { name: "Department", exact: true })
  const engineering = tree.getByRole("button", { name: "Engineering", exact: true })
  await engineering.press("ArrowRight")
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await engineering.press("ArrowRight")
  const platform = tree.getByRole("button", { name: "Platform team", exact: true })
  await expect(platform).toBeFocused()
  await platform.press("ArrowDown")
  const unitZero = tree.getByRole("button", { name: "Unit 0", exact: true })
  await expect(unitZero).toBeFocused()
  await unitZero.press("ArrowUp")
  await expect(platform).toBeFocused()
  await platform.press("ArrowLeft")
  await expect(engineering).toBeFocused()
  await engineering.press("ArrowLeft")
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await engineering.press("End")
  const research = tree.getByRole("button", { name: "Research", exact: true })
  await expect(research).toBeFocused()
  await research.press("Home")
  await expect(engineering).toBeFocused()
  const include = dialog.getByRole("checkbox", { name: "Include employees in subdepartments" })
  await include.uncheck()
  await expect(dialog.getByText("No employees are assigned directly to this department.")).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Developer" })).toBeHidden()
  await include.check()
  await expect(dialog.getByRole("button", { name: "Developer" })).toBeVisible()
  await toggle.click()
  await dialog.getByRole("button", { name: "Platform team", exact: true }).click()
  const add = dialog.getByRole("button", { name: "Add subdepartment" })
  await add.click()
  const editor = page.getByRole("dialog", { name: "Add department" })
  await expect(editor.getByRole("combobox", { name: "Parent department" })).toHaveValue("platform-team")
  await page.keyboard.press("Escape")
  await expect(editor).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(add).toBeFocused()
  await add.click()
  await editor.getByRole("textbox", { name: "Department name" }).fill("Release")
  await expect(editor.getByText("Level 3")).toBeVisible()
  await expect(editor.getByText("Engineering / Platform team / Release")).toBeVisible()
  await editor.getByRole("button", { name: "Save department" }).click()
  await expect(editor).toBeHidden()
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toHaveAttribute("aria-pressed", "true")
  await expect(dialog.getByText("38 total")).toBeVisible()
  const path = dialog.getByRole("navigation", { name: "Department path" })
  await expect(path.getByText("Release", { exact: true })).toHaveAttribute("aria-current", "location")
  await toggle.click()
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toBeHidden()
  await expect(path.getByText("Engineering", { exact: true })).toHaveAttribute("aria-current", "location")
  const departmentSearch = dialog.getByRole("searchbox", { name: "Search departments" })
  await departmentSearch.fill("engineering release")
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toBeVisible()
  await expect(path.getByText("Engineering", { exact: true })).toHaveAttribute("aria-current", "location")
  await departmentSearch.fill("not a department")
  await expect(dialog.getByText("No matching departments")).toBeVisible()
  await departmentSearch.clear()
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toBeHidden()
  await dialog.getByRole("button", { name: "Expand all departments" }).click()
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toBeVisible()
  await tree.hover()
  await page.mouse.wheel(0, 650)
  await expect.poll(() => tree.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await expect(dialog.getByRole("button", { name: "Add department", exact: true })).toBeInViewport()
  await tree.getByRole("button", { name: "Unit 33", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "Unit specialist", exact: true })).toBeVisible()
  await expect(dialog.getByRole("button", { name: "Developer", exact: true })).toBeHidden()
  await dialog.getByRole("button", { name: "Collapse all departments" }).click()
  await expect(dialog.getByRole("button", { name: "Release", exact: true })).toBeHidden()
})
