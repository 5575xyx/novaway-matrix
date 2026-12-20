import { Effect } from "effect"
import path from "node:path"

// Only flag literal launch arguments inside this checkout. A path in a
// fixture or a comment is not itself evidence of a non-portable test.
export const launchHint = Effect.fnUntraced(function* (root: string, file: string, source: string, warnings: string[]) {
  if (!/(?:\.(?:test|spec)|(?:^|[\\/])(?:__tests__|tests?)[\\/][^\\/]+)\.[cm]?[jt]sx?$/i.test(file) ||
    source.length > 256_000 || !/\b(?:spawn|execFile|fork)(?:Sync)?\s*\(/.test(source)) return
  const paths = /^[a-z]:[\\/]|^\\\\/i.test(root) ? path.win32 : path.posix
  if (!paths.isAbsolute(root) || paths.resolve(root) === paths.parse(root).root) return
  return yield* Effect.tryPromise(async () => {
    const ts = await import("typescript")
    const unit = ts.createSourceFile(file, source, ts.ScriptTarget.Latest)
    const inside = (node: import("typescript").Node): number | undefined => {
      if (ts.isObjectLiteralExpression(node)) {
        const cmd = node.properties.find((item) => ts.isPropertyAssignment(item) &&
          (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) && item.name.text === "cmd")
        return cmd && ts.isPropertyAssignment(cmd) ? inside(cmd.initializer) : undefined
      }
      if (ts.isArrayLiteralExpression(node)) return node.elements.reduce<number | undefined>((line, item) => line ?? inside(item), undefined)
      if (!ts.isStringLiteralLike(node) || !paths.isAbsolute(node.text)) return
      const rel = paths.relative(root, node.text)
      if (!rel || rel === ".." || rel.startsWith(".." + paths.sep) || paths.isAbsolute(rel)) return
      return unit.getLineAndCharacterOfPosition(node.getStart(unit)).line + 1
    }
    const visit = (node: import("typescript").Node): number | undefined => {
      if (ts.isCallExpression(node) && /(?:^|\.)(?:spawn|execFile|fork)(?:Sync)?$/.test(node.expression.getText(unit))) {
        for (const arg of node.arguments.slice(0, 2)) {
          const line = inside(arg)
          if (line) return line
        }
      }
      return ts.forEachChild(node, visit)
    }
    const line = visit(unit)
    if (line) warnings.push(`[Test portability, line ${line}] A subprocess argument hardcodes this checkout. Resolve the entry from the test file (e.g. import.meta.dir in Bun). Another checkout could silently test the old code. Recheck before delivery.`)
    return line
  }).pipe(Effect.catch(() => Effect.void))
})

// Advisory checks for small standalone TS files where a language server may
// not be available. Never read project configuration, resolve imports or run code.
export const typeHints = Effect.fnUntraced(function* (file: string, source: string, warnings: string[]) {
  if (!/\.[cm]?tsx?$/i.test(file) || source.length > 128_000) return
  return yield* Effect.tryPromise(async () => {
    const ts = await import("typescript")
    const name = file.endsWith(".tsx") ? "input.tsx" : "input.ts"
    const unit = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true)
    const options = { noLib: true, noResolve: true, types: [], noEmit: true }
    const program = ts.createProgram([name], options, {
      getSourceFile: (path) => path === name ? unit : undefined,
      getDefaultLibFileName: () => "", getCurrentDirectory: () => "", getDirectories: () => [],
      getCanonicalFileName: (path) => path, useCaseSensitiveFileNames: () => true, getNewLine: () => "\n",
      fileExists: (path) => path === name, readFile: (path) => path === name ? source : undefined,
      writeFile: () => {},
    })
    // Only local conflicts are meaningful without project types. Exclude
    // unresolved imports, missing globals and project-dependent diagnostics.
    const syntax = program.getSyntacticDiagnostics(unit)
    const conflicts = syntax.length || !/\b(?:type|const|let|class|function|enum)\s+/.test(source)
      ? [] : program.getSemanticDiagnostics(unit).filter((item) => [2300, 2393, 2451, 1117].includes(item.code))
    const issues = [...syntax, ...conflicts].slice(0, 4)
    for (const issue of issues) {
      const line = unit.getLineAndCharacterOfPosition(issue.start ?? 0).line + 1
      const message = ts.flattenDiagnosticMessageText(issue.messageText, " ").slice(0, 180)
      warnings.push(`[TypeScript review, line ${line}] TS${issue.code}: ${message}`)
    }
    if (issues.length) return issues.map((issue) => issue.code)
    if (!/(?:\.get\s*\(|\.(?:stdout|stderr)\.text\s*\(|Bun\.spawn\s*\()/.test(source)) return
    const checker = program.getTypeChecker()
    const lines = new Map<string, number>()
    const visit = (node: import("typescript").Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(unit) === "Bun.spawn") {
        const options = node.arguments[0]
        const cmd = options && ts.isObjectLiteralExpression(options)
          ? options.properties.find((prop) => ts.isPropertyAssignment(prop) && prop.name.getText(unit) === "cmd") : undefined
        const args = cmd && ts.isPropertyAssignment(cmd) ? cmd.initializer : options
        if (args && ts.isArrayLiteralExpression(args) && args.elements.length >= 2 &&
          /^(['"](?:bun|node)['"]|process\.execPath)$/.test(args.elements[0].getText(unit))) {
          const entry = args.elements[1]
          const symbol = ts.isIdentifier(entry) ? checker.getSymbolAtLocation(entry)?.valueDeclaration : undefined
          const value = symbol && ts.isVariableDeclaration(symbol) ? symbol.initializer : entry
          if (value && ts.isPropertyAccessExpression(value) && value.name.text === "href" &&
            ts.isNewExpression(value.expression) && value.expression.expression.getText(unit) === "URL" &&
            value.expression.arguments?.[1]?.getText(unit) === "import.meta.url") {
            lines.set("The child script argument is a file URL. Pass a native file path using fileURLToPath or path.join(import.meta.dir, name). Check the child stderr on failure.", entry.getStart(unit))
          }
        }
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const member = node.expression
        const stream = member.name.text === "text" && ts.isPropertyAccessExpression(member.expression) &&
          ["stdout", "stderr"].includes(member.expression.name.text) ? member.expression : undefined
        const target = stream?.expression ?? member.expression
        const declaration = ts.isIdentifier(target) ? checker.getSymbolAtLocation(target)?.valueDeclaration : undefined
        const init = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
        if (init && stream && ts.isCallExpression(init) && init.expression.getText(unit) === "Bun.spawn") {
          lines.set("Bun.spawn pipe streams may lack .text() in TypeScript. Use new Response(stream).text() for each pipe.", node.getStart(unit))
        }
        if (init && member.name.text === "get" && ts.isNewExpression(init) && init.expression.getText(unit) === "Map" &&
          ts.isBinaryExpression(node.parent) && ["+", "-", "*", "/", "%", "**"].includes(node.parent.operatorToken.getText(unit))) {
          lines.set("Map.get() can return undefined even after .has(). Narrow the value before arithmetic or use an appropriate fallback.", node.getStart(unit))
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(unit)
    for (const [hint, offset] of lines) {
      warnings.push(`[TypeScript review, line ${unit.getLineAndCharacterOfPosition(offset).line + 1}] ${hint}`)
    }
  }).pipe(Effect.catch(() => Effect.void))
})
