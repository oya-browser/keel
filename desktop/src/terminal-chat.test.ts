// Exercise the store and its real terminal registrations, with a synthetic agent and no daemon.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TERMINAL_EXIT_MS, EXIT_INTERRUPT_MS } from "./chat-constants";
import type { Lane } from "./store";

const ep = { port: 1421, token: "fixture" };
const load = vi.fn();

async function terminal(over: Partial<Lane> = {}) {
  const { useStore } = await import("./store");
  const { register } = await import("./typers");
  const initial: Lane = {
    id: "one", project: "/repo", title: "Build", interface: "terminal", agent: "claude", session: "session",
    known: true, isolated: true, wt: "topic", jobs: [], queued: [], conv: { turns: [] },
    running: true, transcriptOpen: true, loaded: true, pending: [], draft: "keep this", ...over,
  };
  const state = useStore.getState, lane = () => state().lanes.one;
  const update = (patch: Partial<Lane>) => useStore.setState({ lanes: { one: { ...lane(), ...patch } } });
  useStore.setState({ active: "one", order: ["/repo"], lanes: { one: initial }, load,
    projects: { "/repo": { path: "/repo", name: "Repo", lanes: ["one"], endpoint: ep } } });
  const write = vi.fn(), force = vi.fn(() => true);
  const close = register("one", write, { force, visible: false });
  const confirm = () => state().confirmChatSwitch(state().chatSwitch!);
  const request = () => state().switchInterface("one", "chat");
  await request();
  return { close, write, force, state, lane, confirm, request, update, register, useStore };
}

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("leaves a running terminal untouched on cancel", async () => {
  const { state, lane, close, write, force } = await terminal();
  expect(state().chatSwitch).toMatchObject({ step: "confirm", fresh: false });
  state().cancelChatSwitch();
  expect(state().chatSwitch).toBeUndefined();
  expect(lane()).toMatchObject({ running: true, interface: "terminal" });
  expect(write).not.toHaveBeenCalled(); expect(force).not.toHaveBeenCalled(); close();
});

it("requires a second decision after timeout and waits for that exact PTY to exit", async () => {
  const { state, lane, close, force, confirm, write, request } = await terminal();
  const exit = confirm();
  await request(); await confirm();
  await vi.advanceTimersByTimeAsync(TERMINAL_EXIT_MS); await exit;
  expect(write.mock.calls).toEqual([["\x03"], ["\x03"]]);
  expect(force).not.toHaveBeenCalled();
  expect(state().chatSwitch?.step).toBe("force");
  const forced = confirm();
  expect(force).toHaveBeenCalledOnce(); expect(lane().interface).toBe("terminal");
  close(); await forced;
  expect(lane()).toMatchObject({ interface: "chat", running: false, transcriptOpen: false, pending: [],
    agent: "claude", session: "session", wt: "topic", draft: "keep this" });
  expect(JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]).lanes[0].interface).toBe("chat");
  expect(load).toHaveBeenCalledOnce();
});

it("persists reports through force and cancel until a new terminal actually accepts them", async () => {
  const { state, lane, close, confirm, force, write, register } = await terminal({ running: false, transcriptOpen: false });
  const saved = () => JSON.parse(vi.mocked(localStorage.setItem).mock.calls.at(-1)![1]).lanes[0].queued;
  const exit = confirm();
  await vi.advanceTimersByTimeAsync(TERMINAL_EXIT_MS); await exit;
  await state().send("one", "Job report");
  expect(saved()).toMatchObject([{ text: "Job report" }]);
  const forced = confirm();
  expect(force).toHaveBeenCalledOnce();
  state().cancelChatSwitch(); await forced;
  state().connected("one");
  expect(write.mock.calls).toEqual([["\x03"], ["\x03"]]);
  expect(lane().queued).toEqual(saved());
  expect(lane().queued).toHaveLength(1);
  close();
  const next = vi.fn(), release = register("one", next);
  state().connected("one");
  expect(next.mock.calls).toEqual([["\x1b[200~Job report\x1b[201~\r"]]);
  expect(saved()).toEqual([]); release();
});

it("stops waiting and cancels the second interrupt on dismissal", async () => {
  const { state, lane, close, write, confirm } = await terminal();
  const exit = confirm();
  state().cancelChatSwitch();
  await vi.advanceTimersByTimeAsync(TERMINAL_EXIT_MS); close(); await exit;
  expect(write).toHaveBeenCalledOnce(); expect(lane().interface).toBe("terminal");
  expect(state().chatSwitch).toBeUndefined(); expect(load).not.toHaveBeenCalled();
});

it("keeps a real session discovered while asking for a fresh Chat", async () => {
  const { state, lane, close, confirm, update } = await terminal({ agent: "codex", known: false });
  expect(state().chatSwitch?.fresh).toBe(true);
  update({ session: "discovered", known: true });
  const exit = confirm(); close(); await exit;
  expect(lane()).toMatchObject({ session: "discovered", known: true, interface: "chat" });
});

