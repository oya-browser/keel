// Only a paired, current terminal may request recovery. No input accompanies an open.
import { isValidElement, toChildArray, type ComponentChildren, type VNode } from "preact";
import { expect, test, vi } from "vitest";
import { Refused } from "../src/api";
import type { Controller, LaneInfo, State } from "../src/controller";
import { canOpen, openTerminal, TerminalRecovery } from "../src/terminal-recovery";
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

type ElementProps = { children?: ComponentChildren; disabled?: boolean; onClick?(): void };

/** Inspect the rendered labels and handlers without mounting a terminal or a browser. */
function elements(node: VNode): VNode<ElementProps>[] {
  return toChildArray((node.props as ElementProps).children).filter(
    (child): child is VNode<ElementProps> => isValidElement(child),
  );
}

function recovery(lane: LaneInfo, overrides: Partial<Parameters<typeof TerminalRecovery>[0]> = {}) {
  const props = { lane, online: true, state: "missing" as const, previous: false, why: "", pending: false,
    view: vi.fn(), launch: vi.fn(), reconnect: vi.fn(), ...overrides };
  const [copy, actions] = elements(TerminalRecovery(props));
  const buttons = actions ? elements(actions).map((button) => button.props) : [];
  const help = elements(copy).find((element) => element.type === "p")?.props.children;
  return { ...props, help, labels: buttons.map((button) => button.children), primary: buttons.at(-1) };
}

test.each(["claude", "codex"])("%s recovery follows desktop capabilities without launching on reconnect", (agent) => {
  const lane = { ...target, agent };
  const old = recovery({ ...lane, can_open_terminal: undefined });
  expect(old.help).toMatch(/0\.4\.155 or later/);
  expect(old.labels).toEqual(["View history", "Reconnect"]);
  old.primary?.onClick?.();
  expect(old.reconnect).toHaveBeenCalledOnce();
  expect(old.launch).not.toHaveBeenCalled();

  const blocked = recovery({ ...lane, can_open_terminal: false });
  expect(blocked.help).toBe("Open this lane on your computer, then reconnect.");
  expect(blocked.labels).toEqual(["View history", "Reconnect"]);

  const upgraded = recovery(lane);
  expect(upgraded.help).toMatch(/resume/);
  expect(upgraded.labels).toEqual(["View history", "Open terminal"]);
  expect(upgraded.launch).not.toHaveBeenCalled();
  upgraded.primary?.onClick?.();
  expect(upgraded.launch).toHaveBeenCalledOnce();
});

test.each(["claude", "codex"])("a new %s session offers one start and no empty history", (agent) => {
  const fresh = recovery({ ...target, agent, known: false }, { state: "ended", pending: true });
  expect(fresh.help).toMatch(/start this session/);
  expect(fresh.labels).toEqual(["Open terminal"]);
  expect(fresh.primary?.disabled).toBe(true);
});

test("a malformed capability cannot enable launch or imply a desktop upgrade", () => {
  const invalid = recovery({ ...target, can_open_terminal: JSON.parse('"false"') });
  expect(invalid.labels).toEqual(["View history", "Reconnect"]);
  expect(invalid.help).toBe("Open this lane on your computer, then reconnect.");
});

test.each(["missing", "ended"] as const)("only a confirmed online %s terminal suggests an upgrade", (state) => {
  const old = { ...target, can_open_terminal: undefined };
  expect(recovery(old, { state, previous: true }).help).toMatch(/0\.4\.155 or later/);
  expect(recovery(old, { state, online: false, why: "Offline" }).help).toBe("Offline");
  expect(recovery(old, { state: "closed", why: "Disconnected" }).help).toBe("Disconnected");
  expect(recovery(old, { state: "opening" }).labels).toEqual([]);
});
