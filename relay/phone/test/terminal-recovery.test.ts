// Only a paired, current terminal may request recovery. No input accompanies an open.
import { expect, test, vi } from "vitest";
import { Refused } from "../src/api";
import type { Controller, LaneInfo, State } from "../src/controller";
import { canOpen, openTerminal } from "../src/terminal-recovery";
import { create } from "../src/store";

const target = { id: "one", interface: "terminal", can_open_terminal: true, agent: "claude", session: "original", known: true, wt: "feature" } as LaneInfo;
function setup(lane = target) {
  const store = create({ projects: [{ id: "p", lanes: [lane] }], status: { kind: "online" },
    open: { project: "p", lane: "one", scope: "first" } } as unknown as State);
  const act = vi.fn(async (_path: string, _data: unknown) => ({ lane: "one" }));
  return { store, act, app: { store, act } as unknown as Controller };
}

test.each(["claude", "codex"])("open restores the published %s lane without an input or takeover", async (agent) => {
  const lane = { ...target, agent };
  const { act, app } = setup(lane);
  await openTerminal(app, lane);
  expect(act.mock.calls).toEqual([["/api/term/open", { lane: "one", provider: agent, session: "original", known: true, wt: "feature" }]]);
});

test.each([{ running: true }, { elsewhere: true }, { interface: "chat" }, { can_open_terminal: false }, { can_open_terminal: undefined }, { isolated: true, wt: undefined }])(
  "unavailable sessions cannot be started on the phone", (change) => expect(canOpen({ ...target, ...change })).toBe(false),
);

test("a changed checkout cannot be opened from the old view", async () => {
  const { app, act } = setup({ ...target, wt: "different" });
  await expect(openTerminal(app, target)).rejects.toThrow();
  expect(act).not.toHaveBeenCalled();
});

test("a late reply must not reconnect a replacement lane", async () => {
  const { app, store } = setup();
  const result = openTerminal(app, target);
  store.set({ open: { scope: "second" } as State["open"] });
  await expect(result).rejects.toThrow();
});

test("a poll that sees the fresh process register does not block its first watch", async () => {
  const fresh = { ...target, known: false };
  const { app, store, act } = setup(fresh);
  const result = openTerminal(app, fresh);
  const registered = { ...fresh, can_open_terminal: false };
  store.set({ projects: store.get().projects?.map((p) => ({ ...p, lanes: [registered] })) });
  await expect(result).resolves.toBeUndefined();
  await expect(openTerminal(app, fresh)).rejects.toThrow();
  expect(act).toHaveBeenCalledOnce();
});

test.each([{ session: "replacement" }, { wt: "other" }, { elsewhere: true }, { interface: "chat" }])(
  "a changed destination after launch cannot be watched", async (changed) => {
    const { app, store } = setup();
    const result = openTerminal(app, target);
    store.set({ projects: store.get().projects?.map((p) => ({ ...p, lanes: [{ ...target, ...changed }] })) });
    await expect(result).rejects.toThrow();
  });

test("older desktops get actionable guidance instead of another automatic launch", async () => {
  const { app, act } = setup();
  act.mockRejectedValueOnce(new Refused(404, ""));
  await expect(openTerminal(app, target)).rejects.toThrow(/Update Oya Factory/);
  expect(act).toHaveBeenCalledOnce();
});
