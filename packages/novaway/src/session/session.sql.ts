import { sqliteTable, text, integer, index, primaryKey, real } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "../project/project.sql"
import type { MessageV2 } from "./message-v2"
import type { SessionMessage } from "@novaway/core/session-message"
import type { Snapshot } from "../snapshot"
import type { Permission } from "../permission"
import type { ProjectID } from "../project/schema"
import type { SessionID, MessageID, PartID } from "./schema"
import type { WorkspaceID } from "../control-plane/schema"
import { Timestamps } from "../storage/schema.sql"

type PartData = Omit<MessageV2.Part, "id" | "sessionID" | "messageID">
type InfoData<T extends MessageV2.Info = MessageV2.Info> = T extends unknown ? Omit<T, "id" | "sessionID"> : never
type SessionMessageData = Omit<(typeof SessionMessage.Message)["Encoded"], "type" | "id">

export const SessionTable = sqliteTable(
  "session",
  {
    id: text().$type<SessionID>().primaryKey(),
    project_id: text()
      .$type<ProjectID>()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    workspace_id: text().$type<WorkspaceID>(),
    scope: text().notNull().default("project").$type<"project" | "global">(),
    parent_id: text().$type<SessionID>(),
    slug: text().notNull(),
    directory: text().notNull(),
    path: text(),
    title: text().notNull(),
    version: text().notNull(),
    share_url: text(),
    summary_additions: integer(),
    summary_deletions: integer(),
    summary_files: integer(),
    summary_diffs: text({ mode: "json" }).$type<Snapshot.FileDiff[]>(),
    cost: real().notNull().default(0),
    tokens_input: integer().notNull().default(0),
    tokens_output: integer().notNull().default(0),
    tokens_reasoning: integer().notNull().default(0),
    tokens_cache_read: integer().notNull().default(0),
    tokens_cache_write: integer().notNull().default(0),
    revert: text({ mode: "json" }).$type<{
      messageID: MessageID
      partID?: PartID
      snapshot?: string
      diff?: string
      files?: Snapshot.FileDiff[]
    }>(),
    permission: text({ mode: "json" }).$type<Permission.Ruleset>(),
    permission_mode: text(),
    /** 会话级模式：只保留核心编码工具、跳过独立验收与重型编排提示词。默认关。 */
    fast_mode: integer("fast_mode", { mode: "boolean" }),
    /** Permission mode to restore after leaving plan mode. */
    plan_return_mode: text(),
    /** 团队目录注入模式：off / auto / selected。 */
    team_mode: text(),
    /** `selected` 模式下注入的团队 ID。 */
    team_ids: text({ mode: "json" }).$type<string[]>(),
    /**
     * 会话归属的人（员工库 id）与运行（`team_run` id）。
     *
     * 这两个字段不由 HTTP 建会话接口写入，只由派发路径在内部带上：
     * 谁派生的会话、这次派发指的是名册里的哪个人，都是编排的事实，
     * 不能让客户端随便改。读取侧用它们回答「某员工花了多少」。
     */
    employee_id: text(),
    run_id: text(),
    agent: text(),
    model: text({ mode: "json" }).$type<{
      id: string
      providerID: string
      variant?: string
    }>(),
    ...Timestamps,
    time_compacting: integer(),
    time_archived: integer(),
  },
  (table) => [
    index("session_project_idx").on(table.project_id),
    index("session_workspace_idx").on(table.workspace_id),
    index("session_parent_idx").on(table.parent_id),
    index("session_employee_idx").on(table.employee_id),
    index("session_run_idx").on(table.run_id),
  ],
)

export const PromptReceiptTable = sqliteTable("prompt_receipt", {
  message_id: text().$type<MessageID>().primaryKey(),
  session_id: text().$type<SessionID>().notNull().references(() => SessionTable.id, { onDelete: "cascade" }),
  digest: text().notNull(),
  time_created: integer().notNull(),
}, (table) => [index("prompt_receipt_session_idx").on(table.session_id)])

export const MessageTable = sqliteTable(
  "message",
  {
    id: text().$type<MessageID>().primaryKey(),
    session_id: text()
      .$type<SessionID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    ...Timestamps,
    data: text({ mode: "json" }).notNull().$type<InfoData>(),
  },
  (table) => [index("message_session_time_created_id_idx").on(table.session_id, table.time_created, table.id)],
)

export const PartTable = sqliteTable(
  "part",
  {
    id: text().$type<PartID>().primaryKey(),
    message_id: text()
      .$type<MessageID>()
      .notNull()
      .references(() => MessageTable.id, { onDelete: "cascade" }),
    session_id: text().$type<SessionID>().notNull(),
    ...Timestamps,
    data: text({ mode: "json" }).notNull().$type<PartData>(),
  },
  (table) => [
    index("part_message_id_id_idx").on(table.message_id, table.id),
    index("part_session_idx").on(table.session_id),
  ],
)

export const TodoTable = sqliteTable(
  "todo",
  {
    session_id: text()
      .$type<SessionID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    goal_id: text("goal_id"),
    scope_id: text().notNull().default("legacy"),
    content: text().notNull(),
    status: text().notNull(),
    priority: text().notNull(),
    position: integer().notNull(),
    ...Timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.session_id, table.scope_id, table.position] }),
    index("todo_session_idx").on(table.session_id),
    index("todo_session_scope_idx").on(table.session_id, table.scope_id),
  ],
)

export const SessionMessageTable = sqliteTable(
  "session_message",
  {
    id: text().$type<SessionMessage.ID>().primaryKey(),
    session_id: text()
      .$type<SessionID>()
      .notNull()
      .references(() => SessionTable.id, { onDelete: "cascade" }),
    type: text().$type<SessionMessage.Type>().notNull(),
    ...Timestamps,
    data: text({ mode: "json" }).notNull().$type<SessionMessageData>(),
  },
  (table) => [
    index("session_message_session_idx").on(table.session_id),
    index("session_message_session_type_idx").on(table.session_id, table.type),
    index("session_message_time_created_idx").on(table.time_created),
  ],
)

export const PermissionTable = sqliteTable("permission", {
  project_id: text()
    .primaryKey()
    .references(() => ProjectTable.id, { onDelete: "cascade" }),
  ...Timestamps,
  data: text({ mode: "json" }).notNull().$type<Permission.Ruleset>(),
})

/** Durable permission gates used by long-running Super-Agent operations. */
export const PermissionRequestTable = sqliteTable(
  "permission_request",
  {
    id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    session_id: text().notNull(),
    permission: text().notNull(),
    patterns: text({ mode: "json" }).notNull().$type<string[]>(),
    metadata: text({ mode: "json" }).notNull().$type<Record<string, unknown>>(),
    always: text({ mode: "json" }).notNull().$type<string[]>(),
    tool: text({ mode: "json" }).$type<{ messageID: MessageID; callID: string }>(),
    status: text().notNull().default("pending").$type<"pending" | "approved" | "rejected">(),
    reply: text(),
    message: text(),
    ...Timestamps,
  },
  (table) => [
    index("permission_request_project_status_idx").on(table.project_id, table.status, table.time_updated),
    index("permission_request_session_idx").on(table.session_id, table.time_updated),
  ],
)

export * as SessionCheckpoint from "./checkpoint.sql"
export * as Goal from "./goal.sql"
export * as Workflow from "../workflow/workflow.sql"
