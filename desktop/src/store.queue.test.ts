// Drive the real delivery path with a synthetic chat journal, including replies that arrive out of order.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Lane } from "./store";

const mocks = vi.hoisted(() => ({ post: vi.fn(), open: vi.fn(), get: vi.fn() }));
vi.mock("./api", async (original) => ({ ...await original<typeof import("./api")>(), post: mocks.post, get: mocks.get }));
vi.mock("./streams", () => ({ open: mocks.open }));
vi.mock("./notify", () => ({ notify: vi.fn(), needsYou: vi.fn() }));
const ep = { port: 12345, token: "fixture" };
const command = "npm run typecheck && npm run lint && npm run test";
const sends = () => mocks.post.mock.calls.filter(([, path]) => path === "/api/chat/send").map(([, , body]) => body.prompt);

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  mocks.open.mockReturnValue({ close: vi.fn() });
  mocks.get.mockResolvedValue([]);
  mocks.post.mockResolvedValue({ accepted: true, running: true });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const stream = () => mocks.open.mock.calls.filter(([url]) => url.includes("/api/chat/events")).at(-1)!;
const caughtUp = (running: boolean) => stream()[2]([{ event: "caught-up", data: { running } }]);
const settle = () => vi.advanceTimersByTimeAsync(0);

async function chat() {
  const { useStore: store } = await import("./store");
  const lane: Lane = { id: "q", project: "/repo", title: "Queue", interface: "chat", agent: "codex", known: false, isolated: false, jobs: [], queued: [], conv: { turns: [] }, managed: true, running: true, loaded: true, pending: [], draft: "First" };
  store.setState({ lanes: { q: lane }, projects: { "/repo": { path: "/repo", name: "Repo", lanes: ["q"], endpoint: ep } }, order: ["/repo"], active: "q", prepare: async () => ({ ep }) });
  store.getState().load("q");
  await settle();
  let seq = 0;
  const emit = (event: string, data: unknown = null) => stream()[2]([{ event: "record", data: { seq: ++seq, event, data } }]);
  const gate = (status: string) => emit("fact", { kind: "turn.gate", turn: "t", command, status });
  const close = () => emit("turn", [{ op: "close", turn: "t", reason: "done" }]);
  emit("turn", [{ op: "open", turn: "t", prompt: "Change it" }]);
  caughtUp(true);
  return { store, emit, gate, close, lane: () => store.getState().lanes.q };
}

function deferredSteer() {
  let reply!: (result: { ok: boolean }) => void;
  mocks.post.mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
  return (ok: boolean) => reply({ ok });
}

it("keeps a declined steer ahead of later messages when idle wins the race", async () => {
  const { store, emit, lane } = await chat();
  const reply = deferredSteer();
  const first = store.getState().send("q", "First");
  store.getState().draft("q", "New draft");
  await store.getState().send("q", "Second");
  emit("idle");
  expect(sends()).toEqual([]);
  reply(false);
  await first;
  await settle();
  expect(sends()).toEqual(["First"]);
  expect(lane().draft).toBe("New draft");
  expect(lane().queued.map((m) => m.text)).toEqual(["Second"]);
  emit("idle");
  await settle();
  expect(sends()).toEqual(["First", "Second"]);
});

it("holds messages through a check verdict and drains once per confirmed idle", async () => {
  const { store, emit, gate, close, lane } = await chat();
  close();
  gate("running");
  const first = store.getState().send("q", "First");
  expect(lane().queued[0]?.text).toBe("First");
  await first;
  const shot = { name: "pic.png", path: ".keel/pic.png" }, file = { project: "/repo", path: "README.md" };
  await store.getState().send("q", "Second", [shot], undefined, [file]);
  gate("passed");
  expect(mocks.post).not.toHaveBeenCalled();
  emit("idle");
  emit("idle");
  await settle();
  expect(sends()).toEqual(["First"]);
  emit("idle");
  await settle();
  expect(sends()).toEqual(["First", "Second"]);
  expect(mocks.post.mock.calls.at(-1)?.[2]).toMatchObject({ attachments: [shot], references: [file] });
});

it("only a caught-up idle clears a missing check verdict and releases the queue after reconnect", async () => {
  const { store, gate, close, lane } = await chat();
  close();
  gate("running");
  await store.getState().send("q", "First");
  stream()[3]("retry");
  await vi.advanceTimersByTimeAsync(1500);
  expect(lane().disconnected).toBe(true);
  expect(sends()).toEqual([]);
  caughtUp(false);
  await settle();
  expect(lane().conv.turns.at(-1)?.gate?.status).toBe("unavailable");
  expect(sends()).toEqual(["First"]);
});

