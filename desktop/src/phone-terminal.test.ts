// The desktop can honor only the exact idle, local session which the daemon approved.
import { expect, it } from "vitest";
import { canRestore, phoneTerminal } from "./phone-terminal";
import type { Lane } from "./store";
import { register } from "./typers";

const ep = { port: 7777, token: "fixture" };
const path = "/project";
const target = { lane: "one", session: "original", provider: "claude", known: true, wt: "feature" };
const event = { data: { target, expires: Date.now() + 60_000 } };
const terminal = { id: "one", project: path, session: target.session, known: true, wt: "feature", agent: "claude",
  interface: "terminal", isolated: true, queued: [], pending: [], conv: { turns: [] } } as unknown as Lane;
const request = () => phoneTerminal(path, ep, { one: terminal }, event)!;

it("requires the same project connection, provider, session and checkout at launch", () => {
  const r = request();
  expect(canRestore(r, terminal, ep)).toBe(true);
  expect(canRestore(r, terminal, { ...ep })).toBe(false);
  expect(canRestore({ ...r, expires: 0 }, terminal, ep)).toBe(false);
  for (const patch of [{ wt: undefined }, { agent: "codex" }, { known: false }, { elsewhere: true },
    { session: "other" }, { running: true }, { queued: [{}] }, { pending: [{}] }, { interface: "chat" }])
    expect(canRestore(r, { ...terminal, ...patch } as Lane, ep)).toBe(false);
});

it("does not restart a connected terminal or a second lane sharing its session", () => {
  const close = register("one", () => false);
  try { expect(request()).toBeUndefined(); } finally { close(); }
  expect(phoneTerminal(path, ep, { one: terminal, two: { ...terminal, id: "two" } }, event)).toBeUndefined();
});

it("a fresh unused lane can start, but a lane with history cannot silently start over", () => {
  const fresh = { ...terminal, known: false };
  const r = { ...request(), target: { ...target, known: false } };
  expect(canRestore(r, fresh, ep)).toBe(true);
  expect(canRestore(r, { ...fresh, conv: { turns: [{}] } } as Lane, ep)).toBe(false);
});
