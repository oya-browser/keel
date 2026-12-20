// The page's behaviour end to end against a pretend computer: pairing and its confirmation,
// a removed phone, a lane's turn, sending, and the cards that hold a turn.
import { afterEach, expect, test, vi } from "vitest";
import { closedBecause, emptyChat, laneState, start, waiting, type Controller, type LaneInfo, type Open, type Project } from "../src/controller";
import { EMPTY, type Pending } from "../src/fold";
import { load, save, type Pairing } from "../src/link";
import { PhoneStorage } from "./storage";
import { desk, type Asked, type Desk, type Reply } from "./desk";
import { terminalStream } from "../src/terminal-stream";
import { isSpeaking } from "../src/speak";

const LANE: LaneInfo = { id: "lane-1", title: "Checkout", agent: "agent-b", interface: "chat", session: "s-1", known: true, isolated: false, elsewhere: false, running: false, model: "m" };
const SECRET = "ab".repeat(16);
let app: Controller | undefined;
afterEach(() => app?.close());

interface World {
  confirmed: boolean;
  redeem: Reply;
  busy: boolean;
  steer: Reply;
  submission?: Reply;
  cards: unknown[];
  lane?: Partial<LaneInfo>;
  /** What the computer says about its account, for the plan screen. */
  plan?: unknown;
}

function routes(world: World) {
  return (asked: Asked): Reply => {
    const path = asked.path.split("?")[0];
    if (path === "/api/pair/complete") return world.redeem;
    if (!world.confirmed) return { status: 401, text: "Not paired." };
    if (path === "/api/projects") return { json: [{ id: "p1", name: "storefront" }] };
    if (path === "/api/account/plan") return world.plan instanceof Error ? { status: 502, text: "no" } : { json: world.plan ?? null };
    if (path === "/p/p1/api/lanes" && (world as { broken?: boolean }).broken) return { status: 502, text: "That project is not open." };
    if (path === "/p/p1/api/lanes") return { json: [{ ...LANE, ...world.lane, running: world.busy }] };
    if (path === "/p/p1/api/approve/open") return { json: world.cards };
    if (path === "/p/p1/api/chat/send") return world.submission ?? { json: { id: (asked.body as { id: string }).id, accepted: true, running: true } };
    if (path === "/p/p1/api/attach") return { json: { path: ".keel/attachments/1-photo.jpg", bytes: 3 } };
    if (path === "/p/p1/api/term/watch" || path === "/p/p1/api/chat/events" || path === "/p/p1/api/events" || path === "/p/p1/api/session/tail") return { events: true };
    if (path === "/p/p1/api/chat/control" && (asked.body as { method: string }).method === "steer") return world.steer;
    if (path === "/p/p1/api/approve/answer" && (world as { late?: boolean }).late) return { json: { ok: false } };
    return { json: { ok: true, accepted: true, running: true, stopped: true } };
  };
}

async function begin(pairing: Partial<Pairing>, change: Partial<World> = {}) {
  const world: World = { confirmed: true, redeem: { json: { token: "tok", device_id: "d" } }, busy: false, steer: { json: { ok: true } }, cards: [], ...change };
  const far: Desk = await desk(routes(world));
  let kept: Pairing | undefined;
  let clock = 1000;
  let submission = 0;
  app = start({ r: far.rendezvous, k: far.pin, name: "Studio Mac", ...pairing }, {
    dial: () => far.dial(),
    keep: (next) => (kept = next),
    deviceName: "Phone",
    now: () => clock,
    uuid: () => `submission-${++submission}`,
    pause: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });
  const state = () => app!.store.get();
  return { world, far, state, kept: () => kept, later: (ms: number) => (clock += ms), app };
}

const record = (seq: number, event: string, data: unknown) => ({ seq, event, data });

