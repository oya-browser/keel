// A paired computer whose journal, requests and wake-ups can be advanced independently.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { start, type Controller } from "../src/controller";
import { save } from "../src/link";
import { PhoneStorage } from "./storage";
import { utf8 } from "../src/bytes";
import { type Pending } from "../src/fold";

let app: Controller;
beforeEach(() => vi.useFakeTimers());
afterEach(() => { app.close(); vi.useRealTimers(); });

function stalled(signal: AbortSignal) {
  return new Promise<Response>((_, fail) => signal.addEventListener("abort", () => fail(signal.reason)));
}
type Write = { id: string; prompt: string; lane: string };

function fixture(storage?: Storage, deviceId = "phone", token = "fixture") {
  const posts: Write[] = [];
  const requests: string[] = [];
  const reads: { path: string; signal: AbortSignal }[] = [];
  const lanes = [{ id: "main", agent: "codex", interface: "chat" }, { id: "other", agent: "agent-b", interface: "chat" }];
  let journal: ReadableStreamDefaultController<Uint8Array>;
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  let events: ReadableStreamDefaultController<Uint8Array>;
  let uuid = 0;
  const desk = {
    cards: [] as Pending[],
    readCards: vi.fn<(signal: AbortSignal) => Promise<Response>>(),
    readLanes: vi.fn<() => Promise<Response>>(),
    missing: false,
    revoked: false,
    failListing: false,
    stallRead: false,
    stallSend: false,
    upload: vi.fn<() => Promise<Response>>(),
    terminal: vi.fn<() => Promise<Response>>(),
    control: vi.fn<(signal: AbortSignal, body: unknown) => Promise<Response>>(),
    answer: async (_signal: AbortSignal) => Response.json({ ok: true }),
  };
  const ask: typeof fetch = async (input, init) => {
    const path = String(input);
    requests.push(path);
    const signal = init!.signal!;
    if (desk.revoked) return new Response("Removed", { status: 401 });
    if (desk.failListing && path.endsWith("/projects")) return new Response("offline", { status: 502 });
    if (path.endsWith("/projects")) return Response.json(["p", "q"].map((id) => ({ id, name: id })));
    if (path.endsWith("/lanes/open")) return Response.json({ lane: "fresh" });
    if (path.endsWith("/lanes")) return desk.readLanes() ?? Response.json(lanes);
    if (path.includes("/chat/events") || path.includes("/session/tail")) {
      reads.push({ path, signal });
      if (desk.missing) return new Response("Gone", { status: 404 });
      if (desk.stallRead) return stalled(signal);
      return new Response(new ReadableStream({ start(c) { journal = c; streams.push(c); } }));
    }
    if (path.endsWith("/events")) return new Response(new ReadableStream({ start(c) {
      events = c;
      c.enqueue(utf8("event: connected\ndata: {}\n\n"));
    } }));
    if (path.includes("/approve/open?")) return desk.readCards(signal) ?? Response.json(desk.cards);
    if (path.includes("/approve/open")) return Response.json(desk.cards);
    if (path.endsWith("/answer")) return desk.answer(signal);
    if (path.includes("/api/attach?")) return desk.upload();
    if (path.endsWith("/chat/control")) return desk.control(signal, JSON.parse(new TextDecoder().decode(init!.body as Uint8Array)));
    if (path.endsWith("/send")) {
      const sent = JSON.parse(new TextDecoder().decode(init!.body as Uint8Array));
      posts.push(sent);
      if (desk.stallSend) return stalled(signal);
      if (path.endsWith("/term/send")) return desk.terminal() ?? Response.json({ ok: true });
      return Response.json({ id: sent.id, running: true });
    }
    return Response.json([]);
  };
  const paired = { direct: true, deviceId, token, confirmed: true, r: "", k: "", name: "test" };
  if (storage) save(storage, paired);
  app = start(paired, {
    ask, storage, dial() { throw Error("unexpected relay"); }, keep(next) { if (storage) save(storage, next); },
    deviceName: "test", uuid: () => String(++uuid),
  });
  function emit(event: string, data: unknown) {
    journal.enqueue(utf8(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  }
  const record = (seq: number, event: string, data: unknown = null) => emit("record", { seq, event, data });
  const caught = async (running = false) => {
    emit("caught-up", { running });
    await vi.advanceTimersByTimeAsync(20);
  };
  const open = async (running = false, project = "p") => {
    await app.refresh();
    app.open(project, "main");
    await caught(running);
  };
  const pending = () => events.enqueue(utf8("event: pending\ndata: {}\n\n"));
  const projectEvent = (event: string, wt?: string) => events.enqueue(utf8(`event: ${event}\ndata: ${JSON.stringify({ wt })}\n\n`));
  return { requests, streams, projectEvent, drop: () => journal.error(new Error("offline")), desk, posts, lanes, reads, record, emit, caught, open, pending, state: () => app.store.get().open! };
}

test("an unlisted notification cannot construct a request while the project list is loading", async () => {
  const { reads, state } = fixture();
  app.open("p", "unknown");
  await vi.advanceTimersByTimeAsync(1);
  expect(state().readState).toBe("unavailable");
  expect(reads).toHaveLength(0);
  expect(await app.send("no")).toBe(false);
});

test("404 is actionable immediately and a manual retry refreshes the project", async () => {
  const { reads, desk, state, caught } = fixture();
  desk.missing = true;
  app.open("p", "main");
  await vi.advanceTimersByTimeAsync(1);
  expect(state().readState).toBe("unavailable");
  expect(await app.send("no")).toBe(false);
  desk.missing = false;
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  expect(reads).toHaveLength(2);
  expect(state().readState).toBe("live");
});

test("a replay stays hidden until catch-up but its partial progress survives a timeout and resume", async () => {
  const { reads, record, state, caught } = fixture();
  await app.refresh();
  app.open("p", "main");
  const turn = [{ op: "open", turn: "t1", prompt: "history" }];
  record(1, "turn", turn);
  await vi.advanceTimersByTimeAsync(20);
  expect(state().view.conv.turns).toHaveLength(0);
  expect(state().view.loaded).toBe(false);
  await vi.advanceTimersByTimeAsync(9980);
  expect(state().view.conv.turns[0].prompt).toBe("history");
  expect(state().readState).toBe("failed");
  expect(reads[0].signal.aborted).toBe(true);
  app.retry();
  expect(reads[1].path).toContain("after=1");
  record(1, "turn", turn);
  await caught();
  expect(state().readState).toBe("live");
  expect(state().view.conv.turns).toHaveLength(1);
});

test("switching lanes aborts stale headers and wake replaces just the current stream", async () => {
  const { desk, reads, state, caught } = fixture();
  await app.refresh();
  desk.stallRead = true;
  app.open("p", "main");
  desk.stallRead = false;
  app.open("p", "other");
  await caught();
  app.retry();
  await caught();
  await vi.advanceTimersByTimeAsync(12_000);
  expect(reads.map((r) => r.signal.aborted)).toEqual([true, true, false]);
  expect(state().lane).toBe("other");
  expect(state().readState).toBe("live");
});

test("the same lane ID in another project cannot inherit a queued message", async () => {
  const { open, posts, state } = fixture();
  await open(true);
  const scope = state().scope;
  await app.send("first");
  await open(false, "q");
  expect(state().scope).not.toBe(scope);
  expect(state().queued).toEqual([]);
  expect(posts).toHaveLength(0);
  await open();
  expect(posts.map((p) => p.prompt)).toEqual(["first"]);
});

test("same-frame acceptance and idle release the next queued message exactly once", async () => {
  const { open, posts, state, record } = fixture();
  await open(true);
  await app.send("first");
  await app.send("second");
  record(1, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(posts.map((p) => p.prompt)).toEqual(["first"]);
  record(2, "accepted", { id: posts[0].id });
  record(3, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(posts.map((p) => p.prompt)).toEqual(["first", "second"]);
  expect(state().queued).toHaveLength(0);
});

test("a send that loses its receipt returns control in ten seconds and only identical retries reuse it", async () => {
  const { open, desk, posts, state } = fixture();
  await open();
  desk.stallSend = true;
  const first = app.send("test");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state().sending).toBe(false);
  expect(await first).toBe(false);
  expect(posts).toHaveLength(1);
  app.retryQueued(state().queued[0].id);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state().queued[0].failed).toBe(true);
  expect(posts[1]).toEqual(posts[0]);
  desk.stallSend = false;
  app.unqueue(state().queued[0].id);
  expect(await app.send("edited")).toBe(true);
  expect(posts[2].id).not.toBe(posts[0].id);
});

test("a journal receipt settles a stalled POST even when the turn finishes in one paint", async () => {
  const { open, desk, posts, record, state } = fixture();
  await open();
  desk.stallSend = true;
  const sent = app.send("test");
  record(1, "accepted", { id: posts[0].id });
  record(2, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(await sent).toBe(true);
  expect(state().sending).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state().failed).toBeUndefined();
  expect(posts).toHaveLength(1);
});

test("a late queued receipt clears the failure and allows the next prompt through", async () => {
  const { open, desk, posts, record, state } = fixture();
  await open(true);
  await app.send("one");
  await app.send("two");
  desk.stallSend = true;
  record(1, "idle");
  await vi.advanceTimersByTimeAsync(10_020);
  expect(state().queued[0].failed).toBe(true);
  desk.stallSend = false;
  record(2, "accepted", { id: posts[0].id });
  record(3, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(state().failed).toBeUndefined();
  expect(posts.map((p) => p.prompt)).toEqual(["one", "two"]);
});

const plan: Pending = { id: "plan", lane: "main", tool: "ExitPlanMode", input: {}, command: "", session_id: "s" };
test("a missing or declined approval receipt cannot trigger a build", async () => {
  const { open, desk } = fixture();
  await open();
  desk.answer = async () => Response.json({ ok: false });
  expect(await app.answer(plan, "allow")).toBe(false);
  desk.answer = stalled;
  const waiting = app.answer(plan, "allow");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await waiting).toBe(false);
});

test("a successful approval arriving after navigation cannot build in the new project", async () => {
  const { open } = fixture();
  await open();
  const waiting = app.answer(plan, "allow");
  app.open("q", "main");
  expect(await waiting).toBe(false);
});

test.each([0, 1])("a changed agent allows confirmation at the head only, trying index %i", async (index) => {
  const { open, lanes, state, caught, posts } = fixture();
  await open(true);
  await app.send("one");
  await app.send("two");
  lanes[0].agent = "other";
  await app.refresh();
  expect(state().readState).toBe("unavailable");
  expect(await app.send("never")).toBe(false);
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  expect(state().queued[0].failed).toBe(true);
  expect(posts).toHaveLength(0);
  app.retryQueued(state().queued[index].id);
  expect(state().queued.map((q) => q.failed)).toEqual([index !== 0, true]);
  expect(posts.map((p) => p.prompt)).toEqual(index === 0 ? ["one"] : []);
});

test("discarding a pending receipt on a destination change cannot confirm a stalled send", async () => {
  const { open, lanes, state, desk } = fixture();
  await open();
  desk.stallSend = true;
  const sent = app.send("manual");
  lanes[0].agent = "other";
  await open();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await sent).toBe(false);
  expect(state().failed).toContain("unconfirmed");
});

test("a stalled queue item survives a checkout change and timeout", async () => {
  const { open, lanes, state, desk, record } = fixture();
  await open(true);
  await app.send("keep me");
  desk.stallSend = true;
  record(1, "idle");
  await vi.advanceTimersByTimeAsync(20);
  Object.assign(lanes[0], { wt: "new-checkout" });
  await open();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(state().queued).toMatchObject([{ text: "keep me", failed: true }]);
});

test("a notification arriving during refresh can open a newly listed lane", async () => {
  const { lanes, state, reads, caught } = fixture();
  await app.refresh();
  lanes.push({ ...lanes[0], id: "new" });
  const pending = app.refresh();
  app.open("p", "new");
  await pending;
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toHaveLength(1);
  expect(reads[0].path).toContain("lane=new");
  await caught();
  expect(state().readState).toBe("live");
});

test("an answer refreshes the remaining cards even when a new pending event races its receipt", async () => {
  const { open, desk, state, pending } = fixture();
  desk.cards = [plan];
  await open();
  expect(state().cards).toEqual([plan]);
  const second = { ...plan, id: "second" };
  let finishAnswer!: (response: Response) => void;
  let finishRead!: (response: Response) => void;
  desk.answer = () => new Promise((resolve) => { finishAnswer = resolve; });
  const answer = app.answer(plan, "allow");
  desk.readCards.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  pending();
  await vi.advanceTimersByTimeAsync(0);
  desk.cards = [second];
  finishAnswer(Response.json({ ok: true }));
  expect(await answer).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(state().cards).toEqual([second]);
  finishRead(Response.json([plan, second]));
  await vi.advanceTimersByTimeAsync(0);
  expect(state().cards).toEqual([second]);
});

test.each(["wake", "reopen"])("%s cannot send queued work before checking the destination", async (how) => {
  const { open, lanes, state, caught, posts, desk } = fixture();
  await open(true);
  await app.send("keep here");
  let deliver!: (response: Response) => void;
  desk.readLanes.mockImplementationOnce(() => new Promise((resolve) => { deliver = resolve; }));
  if (how === "wake") app.retry();
  else { app.leave(); app.open("p", "main"); }
  await caught();
  expect(posts).toHaveLength(0);
  Object.assign(lanes[0], { wt: "other" });
  deliver(Response.json(lanes));
  await vi.advanceTimersByTimeAsync(0);
  expect(posts).toHaveLength(0);
  expect(state().readState).toBe("unavailable");
  expect(state().queued[0].text).toBe("keep here");
});

test("a failed lane poll leaves the queue held until the same destination is verified", async () => {
  const { open, desk, posts, caught } = fixture();
  await open(true);
  await app.send("one");
  desk.readLanes.mockImplementation(async () => new Response("offline", { status: 502 }));
  app.retry();
  await caught();
  expect(posts).toHaveLength(0);
  desk.readLanes.mockReset();
  await app.refresh();
  expect(posts.map((p) => p.prompt)).toEqual(["one"]);
});

test("switching to Terminal holds chat retries until Chat is restored", async () => {
  const { open, lanes, state, caught, posts } = fixture();
  await open(true);
  await app.send("for chat");
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await app.refresh();
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  const id = state().queued[0].id;
  app.retryQueued(id);
  expect(state().queued[0].failed).toBe(true);
  expect(posts).toHaveLength(0);
  lanes[0].interface = "chat";
  await app.refresh();
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  expect(posts).toHaveLength(0);
  app.retryQueued(id);
  expect(posts.map((p) => p.prompt)).toEqual(["for chat"]);
});

test("a successful project poll restores an approval after a missed pending read", async () => {
  const { open, state, pending, desk } = fixture();
  await open(true);
  desk.cards = [plan, { ...plan, lane: "other" }];
  desk.readCards.mockResolvedValueOnce(new Response("lost", { status: 502 }));
  pending();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().cards).toEqual([]);
  await app.refresh();
  expect(state().cards).toEqual([plan]);
  desk.cards = [];
  await app.refresh();
  expect(state().cards).toEqual([]);
});

