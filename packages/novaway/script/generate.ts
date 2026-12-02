import path from "path"
import os from "os"
import fs from "fs"
import { fileURLToPath } from "url"
import { xdgCache } from "xdg-basedir"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

// Catalog fetch prefers the Gitee mirror for mainland China, then falls back to GitHub Pages.
const modelsUrls = process.env.NOVAWAY_MODELS_URL
  ? [process.env.NOVAWAY_MODELS_URL]
  : ["https://gitee.com/NovaWay-AI/models-dev/raw/main", "https://5575xyx.github.io/models.dev", "https://models.dev"]
const cacheDir = path.join(xdgCache ?? path.join(os.homedir(), ".cache"), "novaway")
const cachePath = path.join(cacheDir, "models.json")

const FETCH_TIMEOUT = 15_000

async function fetchModels(): Promise<string> {
  let lastError: unknown
  for (const url of modelsUrls) {
    try {
      const response = await fetch(`${url}/api.json`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = await response.text()
      fs.mkdirSync(cacheDir, { recursive: true })
      fs.writeFileSync(cachePath, text)
      return text
    } catch (error) {
      lastError = error
      console.warn(`Failed to fetch models from ${url}: ${error}`)
    }
  }
  throw lastError ?? new Error("No models.dev source available")
}

async function loadModelsData(): Promise<string> {
  if (process.env.MODELS_DEV_API_JSON) {
    return await Bun.file(process.env.MODELS_DEV_API_JSON).text()
  }

  try {
    return await fetchModels()
  } catch (error) {
    console.warn(`Failed to fetch models from all configured sources (${modelsUrls.join(", ")}): ${error}`)
    console.warn("If you are behind a proxy, set HTTPS_PROXY (e.g. HTTPS_PROXY=http://127.0.0.1:7897)")

    try {
      const cached = fs.readFileSync(cachePath, "utf-8")
      console.warn(`Falling back to cached models at ${cachePath}`)
      return cached
    } catch {
      console.warn("No cached models found, using empty catalog")
      return "{}"
    }
  }
}

export const modelsData = await loadModelsData()
console.log("Loaded models.dev snapshot")