test("replacing a session in the same lane ends speech from the previous conversation", async () => {
  const { far, state, world, app } = await begin({ token: "tok", confirmed: true });
  const journal = "/p/p1/api/chat/events";
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith(journal)));
  vi.stubGlobal("localStorage", { getItem: (key: string) => key === "oya-factory.read-aloud" ? "on" : null });
  vi.stubGlobal("speechSynthesis", { cancel() {}, speak() {} });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  try {
    await far.push(journal, "caught-up", {});
    await far.push(journal, "record", record(1, "turn", [
      { op: "open", turn: "1", prompt: "Hi" },
      { op: "text", turn: "1", kind: "say", step: "a", append: "Hello" },
      { op: "close", turn: "1", reason: "done" },
    ]));
    await far.until(() => state().open?.view.cursor === 1);
    expect(isSpeaking()).toBe(true);
    world.lane = { session: "other" };
    await app.refresh();
    expect(state().open?.readState).toBe("unavailable");
    expect(isSpeaking()).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

test("a redeemed link shows its code and waits; confirming on the computer lets the phone in", async () => {
  const { world, far, state, kept } = await begin({ secret: SECRET }, { confirmed: false });
  await far.until(() => state().pair.kind === "waiting");
  const pair = state().pair as { code: string };
  expect(pair.code).toMatch(/^\d{6}$/);
  expect(far.asked[0]).toMatchObject({ path: "/api/pair/complete", body: { code: SECRET, device_name: "Phone" } });
  expect(kept()).toMatchObject({ token: "tok", code: pair.code });
  expect(kept()!.secret).toBeUndefined();
  world.confirmed = true;
  await far.until(() => state().pair.kind === "paired" && state().projects);
  expect(kept()).toMatchObject({ confirmed: true });
  expect(state().projects![0]).toMatchObject({ name: "storefront", lanes: [{ id: "lane-1" }] });
  expect(far.asked.find((a) => a.path === "/api/projects")!.headers).toContainEqual(["authorization", "Bearer tok"]);
});

test("a reload while waiting shows the code that was shown, not a new session's", async () => {
  const { far, state } = await begin({ token: "tok", code: "123456", since: 1000 }, { confirmed: false });
  await far.until(() => state().pair.kind === "waiting");
  expect(state().pair).toEqual({ kind: "waiting", code: "123456" });
  expect(far.asked.some((a) => a.path === "/api/pair/complete")).toBe(false);
});

test("a link someone already used still shows this phone's code, and nothing is kept", async () => {
  const { far, state, kept } = await begin({ secret: SECRET }, { redeem: { status: 403, text: "That code is wrong, expired or used." } });
  await far.until(() => state().pair.kind === "used");
  expect((state().pair as { code: string }).code).toMatch(/^\d{6}$/);
  expect(kept()).toBeUndefined();
});

test("a link the computer refuses does not cost the phone anything it had kept", async () => {
  const { far, state, kept } = await begin({ secret: SECRET }, { redeem: { status: 500, text: "no" } });
  await far.until(() => state().pair.kind === "used");
  // `keep` was never called: whatever was stored before this link is still there.
  expect(kept()).toBeUndefined();
  expect(far.dials).toBe(1);
});

test("nobody confirming in two minutes ends the pairing", async () => {
  const { far, state, kept, later } = await begin({ token: "tok", code: "123456", since: 1000 }, { confirmed: false });
  await far.until(() => state().pair.kind === "waiting");
  later(121_000);
  await far.until(() => state().pair.kind === "timeout");
  expect(kept()).toBeUndefined();
});

test("a phone removed on the computer is told so and forgets the pairing", async () => {
  const { world, far, state, kept, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  world.confirmed = false;
  await app.refresh();
  expect(state().pair.kind).toBe("revoked");
  expect(kept()).toBeUndefined();
  expect(state().projects).toBeUndefined();
});

test("a lane's journal is followed, and resumed after the last record when the connection drops", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith("/p/p1/api/chat/events")));
  const first = far.asked.find((a) => a.path.startsWith("/p/p1/api/chat/events"))!.path;
  expect(first).toContain("lane=lane-1&after=0&provider=agent-b&session=s-1");
  await far.push("/p/p1/api/chat/events", "record", record(1, "accepted", { id: "x" }));
  await far.push("/p/p1/api/chat/events", "record", record(2, "turn", [{ turn: null, op: "open", prompt: "Run the tests" }]));
  await far.push("/p/p1/api/chat/events", "caught-up", { running: true });
  await far.until(() => state().open?.view.loaded);
  expect(state().open!.view).toMatchObject({ cursor: 2, running: true });
  expect(state().open!.view.conv.turns[0].prompt).toBe("Run the tests");
  far.drop(1006);
  await far.until(() => far.asked.filter((a) => a.path.startsWith("/p/p1/api/chat/events")).length === 2);
  expect(far.asked.findLast((a) => a.path.startsWith("/p/p1/api/chat/events"))!.path).toContain("after=2");
  expect(state().open!.view.conv.turns).toHaveLength(1);
});

