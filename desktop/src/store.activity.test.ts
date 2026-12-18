// Recreate a reconnect while a background command exits, without touching a real terminal.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Job, Lane } from "./store";
import { activity, working } from "./activity";

const mock = vi.hoisted(() => ({ open: vi.fn(), get: vi.fn(), post: vi.fn(), invoke: vi.fn() }));
vi.mock("./streams", () => ({ open: mock.open }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), get: mock.get, post: mock.post }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mock.invoke }));
const endpoint = { port: 12345, token: "fixture" };
const job: Job = { id: "m", lane: "a", command: "test", dir: "/repo", started: 1, log: [], reported: false };
const shells = (count: number) => ({ event: "shells", data: { count } });
const caughtUp = { event: "caught-up", data: "1" };
const stream = (route = "session/tail") => mock.open.mock.calls.filter(([url]) => url.includes("/api/" + route)).at(-1)!;

beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); vi.useFakeTimers();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  mock.open.mockImplementation(() => ({ close: vi.fn() }));
  mock.get.mockResolvedValue([]);
  mock.post.mockResolvedValue(true);
  mock.invoke.mockResolvedValue(endpoint);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function fixture(agent: Lane["agent"] = "codex") {
  const { useStore: store } = await import("./store");
  const lane: Lane = { id: "a", project: "/repo", title: "Test", interface: "terminal", agent, session: "s", known: true, isolated: false, jobs: [], queued: [], conv: { turns: [] }, running: false, loaded: true, pending: [] };
  store.setState({ lanes: { a: lane }, projects: { "/repo": { path: "/repo", name: "Repo", lanes: ["a"] } }, order: ["/repo"], active: "a" });
  store.getState().load("a");
  await vi.advanceTimersByTimeAsync(0);
  return { store, current: () => store.getState().lanes.a };
}

it.each([0, 2])("reconciles a previously live shell with a fresh stream reporting %i", async (count) => {
  const { current } = await fixture();
  const initial = stream();
  initial[2]([shells(1), caughtUp]);
  expect(activity(current()).label).toBe("1 background command running");
  initial[3]();
  expect(activity(current()).tone).toBe("idle");
  expect(working(current())).toBe(true);
  await vi.advanceTimersByTimeAsync(2000);
  const retry = stream();
  expect(retry).not.toBe(initial);
  if (count) retry[2]([shells(count)]);
  retry[2]([caughtUp]);
  initial[2]([shells(3)]);
  expect(current().shells).toBe(count);
  expect(working(current())).toBe(count > 0);
  retry[2]([{ event: "ended", data: "gone" }]);
  expect(activity(current()).tone).toBe("idle");
});

it("retires the terminal count when the lane changes to chat", async () => {
  const { current, store } = await fixture();
  const tail = stream();
  tail[2]([shells(1), caughtUp]);
  await store.getState().switchInterface("a", "chat");
  tail[2]([shells(2)]);
  expect(current().interface).toBe("chat");
  expect(working(current())).toBe(false);
});

it("a confirmed Claude process exit clears the shell count", async () => {
  const { current } = await fixture("claude");
  stream()[2]([shells(1), caughtUp]);
  stream("events")[2]([{ event: "sessions", data: { data: [{ id: "s", provider: "claude", live: false, busy: false, messages: 1 }] } }]);
  expect(activity(current()).tone).toBe("idle");
});

it("prevents an older running monitor read from undoing completion or reporting twice", async () => {
  const { current, store } = await fixture();
  const send = vi.fn().mockResolvedValue(true);
  store.setState({ send });
  mock.post.mockResolvedValue(true);
  let reply!: (jobs: Job[]) => void;
  mock.get.mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
  const older = store.getState().refreshJobs("a");
  mock.get.mockResolvedValueOnce([{ ...job, finished: 2 }]);
  await store.getState().refreshJobs("a");
  reply([job]);
  await older;
  expect(current().jobs[0].finished).toBe(2);
  expect(activity(current()).tone).toBe("idle");
  expect(send).toHaveBeenCalledOnce();
});

it("a dropped project stream hides unconfirmed monitor activity until a fresh read", async () => {
  const { current, store } = await fixture();
  mock.get.mockResolvedValueOnce([job]);
  await store.getState().refreshJobs("a");
  expect(activity(current()).tone).toBe("live");
  stream("events")[3]();
  expect(activity(current()).tone).toBe("idle");
  expect(working(current())).toBe(true);
  await store.getState().refreshJobs("a");
  expect(working(current())).toBe(false);
});

it("a failed final job read retries until confirmed and releases the update hold once", async () => {
  const { current, store } = await fixture();
  const send = vi.fn().mockResolvedValue(true);
  store.setState({ send });
  mock.get.mockImplementation(async (_, route) => route === "/api/monitors" ? [job] : []);
  await store.getState().refreshJobs("a");
  let attempts = 0;
  mock.get.mockImplementation(async (_, route) => {
    if (route !== "/api/monitors") return [];
    if (++attempts <= 2) throw new Error("temporarily offline");
    return [{ ...job, finished: 2 }];
  });
  await store.getState().refreshJobs("a");
  expect(activity(current()).tone).toBe("idle");
  expect(working(current())).toBe(true);
  await vi.advanceTimersByTimeAsync(1500);
  expect(attempts).toBe(2);
  await vi.advanceTimersByTimeAsync(3000);
  expect(working(current())).toBe(false);
  await vi.advanceTimersByTimeAsync(30000);
  expect(attempts).toBe(3);
  expect(send).toHaveBeenCalledOnce();
});
