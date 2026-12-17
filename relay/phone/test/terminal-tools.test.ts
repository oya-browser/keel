// A photo chosen in one terminal may never enter a replacement checkout or session.
import { expect, test } from "vitest";
import type { Controller, LaneInfo } from "../src/controller";
import { sameTerminal } from "../src/terminal-tools";

const lane = { interface: "terminal", agent: "a", id: "one", known: true, session: "first" } as LaneInfo;
function desk(change: Partial<LaneInfo>) {
  const projects = [{ id: "p", lanes: [{ ...lane, ...change }] }];
  return { store: { get: () => ({ projects, open: { project: "p", lane: "one" } }) } } as unknown as Controller;
}

test("the first assigned session preserves the photo tray", () => {
  expect(sameTerminal(desk({}), { ...lane, session: undefined, known: false })).toBe(true);
});

test.each([{ wt: "moved" }, { elsewhere: true }, { interface: "chat" }, { agent: "b" }, { session: "second" }])(
  "a changed terminal refuses a stale photo", (change) => expect(sameTerminal(desk(change), lane)).toBe(false),
);