test("a message is sent as the window would send it, once", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  expect(await app.send("Run the tests")).toBe(true);
  const sent = far.asked.find((a) => a.path === "/p/p1/api/chat/send")!;
  expect(sent.body).toEqual({ id: "submission-1", lane: "lane-1", prompt: "Run the tests", attachments: [], mode: "acceptEdits", provider: "agent-b", session: "s-1", model: "m", auto_commit: true });
  expect(await app.send("   ")).toBe(false);
});

test("a relay drop after a send resumes the journal and confirms delivery without resending", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { submission: { events: true } });
  const journal = "/p/p1/api/chat/events";
  const posts = () => far.asked.filter((a) => a.path === "/p/p1/api/chat/send");
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith(journal)));
  await far.push(journal, "record", record(1, "idle", null));
  await far.push(journal, "caught-up", { running: false });
  await far.until(() => state().open?.view.loaded);
  const sent = app.send("Send only once");
  await far.until(() => posts().length === 1);
  far.drop(4409);
  expect(await sent).toBe(false);
  await far.until(() => far.asked.some((a) => a.path.startsWith(journal) && a.path.includes("after=1")));
  await far.push(journal, "record", record(2, "accepted", { id: "submission-1" }));
  await far.push(journal, "record", record(3, "idle", null));
  await far.push(journal, "caught-up", { running: false });
  await far.until(() => state().open?.view.cursor === 3);
  expect(state().open).toMatchObject({ readState: "live", confirmed: { text: "Send only once" }, failed: undefined });
  expect(posts()).toHaveLength(1);
});

test("a message sent while a turn runs is queued, and goes when the turn ends", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { busy: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith("/p/p1/api/chat/events")));
  await far.push("/p/p1/api/chat/events", "caught-up", { running: true });
  await far.until(() => state().open?.view.running);
  expect(await app.send("also lint")).toBe(true);
  expect(await app.send("and format")).toBe(true);
  expect(state().open!.queued.map((q) => q.text)).toEqual(["also lint", "and format"]);
  expect(far.asked.some((a) => a.method === "POST")).toBe(false);
  app.unqueue(state().open!.queued[1].id);
  // The turn ends: the next message is sent as a turn of its own, once.
  await far.push("/p/p1/api/chat/events", "caught-up", { running: false });
  // The desk sees the POST before the encrypted receipt has reached the phone.
  await far.until(() => far.asked.some((a) => a.path === "/p/p1/api/chat/send") && !state().open!.sending);
  expect(far.asked.filter((a) => a.path === "/p/p1/api/chat/send").map((a) => (a.body as { prompt: string }).prompt)).toEqual(["also lint"]);
  expect(state().open!.queued).toEqual([]);
});

