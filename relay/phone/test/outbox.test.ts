// A late acknowledgment can retire its own submission, never the next picture-only draft.
import { expect, test } from "vitest";
import { matchesDraft } from "../src/outbox";

const image = (path: string) => ({ path, name: "photo.jpg", mime: "image/jpeg" });

test("the same words with different pictures do not match a late receipt", () => {
  const receipt = { text: "", paths: ["1.jpg"] };
  expect(matchesDraft(receipt, "", [image("1.jpg")])).toBe(true);
  expect(matchesDraft(receipt, "", [image("2.jpg")])).toBe(false);
  expect(matchesDraft(receipt, "", [image("1.jpg"), image("2.jpg")])).toBe(false);
  expect(matchesDraft(receipt, "edited", [image("1.jpg")])).toBe(false);
});
