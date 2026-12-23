#!/usr/bin/env bun

import { $, type BunPlugin } from "bun"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { createSolidTransformPlugin } from "@opentui/solid/bun-plugin"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const dir = path.resolve(__dirname, "..")

process.chdir(dir)

const generated = await import("./generate.ts")

import { Script } from "@novaway/script"
import pkg from "../package.json"

// 主包名（用户 `npm i -g` 装的）。平台包统一命名为 `${MAIN_PACKAGE}-<os>-<arch>`。
// 默认 xymt-novaway（账号 A）；备份到另一账号时用 NOVAWAY_MAIN_PACKAGE=novaway 切换。
const MAIN_PACKAGE = process.env.NOVAWAY_MAIN_PACKAGE || "xymt-novaway"

// Load migrations from migration directories
const migrationDirs = (
  await fs.promises.readdir(path.join(dir, "migration"), {
    withFileTypes: true,
  })
)
  .filter((entry) => entry.isDirectory() && /^\d{4}\d{2}\d{2}\d{2}\d{2}\d{2}/.test(entry.name))
  .map((entry) => entry.name)
  .sort()

const migrations = await Promise.all(
  migrationDirs.map(async (name) => {
    const file = path.join(dir, "migration", name, "migration.sql")
    const sql = await Bun.file(file).text()
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(name)
    const timestamp = match
      ? Date.UTC(
          Number(match[1]),
          Number(match[2]) - 1,
          Number(match[3]),
          Number(match[4]),
          Number(match[5]),
          Number(match[6]),
        )
      : 0
    return { sql, timestamp, name }
  }),
)
console.log(`Loaded ${migrations.length} migrations`)

const singleFlag = process.argv.includes("--single")
const muslFlag = process.argv.includes("--musl")
const baselineFlag = process.argv.includes("--baseline")
const skipInstall = process.argv.includes("--skip-install")
const sourcemapsFlag = process.argv.includes("--sourcemaps")
const plugin = createSolidTransformPlugin()
const skipEmbedWebUi = process.argv.includes("--skip-embed-web-ui")

const createEmbeddedWebUIBundle = async () => {
  console.log(`Building Web UI to embed in the binary`)
  const appDir = path.join(import.meta.dirname, "../../app")
  const dist = path.join(appDir, "dist")
  await $`bun run build`.cwd(appDir)
  const files = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dist })))
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => !file.endsWith(".map"))
    .sort()
  const imports = files.map((file, i) => {
    const spec = path.relative(dir, path.join(dist, file)).replaceAll("\\", "/")
    return `import file_${i} from ${JSON.stringify(spec.startsWith(".") ? spec : `./${spec}`)} with { type: "file" };`
  })
  const entries = files.map((file, i) => `  ${JSON.stringify(file)}: file_${i},`)
  return [
    `// Import all files as file_$i with type: "file"`,
    ...imports,
    `// Export with original mappings`,
    `export default {`,
    ...entries,
    `}`,
  ].join("\n")
}

const embeddedFileMap = skipEmbedWebUi ? null : await createEmbeddedWebUIBundle()

const chromiumBidiCjsStubPlugin: BunPlugin = {
  name: "stub-chromium-bidi-cjs",
  setup(build) {
    build.onResolve({ filter: /^chromium-bidi\/lib\/cjs\// }, (args) => ({
      path: args.path,
      namespace: "chromium-bidi-cjs-stub",
    }))
    build.onLoad({ filter: /.*/, namespace: "chromium-bidi-cjs-stub" }, () => ({
      contents: "export default {}",
      loader: "js",
    }))
  },
}

const pptxWorkerBundlePath = path.join(dir, "dist", "ppt-worker", "worker.mjs")
const pptxWorkerAssetPath = path.join(dir, "dist", "ppt-worker", "worker.asset")