test("a card appears when the computer says one is waiting, and each kind is answered its own way", async () => {
  const { world, far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path === "/p/p1/api/events"));
  const permission = { id: "c1", lane: "lane-1", tool: "Bash", command: "rm -rf build", input: {}, session_id: "s-1" };
  world.cards = [permission];
  await far.push("/p/p1/api/events", "pending", { lane: "lane-1" });
  await far.until(() => state().open?.cards.length === 1);
  await app.answer(state().open!.cards[0], "allow");
  expect(far.asked.findLast((a) => a.path === "/p/p1/api/approve/answer")!.body).toEqual({ id: "c1", decision: "allow", session: "s-1", rules: [], scope: "once", answer: "" });
  expect(state().open!.cards).toEqual([]);
  await app.answer({ ...permission, id: "c2" }, "deny");
  expect((far.asked.findLast((a) => a.path === "/p/p1/api/approve/answer")!.body as { decision: string }).decision).toBe("deny");
  await app.answer({ ...permission, id: "q1", tool: "AskUserQuestion" }, { answers: { "Which one?": "The first" } });
  expect(far.asked.findLast((a) => a.path === "/p/p1/api/approve/answer")!.body).toMatchObject({ id: "q1", decision: "deny", scope: "session", answer: "Which one?: The first" });
  await app.answer({ ...permission, id: "r1", provider: "agent-b" }, "accept");
  expect(far.asked.findLast((a) => a.path === "/p/p1/api/chat/control")!.body).toEqual({ lane: "lane-1", method: "answer", id: "r1", answer: { decision: "accept", content: null } });
  await app.answer({ ...permission, id: "r2", provider: "agent-b" }, { answers: { q: "a" } });
  expect((far.asked.findLast((a) => a.path === "/p/p1/api/chat/control")!.body as { answer: unknown }).answer).toEqual({ answers: { q: "a" } });
});

test("a lane in a project the computer did not list is not opened", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("../../api", "lane-1");
  expect(state().open).toBeUndefined();
});

test("an answer nobody was waiting for is said, not dropped in silence", async () => {
  const { world, far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  const card = { id: "gone", lane: "lane-1", tool: "Bash", command: "ls", input: {}, session_id: "s-1" };
  await app.answer(card, "allow");
  expect(state().open!.failed).toBeUndefined();
  (world as unknown as { late: boolean }).late = true;
  await app.answer(card, "allow");
  expect(state().open!.failed).toContain("already answered");
});

test("a failed read keeps the lanes that were known", async () => {
  const { world, far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects?.[0].lanes.length === 1);
  (world as unknown as { broken: boolean }).broken = true;
  await app.refresh();
  expect(state().projects![0].lanes).toHaveLength(1);
});

test("stop is asked of the lane's turn", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await app.stop();
  expect(far.asked.findLast((a) => a.method === "POST")!.path).toBe("/p/p1/api/chat/stop?lane=lane-1");
});

test("a lane a phone cannot open says which reason it is", () => {
  expect(closedBecause(LANE)).toBeUndefined();
  expect(closedBecause({ ...LANE, isolated: true })).toContain("Not started");
  expect(closedBecause({ ...LANE, isolated: true, wt: "feature" })).toBeUndefined();
  // A local terminal has its own grid even before a transcript exists.
  expect(closedBecause({ ...LANE, interface: "terminal", follows: true })).toBeUndefined();
  expect(closedBecause({ ...LANE, interface: "terminal", follows: false })).toBeUndefined();
  expect(closedBecause({ ...LANE, elsewhere: true, follows: true })).toBeUndefined();
  expect(closedBecause({ ...LANE, elsewhere: true })).toContain("Nothing to show yet");
});

const TERMINAL = { agent: "agent-c", interface: "terminal", wt: "fix", follows: true };

