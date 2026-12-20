// Keep settings confined to the current checkout without changing old text drafts.
import { expect, test } from "vitest";
import { Drafts, eraseWork } from "../src/work";
import { draftOptions, optionLabel, validOptions } from "../src/chat-options";
import { PhoneStorage } from "./storage";

test("next-message options are separate from text, scoped to the destination, and cleared on unpair", () => {
  const storage = new PhoneStorage();
  const drafts = new Drafts(storage);
  const lane = { agent: "a", wt: "left" };
  const choice = { model: "vendor/model", effort: "high" as const };
  drafts.write("here", "unchanged");
  expect(draftOptions(drafts, "here", lane).write(choice)).toBe(true);
  const reopened = new Drafts(storage);
  expect(reopened.read("here")).toBe("unchanged");
  expect(draftOptions(reopened, "here", lane).read()).toEqual(choice);
  expect(draftOptions(reopened, "here", { ...lane, wt: "right" }).read()).toBeUndefined();
  expect(draftOptions(reopened, "here", { ...lane, agent: "b" }).read()).toBeUndefined();
  expect(draftOptions(reopened, "another", lane).read()).toBeUndefined();
  expect(optionLabel(choice)).toBe("vendor/model · Think hard");
  eraseWork(storage);
  expect(storage.length).toBe(0);
});

test("full storage retains an unsaved choice in memory until the person clears it", () => {
  const storage = new PhoneStorage();
  storage.full = true;
  const options = draftOptions(new Drafts(storage), "here", { agent: "a" });
  expect(options.write({ effort: "high" })).toBe(false);
  expect(options.read()).toEqual({ effort: "high" });
  expect(options.write()).toBe(true);
  expect(options.read()).toBeUndefined();
});

test("a setting cannot override session ownership or supply invalid values", () => {
  for (const bad of [null, {}, { effort: "other" }, { model: " " }, { model: "x".repeat(129) },
    { model: "m", session: "other" }, { model: "m", provider: "b" }]) expect(validOptions(bad)).toBe(false);
});

test("manual model formats and effort levels must reach the selected runner unchanged", () => {
  expect(validOptions({ model: "gpt-5" }, "opencode")).toBe(false);
  expect(validOptions({ model: "vendor/model:7b" }, "opencode")).toBe(true);
  expect(validOptions({ model: "vendor/model" }, "antigravity")).toBe(false);
  expect(validOptions({ model: "model-2.5", effort: "max" }, "antigravity")).toBe(true);
  expect(validOptions({ effort: "max" }, "antigravity")).toBe(false);
  expect(validOptions({ effort: "xhigh" }, "antigravity", "chosen")).toBe(true);
  expect(validOptions({ model: "opus[1m]" }, "claude")).toBe(true);
});
