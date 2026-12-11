import { expect, test } from "bun:test"
import { chatDropCandidates } from "./chat-drop"

const chatDropDirection = (rect: Parameters<typeof chatDropCandidates>[0], x: number, y: number) =>
  chatDropCandidates(rect, x, y).find((candidate) => candidate.fitsLocally)?.edge

test("chat splitting chooses the nearest eligible edge when two panes fit", () => {
  const rect = { right: 900, bottom: 800, width: 800, height: 720 }
  expect(chatDropDirection(rect, 110, 400)).toBe("left")
  expect(chatDropDirection(rect, 400, 90)).toBe("above")
  expect(chatDropDirection(rect, 102, 95)).toBe("left")
  expect(chatDropDirection(rect, 115, 82)).toBe("above")
  expect(chatDropDirection(rect, 890, 400)).toBe("right")
  expect(chatDropDirection(rect, 400, 790)).toBe("below")
  expect(chatDropDirection(rect, 400, 400)).toBeUndefined()
  expect(chatDropDirection({ ...rect, width: 500 }, 890, 400)).toBeUndefined()
  expect(chatDropDirection({ ...rect, height: 300 }, 400, 790)).toBeUndefined()
  expect(chatDropDirection(rect, 910, 810)).toBeUndefined()
  expect(chatDropDirection(rect, 99, 790)).toBeUndefined()
  expect(chatDropDirection(rect, 910, 790)).toBeUndefined()
  expect(chatDropDirection(rect, 890, 79)).toBeUndefined()
})

test("horizontal edges remain targetable when the row can be redistributed", () => {
  const rect = { right: 450, bottom: 800, width: 400, height: 720 }
  expect(chatDropDirection(rect, 445, 400)).toBeUndefined()
  expect(chatDropCandidates(rect, 445, 400)).toEqual([{ edge: "right", fitsLocally: false }])
  expect(chatDropCandidates(rect, 300, 400)).toEqual([])
  expect(chatDropCandidates(rect, 448, 90)).toEqual([
    { edge: "right", fitsLocally: false },
    { edge: "above", fitsLocally: true },
  ])
})
