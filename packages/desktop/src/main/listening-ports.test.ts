import { expect, test } from "bun:test"
import { createPortReader, parseLsofListeningPorts, parseNetstatListeningPorts, parsePowerShellListeningPorts } from "./listening-ports"

test("shares concurrent scans across windows and releases failed and successful scans", async () => {
  let calls = 0
  const read = createPortReader(async () => {
    if (++calls === 1) throw new Error("offline")
    return []
  })
  const first = read()
  expect(read()).toBe(first)
  await expect(first).rejects.toThrow("offline")
  await Promise.all([read(), read(), read()])
  expect(calls).toBe(2)
  await read()
  expect(calls).toBe(3)
})

test("parses PowerShell JSON listener rows", () => {
  expect(parsePowerShellListeningPorts('[{"address":"127.0.0.1","port":3000,"pid":42,"processName":"node"}]')).toEqual([
    { address: "127.0.0.1", port: 3000, pid: 42, processName: "node" },
  ])
})

test("parses Windows netstat and tasklist process name mapping", () => {
  const names = new Map([[42, "node.exe"]])
  expect(parseNetstatListeningPorts("TCP  0.0.0.0:3000  0.0.0.0:0  LISTENING  42", names)).toEqual([
    { address: "0.0.0.0", port: 3000, pid: 42, processName: "node.exe" },
  ])
})

test("parses lsof field output", () => {
  expect(parseLsofListeningPorts("p42\ncnode\nn127.0.0.1:5173")).toEqual([
    { address: "127.0.0.1", port: 5173, pid: 42, processName: "node" },
  ])
})