it("Stop recovers queued text and cancels a late steering fallback", async () => {
  const { store, emit, lane } = await chat();
  const reply = deferredSteer();
  const first = store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  await store.getState().stop("q");
  emit("idle");
  reply(false);
  await first;
  await settle();
  expect(lane()).toMatchObject({ queued: [], draft: "First\n\nSecond" });
  expect(sends()).toEqual([]);
});

it("Stop restores a tagged user's text without submitting it again", async () => {
  const { store, emit, lane } = await chat();
  store.getState().draft("q", "@pm review");
  await store.getState().send("q", "@pm review", [], "member instructions");
  await store.getState().stop("q");
  emit("idle");
  await settle();
  expect(lane()).toMatchObject({ queued: [], draft: "@pm review" });
  expect(sends()).toEqual([]);
});

it("keeps text recoverable without resending an unconfirmed steer", async () => {
  const { store, emit, lane } = await chat();
  mocks.post.mockRejectedValueOnce(new Error("Response lost"));
  await store.getState().send("q", "First");
  emit("idle");
  await settle();
  expect(sends()).toEqual([]);
  expect(lane().draft).toBe("First");
  expect(lane().error).toContain("confirm");
});

it("does not leave a lone steer queued if the rejection arrives after idle", async () => {
  const { store, emit, lane } = await chat();
  const reply = deferredSteer();
  const first = store.getState().send("q", "First");
  emit("idle");
  reply(false);
  await first;
  await settle();
  expect(sends()).toEqual(["First"]);
  expect(lane().queued).toEqual([]);
});

it("does not replay an accepted steer on a later idle notification", async () => {
  const { store, emit, lane } = await chat();
  const reply = deferredSteer();
  const first = store.getState().send("q", "First");
  emit("idle");
  reply(true);
  await first;
  await settle();
  expect(sends()).toEqual([]);
  expect(lane()).toMatchObject({ queued: [], draft: "", submitting: false });
});

it("keeps a rejected queued message ahead of the next one for explicit recovery", async () => {
  const { store, gate, close, emit, lane } = await chat();
  const { HttpError } = await import("./api");
  close();
  gate("running");
  await store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  mocks.post.mockRejectedValueOnce(new HttpError("Invalid request", 400));
  emit("idle");
  await settle();
  emit("idle");
  await settle();
  expect(sends()).toEqual(["First"]);
  expect(lane().queued).toMatchObject([{ text: "First", failed: true }, { text: "Second" }]);
  store.getState().removeQueued("q", lane().queued[0].id);
  await settle();
  expect(sends()).toEqual(["First", "Second"]);
});

it("preserves a queued submission receipt and does not release the next prompt on a lost response", async () => {
  const { store, close, emit, lane } = await chat();
  close();
  await store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  mocks.post.mockRejectedValueOnce(new Error("Dropped"));
  emit("idle");
  await settle();
  emit("idle");
  await settle();
  expect(sends()).toEqual(["First"]);
  expect(lane()).toMatchObject({ receipt: { prompt: "First" }, queued: [{ text: "Second" }] });
});

it("keeps the first message and its context if a busy checkout's new branch cannot be prepared", async () => {
  const { store, close, emit, lane } = await chat();
  close();
  store.setState({ lanes: { q: { ...lane(), known: true } }, prepare: async () => undefined });
  mocks.get.mockImplementation(async (_, path) => path === "/api/chat/busy" ? { busy: true } : []);
  const shot = { name: "pic.png", path: ".keel/pic.png" };
  await store.getState().send("q", "First", [shot], "member instructions");
  await store.getState().send("q", "Second");
  emit("idle");
  await settle();
  const continued = store.getState().lanes[store.getState().active!];
  expect(continued.title).toBe("Continued: Queue");
  expect(continued.queued).toMatchObject([
    { text: "First", failed: true, attachments: [shot], system: expect.stringContaining("member instructions") },
    { text: "Second" },
  ]);
  expect(lane().queued).toEqual([]);
  expect(sends()).toEqual([]);
  store.setState({ prepare: async () => ({ ep }) });
  store.getState().editQueued(continued.id, continued.queued[0].id);
  const retry = store.getState().lanes[continued.id];
  await store.getState().send(retry.id, retry.draft!, retry.attachments);
  expect(sends()).toEqual(["First"]);
  const sent = mocks.post.mock.calls.at(-1)?.[2];
  expect(sent.attachments).toEqual([shot]);
  expect(sent.system).toContain("Change it");
  expect(sent.system).not.toContain("member instructions");
  expect(store.getState().lanes[continued.id].queued).toMatchObject([{ text: "Second" }]);
  stream()[2]([{ event: "record", data: { seq: 1, event: "idle" } }]);
  caughtUp(false);
  await settle();
  expect(sends()).toEqual(["First", "Second"]);
  expect(mocks.post.mock.calls.at(-1)?.[2].system).toBeUndefined();
});