const buildPptxWorkerBundle = async () => {
  console.log(`Building PPT browser worker bundle`)
  await fs.promises.mkdir(path.dirname(pptxWorkerBundlePath), { recursive: true })
  const result = await Bun.build({
    target: "node",
    entrypoints: [path.join(dir, "src/office/pptx/worker.mjs")],
    outdir: path.dirname(pptxWorkerBundlePath),
    naming: "worker.mjs",
    format: "esm",
    plugins: [chromiumBidiCjsStubPlugin],
  })
  if (!result.success) throw new Error("PPT worker \u6253\u5305\u5931\u8d25")
  await fs.promises.copyFile(pptxWorkerBundlePath, pptxWorkerAssetPath)
}

const createEmbeddedSkillAssetsBundle = async () => {
  console.log(`Generating embedded skill assets bundle`)
  await buildPptxWorkerBundle()
  const SKILL_DIRS = [
    { name: "xiaohongshu-ops", dir: path.join(dir, "src/skill/prompt/xiaohongshu-ops") },
    { name: "wxgzh-ops", dir: path.join(dir, "src/skill/prompt/wxgzh-ops") },
    // 运营类技能带 references/（平台手册、预检规则、热榜来源、数据口径），
    // 打包时必须一起进 bundle，否则 sidecar 里技能目录是空的。
    { name: "media-ops", dir: path.join(dir, "src/skill/prompt/media-ops") },
    { name: "topic-radar", dir: path.join(dir, "src/skill/prompt/topic-radar") },
    { name: "humanize-writing", dir: path.join(dir, "src/skill/prompt/humanize-writing") },
    { name: "account-review", dir: path.join(dir, "src/skill/prompt/account-review") },
  ]
  const entries = [
    {
      key: "office-renderer/pptx-worker/worker.mjs",
      spec: `./${path.relative(dir, pptxWorkerAssetPath).replaceAll("\\", "/")}`,
      idx: 0,
    },
  ]
  for (const asset of await (await import("./office-template-assets")).officeTemplateAssets(dir)) {
    entries.push({ ...asset, idx: entries.length })
  }
  let fileIdx = entries.length
  for (const { name, dir: skillDir } of SKILL_DIRS) {
    const exists = await fs.promises.stat(skillDir).then(
      () => true,
      () => false,
    )
    if (!exists) {
      console.log(`  ${name}: directory not found`)
      continue
    }
    const files = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: skillDir })))
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f !== "SKILL.md" && f !== "CLAUDE.md" && !f.includes("__pycache__"))
      .sort()
    for (const file of files) {
      const absPath = path.join(skillDir, file)
      const spec = path.relative(dir, absPath).replaceAll("\\", "/")
      entries.push({ key: `${name}/${file}`, spec: spec.startsWith(".") ? spec : `./${spec}`, idx: fileIdx++ })
    }
    console.log(`  ${name}: ${files.length} files`)
  }
  if (entries.length === 0) return null
  const imports = entries.map((e) => `import file_${e.idx} from ${JSON.stringify(e.spec)} with { type: "file" };`)
  const mapEntries = entries.map((e) => `  ${JSON.stringify(e.key)}: file_${e.idx},`)
  return [`// Generated by build.ts — built-in skill assets`, ...imports, `export default {`, ...mapEntries, `}`].join(
    "\n",
  )
}

await $`rm -rf dist`
const skillAssetsMap = await createEmbeddedSkillAssetsBundle()

// @opentui/core runtime assets that cannot be baked into a Bun single-file binary
// (tree-sitter worker, native render lib, tree-sitter wasm, grammar files). We embed
// them keyed by their OTUI_ASSET_ROOT-relative path so src/cli/tui/otui-assets.ts can
// extract them on first launch and point opentui at the extracted dir. The native lib
// differs per target, so this is built inside the per-target loop.
type OtuiAssetEntry = { key: string; abs: string }