test("a burst of pending events retains at most one card request and Home frees it", async () => {
  const { open, pending, desk } = fixture();
  await open();
  desk.readCards.mockReset().mockImplementation(stalled);
  for (let i = 0; i < 20; i++) pending();
  await vi.advanceTimersByTimeAsync(1);
  const active = () => desk.readCards.mock.calls.filter(([signal]) => !signal.aborted);
  expect(active()).toHaveLength(1);
  app.leave();
  expect(active()).toHaveLength(0);
});

test.each(["opening", "reconnecting"])("a pre-sleep poll cannot authorize a queue that wakes while %s", async (phase) => {
  const { open, lanes, state, caught, posts, desk } = fixture();
  await open(true);
  await app.send("keep for original checkout");
  let releaseOld!: (response: Response) => void;
  let releaseNew!: (response: Response) => void;
  desk.readLanes.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
  if (phase === "opening") app.open("p", "main");
  else app.retry();
  await vi.advanceTimersByTimeAsync(0);
  expect(state().readState).toBe(phase);
  desk.readLanes.mockImplementationOnce(() => new Promise((resolve) => { releaseNew = resolve; }));
  app.retry();
  await caught();
  releaseOld(Response.json(lanes));
  await vi.advanceTimersByTimeAsync(0);
  expect(posts).toHaveLength(0);
  Object.assign(lanes[0], { wt: "other" });
  releaseNew(Response.json(lanes));
  await vi.advanceTimersByTimeAsync(0);
  expect(posts).toHaveLength(0);
  expect(state().queued).toHaveLength(1);
  expect(state().readState).toBe("unavailable");
});

