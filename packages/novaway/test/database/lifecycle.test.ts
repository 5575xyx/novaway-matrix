import { expect, spyOn, test } from "bun:test"
import { Client } from "ssh2"
import { connectionKey, drain } from "@/database/drivers/pool"
import type { ResolvedConnection } from "@/database/drivers/types"
import { closeConnectionTunnels, withTunnel } from "@/database/tunnel"
import { listConnections, removeProfile, saveConnection } from "@/database/store"
import { tmpdir } from "../fixture/fixture"

const profile: ResolvedConnection = {
  id: 'profile"1',
  name: "local",
  type: "mysql",
  host: "db.invalid",
  password: "fixture-password",
  ssh: { host: "gateway.invalid", user: "fixture", password: "fixture-ssh" },
}

test("profile cleanup detaches every database before any asynchronous disposal completes", async () => {
  const key = connectionKey(profile)
  expect(key).not.toContain("fixture")
  expect(connectionKey({ ...profile, revision: 2 })).not.toBe(key)
  const other = connectionKey({ ...profile, id: profile.id + "0" })
  const cache = new Map([
    [key, 1],
    [connectionKey({ ...profile, database: "archive", port: 31234 }), 2],
    [other, 3],
  ])
  const closed: number[] = []
  const pending = drain(cache, profile.id, async (value) => {
    closed.push(value)
    if (value === 1) throw new Error("already closed")
  })
  expect([...cache.values()]).toEqual([3])
  cache.set(key, 4)
  await pending
  expect(closed).toEqual([1, 2])
  expect(cache.get(key)).toBe(4)
})

test("parallel tunnel requests share one handshake and invalidation cancels pending work", async () => {
  const connect = spyOn(Client.prototype, "connect").mockImplementation(function (this: Client) {
    queueMicrotask(() => this.emit("ready"))
    return this
  })
  const end = spyOn(Client.prototype, "end").mockImplementation(function (this: Client) {
    return this
  })
  try {
    const pending = withTunnel(profile)
    closeConnectionTunnels(profile.id)
    await expect(pending).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
    const results = await Promise.all(Array.from({ length: 10 }, () => withTunnel(profile)))
    expect(connect).toHaveBeenCalledTimes(1)
    expect(new Set(results.map((item) => item.port)).size).toBe(1)
    closeConnectionTunnels(profile.id + "0")
    expect(end).not.toHaveBeenCalled()
    closeConnectionTunnels(profile.id)
    expect(end).toHaveBeenCalledTimes(1)
    await withTunnel(profile)
    expect(connect).toHaveBeenCalledTimes(2)
  } finally {
    closeConnectionTunnels(profile.id)
    connect.mockRestore()
    end.mockRestore()
  }
})

test("a failed handshake reports its cause and does not poison a retry", async () => {
  const connect = spyOn(Client.prototype, "connect").mockImplementation(function (this: Client) {
    queueMicrotask(() => this.emit("error", new Error("fixture handshake failed")))
    return this
  })
  const end = spyOn(Client.prototype, "end").mockImplementation(function (this: Client) {
    return this
  })
  try {
    await expect(withTunnel(profile)).rejects.toThrow("fixture handshake failed")
    await expect(withTunnel(profile)).rejects.toThrow("fixture handshake failed")
    expect(connect).toHaveBeenCalledTimes(2)
    expect(end).toHaveBeenCalledTimes(2)
  } finally {
    closeConnectionTunnels(profile.id)
    connect.mockRestore()
    end.mockRestore()
  }
})

test("profile changes advance the revision and an ID match cannot remove a namesake", async () => {
  await using tmp = await tmpdir()
  const input = { name: "first", type: "mysql" as const, password: "one" }
  const first = await saveConnection(input, tmp.path)
  const changed = await saveConnection({ ...input, password: "two" }, tmp.path)
  expect(changed.updatedAt).toBeGreaterThan(first.updatedAt)
  const other = await saveConnection({ ...input, name: first.id }, tmp.path)
  expect(await removeProfile(first.id, tmp.path)).toBe(first.id)
  expect(await listConnections(tmp.path)).toEqual([other])
})