/**
 * 定位某个包里的文件（tree-sitter 的 wasm、各平台原生库）。
 *
 * 以前是直接按 bun 隔离存储的固定深度(`coreDir/../../../..`)拼出 `.bun` 再 glob。
 * 那个路径只在 isolated 布局下成立：一旦 node_modules 是 hoisted（CI 上就是这样），
 * 它会落到仓库外，一条都扫不到 —— publish-npm 就挂在这里
 * （`missing web-tree-sitter/tree-sitter.wasm in bun store`）。所以改成三层兜底：
 *   1. 模块解析 `<pkg>/package.json`：bun/node 的解析算法自己处理嵌套/提升/isolated；
 *   2. 手工向上找 `node_modules/<pkg>`：包没通过 exports 暴露 package.json 时仍可用；
 *   3. 最后才扫 bun 的 `.bun` 隔离目录（老布局）。
 * 全都失败就把尝试过的路径打出来，省得下次再靠猜。
 */
function locatePackageFile(name: string, file: string, roots: string[], store: string): string {
  const tried: string[] = []
  for (const root of roots) {
    for (const spec of [`${name}/package.json`, name]) {
      try {
        const abs = path.join(path.dirname(Bun.resolveSync(spec, root)), file)
        if (fs.existsSync(abs)) return abs
        tried.push(`${abs} (解析 ${spec},from ${root})`)
      } catch (error) {
        tried.push(`${spec} (from ${root}): ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`)
      }
    }
    let cur = root
    while (true) {
      const abs = path.join(cur, "node_modules", name, file)
      if (fs.existsSync(abs)) return abs
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    tried.push(`node_modules/${name}/${file} (自 ${root} 逐级向上)`)
  }
  const pattern = `${name.replaceAll("/", "+")}@*/node_modules/${name}/${file}`
  tried.push(`${pattern} (扫描 ${store})`)
  if (fs.existsSync(store)) {
    const found = [...new Bun.Glob(pattern).scanSync({ cwd: store, absolute: true })][0]
    if (found) return found
  }
  throw new Error(`找不到 ${name}/${file}，已尝试：\n  - ${tried.join("\n  - ")}`)
}

function compileRuntimePath(item: { os: string; arch: "arm64" | "x64"; abi?: "musl" }): string | undefined {
  const native = item.os === process.platform && item.arch === process.arch && item.abi === undefined
  if (native) return undefined
  const osName = item.os === "win32" ? "windows" : item.os
  const bunArch = item.arch === "arm64" ? "aarch64" : item.arch
  const suffix = item.abi ? `-${item.abi}` : ""
  const packageName = `@oven/bun-${osName}-${bunArch}${suffix}`
  const executable = item.os === "win32" ? "bin/bun.exe" : "bin/bun"
  return locatePackageFile(packageName, executable, [dir], path.join(dir, "node_modules", ".bun"))
}

function otuiAssetEntries(parserWorker: string, item: { os: string; arch: string; abi?: "musl" }): OtuiAssetEntry[] {
  const coreDir = path.dirname(parserWorker)
  // bun 隔离存储根（isolated 布局）：<repo>/node_modules/.bun/<entry>/node_modules/<pkg>
  const bunStore = path.resolve(coreDir, "../../../..")
  // 解析起点：@opentui/core 真实目录（能顺着它找到 optional 平台包），再退到本包目录。
  const roots = [coreDir, dir]
  // parser.worker.js is also a Bun entrypoint (compiled/bundled for the actual worker
  // spawn via OTUI_TREE_SITTER_WORKER_PATH). Embedding the SAME path with type:"file"
  // conflicts (Bun parses it as a module). We only need a copy under OTUI_ASSET_ROOT so
  // opentui's module-init path resolution doesn't crash, so stage a raw copy under a
  // neutral name and embed that; the extracted file is renamed to the real key.
  const stageDir = path.join(dir, "dist", "_otui_stage")
  fs.mkdirSync(stageDir, { recursive: true })
  const stagedWorker = path.join(stageDir, "parser.worker.js.bin")
  fs.copyFileSync(parserWorker, stagedWorker)
  const entries: OtuiAssetEntry[] = [{ key: "@opentui/core/parser.worker.js", abs: stagedWorker }]
  const assetsDir = path.join(coreDir, "assets")
  for (const f of new Bun.Glob("**/*").scanSync({ cwd: assetsDir })) {
    entries.push({ key: `@opentui/core/assets/${f.replaceAll("\\", "/")}`, abs: path.join(assetsDir, f) })
  }
  entries.push({
    key: "web-tree-sitter/tree-sitter.wasm",
    abs: locatePackageFile("web-tree-sitter", "tree-sitter.wasm", roots, bunStore),
  })
  const nativeFile = item.os === "win32" ? "opentui.dll" : item.os === "darwin" ? "libopentui.dylib" : "libopentui.so"
  const suffix = item.abi === "musl" ? "-musl" : ""
  const pkg = `@opentui/core-${item.os}-${item.arch}${suffix}`
  const nativeAbs = locatePackageFile(pkg, nativeFile, roots, bunStore)
  // CI 上出过"资源找不到"的坑：打一行实际解析结果，下次挂了能直接看出用的是哪套 node_modules。
  console.log(`  otui native: ${path.relative(dir, nativeAbs)}`)
  entries.push({ key: `${pkg}/${nativeFile}`, abs: nativeAbs })
  return entries
}
function buildOtuiAssetsGen(entries: OtuiAssetEntry[]): string {
  const imports = entries.map((e, i) => {
    const spec = path.relative(dir, e.abs).replaceAll("\\", "/")
    return `import file_${i} from ${JSON.stringify(spec.startsWith(".") ? spec : `./${spec}`)} with { type: "file" };`
  })
  const map = entries.map((e, i) => `  ${JSON.stringify(e.key)}: file_${i},`)
  return [
    `// Generated by build.ts — embedded @opentui/core runtime assets`,
    ...imports,
    `export default {`,
    ...map,
    `}`,
  ].join("\n")
}

// @opentui/core@0.4.5 resolves the tree-sitter parser.worker at MODULE-INIT via a top-level
// await (chunk-bun-*.js, PARSER_WORKER_ASSET_KEY, `{ useAssetRoot: false }`):
//   return normalizeLoadedFilePath((await loadBundledFile()).default, metaUrl)
// where loadBundledFile is `import("@opentui/core/parser.worker", {type:"file"})`. In a compiled
// Bun single-file binary that import's `.default` is undefined, so `normalizeLoadedFilePath(undefined)`
// throws `$.startsWith` — and because it's a TOP-LEVEL await it fires the instant the opentui chunk
// is first evaluated (before our tui handler can set OTUI_ASSET_ROOT), killing the TUI at startup.
// Flipping `useAssetRoot` wouldn't help: the root isn't set yet at that point. Instead we patch the
// Bun branch of resolveBundledFilePath to tolerate an undefined `.default` and fall back to the
// package-relative path (which is unused anyway — the worker is actually spawned via the
// OTUI_TREE_SITTER_WORKER_PATH define, and every other asset is resolved lazily from OTUI_ASSET_ROOT
// once it's set). This makes module-init crash-proof regardless of env timing. Re-applied every build
// after `bun install` so it survives reinstalls. The anchor is unique (the same normalizeLoadedFilePath
// call inside loadBundledFilePath is followed by `} catch`, not by `resolveFallbackFilePath`); if a
// version bump changes it we throw so the regression is caught instead of shipping a broken TUI.
function patchOpentuiParserWorkerCrash(coreDir: string) {
  const ANCHOR =
    "  return normalizeLoadedFilePath((await loadBundledFile()).default, metaUrl);\n}\nfunction resolveFallbackFilePath"
  const REPLACEMENT =
    "  { const __d = (await loadBundledFile()).default; return __d == null ? resolveFallbackFilePath(fallbackPath, metaUrl) : normalizeLoadedFilePath(__d, metaUrl); }\n}\nfunction resolveFallbackFilePath"
  const MARKER = "const __d = (await loadBundledFile()).default"
  let patched = 0
  let alreadyPatched = false
  for (const rel of new Bun.Glob("*.js").scanSync({ cwd: coreDir })) {
    const abs = path.join(coreDir, rel)
    const text = fs.readFileSync(abs, "utf8")
    if (text.includes(ANCHOR)) {
      fs.writeFileSync(abs, text.replace(ANCHOR, REPLACEMENT))
      patched++
    } else if (text.includes(MARKER)) {
      alreadyPatched = true
    }
  }
  if (patched > 0) {
    console.log(`  patched @opentui/core parser.worker module-init crash guard in ${patched} file(s)`)
  } else if (!alreadyPatched) {
    throw new Error(
      `patchOpentuiParserWorkerCrash: resolveBundledFilePath anchor not found in ${coreDir} — ` +
        `@opentui/core likely changed; re-verify parser.worker resolution or the compiled TUI will crash with $.startsWith`,
    )
  }
}

const allTargets: {
  os: string
  arch: "arm64" | "x64"
  abi?: "musl"
  avx2?: false
}[] = [
  {
    os: "linux",
    arch: "x64",
    abi: "musl",
  },
  {
    os: "linux",
    arch: "x64",
  },
  {
    os: "darwin",
    arch: "arm64",
  },
  {
    os: "darwin",
    arch: "x64",
  },
  {
    os: "win32",
    arch: "x64",
  },
]

const targets = allTargets.filter((item) => {
  if (muslFlag !== (item.abi === "musl")) return false
  if (singleFlag && (item.os !== process.platform || item.arch !== process.arch)) {
    return false
  }
  if (singleFlag && item.abi === undefined && item.avx2 === false) {
    return baselineFlag
  }
  if (singleFlag && item.abi !== undefined && baselineFlag) {
    return false
  }
  return true
})
if (targets.length === 0) {
  throw new Error(
    `No build target matches platform=${process.platform}, arch=${process.arch}, musl=${muslFlag}. ` +
      "Run --musl only on a Linux x64 Runner.",
  )
}

const binaries: Record<string, string> = {}
if (!skipInstall) {
  await $`bun install --os="*" --cpu="*" @opentui/core@${pkg.dependencies["@opentui/core"]}`
  await $`bun install --os="*" --cpu="*" @parcel/watcher@${pkg.dependencies["@parcel/watcher"]}`
}
for (const item of targets) {
  // 平台包名 = `${MAIN_PACKAGE}-<os>-<arch>[-<abi>]`，与主包同属一个 npm 账号。
  // changing to win32 flags npm for some reason
  const osName = item.os === "win32" ? "windows" : item.os
  const name = [MAIN_PACKAGE, osName, item.arch, ...(item.abi ? [item.abi] : [])].join("-")
  // bun 编译 target 单独构造，避免把包名里的字段 replace 坏。
  const bunTarget = ["bun", osName, item.arch, ...(item.abi ? [item.abi] : [])].join("-")
  console.log(`building ${name}`)
  await $`mkdir -p dist/${name}/bin`
  // The compiled binary cannot scan BUNFS for directory trees. Ship the trusted
  // builtin plugin manifests and entry files as a sidecar at the platform
  // package root; ExtensionLoader resolves ../builtin-plugins from bin/novaway.
  const builtinRoot = path.join(dir, "dist", name, "builtin-plugins")
  await fs.promises.cp(path.join(dir, "builtin-plugins"), builtinRoot, {
    recursive: true,
    force: true,
  })
  // Executable entries in the single-file binary's sidecar cannot resolve
  // workspace package aliases at runtime. Bundle the shipped Office engine
  // against the release source graph while keeping its manifest path stable.
  const officeEntry = path.join(builtinRoot, "novaway-ui", "foo-office.mjs")
  if (fs.existsSync(officeEntry)) {
    const bundleDir = path.join(builtinRoot, "novaway-ui", ".office-bundle")
    const result = await Bun.build({
      entrypoints: [path.join(dir, "builtin-plugins", "novaway-ui", "foo-office.mjs")],
      outdir: bundleDir,
      naming: "foo-office.mjs",
      target: "bun",
      format: "esm",
      splitting: false,
    })
    if (!result.success) {
      const details = result.logs.map((entry) => entry.message).join("\\n")
      throw new Error(`builtin Office engine sidecar bundle failed${details ? `:\\n${details}` : ""}`)
    }
    await fs.promises.copyFile(path.join(bundleDir, "foo-office.mjs"), officeEntry)
    await fs.promises.rm(bundleDir, { recursive: true, force: true })
  }

  const localPath = path.resolve(dir, "node_modules/@opentui/core/parser.worker.js")
  const rootPath = path.resolve(dir, "../../node_modules/@opentui/core/parser.worker.js")
  const parserWorker = fs.realpathSync(fs.existsSync(localPath) ? localPath : rootPath)
  const workerPath = "./src/cli/tui/worker.ts"

  patchOpentuiParserWorkerCrash(path.dirname(parserWorker))

  const otuiAssetsGen = buildOtuiAssetsGen(otuiAssetEntries(parserWorker, item))

  // Use platform-specific bunfs root path based on target OS
  const bunfsRoot = item.os === "win32" ? "B:/~BUN/root/" : "/$bunfs/root/"
  const workerRelativePath = path.relative(dir, parserWorker).replaceAll("\\", "/")
  // The tui RPC worker (workerPath) is a Bun entrypoint; in the single-file binary it lands at
  // `<bunfsRoot>/src/cli/tui/worker.js`. tui.ts's target() reads the global NOVAWAY_WORKER_PATH to
  // locate it — WITHOUT this define the global is undefined and target() falls back to
  // `new URL("./cli/tui/worker.js", import.meta.url)`, which resolves against a bundled CHUNK's url
  // (root-level, no `src/`) → wrong path → Worker fails to load → the first RPC postMessage throws
  // and the TUI never renders. Inject the real bunfs path here (same pattern as
  // OTUI_TREE_SITTER_WORKER_PATH). Stays undefined in dev, where target()'s source-relative fallback
  // resolves correctly.
  const workerBunfsPath = bunfsRoot + workerPath.replace(/^\.\//, "").replace(/\.ts$/, ".js")

  const compileExecutablePath = compileRuntimePath(item)
  if (compileExecutablePath) {
    console.log(`  bun runtime: ${path.relative(dir, compileExecutablePath)}`)
  }

  await Bun.build({
    conditions: ["browser"],
    tsconfig: "./tsconfig.json",
    plugins: [plugin, chromiumBidiCjsStubPlugin],
    external: ["node-gyp", "playwright-core", "chromium-bidi"],
    format: "esm",
    minify: true,
    sourcemap: sourcemapsFlag ? "linked" : "none",
    splitting: true,
    compile: {
      autoloadBunfig: false,
      autoloadDotenv: false,
      autoloadTsconfig: true,
      autoloadPackageJson: true,
      target: bunTarget as any,
      ...(compileExecutablePath ? { executablePath: compileExecutablePath } : {}),
      outfile: `dist/${name}/bin/novaway`,
      execArgv: [`--user-agent=novaway/${Script.version}`, "--use-system-ca", "--"],
      windows: {},
    },
    files: {
      ...(embeddedFileMap ? { "novaway-web-ui.gen.ts": embeddedFileMap } : {}),
      ...(skillAssetsMap ? { "novaway-skills.gen.ts": skillAssetsMap } : {}),
      "novaway-otui-assets.gen.ts": otuiAssetsGen,
    },
    entrypoints: [
      "./src/index.ts",
      parserWorker,
      workerPath,
      "novaway-otui-assets.gen.ts",
      ...(embeddedFileMap ? ["novaway-web-ui.gen.ts"] : []),
      ...(skillAssetsMap ? ["novaway-skills.gen.ts"] : []),
    ],
    define: {
      // installation/version.ts reads these globals; keep them in sync with the NOVAWAY_* defines
      // so the published binary reports its real version/channel (not "local") and update checks work.
      NOVAWAY_VERSION: `'${Script.version}'`,
      NOVAWAY_CHANNEL: `'${Script.channel}'`,
      // 运行时读的是 NOVAWAY_MIGRATIONS（见 storage/db.ts），名字必须与源码逐字一致：
      // 写错则这个全局在二进制里是 undefined，迁移逻辑会回退去 scandir 一个不存在的
      // migration 目录（Windows 上解析成 B:\migration）而崩溃。build-node.ts 已对齐。
      NOVAWAY_MIGRATIONS: JSON.stringify(migrations),
      NOVAWAY_MODELS_DEV: generated.modelsData,
      OTUI_TREE_SITTER_WORKER_PATH: bunfsRoot + workerRelativePath,
      NOVAWAY_WORKER_PATH: JSON.stringify(workerBunfsPath),
      // watcher.ts 读的是 NOVAWAY_LIBC；始终注入合法字符串字面量（非 linux 用不到，但保持替换合法）。
      NOVAWAY_LIBC: `'${item.abi ?? "glibc"}'`,
      // 让二进制知道自己发布用的主包名，auto-update 才会升级正确的包（账号切换时随之变）。
      NOVAWAY_NPM_PACKAGE: `'${MAIN_PACKAGE}'`,
      // 内置网关凭据:构建期注入(env),打包时内联;不设置则内联为空串,
      // 运行时回退 NOVAWAY_GATEWAY_API_KEY 或本机 auth。与 build-node.ts 保持一致。
      // 注意 key 必须写成 "process.env.XXX":provider.ts 源码里读的是 process.env,
      // define 按这个点路径做字面替换,构建机上的值才会固化进产物。
      "process.env.NOVAWAY_GATEWAY_EMBED_KEY": JSON.stringify(process.env.NOVAWAY_GATEWAY_EMBED_KEY ?? ""),
      // 内置网关地址:同理构建期注入。为空则内置提供商不注册(见 provider.ts catalog.builtin)。
      "process.env.NOVAWAY_GATEWAY_EMBED_URL": JSON.stringify(process.env.NOVAWAY_GATEWAY_EMBED_URL ?? ""),
    },
  })

  // Smoke test: only run if binary is for current platform
  if (item.os === process.platform && item.arch === process.arch) {
    const binaryPath = `dist/${name}/bin/novaway`
    console.log(`Running smoke test: ${binaryPath} --version`)
    try {
      const versionOutput = await $`${binaryPath} --version`.text()
      console.log(`Smoke test passed: ${versionOutput.trim()}`)
    } catch (e) {
      console.error(`Smoke test failed for ${name}:`, e)
      process.exit(1)
    }
  }

  await $`rm -rf ./dist/${name}/bin/tui`
  await Bun.file(`dist/${name}/package.json`).write(
    JSON.stringify(
      {
        name,
        version: Script.version,
        preferUnplugged: true,
        os: [item.os],
        cpu: [item.arch],
      },
      null,
      2,
    ),
  )
  binaries[name] = Script.version
}

if (Script.release) {
  for (const key of Object.keys(binaries)) {
    if (key.includes("linux")) {
      await $`tar -czf ../../${key}.tar.gz *`.cwd(`dist/${key}/bin`)
    } else {
      await $`zip -r ../../${key}.zip *`.cwd(`dist/${key}/bin`)
    }
  }
  await $`gh release upload v${Script.version} ./dist/*.zip ./dist/*.tar.gz --clobber --repo ${process.env.GH_REPO}`
}

export { binaries }