test("a terminal lane follows its transcript as a reader, from the start on every connect", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  const tails = () => far.asked.filter((a) => a.path.startsWith("/p/p1/api/session/tail"));
  await far.until(() => tails().length === 1);
  expect(tails()[0].path).toBe("/p/p1/api/session/tail?id=s-1&agent=agent-c&ops=1&from=0&reader=1&window=600000&wt=fix");
  expect(far.asked.some((a) => a.path.startsWith("/p/p1/api/chat/events"))).toBe(false);
  await far.push("/p/p1/api/session/tail", "turn", [{ turn: "u1", op: "open", prompt: "Fix the flaky test" }]);
  await far.push("/p/p1/api/session/tail", "caught-up", 120);
  await far.push("/p/p1/api/session/tail", "observation", { running: true });
  await far.until(() => state().open?.view.running);
  expect(state().open!.view.loaded).toBe(true);
  far.drop(1006);
  await far.until(() => tails().length === 2);
  expect(tails()[1].path).toContain("from=0");
  // The replay replaces what was drawn rather than adding to it.
  await far.push("/p/p1/api/session/tail", "turn", [{ turn: "u1", op: "open", prompt: "Fix the flaky test" }]);
  await far.until(() => state().open!.view.conv.turns.length === 1 && tails().length === 2);
  await far.push("/p/p1/api/session/tail", "ended", "gone");
  await far.until(() => !state().open!.view.running);
});

test("a terminal command stays visible through idle until its prompt arrives", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith("/p/p1/api/session/tail")));
  await far.push("/p/p1/api/session/tail", "turn", [{ turn: "u1", op: "open", prompt: "Fix the flaky test" }]);
  await far.push("/p/p1/api/session/tail", "caught-up", 120);
  await far.push("/p/p1/api/session/tail", "observation", { running: true });
  await far.until(() => state().open?.view.running);
  expect(await app.send("also lint")).toBe(true);
  await far.push("/p/p1/api/session/tail", "observation", { running: false });
  await far.until(() => !state().open?.view.running);
  expect(state().open!.previews).toEqual([expect.objectContaining({ text: "also lint", sending: false })]);
  expect(await app.send("also lint")).toBe(true);
  await far.push("/p/p1/api/session/tail", "turn", [{ turn: "u2", op: "open", prompt: "also lint" }]);
  await far.until(() => state().open!.previews?.length === 1);
  expect(state().open!.previews![0].id).toBe("submission-2");
  await far.push("/p/p1/api/session/tail", "turn", [{ turn: "u3", op: "open", prompt: "also lint" }]);
  await far.until(() => state().open!.previews?.length === 0);
  // Handed over once: the end of the turn sends nothing again.
  expect(far.asked.filter((a) => a.method === "POST")).toHaveLength(2);
});

test("a terminal lane is typed into on the computer's terminal, never sent a turn or stopped", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  expect(await app.send("also lint")).toBe(true);
  await app.stop();
  const posts = far.asked.filter((a) => a.method === "POST");
  expect(posts).toEqual([
    expect.objectContaining({ path: "/p/p1/api/term/send", body: { lane: "lane-1", text: "also lint", attachments: [] } }),
    // Stop is the key a person would press in that terminal.
    expect.objectContaining({ path: "/p/p1/api/term/send", body: { lane: "lane-1", key: "interrupt" } }),
  ]);
});

test("closing the terminal locks Chat, Stop and keys across Home until the restored watch paints", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  const screen = { state: vi.fn(), output: vi.fn(), size: vi.fn(), reset: vi.fn() };
  const watch = vi.fn<Controller["watch"]>(() => () => {});
  const tab = () => terminalStream({ store: app.store, term: app.term, watch }, "lane-1", screen);
  const first = tab();
  first.restart();
  watch.mock.calls[0][2]("closed", false, 409);
  await first.restore(async () => {
    expect(await app.send("before reply")).toBe(false);
    throw Error("no reply");
  });
  first.close();
  app.leave();
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  const next = tab();
  next.restart();
  const each = watch.mock.calls[1][1];
  each({ event: "size", data: '{"cols":40,"rows":24}' });
  each({ event: "out", data: "YQ==" });
  await app.stop();
  expect(await app.term({ key: "enter" })).toBe(false);
  expect(await app.send("too early")).toBe(false);
  expect(far.asked.some((a) => a.path.endsWith("/term/send"))).toBe(false);
  screen.output.mock.calls[0][1]();
  expect(await app.send("ready")).toBe(true);
  next.close();
});