test("only a previously live writable Chat may queue offline, without pictures", async () => {
  const { open, drop, posts } = fixture(new PhoneStorage());
  await app.refresh();
  app.open("p", "main");
  expect(app.queue("unverified")).toBe(false);
  await open();
  drop();
  await vi.advanceTimersByTimeAsync(0);
  expect(app.queue("photo", [{ path: ".keel/attachments/1-photo.jpg", name: "photo.jpg", mime: "image/jpeg" }])).toBe(false);
  expect(app.queue("one")).toBe(true);
  expect(app.queue("one")).toBe(true);
  expect(posts).toEqual([]);
  app.leave();
  expect(app.store.get().projects?.[0].lanes[0].delivery).toBe("2 queued");
});

test("a cold restart restores identical prompts separately, in order, only in the verified lane", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open(true);
  app.queue("same");
  app.queue("same");
  app.close();
  const second = fixture(storage);
  await app.refresh();
  expect(app.store.get().projects?.[0].lanes[0].delivery).toBe("2 queued");
  expect(second.posts).toEqual([]);
  await second.open(false, "q");
  expect(second.state().queued).toEqual([]);
  await second.open();
  expect(second.posts.map((p) => p.id)).toEqual(["1"]);
  second.record(1, "accepted", { id: "1" });
  second.record(2, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(second.posts.map((p) => p.id)).toEqual(["1", "2"]);
  expect(second.state().queued).toEqual([]);
});

test("restoring an interrupted POST waits for history and consumes a replayed receipt before draining", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open();
  first.desk.stallSend = true;
  app.queue("once");
  expect(first.posts).toHaveLength(1);
  app.close();
  const second = fixture(storage);
  await app.refresh();
  expect(app.store.get().projects?.[0].lanes[0].delivery).toBe("1 unconfirmed");
  app.open("p", "main");
  second.record(1, "accepted", { id: first.posts[0].id });
  second.record(2, "turn", [{ op: "open", turn: "new", prompt: "once" }]);
  second.record(3, "idle");
  await second.caught();
  expect(second.posts).toEqual([]);
  expect(second.state().queued).toEqual([]);
  expect([...storage.values.keys()].some((k) => k.includes("outbox"))).toBe(false);
});

test("retry after restart reuses every submission option even when the desktop defaults change", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  Object.assign(first.lanes[0], { model: "previous", effort: "high", known: true, session: "session" });
  await first.open();
  first.desk.stallSend = true;
  app.queue("do it", [{ path: ".keel/attachments/1-photo.jpg", name: "photo.jpg", mime: "image/jpeg" }]);
  app.close();
  const second = fixture(storage);
  Object.assign(second.lanes[0], { model: "new", effort: "low", known: true, session: "session" });
  await second.open();
  expect(second.posts).toEqual([]);
  const id = second.state().queued[0].id;
  app.retryQueued(id);
  app.retryQueued(id);
  expect(second.posts).toEqual(first.posts);
  expect(second.posts).toHaveLength(1);
});

