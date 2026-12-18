import { createWorkbenchRail } from "@/components/workbench-rail"
import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useParams } from "@solidjs/router"
import type { DatabaseQueryResult } from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { Checkbox } from "@novaway/ui/checkbox"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { Dialog } from "@novaway/ui/dialog"
import { Popover } from "@novaway/ui/popover"
import { Spinner } from "@novaway/ui/spinner"
import { TextField } from "@novaway/ui/text-field"
import { showToast } from "@novaway/ui/toast"
import { useDialog } from "@novaway/ui/context/dialog"
import { ConfirmDialog } from "@/components/dialog-confirm"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { decode64 } from "@/utils/base64"
import { Persist, persisted } from "@/utils/persist"
import { sqlRisk, sqlRiskKeyword, sqlStatementCount } from "@/utils/sql-guard"
import { useGlobalSDK } from "@/context/global-sdk"
import {
  databasePreviewQuery,
  matchesDatabaseQueryTarget,
  nextDatabaseQueryPage,
  type DatabaseQueryTarget,
} from "./database-query"

type Connection = {
  /** 后端生成的连接 id（增删改查都用它）。 */
  id: string
  name: string
  type: DbType
  host: string
  port: number
  database?: string
  file?: string
  db?: number
  httpPath?: string
  sshEnabled: boolean
  sshHost?: string
}

/** 与后端 `DbType` 保持一致：mariadb / starrocks / doris 走 MySQL 协议。 */
const DB_TYPES = [
  "postgres",
  "mysql",
  "mariadb",
  "sqlite",
  "rqlite",
  "redis",
  "mongodb",
  "clickhouse",
  "starrocks",
  "doris",
  "sqlserver",
  "oracle",
] as const
type DbType = (typeof DB_TYPES)[number]

const DB_LABELS: Record<DbType, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  mariadb: "MariaDB",
  sqlite: "SQLite",
  rqlite: "rqlite",
  redis: "Redis",
  mongodb: "MongoDB",
  clickhouse: "ClickHouse",
  starrocks: "StarRocks",
  doris: "Doris",
  sqlserver: "SQL Server",
  oracle: "Oracle",
}

const DEFAULT_PORTS: Record<DbType, string> = {
  postgres: "5432",
  mysql: "3306",
  mariadb: "3306",
  sqlite: "",
  rqlite: "4001",
  redis: "6379",
  mongodb: "27017",
  clickhouse: "8123",
  starrocks: "9030",
  doris: "9030",
  sqlserver: "1433",
  oracle: "1521",
}

const MYSQL_TYPES: ReadonlySet<DbType> = new Set(["mysql", "mariadb", "starrocks", "doris"])

/**
 * 传给后端的 database 参数。
 *
 * SQLite / rqlite 只有一个库；Redis 这里传的是逻辑库序号，
 * 其余类型传数据库名（PostgreSQL 会据此切换连接库）。
 */
function targetDatabase(type: DbType, database?: string) {
  if (type === "sqlite" || type === "rqlite") return undefined
  return database
}

// Manual editor templates retain an explicit bound; previews use the driver's page window.
function defaultQueryFor(type: DbType, table: string) {
  const sql = databasePreviewQuery(type, table)
  if (type === "mongodb") return `${sql}.limit(100)`
  if (type === "redis") return sql
  if (type === "sqlserver") return sql.replace(/^SELECT /, "SELECT TOP 100 ")
  if (type === "oracle") return `${sql} FETCH FIRST 100 ROWS ONLY`
  return `${sql} LIMIT 100`
}

/** 直接用 SDK 生成的结果类型，避免手写类型与 schema 漂移。 */
type QueryResult = DatabaseQueryResult

type ColumnInfo = {
  name: string
  type: string
  nullable: boolean
  default?: string
  primary?: boolean
}

function treeKey(parts: string[]): string {
  return parts.join("\0")
}

function DatabaseList(props: {
  connection: Connection
  databases: () => string[]
  loading: () => boolean
  expandedDatabases: () => Set<string>
  tables: Record<string, string[]>
  columns: Record<string, ColumnInfo[]>
  loadingNodes: Record<string, boolean>
  onToggleDatabase: (connection: string, database: string) => void
  onSelectTable: (connection: string, database: string, table: string) => void
  running: boolean
  onInsertTable: (connection: string, database: string, table: string) => void
}) {
  const language = useLanguage()
  return (
    <Show
      when={!props.loading()}
      fallback={
        <div class="flex items-center justify-center p-2">
          <Spinner class="size-3.5" />
        </div>
      }
    >
      <Show
        when={props.databases().length > 0}
        fallback={<div class="text-12-medium text-foreground-subtle p-1">{language.t("database.databases.empty")}</div>}
      >
        <For each={props.databases()}>
          {(database) => {
            const key = treeKey(["db", props.connection.name, database])
            const expanded = () => props.expandedDatabases().has(key)
            return (
              <div class="flex flex-col">
                <button
                  type="button"
                  class="text-left w-full rounded-md px-2 py-1 text-12-medium text-foreground hover:bg-hover transition-colors flex items-center gap-1.5"
                  aria-expanded={expanded()}
                  onClick={() => props.onToggleDatabase(props.connection.name, database)}
                >
                  <Icon size="small" name={expanded() ? "chevron-down" : "chevron-right"} />
                  <Icon size="small" name="database" class="text-foreground-subtle" />
                  <span class="truncate" title={database}>
                    {database}
                  </span>
                </button>
                <Show when={expanded()}>
                  <div class="pl-6 flex flex-col gap-0.5">
                    <TableList
                      connection={props.connection.name}
                      database={database}
                      tables={() => props.tables[treeKey(["tables", props.connection.name, database])] ?? []}
                      loading={() => props.loadingNodes[treeKey(["tables", props.connection.name, database])] ?? false}
                      columns={props.columns}
                      loadingNodes={props.loadingNodes}
                      onSelectTable={props.onSelectTable}
                      running={props.running}
                      onInsertTable={props.onInsertTable}
                    />
                  </div>
                </Show>
              </div>
            )
          }}
        </For>
      </Show>
    </Show>
  )
}

