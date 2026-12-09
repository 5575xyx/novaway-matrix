import { expect, test } from "bun:test"
import { fieldsOf } from "./elicitation-schema"

test("elicitation fields preserve schema labels, defaults, enum options, and required status", () => {
  expect(
    fieldsOf({
      properties: {
        language: { type: "string", title: "Language", description: "Pick one", enum: ["en", 2] },
        retries: { type: "integer", default: 3 },
        enabled: { type: "boolean" },
      },
      required: ["language", "enabled"],
    }),
  ).toEqual([
    {
      name: "language",
      label: "Language",
      description: "Pick one",
      type: "string",
      options: ["en", "2"],
      value: "",
      required: true,
    },
    { name: "retries", label: "retries", type: "integer", value: 3, required: false },
    { name: "enabled", label: "enabled", type: "boolean", value: false, required: true },
  ])
})

test("elicitation fields ignore malformed schemas and properties", () => {
  expect(fieldsOf(undefined)).toEqual([])
  expect(fieldsOf({ properties: [] })).toEqual([])
  expect(fieldsOf({ properties: { ignored: null, alsoIgnored: "text" } })).toEqual([])
})