test("a restored message waits when the old lane now points at a different checkout", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open(true);
  app.queue("pending");
  app.close();
  const second = fixture(storage);
  Object.assign(second.lanes[0], { wt: "replacement" });
  await second.open();
  expect(second.state().queued[0]).toMatchObject({ failed: true, changed: true });
  expect(second.posts).toEqual([]);
});

test("a full phone keeps draft text and never reports a queue write as successful", async () => {
  const storage = new PhoneStorage();
  const { open, state, posts } = fixture(storage);
  await open();
  storage.full = true;
  expect(app.drafts.write(state().scope, "mine")).toBe(false);
  expect(app.queue("mine")).toBe(false);
  expect(state().storageFailed).toBe(true);
  expect(state().queued).toEqual([]);
  expect(app.drafts.read(state().scope)).toBe("mine");
  expect(posts).toEqual([]);
});

test.each(["forget", "revoke"])("%s clears drafts and pending work before a stalled POST can complete", async (way) => {
  const storage = new PhoneStorage();
  const { open, desk, state } = fixture(storage);
  await open();
  const scope = state().scope;
  desk.stallSend = true;
  app.queue("pending");
  app.drafts.write(scope, "draft");
  expect(storage.length).toBe(3);
  if (way === "forget") app.forget();
  else {
    desk.revoked = true;
    await app.refresh();
  }
  await vi.advanceTimersByTimeAsync(10_000);
  expect(app.drafts.write(scope, "stale edit")).toBe(false);
  expect(storage.length).toBe(0);
});

test("terminal input never joins the Chat queue or survives a restart", async () => {
  const storage = new PhoneStorage();
  const { open, lanes, state } = fixture(storage);
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  expect(state().canQueue).toBe(false);
  expect(app.queue("never")).toBe(false);
  await app.send("terminal");
  expect(storage.length).toBe(1);
});

test.each(["echo", "dismiss", "new session echo"])("a timed out terminal command stays visible across visits until %s, without replay", async (finish) => {
  const storage = new PhoneStorage();
  const { open, lanes, desk, posts, state, emit } = fixture(storage);
  const fresh = finish === "new session echo";
  Object.assign(lanes[0], { interface: "terminal", follows: !fresh });
  await app.refresh();
  app.open("p", "main");
  desk.stallSend = true;
  const send = app.send("run once");
  expect(state().previews).toMatchObject([{ sending: true }]);
  app.leave();
  await vi.advanceTimersByTimeAsync(10_001);
  expect(await send).toBe(false);
  if (fresh) Object.assign(lanes[0], { follows: true, session: "new", known: true });
  await open();
  expect(state().previews).toMatchObject([{ text: "run once", sending: false, unconfirmed: expect.stringContaining("Check the terminal") }]);
  expect(state().queued).toEqual([]);
  expect(storage.length).toBe(1);
  if (finish !== "dismiss") {
    emit("turn", [{ turn: "late", op: "open", prompt: "run once" }]);
    await vi.advanceTimersByTimeAsync(20);
  } else {
    app.dismissPreview(state().previews![0].id);
  }
  expect(state().previews).toEqual([]);
  expect(state().failed).toBeUndefined();
  expect(posts).toHaveLength(1);
});

test("a transcript echo confirms a terminal send even if the HTTP response is lost", async () => {
  const { open, lanes, desk, posts, state, emit } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  desk.stallSend = true;
  const send = app.send("run once");
  emit("turn", [{ turn: "fast", op: "open", prompt: "run once" }]);
  await vi.advanceTimersByTimeAsync(10_001);
  expect(await send).toBe(true);
  expect(state().previews).toEqual([]);
  expect(state().failed).toBeUndefined();
  expect(posts).toHaveLength(1);
});

test("an acceptance before the next paint cannot drain a second message into a running turn", async () => {
  const { open, posts, record, desk } = fixture(new PhoneStorage());
  await open(true);
  app.queue("one");
  app.queue("two");
  desk.stallSend = true;
  record(1, "idle");
  await vi.advanceTimersByTimeAsync(20);
  record(2, "accepted", { id: posts[0].id });
  await vi.advanceTimersByTimeAsync(20);
  expect(posts.map((p) => p.prompt)).toEqual(["one"]);
  record(3, "idle");
  await vi.advanceTimersByTimeAsync(20);
  expect(posts.map((p) => p.prompt)).toEqual(["one", "two"]);
});

test("a first offline item cannot use a poll started before the disconnect", async () => {
  const { open, drop, desk, lanes, posts, caught } = fixture(new PhoneStorage());
  await open();
  let release!: (response: Response) => void;
  desk.readLanes.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
  const stale = app.refresh();
  await vi.advanceTimersByTimeAsync(0);
  drop();
  await vi.advanceTimersByTimeAsync(0);
  expect(app.queue("pending")).toBe(true);
  desk.readLanes.mockImplementation(async () => new Response("offline", { status: 503 }));
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  release(Response.json(lanes));
  await stale;
  await vi.advanceTimersByTimeAsync(20);
  expect(posts).toEqual([]);
  desk.readLanes.mockReset();
  await app.refresh();
  expect(posts.map((p) => p.prompt)).toEqual(["pending"]);
});

test("a replaced tab cannot restore drafts or erase the new pairing", async () => {
  const storage = new PhoneStorage();
  const { open, state } = fixture(storage);
  await open(true);
  save(storage, { direct: true, deviceId: "other", token: "next", confirmed: true, r: "", k: "", name: "next" });
  expect(app.queue("old")).toBe(false);
  expect(app.drafts.write(state().scope, "old")).toBe(false);
  app.forget();
  expect(storage.length).toBe(1);
});

test("a first session ID keeps the live Chat, but a later replacement stops it", async () => {
  const { open, lanes, state, record, posts } = fixture(new PhoneStorage());
  await open();
  record(1, "turn", [{ op: "session", id: "first" }]);
  await vi.advanceTimersByTimeAsync(20);
  Object.assign(lanes[0], { known: true, session: "first" });
  await app.refresh();
  expect(state().readState).toBe("live");
  app.queue("continue");
  expect(posts[0]).toMatchObject({ session: "first" });
  Object.assign(lanes[0], { session: "replacement" });
  await app.refresh();
  expect(state().readState).toBe("unavailable");
});

test("a first session learned after a restart cannot turn a received prompt into a duplicate", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open();
  first.desk.stallSend = true;
  app.queue("once");
  app.close();
  const second = fixture(storage);
  Object.assign(second.lanes[0], { known: true, session: "first" });
  await app.refresh();
  app.open("p", "main");
  second.record(1, "accepted", { id: first.posts[0].id });
  await second.caught();
  expect(second.state().queued).toEqual([]);
  app.retryQueued(first.posts[0].id);
  expect(second.posts).toEqual([]);
});

