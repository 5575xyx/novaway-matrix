import { createHash } from "node:crypto"
import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import type { MessageID, SessionID } from "./schema"
import { MessageTable, PromptReceiptTable } from "./session.sql"

// The async endpoint acknowledges before the prompt fiber persists its message.
// Claim before forking so another process cannot dispatch the same operation.
export function claimPrompt(sessionID: SessionID, kind: string, payload: { messageID?: MessageID }) {
  const id = payload.messageID
  if (!id) return "new"
  const digest = createHash("sha256")
    .update(JSON.stringify([kind, payload]))
    .digest("hex")
  return Database.transaction(
    (db) => {
      const receipt = db.select().from(PromptReceiptTable).where(eq(PromptReceiptTable.message_id, id)).get()
      const message = db
        .select({ session: MessageTable.session_id })
        .from(MessageTable)
        .where(eq(MessageTable.id, id))
        .get()
      if (receipt || message) {
        if (receipt?.session_id === sessionID && receipt.digest === digest && message?.session === sessionID)
          return "received"
        return "conflict"
      }
      db.insert(PromptReceiptTable)
        .values({
          message_id: id,
          session_id: sessionID,
          digest,
          time_created: Date.now(),
        })
        .run()
      return "new"
    },
    { behavior: "immediate" },
  )
}
