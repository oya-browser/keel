// The repository picker's filters and grouping.
import { expect, it } from "vitest";
import { filtering, groupByOwner, languages, matches, NO_FILTERS } from "./browse";
import type { Repo } from "./model";

const repo = (full_name: string, over: Partial<Repo> = {}): Repo => ({ full_name, name: full_name.split("/")[1], private: false, clone_url: `https://github.com/${full_name}.git`, ...over });
const ALL = [repo("acme/api", { language: "Go", private: true, description: "Billing service" }), repo("me/notes", { language: "TypeScript" }), repo("acme/web", { language: "TypeScript" }), repo("me/dotfiles")];

it("groups by owner in the order owners first appear, keeping each group's order", () => {
  expect(groupByOwner(ALL).map((g) => [g.owner, g.repos.map((r) => r.name)])).toEqual([["acme", ["api", "web"]], ["me", ["notes", "dotfiles"]]]);
});
it("needs every filter to pass, and looks for text in name, owner and description", () => {
  const names = (f: Partial<typeof NO_FILTERS>) => ALL.filter((r) => matches(r, { ...NO_FILTERS, ...f })).map((r) => r.full_name);
  expect(names({})).toHaveLength(4);
  expect(names({ text: " BILLING " })).toEqual(["acme/api"]);
  expect(names({ text: "acme" })).toEqual(["acme/api", "acme/web"]);
  expect(names({ owner: "me", language: "TypeScript" })).toEqual(["me/notes"]);
  expect(names({ visibility: "private" })).toEqual(["acme/api"]);
  expect(names({ visibility: "public", owner: "acme" })).toEqual(["acme/web"]);
});
it("lists languages most common first and leaves out repositories without one", () => {
  expect(languages(ALL)).toEqual(["TypeScript", "Go"]);
});
it("knows when a filter is on", () => {
  expect(filtering(NO_FILTERS)).toBe(false); expect(filtering({ ...NO_FILTERS, text: "  " })).toBe(false); expect(filtering({ ...NO_FILTERS, visibility: "public" })).toBe(true);
});