function TableList(props: {
  connection: string
  database: string
  tables: () => string[]
  loading: () => boolean
  columns: Record<string, ColumnInfo[]>
  loadingNodes: Record<string, boolean>
  onSelectTable: (connection: string, database: string, table: string) => void
  running: boolean
  onInsertTable: (connection: string, database: string, table: string) => void
}) {
  const language = useLanguage()
  return (
    <Show
      when={!props.loading()}
      fallback={
        <div class="flex items-center justify-center p-2">
          <Spinner class="size-3.5" />
        </div>
      }
    >
      <Show
        when={props.tables().length > 0}
        fallback={<div class="text-12-medium text-foreground-subtle p-1">{language.t("database.tables.empty")}</div>}
      >
        <For each={props.tables()}>
          {(table) => {
            const columnKey = treeKey(["columns", props.connection, props.database, table])
            const columnLoading = () => props.loadingNodes[columnKey] ?? false
            return (
              <div class="group flex w-full min-w-0 items-center gap-1 rounded-md px-1 hover:bg-hover focus-within:bg-hover">
                <button
                  type="button"
                  class="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-2 text-left text-12-regular text-foreground"
                  title={table}
                  onClick={() => props.onSelectTable(props.connection, props.database, table)}
                >
                  <Icon size="small" name="table" class="text-foreground-subtle" />
                  <span class="flex-1 truncate">{table}</span>
                  <Show when={columnLoading()}>
                    <Spinner class="size-3" />
                  </Show>
                </button>
                <button
                  type="button"
                  class="shrink-0 rounded p-1 text-foreground-subtle hover:bg-selected hover:text-foreground"
                  disabled={props.running}
                  onClick={() => props.onInsertTable(props.connection, props.database, table)}
                  aria-label={`${language.t("database.quickQuery")} · ${table}`}
                  title={language.t("database.quickQuery")}
                >
                  <Icon size="small" name="play" />
                </button>
              </div>
            )
          }}
        </For>
      </Show>
    </Show>
  )
}

/** 表预览每次仅保留一页。 */
const PAGE_SIZE = 200

/** Keep one preview page mounted; manual queries must never be replayed for pagination. */
function QueryResultTable(props: {
  result: QueryResult
  loading?: boolean
  offset?: number
  onPage: (direction: 1 | -1) => void
}) {
  const language = useLanguage()
  const headers = () => props.result.columns
  const rows = () => props.result.rows

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-11-regular text-foreground-subtle">
        <span>{language.t("database.result.rows", { count: Number(props.result.rowCount) })}</span>
        <span>{language.t("database.result.duration", { ms: Number(props.result.durationMs) })}</span>
        <Show when={props.result.affected !== undefined}>
          <span>{language.t("database.result.affected", { count: Number(props.result.affected ?? 0) })}</span>
        </Show>
        <Show when={props.result.truncated && props.offset === undefined}>
          <span class="text-warning-base">{language.t("database.result.truncated")}</span>
        </Show>
        <Show when={props.offset !== undefined && (props.offset || props.result.truncated)}>
          <Button
            size="small"
            variant="secondary"
            disabled={props.loading || !props.offset}
            onClick={() => props.onPage(-1)}
          >
            {language.t("database.result.previous")}
          </Button>
          <span role="status">
            {props.loading
              ? language.t("common.loading")
              : language.t("database.result.page", { page: 1 + Math.floor((props.offset ?? 0) / PAGE_SIZE) })}
          </span>
          <Button
            size="small"
            variant="secondary"
            disabled={props.loading || !props.result.truncated}
            onClick={() => props.onPage(1)}
          >
            {language.t("database.result.next")}
          </Button>
        </Show>
      </div>

      <Show
        when={headers().length > 0}
        fallback={
          <pre class="whitespace-pre-wrap font-mono text-12-regular text-foreground">
            {props.result.affected !== undefined
              ? language.t("database.result.affectedOnly", { count: props.result.affected })
              : language.t("database.result.empty")}
          </pre>
        }
      >
        <table data-wb="grid" class="w-full text-12-regular border-collapse border border-border rounded-md">
          <thead class="bg-surface text-foreground text-12-semibold sticky top-0">
            <tr>
              <For each={headers()}>
                {(header) => <th class="px-3 py-2 text-left border-b border-border whitespace-nowrap">{header}</th>}
              </For>
            </tr>
          </thead>
          <tbody>
            <Show
              when={rows().length > 0}
              fallback={
                <tr>
                  <td
                    colSpan={Math.max(headers().length, 1)}
                    class="px-3 py-8 text-center text-13-medium text-foreground-subtle"
                  >
                    {language.t("database.result.empty")}
                  </td>
                </tr>
              }
            >
              <For each={rows()}>
                {(row) => (
                  <tr class="border-b border-border last:border-b-0 hover:bg-hover">
                    <For each={row}>
                      {(cell) => (
                        <td class="px-3 py-1.5 text-foreground whitespace-nowrap">
                          <Show
                            when={cell !== null && cell !== undefined}
                            fallback={<span class="text-foreground-subtlest italic">NULL</span>}
                          >
                            <span>{formatCell(cell)}</span>
                          </Show>
                        </td>
                      )}
                    </For>
                  </tr>
                )}
              </For>
            </Show>
          </tbody>
        </table>
      </Show>
    </div>
  )
}

