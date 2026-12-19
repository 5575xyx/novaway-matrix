import { InstanceState } from "@/effect/instance-state"
import { Database } from "@/storage/db"
import { and, desc, eq, sql } from "drizzle-orm"
import { BackgroundJobTable } from "./job.sql"
import { Identifier } from "@/id/id"
import { Cause, Clock, Context, Deferred, Effect, Fiber, Layer, Schema, Scope, SynchronizedRef } from "effect"
import * as Log from "@novaway/core/util/log"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"

const log = Log.create({ service: "background.job" })

export type Status = "running" | "completed" | "error" | "cancelled"

export type Info = {
  id: string
  type: string
  title?: string
  status: Status
  started_at: number
  completed_at?: number
  output?: string
  error?: string
  metadata?: Record<string, unknown>
}

/** Single source of truth for the Info shape — used by both Bus events and the HTTP schema. */
export const InfoSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  title: Schema.optional(Schema.String),
  status: Schema.Literals(["running", "completed", "error", "cancelled"]),
  started_at: Schema.Number,
  completed_at: Schema.optional(Schema.Number),
  output: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
}).annotate({ identifier: "BackgroundJobInfo" })

export const Event = {
  Started: BusEvent.define("background.started", Schema.Struct({ info: InfoSchema })),
  Updated: BusEvent.define("background.updated", Schema.Struct({ info: InfoSchema })),
  Completed: BusEvent.define("background.completed", Schema.Struct({ info: InfoSchema })),
}

type Active = {
  info: Info
  done: Deferred.Deferred<Info>
  /** Holds the worker behind the durable `started` lifecycle event. */
  ready: Deferred.Deferred<void>
  fiber?: Fiber.Fiber<void, unknown>
  /** 可选的协作式取消钩子。先让任务自己收尾（例如终止子进程），再打断 fiber。 */
  cancel?: Effect.Effect<void>
}

type State = {
  jobs: SynchronizedRef.SynchronizedRef<Map<string, Active>>
  scope: Scope.Scope
}

type FinishResult = {
  info?: Info
  done?: Deferred.Deferred<Info>
}

/**
 * run 的返回值。字符串等价于 `{ output }`，所以老的调用方不需要改。
 *
 * `failed` 非空时 job 以 error 态结束而不是 completed——被监控的命令退出码非 0、
 * 监控超时这些情况以前一律被标成"已完成"，右侧状态卡就显示一个绿色的谎话。
 */
export type RunOutcome = {
  output: string
  failed?: string
}

export type StartInput = {
  id?: string
  type: string
  title?: string
  metadata?: Record<string, unknown>
  /** 协作式取消：在中断 fiber 之前执行，用来杀掉真实进程/连接。 */
  cancel?: Effect.Effect<void>
  run: Effect.Effect<string | RunOutcome, unknown>
}

export type UpdateInput = {
  title?: string
  output?: string
  metadata?: Record<string, unknown>
}

export type WaitInput = {
  id: string
  timeout?: number
}

export type WaitResult = {
  info?: Info
  timedOut: boolean
}

