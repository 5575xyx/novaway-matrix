/**
 * 数据库服务：连接的增删改查 + 查询执行。
 *
 * 与旧的 dbx MCP 相比：
 * - 结果**结构化**（columns / rows / truncated），不再压成 markdown；
 * - 支持真正的分页（SELECT 自动包一层 LIMIT/OFFSET）；
 * - 密码加密落盘，API 只回 `hasPassword`；
 * - 纯 JS 驱动 + Node 内置 sqlite，**没有原生模块 ABI 问题**。
 */
import { Context, Effect, Layer } from "effect"
import * as clickhouse from "./drivers/clickhouse"
import * as mongodb from "./drivers/mongodb"
import * as mysql from "./drivers/mysql"
import * as oracle from "./drivers/oracle"
import * as postgres from "./drivers/postgres"
import * as redis from "./drivers/redis"
import * as rqlite from "./drivers/rqlite"
import * as sqlite from "./drivers/sqlite"
import * as sqlserver from "./drivers/sqlserver"
import { assertReadOnly } from "./drivers/sql"
import type { Driver, ResolvedConnection } from "./drivers/types"
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type ColumnInfo,
  type ConnectionInput,
  type ConnectionSummary,
  type QueryResult,
  type TableInfo,
  type TestResult,
} from "./schema"
import * as Store from "./store"
import { closeConnectionTunnels, withTunnel } from "./tunnel"
import * as Log from "@novaway/core/util/log"

const log = Log.create({ service: "database" })

/**
 * `mariadb` / `starrocks` / `doris` 都讲 MySQL 协议，直接复用 mysql2 驱动；
 * 其余类型与 `drivers/` 下的模块一一对应。
 */
const drivers: Record<ResolvedConnection["type"], Driver> = {
  postgres,
  mysql,
  mariadb: mysql,
  sqlite,
  rqlite,
  redis,
  mongodb,
  clickhouse,
  starrocks: mysql,
  doris: mysql,
  sqlserver,
  oracle,
}

function driver(connection: ResolvedConnection) {
  return drivers[connection.type]
}

export type QueryInput = {
  connectionID: string
  sql: string
  limit?: number
  offset?: number
  /** 目标数据库 / schema；省略时用连接上保存的数据库。Redis 传逻辑库序号。 */
  database?: string
  /** true 时拒绝任何写语句（Agent 调用默认开启）。 */
  readOnly?: boolean
}

function toResolved(connection: Awaited<ReturnType<typeof Store.resolveConnection>>): ResolvedConnection {
  if (!connection) throw new Error("连接不存在")
  return {
    id: connection.id,
    revision: connection.updatedAt,
    name: connection.name,
    type: connection.type,
    host: connection.host,
    port: connection.port,
    database: connection.database,
    user: connection.user,
    password: connection.password,
    file: connection.file,
    ssl: connection.ssl,
    db: connection.db,
    httpPath: connection.httpPath,
    ssh: connection.ssh,
  }
}

/** 解析连接并（如果配置了 SSH）建立本地转发。 */
function connect(connection: Awaited<ReturnType<typeof Store.resolveConnection>>) {
  return withTunnel(toResolved(connection))
}

/**
 * 切到指定数据库。
 *
 * 驱动都按 `ResolvedConnection.database` 建池/选库，所以这里只改写该字段，
 * 不必给每个驱动新增参数。
 */
function useDatabase(connection: ResolvedConnection, database?: string): ResolvedConnection {
  const name = database?.trim()
  if (!name) return connection
  return { ...connection, database: name }
}

