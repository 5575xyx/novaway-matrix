import { sql } from "drizzle-orm"
import { Database } from "@/storage/db"
import type { SessionID } from "./schema"
import { MessageTable, PartTable, SessionTable } from "./session.sql"

// Keep the same expression for the initial read and the conditional completion
// write. UNION terminates even if a damaged parent link introduces a cycle.
// Only identities and versions cross the SQL boundary, never message bodies.
export function reviewVersionSQL(sessionID: SessionID, since: number) {
  return sql<string>`(
    with recursive tree(id) as (
      select ${sessionID}
      union
      select s.id from ${SessionTable} s join tree on s.parent_id = tree.id
    ), messages as (
      select m.id, m.session_id, m.time_updated from tree
      join ${MessageTable} m on m.session_id = tree.id and m.time_created >= ${since}
    )
    select json_group_array(json_array(session_id, id, time_updated)) from (
      select session_id, id, time_updated from messages
      union all
      select p.session_id, p.id, p.time_updated from messages
      join ${PartTable} p on p.message_id = messages.id
      order by session_id, id
    )
  )`
}

export function reviewVersion(sessionID: SessionID, since: number) {
  return Database.use((db) => db.select({ version: reviewVersionSQL(sessionID, since) })
    .from(SessionTable).where(sql`${SessionTable.id} = ${sessionID}`).get()?.version)
}
