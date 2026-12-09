import { Schema } from "effect"
import { BusEvent } from "@/bus/bus-event"

export const StateChanged = BusEvent.define(
  "team.run.state",
  Schema.Struct({
    runID: Schema.String,
    sessionID: Schema.String,
    from: Schema.String,
    to: Schema.String,
    goal: Schema.String,
  }),
)

export * as TeamRunEvent from "./events"
