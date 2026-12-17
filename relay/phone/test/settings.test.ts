// The shared routes must leave store-only screens out of the paired browser.
import { expect, test } from "vitest";
import { surface } from "../src/settings";

test("Settings is a shared destination and a notification leaves it for the lane", () => {
  expect(surface("#settings", false)).toBe("settings");
  expect(surface("#settings", true)).toBe("settings");
  expect(surface("#lane/store/plan", true)).toBe("home");
});

test("the plan requires the native entry even with a direct fragment", () => {
  expect(surface("#plan", false)).toBe("home");
  expect(surface("#plan", true)).toBe("plan");
});
