import { randomUUID } from "node:crypto"
import { Effect } from "effect"
import { and, eq, gt, isNull, lte, or, sql } from "@/storage/db"
import * as Database from "@/storage/db"
import type { ProjectID } from "@/project/schema"
import { DreamStateTable } from "./dream.sql"

const LOCK_TTL_MS = 5 * 60_000

export type State = {
  projectID: ProjectID
  turnCount: number
  lastRunAt?: number
  cursorAt?: number
  lockOwner?: string
  lockExpiresAt?: number
}

function ensure(projectID: ProjectID, now: number) {
  Database.use((db) =>
    db
      .insert(DreamStateTable)
      .values({ project_id: projectID, turn_count: 0, time_created: now, time_updated: now })
      .onConflictDoNothing()
      .run(),
  )
}

export function read(projectID: ProjectID): State | undefined {
  const row = Database.use((db) =>
    db.select().from(DreamStateTable).where(eq(DreamStateTable.project_id, projectID)).get(),
  )
  if (!row) return undefined
  return {
    projectID: row.project_id,
    turnCount: row.turn_count,
    ...(row.last_run_at === null ? {} : { lastRunAt: row.last_run_at }),
    ...(row.cursor_at === null ? {} : { cursorAt: row.cursor_at }),
    ...(row.lock_owner === null ? {} : { lockOwner: row.lock_owner }),
    ...(row.lock_expires_at === null ? {} : { lockExpiresAt: row.lock_expires_at }),
  }
}

/** 记录一轮,返回是否到了 interval 触发点。interval<=0 视为关闭。 */
export function due(input: { projectID: ProjectID; interval: number; now: number }) {
  if (!Number.isFinite(input.interval) || input.interval <= 0) return false
  ensure(input.projectID, input.now)
  const state = Database.use((db) =>
    db
      .update(DreamStateTable)
      .set({ turn_count: sql`${DreamStateTable.turn_count} + 1`, time_updated: input.now })
      .where(eq(DreamStateTable.project_id, input.projectID))
      .returning({ turnCount: DreamStateTable.turn_count })
      .get(),
  )
  return !!state && state.turnCount % Math.max(1, Math.floor(input.interval)) === 0
}

/** 距上次成功整合是否已过 minHours。 */
export function ready(input: { projectID: ProjectID; minHours: number; now: number }) {
  if (input.minHours <= 0) return true
  const state = read(input.projectID)
  if (!state?.lastRunAt) return true
  return input.now - state.lastRunAt >= input.minHours * 3_600_000
}

export function tryLock(input: { projectID: ProjectID; now: number; ttlMs?: number }) {
  ensure(input.projectID, input.now)
  const owner = randomUUID()
  const expires = input.now + (input.ttlMs ?? LOCK_TTL_MS)
  const claimed = Database.use((db) =>
    db
      .update(DreamStateTable)
      .set({ lock_owner: owner, lock_expires_at: expires, time_updated: input.now })
      .where(
        and(
          eq(DreamStateTable.project_id, input.projectID),
          or(isNull(DreamStateTable.lock_owner), lte(DreamStateTable.lock_expires_at, input.now)),
        ),
      )
      .returning({ projectID: DreamStateTable.project_id })
      .all(),
  )
  if (claimed.length === 0) return undefined
  return owner
}

function active(input: { projectID: ProjectID; owner: string; now: number }) {
  return and(
    eq(DreamStateTable.project_id, input.projectID),
    eq(DreamStateTable.lock_owner, input.owner),
    gt(DreamStateTable.lock_expires_at, input.now),
  )
}

export function renew(input: { projectID: ProjectID; owner: string; now: number }) {
  return !!Database.use((db) =>
    db.update(DreamStateTable)
      .set({ lock_expires_at: input.now + LOCK_TTL_MS, time_updated: input.now })
      .where(active(input))
      .returning({ projectID: DreamStateTable.project_id })
      .get(),
  )
}

export function finish(input: { projectID: ProjectID; owner: string; now: number; cursorAt?: number }) {
  Database.use((db) =>
    db
      .update(DreamStateTable)
      .set({
        last_run_at: input.now,
        ...(input.cursorAt === undefined ? {} : { cursor_at: input.cursorAt }),
        lock_owner: null,
        lock_expires_at: null,
        time_updated: input.now,
      })
      .where(active(input))
      .run(),
  )
}

export function scheduled<A extends { skipped?: string; audits: readonly { state: string }[] }, E, R>(
  projectID: ProjectID,
  minHours: number,
  run: (renewLease: () => boolean) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => tryLock({ projectID, now: Date.now() })),
    (owner) => Effect.gen(function* () {
      const started = Date.now()
      if (!owner || !ready({ projectID, minHours, now: started })) return
      const result = yield* run(() => renew({ projectID, owner, now: Date.now() }))
      if (!result.skipped && result.audits.length && result.audits.every((audit) => audit.state !== "failed"))
        finish({ projectID, owner, now: Date.now(), cursorAt: started })
      return result
    }),
    (owner) => Effect.sync(() => {
      if (owner) release({ projectID, owner, now: Date.now() })
    }),
  )
}

/** 失败时只释放锁,不推进 last_run_at,让下一轮还能重试。 */
export function release(input: { projectID: ProjectID; owner: string; now: number }) {
  Database.use((db) =>
    db
      .update(DreamStateTable)
      .set({ lock_owner: null, lock_expires_at: null, time_updated: input.now })
      .where(and(eq(DreamStateTable.project_id, input.projectID), eq(DreamStateTable.lock_owner, input.owner)))
      .run(),
  )
}