test("inactive lanes reread another tab’s changes on Home refresh and reopen", async () => {
  const storage = new PhoneStorage();
  const inactive = fixture(storage);
  await app.refresh();
  const previous = app;
  const second = fixture(storage);
  await second.open(true);
  app.queue("other tab");
  await previous.refresh();
  expect(previous.store.get().projects?.[0].lanes[0].delivery).toBe("1 queued");
  app.unqueue(second.state().queued[0].id);
  app.close();
  app = previous;
  app.open("p", "main");
  await inactive.caught(true);
  expect(inactive.state().queued).toEqual([]);
  expect(app.queue("fresh")).toBe(true);
});

test("a slow confirmation does not reclaim storage from a newer pairing", async () => {
  const storage = new PhoneStorage();
  const old = { direct: true, name: "old", r: "", k: "", token: "old", deviceId: "one", since: Date.now() };
  save(storage, old);
  let release!: (r: Response) => void;
  app = start(old, {
    ask: async () => new Promise((resolve) => { release = resolve; }),
    dial() { throw Error("no relay"); }, keep: (pairing) => save(storage, pairing), storage, deviceName: "phone",
  });
  const next = { ...old, token: "next", deviceId: "two", confirmed: true };
  save(storage, next);
  storage.setItem("oya-factory.draft.new", "preserved");
  release(Response.json([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(storage.getItem("oya-factory.draft.new")).toBe("preserved");
  expect(app.store.get().pair.kind).toBe("revoked");
});

test.each(["lanes", "projects"])("a failed %s refresh cannot authorize a first prompt on a stale checkout", async (failed) => {
  const { open, desk, lanes, posts, state, caught } = fixture(new PhoneStorage());
  Object.assign(lanes[0], { wt: "before" });
  await open();
  app.leave();
  Object.assign(lanes[0], { wt: "after" });
  if (failed === "lanes") desk.readLanes.mockImplementation(async () => new Response("stale", { status: 502 }));
  else desk.failListing = true;
  await app.refresh();
  app.open("p", "main");
  await caught();
  expect(app.queue("check the fix")).toBe(true);
  await app.refresh();
  expect(posts).toEqual([]);
  desk.failListing = false;
  desk.readLanes.mockReset();
  await app.refresh();
  expect(state().readState).toBe("unavailable");
  expect(posts).toEqual([]);
  app.retry();
  await vi.advanceTimersByTimeAsync(0);
  await caught();
  expect(state().queued[0].changed).toBe(true);
  expect(posts).toEqual([]);
});

test("an older Home poll cannot unpublish a chat just confirmed by the desktop", async () => {
  const { desk, lanes, state, caught } = fixture();
  await app.refresh();
  let finish!: (r: Response) => void;
  const before = Response.json(lanes);
  desk.readLanes.mockImplementationOnce(() => new Promise((r) => { finish = r; }));
  const poll = app.refresh();
  await vi.advanceTimersByTimeAsync(0);
  lanes.push({ ...lanes[0], id: "fresh" });
  const adopted = await app.sessions("p").open({ id: "fresh", provider: lanes[0].agent });
  app.open("p", adopted.id);
  await caught();
  finish(before);
  await poll;
  expect(state().readState).toBe("live");
  expect(app.store.get().projects![0].lanes.at(-1)?.id).toBe("fresh");
});

test("a restart between HTTP acceptance and the transcript restores a preview and never replays it", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open();
  expect(app.queue("keep visible")).toBe(true);
  await vi.advanceTimersByTimeAsync(20);
  expect(first.state().queued).toHaveLength(0);
  app.close();
  const second = fixture(storage);
  await second.open(true);
  expect(second.reads[0].path).not.toContain("recent=");
  expect(second.state().previews).toMatchObject([{ text: "keep visible", sending: false }]);
  second.record(1, "accepted", { id: first.posts[0].id });
  second.record(2, "turn", [{ op: "open", turn: "shown", prompt: "keep visible" }]);
  await vi.advanceTimersByTimeAsync(20);
  expect(second.state().previews).toEqual([]);
  expect(second.posts).toEqual([]);
  expect([...storage.values.keys()].some((k) => k.includes("outbox"))).toBe(false);
});

test.each(["storage", "wake", "browser", "keys", "answer"])("a second tab changing pairing invalidates %s before any old-computer requests", async (operation) => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  Object.assign(first.lanes[0], { interface: "terminal", follows: true });
  await first.open();
  const tab = app;
  const before = first.requests.length;
  fixture(storage, "other", "new-owner");
  if (operation === "storage") expect(tab.checkPairing()).toBe(false);
  if (operation === "wake") tab.retry();
  if (operation === "browser") await expect(tab.act("/api/browser/drive/input", { key: "tab" })).rejects.toThrow();
  if (operation === "keys") expect(await tab.term({ raw: "example" })).toBe(false);
  if (operation === "answer") expect(await tab.answer(plan, "allow")).toBe(false);
  await vi.advanceTimersByTimeAsync(30);
  expect(tab.store.get().pair.kind).toBe("revoked");
  expect(tab.store.get().open).toBeUndefined();
  expect(first.requests.length).toBe(before);
  expect(app.checkPairing()).toBe(true);
  tab.close();
});

const steerEcho = (text: string, id = 1) => [{ turn: null, op: "text", step: "steer:" + id, kind: "you", append: text }];

test.each(["claude", "codex"])("%s receives a live correction once, before HTTP confirms it", async (agent) => {
  const { open, lanes, desk, record, state, posts } = fixture();
  lanes[0].agent = agent;
  desk.control.mockImplementation(stalled);
  await open(true);
  const first = app.steer("correct me");
  expect(await app.steer("correct me")).toBe("blocked");
  expect(desk.control.mock.calls[0][1]).toEqual({ lane: "main", method: "steer", prompt: "correct me" });
  record(1, "turn", steerEcho("correct me"));
  await vi.advanceTimersByTimeAsync(21);
  expect(await first).toBe("accepted");
  expect(state().queued).toEqual([]);
  expect(state().sending).toBe(false);
  expect(desk.control).toHaveBeenCalledTimes(1);
  expect(posts).toEqual([]);
});

test.each([404, 200])("an explicit decline (%s) leaves the fallback send up to the person", async (status) => {
  const { open, desk, state, posts, record } = fixture();
  desk.control.mockResolvedValue(Response.json({ ok: false }, { status }));
  await open(true);
  expect(await app.steer("no")).toBe("declined");
  record(1, "idle");
  await vi.advanceTimersByTimeAsync(21);
  expect(state().queued).toEqual([]);
  expect(posts).toEqual([]);
});

test.each([502, 0])("a missing steering reply (%s) survives restart and idle without ever scheduling Chat", async (status) => {
  const storage = new PhoneStorage();
  const one = fixture(storage);
  one.desk.control.mockImplementation(status ? async () => Response.json({}, { status }) : stalled);
  await one.open(true);
  const sent = app.steer("lost");
  await vi.advanceTimersByTimeAsync(10_001);
  expect(await sent).toBe("uncertain");
  app.close();
  const two = fixture(storage);
  await two.open();
  expect(two.reads[0].path).not.toContain("recent=");
  const row = two.state().queued[0];
  expect(row).toMatchObject({ text: "lost", failed: true });
  app.retryQueued(row.id);
  two.record(1, "idle");
  await vi.advanceTimersByTimeAsync(21);
  expect(two.posts).toEqual([]);
  two.record(2, "turn", steerEcho("lost"));
  await vi.advanceTimersByTimeAsync(21);
  expect(two.state().queued).toEqual([]);
  expect(two.desk.control).not.toHaveBeenCalled();
});

test("one late steering echo matches one identical receipt across a reload", async () => {
  const storage = new PhoneStorage();
  const one = fixture(storage);
  one.desk.control.mockImplementation(async () => Response.json({ ok: true }));
  await one.open(true);
  await app.steer("go");
  await app.steer("go");
  expect(one.state().previews).toHaveLength(2);
  one.record(1, "turn", steerEcho("go"));
  await vi.advanceTimersByTimeAsync(21);
  expect(one.state().previews).toHaveLength(1);
  app.close();
  const two = fixture(storage);
  await two.open(true);
  two.record(1, "turn", steerEcho("go"));
  await vi.advanceTimersByTimeAsync(21);
  expect(two.state().previews).toHaveLength(1);
  two.record(2, "turn", steerEcho("go", 2));
  await vi.advanceTimersByTimeAsync(21);
  expect(two.state().previews).toEqual([]);
});

test("a slash command, an idle lane, and a queued predecessor each prohibit steering", async () => {
  const { open, desk } = fixture();
  await open();
  expect(await app.steer("later")).toBe("blocked");
  await open(true);
  expect(await app.steer(" /login")).toBe("blocked");
  expect(app.queue("first")).toBe(true);
  expect(await app.steer("last")).toBe("blocked");
  expect(desk.control).not.toHaveBeenCalled();
});

test("a photo uploaded to the previous checkout is discarded when the lane moves", async () => {
  const { desk, lanes, open, requests, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true, wt: "first" });
  await open();
  let finish!: (response: Response) => void;
  desk.upload.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const pending = app.attach(new Uint8Array([1]), "photo.jpg");
  expect(requests.at(-1)).toContain("/api/attach?name=photo.jpg&wt=first");
  Object.assign(lanes[0], { wt: "second" });
  await app.refresh();
  finish(Response.json({ path: ".keel/attachments/1-photo.jpg" }));
  expect(await pending).toBeUndefined();
  expect(posts).toEqual([]);
});

