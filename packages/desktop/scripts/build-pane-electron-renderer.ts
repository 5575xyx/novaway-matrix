import { resolve } from "node:path"
import { build } from "vite"
import config from "../electron.vite.config"

// Build the actual desktop renderer without packaging or starting NovaWay's main process.
await build({
  ...config.renderer,
  configFile: false,
  base: "./",
  build: {
    ...config.renderer?.build,
    outDir: resolve(".artifacts/pane-electron-renderer"),
    emptyOutDir: true,
  },
})
const preload = await Bun.build({
  entrypoints: ["src/preload/index.ts"],
  outdir: ".artifacts/pane-electron-renderer",
  naming: "preload.cjs",
  target: "node",
  format: "cjs",
  external: ["electron"],
})
if (!preload.success) throw new AggregateError(preload.logs, "Could not build desktop preload")