export interface Interface {
  /**
   * Live jobs by default. Pass `includePersisted` to also see jobs that
   * finished in a previous process (the session panel wants that history).
   */
  readonly list: (input?: { includePersisted?: boolean; limit?: number }) => Effect.Effect<Info[]>
  /**
   * Persisted rows only, newest first. Used by restore logic that must look at
   * jobs which are no longer in memory (a previous process wrote them).
   */
  readonly history: (input?: { limit?: number; interruptedIn?: string }) => Effect.Effect<Info[]>
  readonly get: (id: string) => Effect.Effect<Info | undefined>
  readonly start: (input: StartInput) => Effect.Effect<Info>
  readonly update: (id: string, input: UpdateInput) => Effect.Effect<Info | undefined>
  readonly wait: (input: WaitInput) => Effect.Effect<WaitResult>
  readonly cancel: (id: string) => Effect.Effect<Info | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/BackgroundJob") {}

function persist(info: Info) {
  const metadata = info.status === "running" ? { ...info.metadata, __novawayOwnerPid: process.pid } : info.metadata ?? null
  try {
    Database.use((db) => {
      db.insert(BackgroundJobTable)
        .values({
          id: info.id,
          type: info.type,
          title: info.title ?? null,
          status: info.status,
          started_at: info.started_at,
          completed_at: info.completed_at ?? null,
          output: info.output ?? null,
          error: info.error ?? null,
          metadata,
        })
        .onConflictDoUpdate({
          target: BackgroundJobTable.id,
          set: {
            type: info.type,
            started_at: info.started_at,
            status: info.status,
            completed_at: info.completed_at ?? null,
            output: info.output ?? null,
            error: info.error ?? null,
            metadata,
            title: info.title ?? null,
          },
        })
        .run()
    })
  } catch (error) {
    // 内存里的 job 仍是权威数据，但静默失败会让 background_job 行永远停在旧状态：
    // 面板读到谎话，重启后的 resume 也会按过期的行做决定，而且根本查不出来。
    log.error("failed to persist background job", { id: info.id, status: info.status, error: String(error) })
  }
}

/** How many finished jobs stay visible after a restart. */
const LIST_LIMIT = 50

function toInfo(row: typeof BackgroundJobTable.$inferSelect): Info {
  const metadata = { ...row.metadata }
  delete metadata.__novawayOwnerPid
  return {
    id: row.id,
    type: row.type,
    title: row.title ?? undefined,
    status: row.status as Status,
    started_at: row.started_at,
    completed_at: row.completed_at ?? undefined,
    output: row.output ?? undefined,
    error: row.error ?? undefined,
    metadata: Object.keys(metadata).length ? metadata : undefined,
  }
}

function snapshot(job: Active): Info {
  return {
    ...job.info,
    ...(job.info.metadata ? { metadata: { ...job.info.metadata } } : {}),
  }
}

function errorText(error: unknown) {
  if (error instanceof Error) return error.message
  return String(error)
}

function runOutcome(value: string | RunOutcome): RunOutcome {
  return typeof value === "string" ? { output: value } : value
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const state = yield* InstanceState.make<State>(
      Effect.fn("BackgroundJob.state")(function* () {
        yield* Effect.sync(() => {
          try {
            // Every workspace initializes its own instance. Only retire jobs
            // left behind by a previous process, never a live desktop/CLI peer.
            Database.use((db) => {
              const table = BackgroundJobTable
              const owner = sql<number | null>`json_extract(${table.metadata}, '$.__novawayOwnerPid')`
              const running = db.select({ id: table.id, start: table.started_at, pid: owner })
                .from(table).where(eq(table.status, "running")).all()
              for (const job of running) {
                if (job.pid !== null) {
                  if (job.pid === process.pid || !Number.isSafeInteger(job.pid) || job.pid <= 0) continue
                  try {
                    process.kill(job.pid, 0)
                    continue
                  } catch (error) {
                    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) continue
                  }
                }
                db.update(table)
                  .set({ status: "cancelled", completed_at: Date.now(), error: "interrupted by restart" })
                  .where(and(eq(table.id, job.id), eq(table.status, "running"), eq(table.started_at, job.start),
                    sql`${owner} is ${job.pid}`)).run()
              }
            })
          } catch (error) {
            // 清理失败时 DB 里会留下过期的 running 行：面板与 resume 都会读到谎话。
            log.error("failed to mark stale background jobs as cancelled", { error: String(error) })
          }
        })
        return {
          jobs: yield* SynchronizedRef.make(new Map()),
          scope: yield* Scope.Scope,
        }
      }),
    )

    const finish = Effect.fn("BackgroundJob.finish")(function* (
      id: string,
      status: Exclude<Status, "running">,
      data?: { output?: string; error?: string },
    ) {
      const completed_at = yield* Clock.currentTimeMillis
      const result = yield* SynchronizedRef.modify(
        (yield* InstanceState.get(state)).jobs,
        (jobs): readonly [FinishResult, Map<string, Active>] => {
          const job = jobs.get(id)
          if (!job) return [{}, jobs]
          if (job.info.status !== "running") return [{ info: snapshot(job) }, jobs]
          const next = {
            ...job,
            fiber: undefined,
            info: {
              ...job.info,
              status,
              completed_at,
              ...(data?.output !== undefined ? { output: data.output } : {}),
              ...(data?.error !== undefined ? { error: data.error } : {}),
            },
          }
          return [{ info: snapshot(next), done: job.done }, new Map(jobs).set(id, next)]
        },
      )
      if (result.info) {
        yield* Effect.sync(() => persist(result.info!))
        yield* bus.publish(Event.Completed, { info: result.info })
      }
      if (result.info && result.done) yield* Deferred.succeed(result.done, result.info).pipe(Effect.ignore)
      return result.info
    })