test.each([409, 400])("a terminal rejection (%s) keeps the draft retryable without a false receipt", async (result) => {
  const { desk, lanes, open, state, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  desk.terminal.mockResolvedValueOnce(new Response("Closed", { status: result }));
  expect(await app.send("retry")).toBe(false);
  expect(state().previews).toEqual([]);
  expect(state().failed).toMatch(/closed/i);
  expect(posts).toHaveLength(1);
  expect(await app.send("retry")).toBe(true);
  expect(state().failed).toBeUndefined();
});

test("a failed terminal write keeps the message unconfirmed without retrying Enter", async () => {
  const { desk, lanes, open, state, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  desk.terminal.mockResolvedValueOnce(Response.json({ ok: false }));
  expect(await app.send("check once")).toBe(false);
  expect(state().failed).toBeUndefined();
  expect(state().previews).toMatchObject([{ text: "check once", sending: false, unconfirmed: expect.stringContaining("Check the terminal") }]);
  app.dismissPreview(state().previews![0].id);
  await app.refresh();
  expect(state().previews).toEqual([]);
  expect(posts).toHaveLength(1);
});

test("dismissing an uncertain terminal send preserves the previous long receipt", async () => {
  const { desk, lanes, open, state, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  const first = "Check 'branch with spaces' 🌟";
  expect(await app.send(first)).toBe(true);
  desk.terminal.mockResolvedValueOnce(Response.json({ ok: false }));
  expect(await app.send("Check status exactly once")).toBe(false);
  const receipts = state().previews!;
  expect(receipts).toMatchObject([{ text: first }, { unconfirmed: expect.any(String) }]);
  app.dismissPreview(receipts[1].id);
  expect(state().previews).toEqual([receipts[0]]);
  expect(posts).toHaveLength(2);
});

test.each([502, 200])("a failed picture submission (%s) stays uncertain without replay", async (status) => {
  const { desk, lanes, open, state, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  desk.terminal.mockResolvedValueOnce(status === 502 ? new Response("Unavailable", { status }) : Response.json({ ok: false }));
  const item = { name: "photo.jpg", path: ".keel/attachments/p.jpg", mime: "image/jpeg" };
  expect(await app.send("", [item])).toBe(false);
  await app.refresh();
  expect(state().previews).toMatchObject([{ unconfirmed: expect.any(String), paths: [item.path] }]);
  expect(posts).toHaveLength(1);
});

test.each(["opencode", "antigravity", "other"])("%s can queue but cannot steer a one-shot runtime", async (agent) => {
  const { open, lanes, desk, state } = fixture();
  lanes[0].agent = agent;
  await open(true);
  expect(await app.steer("later")).toBe("blocked");
  expect(desk.control).not.toHaveBeenCalled();
  expect(app.queue("later")).toBe(true);
  expect(state().queued[0].text).toBe("later");
});

test("a steer ignores an identical echo already folded but not yet painted", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  first.desk.control.mockResolvedValue(new Response("lost", { status: 502 }));
  await first.open(true);
  first.record(9, "turn", steerEcho("again"));
  await vi.advanceTimersByTimeAsync(1);
  expect(first.state().view.cursor).toBe(0);
  expect(await app.steer("again")).toBe("uncertain");
  expect(first.state().queued[0].steerAfter).toBe(9);
  app.close();
  const next = fixture(storage);
  await next.open(true);
  next.record(9, "turn", steerEcho("again"));
  await vi.advanceTimersByTimeAsync(20);
  expect(next.state().queued).toMatchObject([{ failed: true, text: "again" }]);
  next.record(10, "turn", steerEcho("again", 2));
  await vi.advanceTimersByTimeAsync(20);
  expect(next.state().queued).toEqual([]);
});

test.each(["accepted", "declined", "edited", "uncertain"])("reopening after leaving during an %s steer restores only unsent work", async (outcome) => {
  const { desk, open, state } = fixture(new PhoneStorage());
  await open(true);
  const { scope } = state();
  app.drafts.write(scope, "follow up");
  let finish!: (response: Response) => void;
  desk.control.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const sent = app.steer("follow up");
  app.leave();
  if (outcome === "edited") app.drafts.write(scope, "different");
  finish(Response.json({ ok: outcome !== "declined" }, { status: outcome === "uncertain" ? 502 : 200 }));
  await sent;
  await open(true);
  expect(app.drafts.read(scope)).toBe(outcome === "declined" ? "follow up" : outcome === "edited" ? "different" : "");
  expect(state().queued).toHaveLength(outcome === "uncertain" ? 1 : 0);
});

test("a reopened terminal cannot type inside a photo’s final Enter gap", async () => {
  const { desk, lanes, open, state, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  let finish!: (response: Response) => void;
  desk.terminal.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const sent = app.send("", [{ name: "photo.jpg", path: ".keel/attachments/1-photo.jpg", mime: "image/jpeg" }]);
  app.leave();
  await open();
  expect(state().sending).toBe(true);
  expect(await app.term({ raw: "x" })).toBe(false);
  expect(await app.term({ key: "enter" })).toBe(false);
  expect(posts).toHaveLength(1);
  finish(Response.json({ ok: true }));
  expect(await sent).toBe(true);
  expect(await app.term({ raw: "y" })).toBe(true);
  expect(posts).toHaveLength(2);
});

test("closing mid-steer restores an unconfirmed row without a duplicate draft after replay", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open(true);
  const { scope } = first.state();
  app.drafts.write(scope, "once");
  first.desk.control.mockImplementation(stalled);
  void app.steer("once");
  expect(app.drafts.read(scope)).toBe("");
  app.close();
  const next = fixture(storage);
  await next.open(true);
  expect(next.state().queued).toMatchObject([{ text: "once", failed: true }]);
  next.record(1, "turn", steerEcho("once"));
  await vi.advanceTimersByTimeAsync(21);
  expect(next.state().queued).toEqual([]);
  expect(app.drafts.read(scope)).toBe("");
  expect(next.posts).toHaveLength(0);
});

test("a declined message never overwrites a newer draft", async () => {
  const { desk, state, open } = fixture(new PhoneStorage());
  await open(true);
  const { scope } = state();
  app.drafts.write(scope, "earlier");
  desk.control.mockResolvedValue(Response.json({ ok: false }));
  const pending = app.steer("earlier");
  app.drafts.write(scope, "newer");
  expect(await pending).toBe("declined");
  expect(app.drafts.read(scope)).toBe("newer");
});

test.each(["lanes", "projects"])("a failed %s refresh blocks the photo upload and submission until reverified", async (failed) => {
  const { desk, open, lanes, posts, requests } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true, wt: "before" });
  const picture = { path: ".keel/attachments/1-photo.jpg", name: "photo.jpg", mime: "image/jpeg" };
  await open();
  if (failed === "lanes") desk.readLanes.mockImplementation(async () => new Response("stale", { status: 502 }));
  else desk.failListing = true;
  await app.refresh();
  expect(await app.attach(new Uint8Array([1]), picture.name)).toBeUndefined();
  expect(await app.send("caption", [picture])).toBe(false);
  expect(requests.filter((p) => p.includes("/api/attach?"))).toEqual([]);
  expect(posts).toEqual([]);
  await app.refresh();
  desk.failListing = false;
  desk.readLanes.mockReset();
  desk.upload.mockResolvedValue(Response.json({ path: picture.path }));
  await app.refresh();
  expect(await app.attach(new Uint8Array([1]), picture.name)).toEqual(picture);
  expect(await app.send("caption", [picture])).toBe(true);
  expect(posts).toHaveLength(1);
});

test.each(["stay", "reopen", "wake on Home"])("a terminal wake requires checkout verification before photos even after %s", async (path) => {
  const { desk, open, lanes, caught } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  let resume!: (reply: Response) => void;
  desk.readLanes.mockReturnValueOnce(new Promise((resolve) => { resume = resolve; }));
  if (path === "wake on Home") app.leave();
  app.retry();
  if (path !== "stay") {
    app.leave();
    app.open("p", "main");
  }
  await caught();
  expect(await app.attach(new Uint8Array([1]), "photo.jpg")).toBeUndefined();
  expect(desk.upload).not.toHaveBeenCalled();
  resume(Response.json(lanes));
  await app.refresh();
  desk.upload.mockResolvedValue(Response.json({ path: ".keel/attachments/1-photo.jpg" }));
  expect(await app.attach(new Uint8Array([1]), "photo.jpg")).toBeDefined();
});

test("switching tabs cannot send a photo ahead of earlier typing", async () => {
  const { open, desk, lanes, posts } = fixture();
  Object.assign(lanes[0], { interface: "terminal", follows: true });
  await open();
  let finish!: (reply: Response) => void;
  desk.terminal.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const sent = app.term({ raw: "earlier" });
  app.leave();
  await open();
  expect(app.pendingInput).toBeDefined();
  const photo = { name: "photo.jpg", path: ".keel/attachments/1-photo.jpg", mime: "image/jpeg" };
  expect(await app.send("", [photo])).toBe(false);
  expect(await app.term({ key: "enter" })).toBe(false);
  expect(posts).toHaveLength(1);
  finish(Response.json({ ok: true }));
  await sent;
  expect(app.pendingInput).toBeUndefined();
  expect(await app.send("", [photo])).toBe(true);
  expect(posts).toHaveLength(2);
});

test.each(["claude", "codex"])("%s opens once at the latest reply, resumes by sequence and never reuses a replaced session", async (agent) => {
  const { lanes, reads, state, record, emit, caught, posts } = fixture();
  Object.assign(lanes[0], { agent, known: true, session: "one" });
  await app.refresh();
  app.open("p", "main");
  expect(reads[0].path).toContain("recent=30");
  emit("page", { before: "975:0", session: "one" });
  record(976, "accepted", { id: "live" });
  record(977, "turn", [{ op: "open", turn: "end", prompt: "last" }]);
  record(978, "request", { id: "verify", lane: "main" });
  await vi.advanceTimersByTimeAsync(50);
  expect(state().view.conv.turns).toHaveLength(0);
  await caught(true);
  expect(state().view).toMatchObject({ loaded: true, running: true, cursor: 978, cut: true, asked: [{ id: "verify" }] });
  const last = state().view.conv.turns[0];
  app.leave();
  app.open("p", "main");
  expect(state().view.conv.turns[0]).toBe(last);
  expect(reads.at(-1)?.path).toContain("after=978");
  expect(reads.at(-1)?.path).not.toContain("recent=");
  record(979, "resolved", { id: "verify" });
  await caught();
  expect(state().view.asked).toEqual([]);
  app.retry();
  await vi.advanceTimersByTimeAsync(1);
  expect(reads.at(-1)?.path).toContain("after=979");
  await caught();
  app.leave();
  Object.assign(lanes[0], { session: "two" });
  await app.refresh();
  app.open("p", "main");
  expect(state().view.conv.turns).toHaveLength(0);
  expect(reads.at(-1)?.path).toContain("after=0");
  expect(posts).toHaveLength(0);
});

test("interrupted earlier history retries without replacing live approvals or losing a concurrent answer", async () => {
  const { state, streams, reads, emit, record, caught, drop, posts } = fixture();
  await app.refresh();
  app.open("p", "main");
  emit("page", { before: "2:0" });
  const turn = [{ op: "open", turn: "latest", prompt: "continue" }];
  record(3, "accepted", { id: "last" });
  record(4, "turn", turn);
  await caught(true);
  const last = state().view.conv.turns[0];
  app.earlier();
  app.earlier();
  expect(reads).toHaveLength(2);
  expect(reads[1].path).toContain("before=2%3A0");
  expect(state().view.paging).toBe("loading");
  drop();
  await vi.advanceTimersByTimeAsync(1);
  expect(state().view.paging).toBe("failed");
  expect(state().view.conv.turns[0]).toBe(last);
  app.earlier();
  emit("page", {});
  record(1, "turn", [{ op: "open", turn: "older", prompt: "continue" }]);
  record(2, "idle");
  streams[0].enqueue(utf8('event: record\ndata: {"seq":5,"event":"turn","data":[{"op":"text","turn":"latest","kind":"say","step":"s","append":"answer"}]}\n\n' +
    'event: record\ndata: {"seq":6,"event":"request","data":{"id":"new"}}\n\n'));
  await vi.advanceTimersByTimeAsync(20);
  record(3, "accepted", { id: "last" });
  record(4, "turn", turn);
  await vi.advanceTimersByTimeAsync(20);
  expect(state().view).toMatchObject({ cursor: 6, cut: false, asked: [{ id: "new" }], running: true });
  expect(state().view.conv.turns.map((t) => t.prompt)).toEqual(["continue", "continue"]);
  expect(state().view.conv.turns[1].id).toBe(last.id);
  expect(JSON.stringify(state().view.conv.turns[1])).toContain("answer");
  expect(posts).toHaveLength(0);
  expect(reads[0].signal.aborted).toBe(false);
});

test("a direct terminal visit defers the hidden reader while approvals and the PTY stay available", async () => {
  const { lanes, reads, requests } = fixture();
  Object.assign(lanes[0], { interface: "terminal", session: "active", follows: true });
  await app.refresh();
  app.open("p", "main", true);
  await vi.advanceTimersByTimeAsync(1);
  expect(reads).toHaveLength(0);
  expect(requests.some((r) => r.endsWith("/events"))).toBe(true);
  app.startHistory?.();
  app.startHistory?.();
  expect(reads).toHaveLength(1);
  expect(reads[0].path).toContain("reader=1");
  app.leave();
  await vi.advanceTimersByTimeAsync(2000);
  expect(reads).toHaveLength(1);
});

test("a queued choice survives a restart, uses the new session once, then retries the identical request", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  await first.open(true);
  const options = { model: "custom", effort: "high" as const };
  expect(app.queue("review", [], options)).toBe(true);
  options.model = "edited";
  expect(first.state().queued[0].options?.model).toBe("custom");
  expect(first.posts).toEqual([]);
  const stored = [...storage.values.entries()].find(([key]) => key.includes("outbox"))![1];
  expect(JSON.parse(stored).queued[0]).toMatchObject({ failed: true, pendingOptions: true });
  app.close();
  const second = fixture(storage);
  Object.assign(second.lanes[0], { model: "default", known: true, session: "latest" });
  second.desk.stallSend = true;
  await second.open();
  expect(second.posts).toMatchObject([{ session: "latest", model: "custom", effort: "high" }]);
  app.close();
  const third = fixture(storage);
  Object.assign(third.lanes[0], { model: "new", effort: "low", known: true, session: "latest" });
  await third.open();
  expect(third.posts).toEqual([]);
  app.retryQueued(third.state().queued[0].id);
  expect(third.posts).toEqual(second.posts);
});

