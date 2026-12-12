// New project: opening on the clone tab when asked, and a project with no repository said as a status.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const fake = vi.hoisted(() => ({ creating: "template" as false | "template" | "clone" }));
vi.mock("../store", () => ({ useStore: Object.assign((select: (state: typeof fake) => unknown) => select(fake), { getState: () => fake, setState: () => {} }) }));
vi.mock("./UpdateButton", () => ({ UpdateButton: () => null }));
vi.mock("./InterfaceSetting", () => ({ InterfaceSetting: () => null }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
import { NewProject, NoRepository } from "./NewProject";

beforeEach(() => { fake.creating = "template"; });

it("opens on the repository list when it was asked for a clone", () => {
  fake.creating = "clone";
  const html = renderToStaticMarkup(<NewProject />);
  expect(html).toMatch(/aria-selected="true"[^>]*>Clone from GitHub/);
  expect(html).not.toContain("Create project");
});

it("opens on the templates otherwise", () => {
  const html = renderToStaticMarkup(<NewProject />);
  expect(html).toContain("Create project");
});

it("says a project with no repository was created, why, and how to add one — as a status, not an error", () => {
  const html = renderToStaticMarkup(<NoRepository path="/p/demo" why="exit status: 1: xcode-select: note: no developer tools were found" />);
  expect(html).toContain('role="status"');
  expect(html).not.toContain('role="alert"');
  expect(html).toContain("/p/demo");
  expect(html).toContain("git: exit status: 1: xcode-select: note: no developer tools were found");
  expect(html).toContain("Initialise git here");
});