/** 单元格渲染：对象转 JSON、其余转字符串。 */
export function formatCell(value: unknown) {
  if (typeof value === "object") return JSON.stringify(value)
  return String(value)
}

function TableStructure(props: {
  connection: string
  database: string
  table: string
  columns: () => ColumnInfo[]
  onRun: () => void
}) {
  const language = useLanguage()
  return (
    <div class="flex flex-col gap-3 h-full">
      <div class="flex items-center justify-between">
        <h2 class="text-14-semibold text-foreground">
          {language.t("database.structure.title")}: {props.table}
        </h2>
        <Button variant="secondary" size="small" onClick={props.onRun}>
          {language.t("database.query.run")}
        </Button>
      </div>
      <Show
        when={props.columns().length > 0}
        fallback={
          <div class="text-13-medium text-foreground-subtle flex items-center justify-center flex-1">
            {language.t("database.columns.empty")}
          </div>
        }
      >
        <table data-wb="grid" class="w-full text-12-regular border-collapse border border-border rounded-md">
          <thead class="bg-surface text-foreground text-12-semibold">
            <tr>
              <th class="px-3 py-2 text-left border-b border-border">{language.t("database.columns.name")}</th>
              <th class="px-3 py-2 text-left border-b border-border">{language.t("database.columns.type")}</th>
              <th class="px-3 py-2 text-left border-b border-border">{language.t("database.columns.nullable")}</th>
              <th class="px-3 py-2 text-left border-b border-border">{language.t("database.columns.default")}</th>
              <th class="px-3 py-2 text-left border-b border-border">{language.t("database.columns.primary")}</th>
            </tr>
          </thead>
          <tbody>
            <For each={props.columns()}>
              {(column) => (
                <tr class="border-b border-border last:border-b-0 hover:bg-hover">
                  <td class="px-3 py-1.5 font-mono text-foreground">{column.name}</td>
                  <td class="px-3 py-1.5 text-foreground-subtle">{column.type}</td>
                  <td class="px-3 py-1.5 text-foreground-subtle">
                    {column.nullable ? language.t("database.columns.yes") : language.t("database.columns.no")}
                  </td>
                  <td class="px-3 py-1.5 text-foreground-subtle font-mono">{column.default}</td>
                  <td class="px-3 py-1.5 text-foreground-subtle">{column.primary ? "PK" : ""}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </div>
  )
}
export function DatabasePage(props: { onBack: () => void }) {
  const language = useLanguage()
  const params = useParams()
  const server = useServer()
  const directory = createMemo(() => decode64(params.dir))

  const currentServer = () => server.current
  const globalSDK = useGlobalSDK()
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
  /** 数据库接口挂在实例上，按当前目录建客户端。 */
  const client = () => globalSDK.createClient({ directory: directory(), throwOnError: true })

  const [connections, setConnections] = createSignal<Connection[]>([])
  const [databases, setDatabases] = createStore<Record<string, string[]>>({})
  const [tables, setTables] = createStore<Record<string, string[]>>({})
  const [columns, setColumns] = createStore<Record<string, ColumnInfo[]>>({})
  const [expandedConnections, setExpandedConnections] = createSignal(new Set<string>())
  const [expandedDatabases, setExpandedDatabases] = createSignal(new Set<string>())
  const [loadingConnections, setLoadingConnections] = createSignal(false)
  const [loadingNodes, setLoadingNodes] = createStore<Record<string, boolean>>({})
  const [selectedDatabasesStore, setSelectedDatabasesStore] = createStore<Record<string, string[]>>({})
  const [persistedSelected, setPersistedSelected] = persisted(
    Persist.global("database.selectedDatabases", ["database.selectedDatabases.v1"]),
    [selectedDatabasesStore, setSelectedDatabasesStore],
  )
  const rail = createWorkbenchRail(() => language.t("database.connections.title"))
  const [selectedTable, setSelectedTable] = createSignal<{ connection: string; database: string; table: string }>()
  const [activeTab, setActiveTab] = createSignal<"data" | "structure">("data")
  const [query, setQuery] = createSignal("")
  const [collapsed, setCollapsed] = createSignal(false)
  type Target = DatabaseQueryTarget<Connection, ReturnType<typeof currentServer>>
  const [queryState, setQueryState] = createSignal<{ target: Target; result?: QueryResult }>()
  const result = () => queryState()?.result
  const dialog = useDialog()
  const [running, setRunning] = createSignal(false)
  const [connectionContextMenu, setConnectionContextMenu] = createSignal<{
    name: string
    x: number
    y: number
  } | null>(null)

  const closeConnectionContextMenu = () => setConnectionContextMenu(null)
  const handleConnectionContextMenu = (e: MouseEvent, name: string) => {
    e.preventDefault()
    e.stopPropagation()
    setConnectionContextMenu({ name, x: e.clientX, y: e.clientY })
  }

  const connectionByName = (name: string) => connections().find((c) => c.name === name)

  const refreshAll = () => {
    setDatabases({})
    setTables({})
    setColumns({})
    setExpandedDatabases(new Set<string>())
    setSelectedTable(undefined)
    setQuery("")
    setQueryState(undefined)
    setRunning(false)
    void loadConnections()
  }

  const loadConnections = async () => {
    const dir = directory()
    setLoadingConnections(true)
    try {
      const result = await client().database.list({ directory: dir })
      setConnections(
        (result.data ?? []).map((item) => ({
          id: item.id,
          name: item.name,
          type: item.type as DbType,
          host: item.host ?? "",
          port: Number(item.port ?? 0),
          database: item.database ?? undefined,
          file: item.file ?? undefined,
          db: item.db === undefined ? undefined : Number(item.db),
          httpPath: item.httpPath ?? undefined,
          sshEnabled: Boolean(item.sshEnabled),
          sshHost: item.sshHost ?? undefined,
        })),
      )
    } catch (error) {
      showToast({ title: language.t("database.connections.loadFailed"), description: messageOf(error) })
    } finally {
      setLoadingConnections(false)
    }
  }

  /** 添加连接：本地保存配置，保存后立即测试连通性。 */
  const addConnection = () => {
    const [form, setForm] = createStore({
      name: "",
      type: "sqlite" as DbType,
      host: "127.0.0.1",
      port: DEFAULT_PORTS.sqlite,
      database: "",
      user: "",
      password: "",
      file: "",
      db: "0",
      httpPath: "",
      ssl: false,
      sshEnabled: false,
      sshHost: "",
      sshPort: "22",
      sshUser: "",
      sshPassword: "",
      sshKeyPath: "",
      sshKey: "",
      sshPassphrase: "",
    })
    const [saving, setSaving] = createSignal(false)

    const canSave = () =>
      !saving() &&
      !!form.name.trim() &&
      (form.type === "sqlite" || !form.sshEnabled || (!!form.sshHost.trim() && !!form.sshUser.trim()))
    const save = async () => {
      if (!canSave()) return
      setSaving(true)
      try {
        const network = form.type !== "sqlite"
        const port = form.port.trim() ? Number(form.port) : Number(DEFAULT_PORTS[form.type]) || undefined
        const saved = await client().database.save({
          directory: directory(),
          databaseConnectionInput: {
            name: form.name.trim(),
            type: form.type,
            host: network ? form.host.trim() || undefined : undefined,
            port: network ? port : undefined,
            database: form.type === "sqlite" || form.type === "redis" ? undefined : form.database.trim() || undefined,
            user: network ? form.user.trim() || undefined : undefined,
            password: network ? form.password || undefined : undefined,
            file: form.type === "sqlite" ? form.file.trim() || undefined : undefined,
            db: form.type === "redis" ? Number(form.db || 0) : undefined,
            httpPath: form.type === "rqlite" ? form.httpPath.trim() || undefined : undefined,
            ssl: network ? form.ssl || undefined : undefined,
            ssh:
              network && form.sshEnabled
                ? {
                    enabled: true,
                    host: form.sshHost.trim(),
                    port: form.sshPort.trim() ? Number(form.sshPort) : undefined,
                    user: form.sshUser.trim(),
                    password: form.sshPassword || undefined,
                    privateKeyPath: form.sshKeyPath.trim() || undefined,
                    privateKey: form.sshKey.trim() || undefined,
                    passphrase: form.sshPassphrase || undefined,
                  }
                : undefined,
          },
        })
        const id = saved.data?.id
        if (id) {
          const tested = await client().database.testConnection({ directory: directory(), connectionID: id })
          showToast({
            variant: tested.data?.ok ? "success" : "error",
            icon: tested.data?.ok ? "circle-check" : "circle-x",
            title: language.t(tested.data?.ok ? "database.connections.form.saved" : "database.connections.testFailed"),
            description: tested.data?.message,
          })
        }
        dialog.close()
        await loadConnections()
      } catch (error) {
        showToast({ title: language.t("common.requestFailed"), description: messageOf(error) })
      } finally {
        setSaving(false)
      }
    }

    dialog.show(() => (
      <Dialog
        title={language.t("database.connections.form.title")}
        transition
        class="wb-dialog w-[min(calc(100vw-40px),560px)]"
        footer={
          <>
            <Button type="button" variant="secondary" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button variant="primary" form="database-connection" type="submit" disabled={!canSave()}>
              {language.t("database.connections.form.save")}
            </Button>
          </>
        }
      >
        <form
          id="database-connection"
          class="flex flex-col gap-3 px-2.5 pb-3 max-h-[70vh] overflow-y-auto"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <TextField
            label={language.t("database.connections.form.name")}
            value={form.name}
            onChange={(value) => setForm("name", value)}
            autofocus
          />
          <fieldset data-wb="database-types">
            <legend>{language.t("database.connections.form.type")}</legend>
            <div>
              <For each={DB_TYPES}>
                {(type) => (
                  <label>
                    <input
                      class="sr-only"
                      type="radio"
                      name="database-type"
                      value={type}
                      checked={form.type === type}
                      onChange={() => setForm({ type, port: DEFAULT_PORTS[type] })}
                    />
                    {DB_LABELS[type]}
                  </label>
                )}
              </For>
            </div>
          </fieldset>

          <Show when={form.type === "sqlite"}>
            <TextField
              label={language.t("database.connections.form.file")}
              value={form.file}
              onChange={(value) => setForm("file", value)}
              placeholder="C:\data\app.db"
            />
          </Show>

          <Show when={form.type !== "sqlite"}>
            <div class="grid grid-cols-2 gap-3">
              <TextField
                label={language.t("database.connections.form.host")}
                value={form.host}
                onChange={(value) => setForm("host", value)}
              />
              <TextField
                label={language.t("database.connections.form.port")}
                value={form.port}
                onChange={(value) => setForm("port", value)}
                placeholder={DEFAULT_PORTS[form.type]}
              />
            </div>
            <Show when={form.type === "redis"}>
              <TextField
                label={language.t("database.connections.form.db")}
                value={form.db}
                onChange={(value) => setForm("db", value)}
                placeholder="0"
              />
            </Show>
            <Show when={form.type !== "redis" && form.type !== "rqlite"}>
              <TextField
                label={language.t("database.connections.form.database")}
                value={form.database}
                onChange={(value) => setForm("database", value)}
                placeholder={form.type === "mongodb" ? "test" : form.type === "clickhouse" ? "default" : ""}
              />
            </Show>
            <Show when={form.type === "rqlite"}>
              <TextField
                label={language.t("database.connections.form.httpPath")}
                value={form.httpPath}
                onChange={(value) => setForm("httpPath", value)}
                placeholder="/db"
              />
            </Show>
            <div class="grid grid-cols-2 gap-3">
              <TextField
                label={language.t("database.connections.form.user")}
                value={form.user}
                onChange={(value) => setForm("user", value)}
              />
              <TextField
                label={language.t("database.connections.form.password")}
                type="password"
                value={form.password}
                onChange={(value) => setForm("password", value)}
              />
            </div>
            <Checkbox checked={form.ssl} onChange={(checked: boolean) => setForm("ssl", checked)}>
              {language.t("database.connections.form.ssl")}
            </Checkbox>

            <div class="rounded-md border border-border p-3 flex flex-col gap-2">
              <Checkbox checked={form.sshEnabled} onChange={(checked: boolean) => setForm("sshEnabled", checked)}>
                {language.t("database.connections.form.ssh.enabled")}
              </Checkbox>
              <Show when={form.sshEnabled}>
                <div class="grid grid-cols-2 gap-3">
                  <TextField
                    label={language.t("database.connections.form.ssh.host")}
                    value={form.sshHost}
                    onChange={(value) => setForm("sshHost", value)}
                    placeholder="jump.example.com"
                  />
                  <TextField
                    label={language.t("database.connections.form.ssh.port")}
                    value={form.sshPort}
                    onChange={(value) => setForm("sshPort", value)}
                    placeholder="22"
                  />
                </div>
                <div class="grid grid-cols-2 gap-3">
                  <TextField
                    label={language.t("database.connections.form.ssh.user")}
                    value={form.sshUser}
                    onChange={(value) => setForm("sshUser", value)}
                  />
                  <TextField
                    label={language.t("database.connections.form.ssh.password")}
                    type="password"
                    value={form.sshPassword}
                    onChange={(value) => setForm("sshPassword", value)}
                  />
                </div>
                <TextField
                  label={language.t("database.connections.form.ssh.keyPath")}
                  value={form.sshKeyPath}
                  onChange={(value) => setForm("sshKeyPath", value)}
                  placeholder="C:\Users\me\.ssh\id_rsa"
                />
                <TextField
                  label={language.t("database.connections.form.ssh.key")}
                  multiline
                  value={form.sshKey}
                  onChange={(value) => setForm("sshKey", value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                />
                <TextField
                  label={language.t("database.connections.form.ssh.passphrase")}
                  type="password"
                  value={form.sshPassphrase}
                  onChange={(value) => setForm("sshPassphrase", value)}
                />
              </Show>
            </div>
          </Show>
        </form>
      </Dialog>
    ))
  }

  const removeConnection = async (connectionName: string) => {
    const target = connectionByName(connectionName)
    if (!target) return
    try {
      await client().database.removeConnection({ directory: directory(), connectionID: target.id })
      showToast({ title: language.t("database.connections.disconnected") })
      void loadConnections()
    } catch (error) {
      showToast({ title: language.t("database.connections.disconnectFailed"), description: messageOf(error) })
    }
  }

  /**
   * 列出连接下的「数据库」。
   *
   * - SQLite / rqlite：单库 `main`
   * - Redis：16 个逻辑库（切换后查询会自动 SELECT 对应序号）
   * - MySQL 系：information_schema
   * - PostgreSQL：pg_database
   * - ClickHouse：system.databases
   * - MongoDB：show dbs
   */
  const loadDatabases = async (connectionName: string) => {
    const connection = connectionByName(connectionName)
    if (!connection) return
    const key = treeKey(["databases", connectionName])
    setLoadingNodes(key, true)
    try {
      if (connection.type === "sqlite" || connection.type === "rqlite") {
        setDatabases(connectionName, ["main"])
        return
      }
      if (connection.type === "redis") {
        setDatabases(
          connectionName,
          Array.from({ length: 16 }, (_, index) => String(index)),
        )
        return
      }
      const sql =
        connection.type === "mongodb"
          ? "show dbs"
          : connection.type === "clickhouse"
            ? "select name from system.databases order by name"
            : connection.type === "postgres"
              ? "select datname as name from pg_database where datistemplate = false order by datname"
              : MYSQL_TYPES.has(connection.type)
                ? "select schema_name as name from information_schema.schemata order by schema_name"
                : "select datname as name from pg_database where datistemplate = false order by datname"
      const result = await client().database.query({
        directory: directory(),
        connectionID: connection.id,
        sql,
        limit: 500,
      })
      const rows = (result.data?.rows ?? []) as unknown[][]
      setDatabases(connectionName, rows.map((row) => String(row[0] ?? "")).filter(Boolean))
    } catch (error) {
      showToast({ title: language.t("database.databases.loadFailed"), description: messageOf(error) })
    } finally {
      setLoadingNodes(key, false)
    }
  }

  const loadTables = async (connectionName: string, database: string) => {
    const cacheKey = treeKey(["tables", connectionName, database])
    const connection = connectionByName(connectionName)
    if (!connection) return
    setLoadingNodes(cacheKey, true)
    try {
      const result = await client().database.tables({
        directory: directory(),
        connectionID: connection.id,
        database: targetDatabase(connection.type, database),
      })
      setTables(
        cacheKey,
        (result.data ?? []).map((table) => table.name),
      )
    } catch (error) {
      showToast({ title: language.t("database.tables.loadFailed"), description: messageOf(error) })
    } finally {
      setLoadingNodes(cacheKey, false)
    }
  }

  const loadColumns = async (connectionName: string, database: string, table: string) => {
    const cacheKey = treeKey(["columns", connectionName, database, table])
    if (columns[cacheKey]) return
    const connection = connectionByName(connectionName)
    if (!connection) return
    setLoadingNodes(cacheKey, true)
    try {
      const result = await client().database.columns({
        directory: directory(),
        connectionID: connection.id,
        table,
        database: targetDatabase(connection.type, database),
      })
      setColumns(cacheKey, (result.data ?? []) as ColumnInfo[])
    } catch (error) {
      showToast({ title: language.t("database.columns.loadFailed"), description: messageOf(error) })
    } finally {
      setLoadingNodes(cacheKey, false)
    }
  }

  const toggleConnection = (connectionName: string) => {
    setExpandedConnections((prev) => {
      const next = new Set(prev)
      if (next.has(connectionName)) {
        next.delete(connectionName)
      } else {
        next.add(connectionName)
        void loadDatabases(connectionName)
      }
      return next
    })
  }

  const toggleDatabase = (connectionName: string, database: string) => {
    const key = treeKey(["db", connectionName, database])
    setExpandedDatabases((prev) => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
        void loadTables(connectionName, database)
      }
      return next
    })
  }

  const selectTable = (connectionName: string, database: string, table: string) => {
    rail.dismiss()
    setSelectedTable({ connection: connectionName, database, table })
    void loadColumns(connectionName, database, table)
    void loadTableData(connectionName, database, table)
  }

  const loadTableData = (connectionName: string, database: string, table: string) => {
    const connection = connectionByName(connectionName)
    if (!connection) return
    void executeQuery({
      connection,
      server: currentServer(),
      request: {
        directory: directory(),
        connectionID: connection.id,
        sql: databasePreviewQuery(connection.type, table),
        database: targetDatabase(connection.type, database),
        readOnly: true,
        limit: PAGE_SIZE,
        offset: 0,
      },
    })
  }

  const insertTableQuery = (name: string, database: string, table: string) => {
    const connection = connectionByName(name)
    if (!connection || running()) return
    rail.dismiss()
    setSelectedTable({ connection: name, database, table })
    setQueryState(undefined)
    setActiveTab("data")
    void loadColumns(name, database, table)
    setCollapsed(false)
    setQuery(defaultQueryFor(connection.type, table))
  }

  const executeQuery = async (target: Target, previous?: { target: Target; result?: QueryResult }) => {
    if (
      !matchesDatabaseQueryTarget(target, {
        server: currentServer(),
        directory: directory(),
        connection: connectionByName(target.connection.name),
      })
    ) {
      showToast({ title: language.t("database.query.failed"), description: language.t("database.query.targetChanged") })
      return
    }
    setActiveTab("data")
    const state = { target: previous?.target ?? target, result: previous?.result }
    setQueryState(state)
    setRunning(true)
    try {
      const response = await client().database.query(target.request)
      if (queryState() !== state || !response.data) return
      const data = response.data
      setQueryState({ target, result: data })
      setRunning(false)
    } catch (error) {
      if (queryState() !== state) return
      showToast({ title: language.t("database.query.failed"), description: messageOf(error) })
    } finally {
      if (queryState() === state) setRunning(false)
    }
  }

  const runQuery = () => {
    if (running()) return
    const sql = query().trim()
    if (!sql) {
      showToast({ title: language.t("database.query.empty") })
      return
    }
    const selected = selectedTable()
    const name = selected?.connection ?? connections()[0]?.name
    const connection = name ? connectionByName(name) : undefined
    if (!connection) {
      showToast({ title: language.t("database.query.noConnection") })
      return
    }
    const database = targetDatabase(connection.type, selected?.database ?? connection.database)
    const target = {
      connection,
      server: currentServer(),
      request: { directory: directory(), connectionID: connection.id, sql, database, limit: PAGE_SIZE, offset: 0 },
    }
    const risk = sqlRisk(sql)
    if (risk === "safe") {
      void executeQuery(target)
      return
    }
    const destructive = risk === "destructive"
    const statements = sqlStatementCount(sql)
    dialog.show(() => (
      <ConfirmDialog
        workbench
        open
        variant={destructive ? "danger" : "normal"}
        title={language.t(destructive ? "database.query.danger.title" : "database.query.write.title")}
        description={
          <>
            <span class="block">
              {language.t(destructive ? "database.query.danger.description" : "database.query.write.description", {
                keyword: sqlRiskKeyword(sql) ?? "",
              })}
            </span>
            <span class="mt-2 block break-all font-medium">
              {[connection.name, database].filter(Boolean).join(" / ")}
            </span>
            <pre class="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all text-11-regular">{sql}</pre>
            <Show when={statements > 1}>
              <span class="mt-2 block">{language.t("database.query.multiWarning", { count: statements })}</span>
            </Show>
          </>
        }
        confirmText={language.t(destructive ? "database.query.danger.confirm" : "common.confirm")}
        onConfirm={() => {
          if (!running()) void executeQuery(target)
        }}
        onClose={() => dialog.close()}
      />
    ))
  }

  // 只分页程序生成的表预览；任意用户脚本不能通过“加载更多”重复执行。
  const changePage = (direction: 1 | -1) => {
    const current = queryState()
    if (running() || !current?.result || (direction === 1 && !current.result.truncated)) return
    const next = nextDatabaseQueryPage(current.target, PAGE_SIZE, direction)
    if (next) void executeQuery(next, current)
  }

  const selectedColumns = createMemo(() => {
    const selected = selectedTable()
    if (!selected) return []
    return columns[treeKey(["columns", selected.connection, selected.database, selected.table])] ?? []
  })

  createResource(() => {
    void loadConnections()
    return directory()
  })

  return (
    <div
      ref={rail.observe}
      onKeyDown={rail.onKeyDown}
      data-workbench="database"
      class="flex flex-col h-full bg-background"
    >
      {/* 顶行同时是窗口拖拽区。页面动作（刷新）跟在标题后面靠左放，
          窗口控制按钮由外层主页面 Header 统一承载。 */}
      <div data-wb="topbar" class="flex items-center justify-between border-b border-border px-4 py-3" data-window-drag>
        <div class="flex min-w-0 w-full items-center gap-3">
          <Button variant="ghost" size="small" icon="arrow-left" onClick={props.onBack}>
            {language.t("common.goBack")}
          </Button>
          <span data-wb="page-icon">
            <Icon name="database" size="normal" />
          </span>
          <div class="flex min-w-0 flex-1 flex-col">
            <h1 class="text-16-semibold text-foreground">{language.t("database.title")}</h1>
            <span class="truncate text-11-regular text-foreground-subtle">{language.t("database.subtitle")}</span>
          </div>
          <rail.Toggle />
          <Button variant="ghost" size="small" icon="refresh" onClick={refreshAll}>
            {language.t("common.refresh")}
          </Button>
        </div>
      </div>

      <div class="flex-1 min-h-0 flex">
        <div id={rail.id} data-wb="rail" hidden={!rail.expanded()} class="w-72 flex flex-col border-r border-border">
          <div class="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <Icon name="server" size="small" class="text-foreground-subtle" />
            <span class="text-12-semibold text-foreground-subtle uppercase tracking-wide">
              {language.t("database.connections.title")}
            </span>
            <div class="flex-1" />
            <IconButton
              icon="plus-small"
              size="small"
              variant="ghost"
              aria-label={language.t("database.connections.add")}
              onClick={addConnection}
            />
          </div>
          <div class="flex-1 overflow-y-auto p-2">
            <Show
              when={!loadingConnections()}
              fallback={
                <div class="flex items-center justify-center p-4">
                  <Spinner class="size-5" />
                </div>
              }
            >
              <Show
                when={connections().length > 0}
                fallback={
                  <div class="text-13-medium text-foreground-subtle p-2">
                    {language.t("database.connections.empty")}
                  </div>
                }
              >
                <For each={connections()}>
                  {(connection) => {
                    const dbKey = treeKey(["databases", connection.name])
                    const dbLoading = () => loadingNodes[dbKey] ?? false
                    const expanded = () => expandedConnections().has(connection.name)
                    const allDatabases = () => databases[connection.name] ?? []
                    const selectedSet = createMemo(() => new Set(persistedSelected[connection.name] ?? allDatabases()))
                    const visibleDatabases = createMemo(() => allDatabases().filter((db) => selectedSet().has(db)))
                    const selectedCount = () => visibleDatabases().length
                    const totalCount = () => allDatabases().length
                    return (
                      <div class="flex flex-col mb-2">
                        <div
                          class="flex items-center gap-1"
                          onContextMenu={(e) => handleConnectionContextMenu(e, connection.name)}
                        >
                          <button
                            type="button"
                            class="text-left flex-1 rounded-md px-2 py-1.5 text-13-medium text-foreground hover:bg-hover transition-colors flex items-center gap-2"
                            aria-expanded={expanded()}
                            onClick={() => toggleConnection(connection.name)}
                          >
                            <Icon size="small" name={expanded() ? "chevron-down" : "chevron-right"} />
                            <Icon size="small" name="server" class="text-foreground-subtle" />
                            <span class="flex-1 truncate">{connection.name}</span>
                            <span class="text-11-regular text-foreground-subtle shrink-0">
                              {connection.type}
                              {connection.sshEnabled ? " · SSH" : ""}
                            </span>
                            <Show when={dbLoading()}>
                              <Spinner class="size-3.5" />
                            </Show>
                          </button>
                          <Show when={totalCount() > 0}>
                            <span class="text-12-medium text-foreground-subtle px-1">
                              {selectedCount()}/{totalCount()}
                            </span>
                          </Show>
                          <Popover
                            triggerAs={Button}
                            triggerProps={{
                              variant: "ghost",
                              size: "small",
                              class: "h-7 w-7 p-0 box-border",
                              "aria-label": language.t("database.connections.filterDatabases"),
                            }}
                            trigger={<Icon size="small" name="more-vertical" />}
                            style={{ "z-index": 70 }}
                            onOpenChange={(open) => {
                              if (open) void loadDatabases(connection.name)
                            }}
                          >
                            <div class="p-2 min-w-[180px] max-h-[280px] overflow-y-auto">
                              <div class="text-12-semibold text-foreground-subtle px-1 pb-1.5 mb-1 border-b border-border">
                                {language.t("database.connections.filterDatabases")}
                              </div>
                              <For each={databases[connection.name] ?? []}>
                                {(db) => (
                                  <div class="flex items-center gap-2 py-1">
                                    <Checkbox
                                      checked={selectedSet().has(db)}
                                      onChange={(checked: boolean) => {
                                        setPersistedSelected(connection.name, (prev) => {
                                          const next = new Set(prev ?? allDatabases())
                                          if (checked) next.add(db)
                                          else next.delete(db)
                                          return Array.from(next)
                                        })
                                      }}
                                    >
                                      {db}
                                    </Checkbox>
                                  </div>
                                )}
                              </For>
                            </div>
                          </Popover>
                        </div>
                        <Show when={expanded()}>
                          <div class="pl-7 flex flex-col gap-0.5">
                            <DatabaseList
                              connection={connection}
                              databases={visibleDatabases}
                              loading={dbLoading}
                              expandedDatabases={expandedDatabases}
                              tables={tables}
                              columns={columns}
                              loadingNodes={loadingNodes}
                              onToggleDatabase={toggleDatabase}
                              onSelectTable={selectTable}
                              running={running()}
                              onInsertTable={insertTableQuery}
                            />
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </Show>
          </div>
        </div>

        <div hidden={rail.exclusive()} class="flex-1 min-w-0 min-h-0 flex flex-col">
          <Show when={selectedTable()}>
            {(selected) => (
              <div class="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
                <div class="flex min-w-0 flex-1 items-center gap-2 text-13-medium text-foreground">
                  <Icon name="database" size="small" />
                  <span
                    class="truncate"
                    title={`${selected().connection} / ${selected().database} / ${selected().table}`}
                  >
                    <span class="text-foreground-subtle">{selected().database} / </span>
                    {selected().table}
                  </span>
                </div>
                <div data-wb="segments">
                  <For each={["data", "structure"] as const}>
                    {(id) => (
                      <button type="button" aria-pressed={activeTab() === id} onClick={() => setActiveTab(id)}>
                        {language.t(id === "data" ? "database.tab.data" : "database.tab.structure")}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </Show>
          <div class="flex-1 min-h-0 p-4 overflow-auto" aria-busy={running()}>
            <Show
              when={activeTab() === "structure" && selectedTable()}
              fallback={
                <Show
                  when={result()}
                  fallback={
                    <div
                      data-wb="empty"
                      class="flex h-full flex-col items-center justify-center gap-4 text-13-medium text-foreground-subtle"
                    >
                      <Show
                        when={running()}
                        fallback={
                          <>
                            <span>
                              <Icon name="database" size="large" />
                            </span>
                            {selectedTable()
                              ? language.t("database.result.empty")
                              : language.t(
                                  connections().length || loadingConnections()
                                    ? "database.connection.select"
                                    : "database.connection.start",
                                )}
                            <Show when={!connections().length && !loadingConnections()}>
                              <Button variant="primary" icon="plus-small" size="large" onClick={addConnection}>
                                {language.t("database.connections.add")}
                              </Button>
                            </Show>
                          </>
                        }
                      >
                        <Spinner class="size-5" />
                        {language.t("common.loading")}
                      </Show>
                    </div>
                  }
                >
                  <QueryResultTable
                    result={result()!}
                    loading={running()}
                    offset={queryState()?.target.request.readOnly ? queryState()?.target.request.offset : undefined}
                    onPage={changePage}
                  />
                </Show>
              }
            >
              {(selected) => (
                <TableStructure
                  connection={selected().connection}
                  database={selected().database}
                  table={selected().table}
                  columns={selectedColumns}
                  onRun={() => {
                    const type = connectionByName(selected().connection)?.type ?? "postgres"
                    setQuery(defaultQueryFor(type, selected().table))
                    void runQuery()
                  }}
                />
              )}
            </Show>
          </div>
          <div data-wb="query" class="shrink-0 border-t border-border">
            <div class="flex items-center gap-3 px-4 py-2">
              <button
                type="button"
                class="flex shrink-0 items-center gap-2 text-13-medium text-foreground"
                aria-expanded={!collapsed()}
                title={language.t(collapsed() ? "database.query.expand" : "database.query.collapse")}
                onClick={() => setCollapsed(!collapsed())}
              >
                <Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="small" />
                {language.t("database.query.label")}
              </button>
              <span class="min-w-0 flex-1 truncate text-12-regular text-foreground-subtle">
                {selectedTable()?.connection ?? connections()[0]?.name}
              </span>
              <Show when={!collapsed()}>
                <kbd>{navigator.platform.includes("Mac") ? "⌘" : "Ctrl"} ↵</kbd>
                <Button
                  variant="primary"
                  size="small"
                  icon={running() ? undefined : "play"}
                  onClick={() => void runQuery()}
                  disabled={running() || !query().trim() || !connections().length}
                >
                  {running() ? language.t("common.loading") : language.t("database.query.run")}
                </Button>
              </Show>
            </div>
            <div
              hidden={collapsed()}
              class="px-4 pb-4"
              onKeyDown={(event) => {
                if (event.isComposing || event.repeat || event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
                  return
                event.preventDefault()
                event.stopPropagation()
                runQuery()
              }}
            >
              <TextField
                multiline
                value={query()}
                onChange={setQuery}
                aria-label={language.t("database.query.label")}
                placeholder={language.t("database.query.placeholder")}
              />
            </div>
          </div>
        </div>
      </div>
      <Show when={connectionContextMenu()}>
        {(menu) => (
          <div
            class="fixed inset-0 z-50"
            onClick={closeConnectionContextMenu}
            onContextMenu={(e) => {
              e.preventDefault()
              closeConnectionContextMenu()
            }}
          >
            <div
              class="absolute min-w-[140px] p-1 bg-surface border border-border rounded-lg shadow-lg"
              style={{ left: `${menu().x}px`, top: `${menu().y}px` }}
            >
              <button
                type="button"
                class="w-full text-left flex items-center gap-2 px-2 py-1.5 text-12-medium text-foreground rounded-md hover:bg-hover cursor-pointer outline-none"
                onClick={() => {
                  void removeConnection(menu().name)
                  closeConnectionContextMenu()
                }}
              >
                {language.t("database.connections.disconnect")}
              </button>
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}