test("an unsupported effort or full storage never silently substitutes a default send", async () => {
  const storage = new PhoneStorage();
  const { open, posts, state } = fixture(storage);
  await open();
  expect(app.queue("review", [], { effort: "max" })).toBe(false);
  storage.full = true;
  expect(app.queue("review", [], { model: "custom" })).toBe(false);
  expect(state().queued).toEqual([]);
  expect(posts).toEqual([]);
});

test("a queued choice cannot automatically cross a checkout or retry with incompatible effort", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  first.lanes[0].agent = "agent-b";
  await first.open(true);
  expect(app.queue("review", [], { effort: "max" })).toBe(true);
  app.close();
  const second = fixture(storage);
  Object.assign(second.lanes[0], { wt: "next" });
  await second.open();
  const [row] = second.state().queued;
  expect(row).toMatchObject({ changed: true, failed: true });
  app.retryQueued(row.id);
  expect(second.posts).toEqual([]);
  expect(second.state().failed).toContain("options");
});

test("checkout updates and missed changes invalidate cached paths, unrelated checkouts do not", async () => {
  const { open, projectEvent, state } = fixture();
  await open();
  const revision = state().treeRevision!;
  projectEvent("tree.changed", "other");
  await vi.advanceTimersByTimeAsync(20);
  expect(state().treeRevision).toBe(revision);
  projectEvent("tree.changed");
  projectEvent("lagged");
  projectEvent("connected");
  await vi.advanceTimersByTimeAsync(20);
  expect(state().treeRevision).toBe(revision + 3);
});

test("the queue holds an effort whose required model disappeared before the first POST", async () => {
  const storage = new PhoneStorage();
  const first = fixture(storage);
  Object.assign(first.lanes[0], { agent: "antigravity", model: "chosen" });
  await first.open(true);
  expect(app.queue("review", [], { effort: "max" })).toBe(true);
  app.close();
  const second = fixture(storage);
  second.lanes[0].agent = "antigravity";
  await second.open();
  expect(second.posts).toEqual([]);
  expect(second.state().queued[0]).toMatchObject({ failed: true });
  expect(second.state().failed).toContain("options");
});
