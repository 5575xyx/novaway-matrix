import { Effect } from "effect"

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
    if (!/(?:\.get\s*\(|\.(?:stdout|stderr)\.text\s*\()/.test(source)) return
    const checker = program.getTypeChecker()
    const lines = new Map<string, number>()
    const visit = (node: import("typescript").Node): void => {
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
