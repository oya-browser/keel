// A computer that is not there: the app with sample projects and lanes, for someone who has
// not paired one yet. It answers the same routes a real computer does (`docs/mobile-api.md`),
// from this file, so every screen is the real screen and nothing leaves the phone. Sending a
// message gets a canned reply that says so; nothing here runs a command or keeps a word.
import type { Pairing } from "./link";

/** The address a demo pairing carries: no computer has it, and `begin` reads it to pick this. */
export const DEMO_ADDRESS = "demo";
/** The pairing the first screen's "See a demo" starts: already confirmed, with nothing to scan. */
export const DEMO: Pairing = { direct: true, address: DEMO_ADDRESS, r: "", k: "", name: "Demo computer", token: "demo", confirmed: true };

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const MS = 1000;
const KEEP_ALIVE_MS = 15 * MS;
/** How long the canned reply takes to arrive, so a sent message reads as a turn. */
const REPLY_MS = 900;
const now = () => Math.floor(Date.now() / MS);

const lane = (id: string, title: string, more: object = {}) => ({ id, title, agent: "demo", runs: "Demo agent", interface: "chat", session: `s-${id}`, known: true, isolated: false, elsewhere: false, running: false, ...more });

const PROJECTS = [
  { id: "shop", name: "shop" },
  { id: "docs", name: "docs-site" },
];
const LANES: Record<string, ReturnType<typeof lane>[]> = {
  shop: [lane("checkout", "Fix the checkout total", { at: now() - 2 * MINUTE }), lane("deps", "Update the dependencies"), lane("flaky", "Why is the cart test flaky?", { at: now() - 3 * HOUR })],
  docs: [lane("search", "Add search to the docs", { at: now() - 26 * HOUR })],
};

/** The card waiting in the `deps` lane until it is answered. */
let waiting: object[] = [{ id: "card-1", lane: "deps", tool: "Bash", command: "pnpm update --latest", input: { command: "pnpm update --latest" }, session_id: "s-deps" }];

type Op = Record<string, unknown>;
const said = (step: string, text: string): Op => ({ turn: null, op: "text", step, kind: "say", append: text });
const ran = (id: string, tool: string, subject: string, output: string, more: object = {}): Op[] => [
  { turn: null, op: "call", id, tool, subject, ...more },
  { turn: null, op: "result", id, state: "ok", output },
];
const turn = (prompt: string, steps: Op[]): Op[] => [{ turn: null, op: "open", prompt }, ...steps, { turn: null, op: "close", reason: "done" }];

const TURNS: Record<string, Op[]> = {
  checkout: turn("The checkout total is wrong when a discount code is applied. Find it and fix it.", [
    said("a1", "I'll look at how the total is calculated.\n\n"),
    ...ran("c1", "Read", "src/cart/total.ts", "export function total(items, discount) { … }"),
    ...ran("c2", "Bash", "pnpm test cart", " ✗ applies a discount before tax\n   expected 90.00, received 99.00"),
    said("a2", "The discount was applied **after** tax instead of before it. I changed the order and added a test:\n\n```ts\nconst discounted = subtotal - discount;\nreturn discounted + tax(discounted);\n```\n\n"),
    ...ran("c3", "Edit", "src/cart/total.ts", "", { writes: ["src/cart/total.ts"] }),
    ...ran("c4", "Bash", "pnpm test cart", " ✓ applies a discount before tax\n ✓ 14 passed"),
    said("a3", "All 14 cart tests pass now.\n\n- `src/cart/total.ts`: discount before tax\n- `src/cart/total.test.ts`: the case that was missing"),
  ]),
  deps: [{ turn: null, op: "open", prompt: "Update the dependencies and run the checks." }, said("d1", "I'll update everything to the latest versions, then run the checks.\n\n"), { turn: null, op: "call", id: "d2", tool: "Bash", subject: "pnpm update --latest" }],
  flaky: turn("Why is the cart test flaky?", [said("f1", "It depends on the clock: the test builds a cart that expires at midnight, so it fails when it runs within a minute of it. Freezing time in the test fixes it.")]),
  search: turn("Add search to the docs.", [said("s1", "Search is in: an index built at deploy time and a field in the header. It covers every page under `docs/`.")]),
};

/** What a lane's journal holds so far, and the open streams reading it. */
const journals = new Map<string, { records: { seq: number; event: string; data: unknown }[]; running: boolean; readers: Set<(text: string) => void> }>();
function journal(id: string) {
  let kept = journals.get(id);
  if (!kept) {
    const tools = { models: [{ value: "demo", displayName: "Demo model" }], commands: [{ name: "review" }, { name: "plan" }] };
    kept = { records: [{ seq: 1, event: "capabilities", data: tools }, { seq: 2, event: "turn", data: TURNS[id] ?? [] }], running: id === "deps", readers: new Set() };
    journals.set(id, kept);
  }
  return kept;
}
const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
function record(id: string, event: string, data: unknown) {
  const kept = journal(id);
  const entry = { seq: kept.records.length + 1, event, data };
  kept.records.push(entry);
  for (const reader of kept.readers) reader(frame("record", entry));
}

