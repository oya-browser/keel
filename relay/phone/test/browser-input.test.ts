// A remote field is never allowed to inherit the previous field's unsent value.
import { expect, test } from "vitest";
import { browserInput } from "../src/browser-input";

test("a normal field cannot reveal a password even when the first tap returns late", () => {
  const input = browserInput(() => {});
  input.clear()("password");
  const field = input.field();
  input.edit(field, "private");
  const previous = input.clear();
  expect(input.field().text).toBe("");
  const latest = input.clear();
  latest("text");
  previous("password");
  input.edit(field, "too late");
  expect(input.field()).toMatchObject({ focus: "text", text: "" });
});

test("handing back control invalidates a pending tap even on a second password field", () => {
  const input = browserInput(() => {});
  const previous = input.clear();
  input.clear();
  previous("password");
  input.edit(input.field(), "ignored");
  expect(input.field()).toMatchObject({ focus: "none", text: "" });
});
