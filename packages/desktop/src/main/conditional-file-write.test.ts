import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { linkSync, readdirSync, unlinkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { writeLocalFileAtomically, writeLocalFileBase64Atomically } from "./conditional-file-write"

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function withFixture<T>(contents: string, run: (file: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(path.join(os.tmpdir(), "novaway-local-write-"))
  const file = path.join(dir, "document.bin")
  writeFileSync(file, contents)
  try {
    return await run(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("desktop conditional binary file writes", () => {
  test("refuses a stale baseline and preserves external bytes", async () => {
    await withFixture("external version", async (file) => {
      const expected = sha256(new TextEncoder().encode("editor baseline"))
      const written = await writeLocalFileBase64Atomically(
        file,
        Buffer.from("editor save").toString("base64"),
        expected,
      )

      expect(written).toBe(false)
      expect(await readFileSync(file, "utf8")).toBe("external version")
    })
  })

  test("atomically writes when the approved baseline still matches", async () => {
    await withFixture("approved version", async (file) => {
      const initial = new TextEncoder().encode("approved version")
      const written = await writeLocalFileBase64Atomically(
        file,
        Buffer.from("edited version").toString("base64"),
        sha256(initial),
      )

      expect(written).toBe(true)
      expect(await readFileSync(file, "utf8")).toBe("edited version")
    })
  })

  test("keeps backward-compatible unconditional writes for export actions", async () => {
    await withFixture("before", async (file) => {
      const written = await writeLocalFileBase64Atomically(file, Buffer.from("after").toString("base64"))

      expect(written).toBe(true)
      expect(await readFileSync(file, "utf8")).toBe("after")
    })
  })
})

test("text and binary saves compete for the same approved version", async () => {
  await withFixture("old", async (file) => {
    const hash = sha256(Buffer.from("old"))
    expect(
      await Promise.all([
        writeLocalFileAtomically(file, "新版", hash),
        writeLocalFileBase64Atomically(file, "YWJj", hash),
      ]),
    ).toEqual([true, false])
    expect(readFileSync(file, "utf8")).toBe("新版")
    expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)])
  })
})

test("rejects invalid data, linked files and deleted baselines", async () => {
  await withFixture("old", async (file) => {
    expect(await writeLocalFileBase64Atomically(file, "%%%!!!")).toBe(false)
    expect(await writeLocalFileAtomically(file, "bad", "invalid")).toBe(false)
    linkSync(file, file + ".link")
    expect(await writeLocalFileAtomically(file, "bad")).toBe(false)
    expect(readFileSync(file, "utf8")).toBe("old")
    unlinkSync(file)
    expect(await writeLocalFileAtomically(file, "bad", sha256(Buffer.from("old")))).toBe(false)
    expect(await writeLocalFileAtomically(file, "created")).toBe(true)
    expect(readFileSync(file, "utf8")).toBe("created")
  })
})

test("chunk boundaries retain every byte, including split padding and unpadded exports", async () => {
  await withFixture("old", async (file) => {
    const data = Buffer.alloc(1024 * 1024, 0xab)
    const encoded = data.toString("base64")
    const spaced = encoded.replace(/(.{4093})/g, "$1\r\n")
    expect(await writeLocalFileBase64Atomically(file, spaced)).toBe(true)
    expect(readFileSync(file).equals(data)).toBe(true)
    expect(await writeLocalFileBase64Atomically(file, encoded.slice(0, -2), sha256(data))).toBe(true)
    expect(readFileSync(file).equals(data)).toBe(true)
    expect(await writeLocalFileBase64Atomically(file, "", sha256(data))).toBe(true)
    expect(readFileSync(file).length).toBe(0)
  })
})

test("invalid trailing data rolls back a staged multi-chunk export and releases the queue", async () => {
  await withFixture("old", async (file) => {
    const prefix = "YWJj".repeat(150000)
    for (const suffix of ["=", "YQ==YWJj", "YR==", "!?", "A"]) {
      expect(await writeLocalFileBase64Atomically(file, prefix + suffix)).toBe(false)
      expect(readFileSync(file, "utf8")).toBe("old")
      expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)])
    }
    expect(await writeLocalFileAtomically(file, Buffer.from("new"))).toBe(true)
    expect(readFileSync(file, "utf8")).toBe("new")
  })
})

test("UTF-8 chunks never split surrogate pairs and empty text truncates intentionally", async () => {
  await withFixture("", async (file) => {
    const text = "界".repeat(256 * 1024 - 1) + "🚀" + "尾".repeat(300000)
    expect(await writeLocalFileAtomically(file, text, sha256(Buffer.alloc(0)))).toBe(true)
    expect(readFileSync(file, "utf8") === text).toBe(true)
    expect(await writeLocalFileAtomically(file, "", sha256(Buffer.from(text)))).toBe(true)
    expect(readFileSync(file).length).toBe(0)
  })
})
