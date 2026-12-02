import { defineConfig } from "vite"
import solidPlugin from "vite-plugin-solid"
import { iconsSpritesheet } from "vite-plugin-icons-spritesheet"
import { themeProviderSvg } from "./src/theme/theme-provider-svg"
import fs from "fs"

export default defineConfig({
  plugins: [
    solidPlugin(),
    providerIconsPlugin(),
    iconsSpritesheet([
      {
        withTypes: true,
        inputDir: "src/assets/icons/file-types",
        outputDir: "src/components/file-icons",
        formatter: "prettier",
      },
      {
        withTypes: true,
        inputDir: "src/assets/icons/provider",
        outputDir: "src/components/provider-icons",
        formatter: "prettier",
        iconNameTransformer: (iconName) => iconName,
      },
    ]),
  ],
  server: { port: 3001 },
  build: {
    target: "esnext",
  },
  worker: {
    format: "es",
  },
})

function providerIconsPlugin() {
  return {
    name: "provider-icons-plugin",
    configureServer() {
      void fetchProviderIcons()
    },
    buildStart() {
      void fetchProviderIcons()
    },
  }
}

async function fetchProviderIcons() {
  const sources = process.env.NOVAWAY_MODELS_URL
    ? [process.env.NOVAWAY_MODELS_URL]
    : ["https://gitee.com/NovaWay-AI/models-dev/raw/main", "https://5575xyx.github.io/models.dev"]
  let providers: string[] = []
  let source = sources[0]
  for (const candidate of sources) {
    try {
      providers = await fetch(`${candidate}/api.json`, { signal: AbortSignal.timeout(15000) })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          return res.json()
        })
        .then((json) => Object.keys(json))
      source = candidate
      break
    } catch (error) {
      console.warn(`Failed to load provider icons from ${candidate}: ${error}`)
    }
  }
  if (!providers.length) return
  await Promise.allSettled(
    providers.map(async (provider) => {
      const svg = await fetch(`${source}/logos/${provider}.svg`, { signal: AbortSignal.timeout(15000) }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.text()
      })
      fs.writeFileSync(`./src/assets/icons/provider/${provider}.svg`, themeProviderSvg(svg))
    }),
  )
}