export interface Interface {
  readonly list: () => Effect.Effect<ConnectionSummary[], Error>
  readonly save: (input: ConnectionInput) => Effect.Effect<ConnectionSummary, Error>
  readonly remove: (id: string) => Effect.Effect<boolean, Error>
  readonly test: (id: string) => Effect.Effect<TestResult>
  readonly query: (input: QueryInput) => Effect.Effect<QueryResult, Error>
  readonly tables: (id: string, database?: string) => Effect.Effect<TableInfo[], Error>
  readonly columns: (id: string, table: string, database?: string) => Effect.Effect<ColumnInfo[], Error>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/Database") {}

/**
 * 启动时把旧 dbx 的连接导进来（见 ./import-dbx.ts）。
 *
 * 只在桌面端会设置 NOVAWAY_DBX_LEGACY_DB；CLI / 测试里直接跳过。
 * 失败只记日志——迁移不该挡住应用启动。
 */
const migrateLegacyConnections = Effect.gen(function* () {
  const legacy = process.env.NOVAWAY_DBX_LEGACY_DB
  if (!legacy) return
  yield* Effect.tryPromise({
    try: () => import("./import-dbx").then((mod) => mod.importLegacyDbxConnections(legacy)),
    catch: (error) => error,
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        log.warn("importing legacy dbx connections failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    ),
  )
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    yield* migrateLegacyConnections
    const storage = <T>(run: () => Promise<T>) => Effect.tryPromise({
      try: run,
      catch: (error) => error instanceof Error ? error : new Error("无法访问数据库连接配置"),
    })
    const list = Effect.fn("Database.list")(() => storage(() => Store.listConnections()))

    // A profile can change driver, logical database, or SSH endpoint. Never open
    // a new tunnel (or decrypt a password) merely to dispose of existing pools.
    const release = (id: string) => {
      for (const driver of new Set(Object.values(drivers))) void driver.close(id)
      closeConnectionTunnels(id)
    }

    const save = Effect.fn("Database.save")((input: ConnectionInput) =>
      storage(async () => {
        const saved = await Store.saveConnection(input)
        release(saved.id)
        return saved
      }),
    )

    const remove = Effect.fn("Database.remove")((id: string) =>
      storage(async () => {
        const removed = await Store.removeProfile(id)
        if (!removed) return false
        release(removed)
        return true
      }),
    )

    const test = Effect.fn("Database.test")((id: string) =>
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise({
          try: async () => {
            const resolved = await Store.resolveConnection(id)
            if (!resolved) return { ok: false, message: "连接不存在" }
            const target = await connect(resolved)
            return { ok: true, message: await driver(target).test(target) } as TestResult
          },
          catch: (error) => (error instanceof Error ? error.message : String(error)),
        }).pipe(Effect.match({ onSuccess: (value) => value, onFailure: (message) => ({ ok: false, message }) }))
        return result
      }),
    )

    const query = Effect.fn("Database.query")((input: QueryInput) =>
      Effect.gen(function* () {
        const sql = input.sql.trim()
        if (!sql) throw new Error("SQL 不能为空")
        if (input.readOnly) assertReadOnly(sql)

        const resolved = yield* storage(() => Store.resolveConnection(input.connectionID))
        if (!resolved) throw new Error("连接不存在")
        const target = useDatabase(yield* storage(() => connect(resolved)), input.database)

        const limit = Math.min(Math.max(input.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
        const offset = Math.max(input.offset ?? 0, 0)
        const started = Date.now()

        const raw = yield* Effect.tryPromise({
          try: (signal) => driver(target).query(target, sql, { limit, offset, readOnly: input.readOnly, signal }),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        })

        return {
          columns: raw.columns,
          rows: raw.rows,
          rowCount: raw.rows.length,
          truncated: Boolean((raw as { truncated?: boolean }).truncated),
          ...(raw.affected !== undefined ? { affected: raw.affected } : {}),
          durationMs: Date.now() - started,
          sql,
        } satisfies QueryResult
      }),
    )

    const tables = Effect.fn("Database.tables")((id: string, database?: string) =>
      Effect.gen(function* () {
        const resolved = yield* storage(() => Store.resolveConnection(id))
        if (!resolved) return yield* Effect.fail(new Error("连接不存在"))
        const target = useDatabase(yield* storage(() => connect(resolved)), database)
        return yield* Effect.tryPromise({
          try: () => driver(target).listTables(target),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        })
      }),
    )

    const columns = Effect.fn("Database.columns")((id: string, table: string, database?: string) =>
      Effect.gen(function* () {
        const resolved = yield* storage(() => Store.resolveConnection(id))
        if (!resolved) return yield* Effect.fail(new Error("连接不存在"))
        const target = useDatabase(yield* storage(() => connect(resolved)), database)
        const describe = driver(target).describeTable
        if (!describe) return yield* Effect.fail(new Error("该连接类型不支持查看表结构"))
        return yield* Effect.tryPromise({
          try: () => describe(target, table),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        })
      }),
    )

    return Service.of({ list, save, remove, test, query, tables, columns })
  }),
)

export const defaultLayer = layer

export * as Database from "./service"