    /**
     * Jobs that finished before a restart (or in another process sharing the
     * same database) only exist as rows, so the live map is merged over
     * persisted history. Newest first, capped: the panel wants recent context,
     * not the whole audit log.
     */
    const persisted = (limit: number, interruptedIn?: string): Info[] => {
      try {
        return Database.use((db) =>
          db.select().from(BackgroundJobTable)
            .where(interruptedIn ? and(
              eq(BackgroundJobTable.status, "cancelled"),
              eq(BackgroundJobTable.error, "interrupted by restart"),
              sql`json_extract(${BackgroundJobTable.metadata}, '$.resumable') = 1`,
              sql`coalesce(json_extract(${BackgroundJobTable.metadata}, '$.workspace'),
                (select directory from session where id = json_extract(${BackgroundJobTable.metadata}, '$.sessionID'))
              ) = ${interruptedIn}`,
            ) : undefined)
            .orderBy(desc(BackgroundJobTable.started_at)).limit(limit).all(),
        ).map(toInfo)
      } catch {
        return []
      }
    }

    const list: Interface["list"] = Effect.fn("BackgroundJob.list")(function* (input) {
      const live = yield* SynchronizedRef.get((yield* InstanceState.get(state)).jobs)
      const merged = new Map<string, Info>()
      if (input?.includePersisted) {
        for (const job of persisted(input.limit ?? LIST_LIMIT)) merged.set(job.id, job)
      }
      // Live entries win: their output/metadata is fresher than the last write.
      for (const job of live.values()) {
        merged.set(job.info.id, snapshot(job))
      }
      return [...merged.values()].toSorted((a, b) => b.started_at - a.started_at)
    })

    const get: Interface["get"] = Effect.fn("BackgroundJob.get")(function* (id) {
      const job = (yield* SynchronizedRef.get((yield* InstanceState.get(state)).jobs)).get(id)
      if (job) return snapshot(job)
      // A job that finished in a previous process is still answerable.
      const row = yield* Effect.try({
        try: () => Database.use((db) => db.select().from(BackgroundJobTable).where(eq(BackgroundJobTable.id, id)).get()),
        catch: (error) => error,
      }).pipe(Effect.catch(() => Effect.succeed(undefined)))
      return row ? toInfo(row) : undefined
    })

