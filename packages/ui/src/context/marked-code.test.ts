import { expect, test } from "bun:test"
import { renderCode } from "./marked-code"

test("minified lines and oversized blocks remain complete and escaped", async () => {
  for (const body of ["x".repeat(8193), "x\n".repeat(32769)]) {
    expect(await renderCode(`${body}</code>&`, "typescript")).toBe(`<pre><code>${body}&lt;/code&gt;&amp;</code></pre>`)
  }
})

test("regular multiline code still uses the syntax theme", async () => {
  expect(await renderCode("const x = 1\n", "typescript")).toContain("shiki")
})
