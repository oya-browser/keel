// Exercise the downloaded update offer without a native updater or real lane processes.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { Lane } from "../store";
import { UpdateButton } from "./UpdateButton";

const fixture = vi.hoisted(() => ({
  update: { state: "ready", version: "0.4.149", notes: "", waiting: false },
  lanes: [] as Lane[],
}));
vi.mock("../store", () => ({ useStore: (select: (s: typeof fixture) => unknown) => select(fixture) }));
vi.mock("../update", () => ({ useUpdate: () => fixture.update, offers: () => true, skipped: () => null }));

function lane(id: string): Lane {
  return { id, project: "/repo", title: id, agent: "codex", known: true, isolated: false, jobs: [], queued: [],
    conv: { turns: [] }, running: true, loaded: true, pending: [] };
}

function draw(busy: number, notes: string, waiting = false) {
  fixture.lanes = Array.from({ length: busy }, (_, i) => lane(String(i)));
  fixture.update = { ...fixture.update, notes, waiting };
  return renderToStaticMarkup(<UpdateButton />);
}

it("one shared monitor protects a relaunch once when visible in two idle lanes", () => {
  const job = { id: "shared", lane: "", command: "npm test", dir: "/repo", started: 1, log: [], reported: false };
  fixture.lanes = ["a", "b"].map((id) => ({ ...lane(id), running: false, jobs: [job] }));
  fixture.update.waiting = false;
  const html = renderToStaticMarkup(<UpdateButton />);
  expect(html).toContain("1 lane is working");
  expect(html).toContain("Install When Lanes Finish");
});

it("keeps the safe busy action first and the other three choices together", () => {
  const html = draw(3, "• Added checks.\n• Fixed pairing.");
  expect(html).toContain("3 lanes are working");
  expect(html).toContain("interrupted work won’t resume");
  expect(html).toContain('aria-label="What’s new" tabindex="0"');
  expect(html).toContain("<li>Added checks.</li><li>Fixed pairing.</li>");
  expect(html).toContain('<div class="actions"><button class="primary">Install When Lanes Finish</button>');
  for (const label of ["Relaunch Now", "Remind Me Later", "Skip This Version"]) expect(html).toContain(label);
});

it("keeps waiting cancelable and warns about interrupting the remaining lane", () => {
  const html = draw(1, "Updated.", true);
  expect(html).toContain("1 lane is working");
  expect(html).toContain("relaunch automatically");
  expect(html).toContain("Don’t Wait");
  expect(html).toContain("Relaunch Now");
  expect(html).not.toContain("Install When Lanes Finish");
});

it("offers an immediate install when idle and renders feed text without interpreting HTML", () => {
  const html = draw(0, "<em>Release</em>\nMore details");
  expect(html).toContain("&lt;em&gt;Release&lt;/em&gt;\nMore details");
  expect(html).toContain("Install and Relaunch");
  expect(html).not.toContain("Relaunch Now");
  expect(html).not.toContain("lanes are working");
});

it.each(["   ", "See the release on GitHub.\n"])("links to the downloaded tag when the feed provides no details (%s)", (notes) => {
  const html = draw(3, notes);
  expect(html).toContain('href="https://github.com/oya-browser/keel-releases/releases/tag/v0.4.149"');
  expect(html).not.toContain("See the release on GitHub.");
  expect(html).not.toContain("update-notes");
});