test("a picture is kept on the computer in the lane's checkout, then sent with the message", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  const kept = await app.attach(new Uint8Array([1, 2, 3]), "photo.jpg");
  expect(kept).toEqual({ path: ".keel/attachments/1-photo.jpg", name: "photo.jpg", mime: "image/jpeg" });
  expect(far.asked.find((a) => a.path.startsWith("/p/p1/api/attach"))!.path).toBe("/p/p1/api/attach?name=photo.jpg&wt=fix");
  expect(await app.send("", [kept!])).toBe(true);
  expect(far.asked.at(-1)).toMatchObject({ path: "/p/p1/api/term/send", body: { lane: "lane-1", text: "", attachments: [kept] } });
});

test("a lane running outside the app is not typed into from the phone", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: { elsewhere: true, follows: true } });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => state().open);
  expect(await app.send("also lint")).toBe(false);
  expect(far.asked.some((a) => a.method === "POST")).toBe(false);
});

test("a terminal agent asking in its own terminal reads as needing the person, and only for its lane", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path === "/p/p1/api/events"));
  await far.push("/p/p1/api/events", "terminal.attention", { data: { lane: "lane-1", attention: { id: "a1", kind: "permission" }, revision: 1 } });
  await far.until(() => state().open?.asking);
  expect(laneState(undefined, undefined, state().open)).toBe("needs");
  await far.push("/p/p1/api/events", "terminal.attention", { data: { lane: "other", attention: null, revision: 2 } });
  expect(state().open?.asking).toBe(true);
  await far.push("/p/p1/api/events", "terminal.attention.snapshot", { data: { revision: 3, lanes: {} } });
  await far.until(() => state().open?.asking === false);
});

test("with no pairing the page says how to get one, and a broken link says so", () => {
  const seams = { dial: () => { throw new Error("dialled"); }, keep: () => undefined, deviceName: "Phone" };
  expect(start(undefined, seams).store.get().pair.kind).toBe("none");
  expect(start("bad", seams).store.get().pair.kind).toBe("bad");
});

const card = (id: string): Pending => ({ id, lane: "lane-1", tool: "Bash", command: "ls", input: null, session_id: "s-1" });
const opened = (change: Partial<Open> = {}, view: Partial<Open["view"]> = {}): Open => ({ project: "p1", lane: "lane-1", scope: "test", readState: "live", view: { ...EMPTY, ...view }, cards: [], sending: false, queued: [], ...change });
const PROJECT: Project = { id: "p1", name: "storefront", lanes: [LANE], needs: [] };

test("the first-message hint disappears as soon as a message or request is pending", () => {
  expect(emptyChat(opened())).toBe(true);
  expect(emptyChat(opened({ sending: true }))).toBe(false);
  expect(emptyChat(opened({ queued: [{ id: "q", text: "hello", attachments: [] }] }))).toBe(false);
  expect(emptyChat(opened({ previews: [{ id: "q", text: "hello", terminal: false, sending: false }] }))).toBe(false);
  expect(emptyChat(opened({}, { running: true }))).toBe(false);
  expect(emptyChat(opened({ cards: [card("first")] }))).toBe(false);
});

test("a card waiting beats a lane working, on every screen", () => {
  expect(laneState({ ...PROJECT, needs: ["lane-1"] }, { ...LANE, running: true })).toBe("needs");
  expect(laneState(PROJECT, { ...LANE, running: true })).toBe("working");
  expect(laneState(PROJECT, LANE)).toBe("idle");
  expect(laneState(PROJECT, LANE, opened({ cards: [card("c1")] }, { running: true }))).toBe("needs");
  expect(laneState(PROJECT, LANE, opened({}, { running: true }))).toBe("working");
});

