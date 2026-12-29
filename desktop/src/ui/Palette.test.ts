// The command palette finds a name however it is typed.
import { expect, it } from "vitest";
import { score } from "./Palette";

it("finds an accented name typed without its accent, and marks the same letters", () => {
  expect(score("cafe", "Open the café")?.at).toEqual([9, 10, 11, 12]); expect(score("café", "Open the café")).toEqual(score("cafe", "Open the café"));
  expect(score("tab", "Open the café")).toBeNull();
});