/** An event stream that stays open: `begin` writes what is known, and gets the way to write more. */
function stream(begin: (write: (text: string) => void) => () => void): Response {
  const encoder = new TextEncoder();
  let end = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(control) {
      const write = (text: string) => control.enqueue(encoder.encode(text));
      const stop = begin(write);
      const timer = setInterval(() => write(": ping\n\n"), KEEP_ALIVE_MS);
      end = () => { clearInterval(timer); stop(); };
    },
    cancel: () => end(),
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

const DIFF = {
  path: "src/cart/total.ts",
  hunks: [{ header: "@@ -4,5 +4,5 @@", lines: [
    { kind: "context", old: 4, new: 4, text: "export function total(items: Item[], discount = 0) {" },
    { kind: "context", old: 5, new: 5, text: "  const subtotal = sum(items);" },
    { kind: "del", old: 6, new: null, text: "  return subtotal + tax(subtotal) - discount;" },
    { kind: "add", old: null, new: 6, text: "  const discounted = subtotal - discount;" },
    { kind: "add", old: null, new: 7, text: "  return discounted + tax(discounted);" },
    { kind: "context", old: 7, new: 8, text: "}" },
  ] }],
};

/** A sent message: its own turn, and a reply that says what this is. */
function reply(id: string, prompt: string, submission: string) {
  const kept = journal(id);
  kept.running = true;
  record(id, "accepted", { id: submission });
  record(id, "turn", [{ turn: null, op: "open", prompt }]);
  setTimeout(() => {
    record(id, "turn", [said(`r${kept.records.length}`, "This is a demo, so nothing ran. Paired with your computer, this message would have gone to the agent in this lane, and you would watch it work here."), { turn: null, op: "close", reason: "done" }]);
    kept.running = false;
    record(id, "idle", null);
  }, REPLY_MS);
}

/** Answer one request the way a paired computer would. */
export const demoFetch: typeof fetch = async (input, init = {}) => {
  const url = new URL(String(input), "http://demo");
  const path = url.pathname.replace(/^\/p\/[^/]+/, "");
  const project = /^\/p\/([^/]+)/.exec(url.pathname)?.[1] ?? "";
  const id = url.searchParams.get("lane") ?? "";
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, string>) : init.body ? (JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) as Record<string, string>) : {};
  if (path === "/api/projects") return json(PROJECTS);
  // The plan screen's account: a sample one, so the screen can be seen without a computer.
  if (path === "/api/account/plan") return json({ login: "you", plan: "none", apple: false, apple_account: "00000000-0000-4000-8000-000000000000" });
  if (path === "/api/coding-agents") return json([{ id: "demo", name: "Demo agent", installed: true }]);
  if (path === "/api/sessions") return json((LANES[project] ?? []).map((l) => ({ id: l.session, title: l.title, provider: l.agent, live: false })));
  if (path === "/api/lanes/open") {
    const list = LANES[project] ?? [];
    const existing = list.find((l) => l.id === body.id || (l.agent === body.provider && l.session === body.session));
    if (existing) return json({ lane: existing.id });
    list.push(lane(body.id, "New chat", { agent: body.provider }));
    return json({ lane: body.id });
  }
  if (path === "/api/lanes") return json((LANES[project] ?? []).map((l) => ({ ...l, running: journal(l.id).running })));
  if (path === "/api/approve/open") return json(waiting.filter((card) => !id || (card as { lane: string }).lane === id));
  if (path === "/api/approve/answer") {
    waiting = [];
    record("deps", "turn", [{ turn: null, op: "result", id: "d2", state: body.decision === "deny" ? "failed" : "ok", output: body.decision === "deny" ? "Not run: you said no." : "Updated 6 packages." }, said("d3", body.decision === "deny" ? "I left the dependencies as they are." : "Six packages updated, and the checks pass."), { turn: null, op: "close", reason: "done" }]);
    journal("deps").running = false;
    record("deps", "idle", null);
    return json({ ok: true });
  }
  if (path === "/api/chat/events")
    return stream((write) => {
      const kept = journal(id);
      for (const entry of kept.records) write(frame("record", entry));
      write(frame("caught-up", { running: kept.running }));
      kept.readers.add(write);
      return () => kept.readers.delete(write);
    });
  if (path === "/api/events") return stream((write) => (write(frame("connected", {})), () => undefined));
  if (path === "/api/chat/send") return reply(body.lane, body.prompt, body.id), json({ id: body.id, accepted: true, running: true });
  if (path === "/api/tree") {
    const paths = project === "shop" ? ["src/cart/total.ts", "src/cart/total.test.ts"] : ["src/search.ts"];
    return json(paths.map((path) => ({ path, dir: false })));
  }
  if (path === "/api/git/status") return json({ is_repo: true, branch: "main", changes: project === "shop" ? [{ path: DIFF.path, status: "M", label: "modified" }] : [] });
  if (path === "/api/git/log") return json([{ sha: "4f2a9c1", subject: "Apply the discount before tax", when: now() - 2 * MINUTE }, { sha: "9be0d37", subject: "Add the cart page", when: now() - 26 * HOUR }]);
  if (path === "/api/git/diff") return json(DIFF);
  if (path === "/api/git/commit/diff") return json([DIFF]);
  // Stopping, attaching and everything a demo has no computer for: said, never silent.
  return new Response("This is a demo. Pair your computer to do that.", { status: 409 });
};
