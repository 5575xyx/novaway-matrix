import { fileURLToPath } from "node:url"
import { defineConfig, mergeConfig } from "vite"
import app from "./vite.config"

export default defineConfig(
  mergeConfig(app, {
    publicDir: false,
    build: {
      outDir: ".artifacts/organization-fixture",
      sourcemap: false,
      rollupOptions: {
        input: ["organization-management", "expert-directory"].map((fixture) =>
          fileURLToPath(new URL(`./e2e/fixtures/${fixture}.html`, import.meta.url)),
        ),
      },
    },
  }),
)
