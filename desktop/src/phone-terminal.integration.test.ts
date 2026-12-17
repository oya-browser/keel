// Run the actual desktop event handler with a stub daemon and ephemeral layout.
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Lane } from "./store";

const mocks = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn(), open: vi.fn(), invoke: vi.fn(), needsYou: vi.fn() }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), post: mocks.post, get: mocks.get }));
vi.mock("./streams", () => ({ open: mocks.open }));
vi.mock("./notify", () => ({ notify: vi.fn(), needsYou: mocks.needsYou }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
const ep = { port: 12345, token: "fixture" };

async function fixture() {
  const { useStore } = await import("./store");
  const lane: Lane = { id: "test", project: "/repo", title: "Test", interface: "chat", agent: "claude", known: false, isolated: false, jobs: [], queued: [], conv: { turns: [] }, running: false, loaded: true, pending: [], draft: "Hello" };
  useStore.setState({ lanes: { test: lane }, projects: { "/repo": { path: "/repo", name: "Repo", lanes: ["test"], endpoint: ep } }, order: ["/repo"], active: "test", prepare: async () => ({ ep }) });
  return useStore;
}

beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks(); vi.useFakeTimers();
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  mocks.open.mockReturnValue({ close: vi.fn() });
  mocks.get.mockResolvedValue([]);
  mocks.invoke.mockResolvedValue(ep);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// A restore is never a selection or a send. Events are delivered by the project's normal stream.
it.each(["claude", "codex"] as const)("opens an idle %s terminal in the background only once", async (provider) => {
  const store = await fixture();
  const lane = { ...store.getState().lanes.test, agent: provider, id: "term", interface: "terminal" as const, session: "first", known: true };
  store.setState((s) => ({ lanes: { ...s.lanes, term: lane }, projects: { "/repo": { ...s.projects["/repo"], lanes: ["test", "term"], endpoint: undefined } } }));
  store.getState().load("test");
  await vi.waitFor(() => expect(mocks.open.mock.calls.some(([u]) => u.includes("/api/events"))).toBe(true));
  const receive = mocks.open.mock.calls.find(([u]) => u.includes("/api/events"))![2];
  const open = (session: string) => receive([{ event: "terminal.open", data: { data: {
    target: { lane: "term", provider, known: true, session, wt: null }, expires: Date.now() + 8000,
  } } }]);
  open("stale");
  expect(store.getState().opened).not.toContain("term");
  open("first");
  const request = store.getState().lanes.term.phoneOpen;
  expect(request?.target.session).toBe("first");
  open("first");
  expect(store.getState().lanes.term.phoneOpen).toBe(request);
  expect(store.getState().opened.filter((id) => id === "term")).toHaveLength(1);
  expect(store.getState().active).toBe("test");
  expect(mocks.post.mock.calls.some(([, path]) => /\/(?:chat|term)\/send/.test(path))).toBe(false);
});
