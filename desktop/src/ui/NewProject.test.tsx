// New project opens on the clone tab when it was asked for a clone.
import { beforeEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
const fake = vi.hoisted(() => ({ creating: "template" as false | "template" | "clone" }));
vi.mock("../store", () => ({ useStore: Object.assign((select: (state: typeof fake) => unknown) => select(fake), { getState: () => fake, setState: () => {} }) }));
vi.mock("./UpdateButton", () => ({ UpdateButton: () => null }));
vi.mock("./InterfaceSetting", () => ({ InterfaceSetting: () => null }));
vi.mock("../streams", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
import { NewProject } from "./NewProject";

beforeEach(() => { fake.creating = "template"; });

it("opens on the repository list when it was asked for a clone", () => {
  fake.creating = "clone";
  const html = renderToStaticMarkup(<NewProject />);
  expect(html).toMatch(/aria-selected="true"[^>]*>.*?<\/svg> Clone from GitHub/);
  expect(html).toMatch(/aria-selected="false"[^>]*>.*?<\/svg> From a template/);
  expect(html).not.toContain("Create project");
});

it("offers a direct clone before the GitHub account or repository list responds", () => {
  fake.creating = "clone";
  const html = renderToStaticMarkup(<NewProject />);
  expect(html).toContain("Or clone by URL");
  expect(html).toContain("Clone and open");
  expect(html).toContain("Public repositories need no account.");
});

it("opens on the templates otherwise", () => {
  const html = renderToStaticMarkup(<NewProject />);
  expect(html).toContain("Create project");
  expect(html).not.toContain("Or clone by URL");
});

