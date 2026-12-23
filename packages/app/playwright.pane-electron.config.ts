import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "e2e",
  testMatch: ["pane-electron.spec.ts", "startup-electron.spec.ts", "desktop-sidecar.spec.ts", "creova-electron.spec.ts"],
  outputDir: "e2e/test-results-pane-electron",
  timeout: 90_000,
  workers: 1,
  metadata: { paneElectron: true },
})
