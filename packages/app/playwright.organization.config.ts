import { defineConfig, devices } from "@playwright/test"

const port = Number(process.env.PLAYWRIGHT_ORGANIZATION_PORT ?? 4485)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: "e2e",
  testMatch: ["organization-management.spec.ts", "expert-directory.spec.ts"],
  outputDir: ".artifacts/organization-playwright",
  workers: 1,
  use: { ...devices["Desktop Chrome"], baseURL },
  webServer: {
    command: `bun run serve --config vite.organization-fixture.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${baseURL}/e2e/fixtures/organization-management.html`,
    timeout: 30_000,
  },
})