    // 长任务（例如后台 shell）运行期间持续写回实时输出；
    // 只更新仍在运行的 job，避免完成后被迟到的进度覆盖。
    const update: Interface["update"] = Effect.fn("BackgroundJob.update")(function* (id: string, input: UpdateInput) {
      const result = yield* SynchronizedRef.modify(
        (yield* InstanceState.get(state)).jobs,
        (jobs): readonly [Info | undefined, Map<string, Active>] => {
          const job = jobs.get(id)
          if (!job || job.info.status !== "running") return [undefined, jobs]
          const next = {
            ...job,
            info: {
              ...job.info,
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.output !== undefined ? { output: input.output } : {}),
              ...(input.metadata !== undefined ? { metadata: { ...job.info.metadata, ...input.metadata } } : {}),
            },
          }
          return [snapshot(next), new Map(jobs).set(id, next)]
        },
      )
      if (result) {
        yield* Effect.sync(() => persist(result))
        yield* bus.publish(Event.Updated, { info: result })
      }
      return result
    })

    const start: Interface["start"] = Effect.fn("BackgroundJob.start")(function* (input: StartInput) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const s = yield* InstanceState.get(state)
          const id = input.id ?? Identifier.ascending("job")
          const started_at = yield* Clock.currentTimeMillis
          const done = yield* Deferred.make<Info>()
          const result = yield* SynchronizedRef.modifyEffect(
            s.jobs,
            Effect.fnUntraced(function* (jobs) {
              const existing = jobs.get(id)
              if (existing?.info.status === "running")
                return [{ info: snapshot(existing), started: false as boolean }, jobs] as const
              // Do not let an immediately-completing run overtake the start
              // record. Without this gate, `Effect.succeed(...)` (and short
              // shell commands) can publish `completed` before `started` has
              // been persisted, leaving the database stuck at `running` and
              // making event-driven clients render the wrong final state.
              const ready = yield* Deferred.make<void>()
              const fiber = yield* restore(
                Deferred.await(ready).pipe(
                  Effect.andThen(input.run),
                  Effect.matchCauseEffect({
                    onSuccess: (value) => {
                      const outcome = runOutcome(value)
                      return finish(id, outcome.failed ? "error" : "completed", {
                        output: outcome.output,
                        ...(outcome.failed ? { error: outcome.failed } : {}),
                      })
                    },
                    onFailure: (cause) =>
                      finish(id, Cause.hasInterruptsOnly(cause) ? "cancelled" : "error", {
                        error: errorText(Cause.squash(cause)),
                      }),
                  }),
                  Effect.asVoid,
                ),
              ).pipe(Effect.forkIn(s.scope, { startImmediately: true }))
              const job = {
                info: {
                  id,
                  type: input.type,
                  title: input.title,
                  status: "running" as const,
                  started_at,
                  metadata: input.metadata,
                },
                done,
                ready,
                fiber,
                ...(input.cancel ? { cancel: input.cancel } : {}),
              }
              return [{ info: snapshot(job), started: true as boolean }, new Map(jobs).set(id, job)] as const
            }),
          )
          if (!result.started) return result.info
          // The worker is gated until the durable `started` lifecycle event
          // is visible. Release it only after that event so fast jobs cannot
          // reorder lifecycle events or leave the persisted row at `running`.
          return yield* Effect.gen(function* () {
            yield* Effect.sync(() => persist(result.info))
            yield* bus.publish(Event.Started, { info: result.info })
            return result.info
          }).pipe(
            // Never strand a worker behind the gate if persistence or event
            // delivery fails. The start call itself is uninterruptible, but
            // its dependencies can still fail.
            Effect.ensuring(
              Effect.gen(function* () {
                const active = (yield* SynchronizedRef.get(s.jobs)).get(result.info.id)
                if (active) yield* Deferred.succeed(active.ready, undefined).pipe(Effect.ignore)
              }),
            ),
          )
        }),
      )
    })

    const wait: Interface["wait"] = Effect.fn("BackgroundJob.wait")(function* (input) {
      const job = (yield* SynchronizedRef.get((yield* InstanceState.get(state)).jobs)).get(input.id)
      if (!job) {
        const info = yield* get(input.id)
        // Remote running jobs have no local Deferred. Let task_status poll them.
        return info && info.status !== "running" ? { info, timedOut: false } : { timedOut: false }
      }
      if (job.info.status !== "running") return { info: snapshot(job), timedOut: false }
      if (input.timeout === undefined) return { info: yield* Deferred.await(job.done), timedOut: false }
      if (input.timeout <= 0) return { info: snapshot(job), timedOut: true }
      const info = yield* Deferred.await(job.done).pipe(Effect.timeoutOption(input.timeout))
      if (info._tag === "Some") return { info: info.value, timedOut: false }
      return { info: snapshot(job), timedOut: true }
    })

    const cancel: Interface["cancel"] = Effect.fn("BackgroundJob.cancel")(function* (id) {
      const job = (yield* SynchronizedRef.get((yield* InstanceState.get(state)).jobs)).get(id)
      if (!job) return
      if (job.info.status !== "running") return snapshot(job)
      // 先把状态钉成 cancelled：取消钩子/中断可能让 run 正常返回，
      // 若不先落状态，onSuccess 会把这次"停止"记成 completed。
      const info = yield* finish(id, "cancelled")
      // 协作式取消（杀子进程 / 中止请求），再打断 fiber。
      if (job.cancel) yield* job.cancel.pipe(Effect.ignore)
      if (job.fiber) {
        yield* Fiber.interrupt(job.fiber).pipe(Effect.ignore)
        yield* Fiber.await(job.fiber).pipe(Effect.ignore)
      }
      return info
    })

    return Service.of({
      list,
      history: (input) => InstanceState.get(state).pipe(Effect.map(() =>
        persisted(input?.limit ?? LIST_LIMIT, input?.interruptedIn))),
      get,
      start,
      update,
      wait,
      cancel,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer))

export * as BackgroundJob from "./job"