it.each([{ receipt: { id: "unconfirmed" } }, { submitting: true }, { elsewhere: true }])("blocks an unsafe request %j", async (over) => {
  const { state, confirm, close, write } = await terminal(over as Partial<Lane>);
  await confirm();
  expect(state().chatSwitch?.step).toBe("blocked"); expect(write).not.toHaveBeenCalled(); close();
});

it.each([{ session: "other" }, { wt: "changed" }, { agent: "codex" }, { submitting: true }, { elsewhere: true }])("rechecks ownership before a second interrupt %j", async (patch) => {
  const { state, lane, confirm, update, close, write } = await terminal();
  const exit = confirm(); update(patch as Partial<Lane>);
  await vi.advanceTimersByTimeAsync(EXIT_INTERRUPT_MS); await exit;
  expect(write).toHaveBeenCalledOnce(); expect(state().chatSwitch?.step).toBe("failed");
  expect(lane().interface).toBe("terminal"); close();
});

it("cannot force a new registration under a timed-out prompt", async () => {
  const { state, lane, confirm, register, force } = await terminal();
  const exit = confirm();
  await vi.advanceTimersByTimeAsync(TERMINAL_EXIT_MS); await exit;
  const other = vi.fn(() => true), release = register("one", vi.fn(), { force: other });
  await confirm();
  expect(state().chatSwitch?.step).toBe("failed");
  expect(force).not.toHaveBeenCalled(); expect(other).not.toHaveBeenCalled();
  expect(lane().interface).toBe("terminal"); release();
});

it("does not commit on a stale endpoint even after a clean close", async () => {
  const { state, lane, confirm, useStore, close } = await terminal();
  const exit = confirm(); close();
  useStore.setState({ projects: { "/repo": { ...state().projects["/repo"], endpoint: { ...ep } } } });
  await exit;
  expect(lane().interface).toBe("terminal"); expect(state().chatSwitch?.step).toBe("failed");
});

it("requires new confirmation on retry after an unconfirmed force close", async () => {
  const { state, lane, force, confirm, close } = await terminal();
  for (const step of ["force", "failed"]) {
    const exit = confirm();
    await vi.advanceTimersByTimeAsync(TERMINAL_EXIT_MS); await exit;
    expect(state().chatSwitch?.step).toBe(step);
  }
  await confirm();
  expect(state().chatSwitch?.step).toBe("confirm");
  expect(force).toHaveBeenCalledOnce(); expect(lane().interface).toBe("terminal"); close();
});

it("preserves a queued message until Chat can replay the conversation", async () => {
  const queued = [{ id: "q", text: "Next", attachments: [] }];
  const { state, lane, close, write, confirm } = await terminal({ queued });
  const exit = confirm(); state().connected("one");
  close(); await exit; state().connected("one");
  expect(write.mock.calls).toEqual([["\x03"]]); expect(lane().queued).toEqual(queued);
});

it("resumes an idle terminal's first queued message when it connected during a canceled prompt", async () => {
  const queued = [{ id: "queued", text: "Hello", attachments: [] }];
  const { state, request, close, lane, register } = await terminal({ known: false, running: false, transcriptOpen: false, queued });
  state().cancelChatSwitch(); close();
  await request();
  const write = vi.fn(), release = register("one", write);
  state().connected("one");
  expect(write).not.toHaveBeenCalled();
  state().cancelChatSwitch();
  expect(write.mock.calls).toEqual([["\x1b[200~Hello\x1b[201~\r"]]);
  expect(lane().queued).toEqual([]); release();
});

it("does not transfer deferred input to a different terminal on cancel", async () => {
  const queued = [{ id: "queued", text: "Hello", attachments: [] }];
  const { state, lane, register } = await terminal({ running: false, transcriptOpen: false, queued });
  state().connected("one");
  const write = vi.fn(), release = register("one", write);
  state().cancelChatSwitch();
  expect(write).not.toHaveBeenCalled(); expect(lane().queued).toEqual(queued); release();
});

it("allows a Claude History lane to enter Chat once its external owner is confirmed gone", async () => {
  const { state, useStore, lane, update, request, close } = await terminal();
  state().cancelChatSwitch(); close();
  update({ elsewhere: true, running: false, transcriptOpen: false });
  const session = { id: "session", provider: "claude" as const, messages: 1, live: true, busy: false };
  for (const live of [true, false]) {
    useStore.setState({ projects: { "/repo": { ...state().projects["/repo"], sessions: [{ ...session, live }] } } });
    await request();
    if (live) {
      expect(state().chatSwitch?.step).toBe("blocked");
      state().cancelChatSwitch();
    }
  }
  expect(lane()).toMatchObject({ interface: "chat", elsewhere: false, known: true, session: "session" });
  expect(load).toHaveBeenCalledOnce();
});