test("the open lane reads its own cards, not the polled list", () => {
  // Answered on this phone a moment ago: the list still names the lane until the next poll.
  expect(laneState({ ...PROJECT, needs: ["lane-1"] }, LANE, opened())).toBe("idle");
});

test("a card asked both ways is waiting once", () => {
  expect(waiting(opened({ cards: [card("c1")] }, { asked: [card("c1"), card("c2")] })).map((c) => c.id)).toEqual(["c1", "c2"]);
});

test("a long lane is read from its end, and further back when asked", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: TERMINAL });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.includes("window=600000")));
  await far.push("/p/p1/api/session/tail", "truncated", { records: 0, bytes: 9 });
  await far.push("/p/p1/api/session/tail", "caught-up", 120);
  await far.until(() => state().open?.view.cut);
  app.earlier();
  // At once, with four times the window: not after the wait a dropped stream gets.
  await far.until(() => far.asked.some((a) => a.path.includes("window=2400000")));
});

test("the plan screen learns the account to buy for from the computer, and nothing when there is none", async () => {
  const account = { login: "mo", plan: "none", apple: false, apple_account: "11111111-1111-4111-8111-111111111111" };
  const signed = await begin({ token: "tok", confirmed: true }, { plan: account });
  await signed.far.until(() => signed.state().projects);
  expect(await signed.app.plan()).toEqual(account);
  signed.app.close();
  const nobody = await begin({ token: "tok", confirmed: true });
  await nobody.far.until(() => nobody.state().projects);
  expect(await nobody.app.plan()).toBeUndefined();
  nobody.app.close();
  const down = await begin({ token: "tok", confirmed: true }, { plan: new Error("down") });
  await down.far.until(() => down.state().projects);
  expect(await down.app.plan()).toBeUndefined();
});

test("a relay redemption that stalls on a live session can retry with its confirmation code", async () => {
  vi.useFakeTimers();
  try {
    const { world, app, state, far, kept } = await begin({ secret: SECRET }, { confirmed: false, redeem: { events: true } });
    await vi.waitFor(() => expect(far.asked).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state().pair.kind).toBe("unreachable");
    world.redeem = { json: { token: "second", device_id: "d" } };
    app.retry();
    await vi.waitFor(() => expect(state().pair.kind).toBe("waiting"));
    expect(far.asked.filter((a) => a.path === "/api/pair/complete")).toHaveLength(2);
    expect(far.dials).toBe(1);
    expect(kept()?.code).toMatch(/^\d{6}$/);
  } finally {
    vi.useRealTimers();
  }
});

test("early push registration waits for the paired relay handshake", async () => {
  const { app, far } = await begin({ confirmed: true, token: "tok" });
  const push = { platform: "ios", token: "fixture", sandbox: true };
  expect(await app.notifyAt(push)).toBe(true);
  expect(far.asked.filter((a) => a.path === "/api/push").map((a) => a.body)).toEqual([push]);
});

test("another pairing saved before handshake cannot be erased by a late redemption", async () => {
  const storage = new PhoneStorage();
  const far = await desk(() => ({ json: { token: "old", device_id: "old" } }));
  const next = { direct: true, name: "next", r: "", k: "", token: "next", confirmed: true };
  app = start({ r: far.rendezvous, k: far.pin, name: "first", secret: SECRET }, {
    storage, deviceName: "test", keep: (pair) => save(storage, pair),
    dial() {
      save(storage, next);
      storage.setItem("oya-factory.draft.next", "mine");
      return far.dial();
    },
  });
  await far.until(() => app!.store.get().pair.kind === "revoked");
  expect(far.asked).toEqual([]);
  expect(load(storage)).toEqual(next);
  expect(storage.getItem("oya-factory.draft.next")).toBe("mine");
});

