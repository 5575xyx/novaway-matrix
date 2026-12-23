import { defineConfig, devices } from "@playwright/test"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

// 默认端口避开 3000：本机常有别的项目（Next.js 之类）占着它，而 `reuseExistingServer`
// 只检查 URL 返回 200、不校验是不是我们的应用 —— 一旦撞上，e2e 会"全红"且症状是
// 页面停在连接页，排查时极易误判成代码问题（本次就踩过）。
const port = Number(process.env.PLAYWRIGHT_PORT ?? 3210)
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${port}`
const serverHost = process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"
const serverPort = process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"
// This suite intercepts the SDK, events and PTY endpoints itself. It doesn't need a local API process.
const interactionFixturesOnly = process.env.PLAYWRIGHT_INTERACTION_FIXTURES_ONLY === "1"
const marketFixturesOnly = process.env.PLAYWRIGHT_MARKET_FIXTURES_ONLY === "1"
const officeFixturesOnly = process.env.OFFICE_IN_PROCESS_API === "1" && !!process.env.OFFICE_PRODUCTION_DIST
const productionPreview = process.env.PLAYWRIGHT_PRODUCTION === "1"
const testHome = resolve(
  process.env.PLAYWRIGHT_TEST_HOME ?? fileURLToPath(new URL("./e2e/.artifacts/novaway-home", import.meta.url)),
)
const command = productionPreview
  ? `${process.env.PLAYWRIGHT_PREBUILT === "1" ? "" : "bun run build && "}bun run serve -- --host 0.0.0.0 --port ${port} --strictPort`
  : `bun run dev -- --host 0.0.0.0 --port ${port}`
const reuse = !process.env.CI
const workers = Number(process.env.PLAYWRIGHT_WORKERS ?? (process.env.CI ? 5 : 0)) || undefined
const reporter = [["html", { outputFolder: "e2e/playwright-report", open: "never" }], ["line"]] as const

if (process.env.PLAYWRIGHT_JUNIT_OUTPUT) {
  reporter.push(["junit", { outputFile: process.env.PLAYWRIGHT_JUNIT_OUTPUT }])
}

export default defineConfig({
  testDir: "./e2e",
  testMatch: officeFixturesOnly
    ? [
        "**/office.spec.ts",
        "**/creova-office.spec.ts",
        "**/office-canvas.spec.ts",
        "**/office-file-panel.spec.ts",
        "**/office-legacy-file-panel.spec.ts",
      ]
    : interactionFixturesOnly
      ? ["**/interaction-performance.spec.ts", "**/code-editor-runtime.spec.ts"]
      : marketFixturesOnly
        ? "**/marketplace-lifecycle.spec.ts"
        : undefined,
  outputDir: "./e2e/test-results",
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  fullyParallel: process.env.PLAYWRIGHT_FULLY_PARALLEL === "1",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers,
  reporter,
  webServer: officeFixturesOnly
    ? []
    : [
        ...(interactionFixturesOnly || marketFixturesOnly
          ? []
          : [
              {
                command: `bun run --cwd ../novaway --conditions=browser ./src/index.ts serve --hostname ${serverHost} --port ${serverPort}`,
                url: `http://${serverHost}:${serverPort}/global/health`,
                reuseExistingServer: reuse,
                timeout: 120_000,
                env: {
                  NOVAWAY_DB: ":memory:",
                  NOVAWAY_TEST_HOME: testHome,
                },
              },
            ]),
        {
          command,
          url: baseURL,
          reuseExistingServer: reuse,
          timeout: productionPreview ? 300_000 : 120_000,
          env: {
            VITE_NOVAWAY_SERVER_HOST: serverHost,
            VITE_NOVAWAY_SERVER_PORT: serverPort,
            VITE_NOVAWAY_SERVER_URL: `http://${serverHost}:${serverPort}`,
          },
        },
      ],
  use: {
    baseURL,
    // The isolated harness serves the UI from route fixtures and the API on a separate loopback port.
    ...(officeFixturesOnly ? { launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] } } : {}),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
})
