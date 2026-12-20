import { normalize } from "../src/components/session-diff"

const revision = (i: number) => ({
  file: i + ".ts",
  additions: 1,
  deletions: 1,
  patch: "--- a.ts\n+++ a.ts\n@@ -1,301 +1,301 @@\n" + " context line for review\n".repeat(300) + "-old\n+new" + i + "\n",
})

const item = revision(0)
normalize(item)
const started = performance.now()
for (let i = 0; i < 1500; i++) normalize(item)
const repeatMs = performance.now() - started

// Allow temporary parser allocations to leave the current turn before sampling.
async function heap() {
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(10)
    Bun.gc(true)
  }
  return process.memoryUsage().heapUsed
}

const initial = await heap()
for (let i = 1; i <= 1200; i++) normalize(revision(i))
const retainedMiB = ((await heap()) - initial) / 1024 / 1024
console.info({ repeatMs, retainedMiB })