test.each(["claude", "codex"])("%s keeps an acknowledged message visible until its own prompt appears", async (agent) => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: { ...TERMINAL, interface: "chat", follows: false, agent } });
  const journal = "/p/p1/api/chat/events";
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  await far.until(() => far.asked.some((a) => a.path.startsWith(journal)));
  const turn = [{ op: "open", turn: "old", prompt: "again" }];
  await far.push(journal, "record", record(1, "turn", turn));
  await far.push(journal, "caught-up", { running: false });
  await far.until(() => state().open?.view.loaded);
  expect(app.queue("again")).toBe(true);
  await far.until(() => state().open?.previews?.length === 1);
  await far.push(journal, "record", record(2, "accepted", { id: "submission-1" }));
  await far.until(() => state().open?.view.cursor === 2);
  expect(state().open!.previews?.map((r) => r.text)).toEqual(["again"]);
  await far.push(journal, "record", record(3, "turn", [{ ...turn[0], turn: "fresh" }]));
  await far.until(() => state().open!.previews?.length === 0);
  expect(state().open!.view.conv.turns.map((t) => t.prompt)).toEqual(["again", "again"]);
});

test("an external terminal accepts no messages, keys, or stop requests", async () => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: { ...TERMINAL, elsewhere: true } });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  expect(await app.send("no")).toBe(false);
  expect(await app.term({ raw: "no" })).toBe(false);
  await app.stop();
  expect(far.asked.filter((a) => a.method === "POST")).toEqual([]);
});

test("a fresh terminal accepts keys immediately and adds the transcript once assigned", async () => {
  const { far, state, app, world } = await begin({ token: "tok", confirmed: true }, { lane: { ...TERMINAL, agent: "codex", known: false, session: undefined, follows: false } });
  await far.until(() => state().projects);
  app.open("p1", "lane-1", true);
  expect(state().open?.readState).toBe("live");
  const seen: string[] = [];
  const watch = "/p/p1/api/term/watch";
  const stop = app.watch("/api/term/watch?lane=lane-1", (e) => seen.push(e.event), () => seen.push("closed"));
  await far.until(() => far.asked.some((a) => a.path.startsWith(watch)));
  await far.push(watch, "size", { cols: 40, rows: 20 });
  await far.push(watch, "out", "YmVmb3Jl");
  await far.until(() => seen.length === 2);
  expect(await app.term({ raw: "ok" })).toBe(true);
  expect(far.asked.some((a) => a.path.includes("/session/tail"))).toBe(false);
  Object.assign(world.lane!, { session: "assigned", known: true, follows: true });
  await app.refresh();
  await far.until(() => far.asked.some((a) => a.path.includes("/session/tail?id=assigned")));
  expect(state().open?.readState).not.toBe("unavailable");
  await far.push(watch, "out", "YWZ0ZXI=");
  await far.until(() => seen.length === 3);
  expect(seen).toEqual(["size", "out", "out"]);
  stop();
});

test.each(["claude", "codex"])("%s mid-turn queued commands retire one preview per new block", async (agent) => {
  const { far, state, app } = await begin({ token: "tok", confirmed: true }, { lane: { ...TERMINAL, agent } });
  await far.until(() => state().projects);
  app.open("p1", "lane-1");
  const tail = "/p/p1/api/session/tail";
  const echo = (step: string) => ({ op: "text", turn: "a", step, kind: "you", append: "ping" });
  await far.until(() => far.asked.some((a) => a.path.startsWith(tail)));
  await far.push(tail, "turn", [{ turn: "a", op: "open", prompt: "initial" }, echo("old")]);
  await far.push(tail, "caught-up", 120);
  await far.until(() => state().open?.view.loaded);
  await app.send("ping");
  await app.send("ping");
  await far.push(tail, "turn", [echo("new")]);
  await far.until(() => state().open!.previews?.length === 1);
  expect(state().open!.previews![0].id).toBe("submission-2");
  await far.push(tail, "turn", [echo("next")]);
  await far.until(() => state().open!.previews?.length === 0);
});
