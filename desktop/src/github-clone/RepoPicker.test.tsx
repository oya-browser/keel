// What the repository picker draws: groups by owner, what each row says, and what it says when a click cannot clone.
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RepoPicker } from "./RepoPicker";
import type { Repo } from "./model";
import type { Checkout } from "./use-checkout";

const repo = (full_name: string, over: Partial<Repo> = {}): Repo => ({ full_name, name: full_name.split("/")[1], private: false, clone_url: `https://github.com/${full_name}.git`, ...over });
const REPOS = [repo("acme/api", { private: true, language: "Go", description: "Billing service" }), repo("me/notes"), repo("acme/web")];
const show = (state: Partial<Checkout>, repos = REPOS) => renderToStaticMarkup(<RepoPicker repos={repos} state={{ parent: "/work", disabled: false, retry: vi.fn(), submit: vi.fn(), ...state } as unknown as Checkout} />);

it("groups repositories under their owner, with a count, and names each row without repeating the owner", () => {
  const html = show({});
  expect(html.indexOf("acme")).toBeLessThan(html.indexOf(">me"));
  expect(html).toContain('aria-label="Clone acme/api and open"');
  expect(html).toContain("Billing service"); expect(html).toContain("Private"); expect(html).toContain("Go");
  expect(html).toContain("acme (2)"); expect(html).not.toContain("Clear filters");
});
it("says a location is needed, and leaves the rows reachable", () => {
  const html = show({ parent: undefined });
  expect(html).toContain("Choose a location above to clone a repository."); expect(html).toContain('aria-disabled="true"'); expect(html).not.toContain("disabled=\"\"");
});
it("marks the repository being cloned, and says when the list may be cut short", () => {
  expect(show({ busy: REPOS[0].clone_url, disabled: true })).toContain("Cloning…");
  expect(show({})).not.toContain("most recently updated");
  expect(show({}, Array.from({ length: 300 }, (_, i) => repo(`me/r${i}`)))).toContain("Showing your 300 most recently updated repositories.");
});
it("offers a refresh when the account has none", () => {
  expect(show({}, [])).toContain("No repositories found for this account.");
});