it.each(["writer check", "continued branch"])("preserves queue order across reload during %s", async (stage) => {
  const { store, close, emit, lane } = await chat();
  const branch = stage === "continued branch";
  close();
  store.setState({ lanes: { q: { ...lane(), known: true } }, prepare: () => new Promise(() => {}) });
  mocks.get.mockImplementation(async (_, path) => path !== "/api/chat/busy" ? [] : branch ? { busy: true } : new Promise(() => {}));
  await store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  emit("idle");
  await settle();
  const id = store.getState().active!;
  expect(id !== "q").toBe(branch);
  store.getState().draft(id, "Later");
  vi.resetModules();
  const { useStore: restored } = await import("./store");
  const next = restored.getState().lanes[id];
  expect(next.queued.map((m) => m.text)).toEqual(["First", "Second"]);
  expect(next.draft).toBe("Later");
  if (branch) expect(next.continuation).toContain("Change it");
  expect(sends()).toEqual([]);
});

it("retries a lost response on the same lane and checkout even if another writer arrived", async () => {
  const { store, lane, emit } = await chat();
  emit("idle");
  store.setState({ lanes: { q: { ...lane(), known: true } }, prepare: async () => ({ ep, wt: "original" }) });
  mocks.post.mockRejectedValueOnce(new Error("lost response"));
  await store.getState().send("q", "First");
  const id = lane().receipt!.id;
  mocks.get.mockResolvedValue({ busy: true });
  await store.getState().send("q", "First");
  await settle();
  expect(Object.keys(store.getState().lanes)).toEqual(["q"]);
  expect(mocks.post.mock.calls.at(-1)?.[2]).toMatchObject({ id, lane: "q", wt: "original" });
  expect(lane().receipt).toBeUndefined();
});

it("retains a declined receipt retry ahead of the rest of the queue", async () => {
  const { store, close, lane, emit } = await chat();
  const { HttpError } = await import("./api");
  close();
  await store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  mocks.post.mockRejectedValueOnce(new Error("lost response"));
  emit("idle");
  await settle();
  mocks.post.mockRejectedValueOnce(new HttpError("busy", 409));
  await store.getState().send("q", lane().receipt!.prompt);
  expect(lane().queued).toMatchObject([{ text: "First", failed: true }, { text: "Second" }]);
});

it("Stop during checkout preparation restores the queue and makes a late result inert", async () => {
  const { store, close, emit, lane } = await chat();
  let finish!: (ready: { ep: typeof ep }) => void;
  store.setState({ prepare: () => new Promise((resolve) => { finish = resolve; }) });
  close();
  await store.getState().send("q", "First");
  await store.getState().send("q", "Second");
  emit("idle");
  await settle();
  await store.getState().stop("q");
  finish({ ep });
  await settle();
  expect(sends()).toEqual([]);
  expect(lane()).toMatchObject({ running: false, draft: "First\n\nSecond", queued: [] });
});

it.each(["attachments", "references"] as const)("Stop returns %s once, without the generated review prompt", async (kind) => {
  const { store, lane, emit } = await chat();
  emit("idle");
  const attachments = kind === "attachments" ? [{ name: "pic.png", path: ".keel/pic.png" }] : [];
  const references = kind === "references" ? [{ project: "/repo", path: "docs.md" }] : [];
  const prompt = kind === "attachments" ? "Please review the attached files." : "Please review the referenced files.";
  let finish!: (ready: { ep: typeof ep }) => void;
  store.setState({ lanes: { q: { ...lane(), draft: "", attachments, references } }, prepare: () => new Promise((resolve) => { finish = resolve; }) });
  const sending = store.getState().send("q", prompt, attachments, undefined, references);
  await settle();
  await store.getState().stop("q");
  finish({ ep });
  await sending;
  expect(lane()).toMatchObject({ draft: "", attachments, references, queued: [] });
  expect(sends()).toEqual([]);
});

it("Stop recovers the queue without a daemon address and leaves nothing to send on reconnect", async () => {
  const { store, close, lane } = await chat();
  close();
  await store.getState().send("q", "First");
  stream()[3]("network");
  await store.getState().stop("q");
  expect(lane()).toMatchObject({ draft: "First", queued: [] });
  store.setState({ projects: { "/repo": { ...store.getState().projects["/repo"], endpoint: ep } } });
  await vi.advanceTimersByTimeAsync(1500);
  caughtUp(false);
  await settle();
  expect(sends()).toEqual([]);
});
