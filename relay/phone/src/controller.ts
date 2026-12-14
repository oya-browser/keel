// What the page does: pair, stay connected, list projects and lanes, follow one lane, and send
// what the person types or answers. The screens draw the store and call these; nothing here
// touches the document, so all of it runs under test with a pretend computer.
import { api, Refused, type Api } from "./api";
import { Connection, type Begun, type Status, type Transport } from "./connection";
import { Direct } from "./direct";
import { EMPTY, fold, followed, type LaneView, type Pending } from "./fold";
import { type Pairing } from "./link";
import { Cut, type Socket } from "./session";
import { create, type Store } from "./store";
import { hush, speak, watcher } from "./speak";

/** How often an unconfirmed phone asks whether it has been confirmed. */
const CONFIRM_POLL_MS = 3000;
/** The computer drops a pairing nobody confirmed within this long. */
const CONFIRM_WITHIN_MS = 120_000;
/** How often the list of lanes is read while it is on screen. It also keeps the session in use. */
export const HOME_POLL_MS = 15_000;
/** The pause before a cut stream is opened again. */
const STREAM_RETRY_MS = 1000;
const NOT_FOUND = 404;
const CONFLICT = 409;
const UUID_BYTES = 16;
const HEX = 16;

export interface LaneInfo {
  id: string;
  title: string;
  agent: string;
  interface: string;
  session?: string;
  known: boolean;
  isolated: boolean;
  wt?: string;
  elsewhere: boolean;
  /** The window follows its transcript, so this phone can read it (`lane-publisher.ts`). */
  follows?: boolean;
  /** The lane's agent has a browser, so there may be a page to watch. */
  browser?: boolean;
  /** The mark of whatever drives the lane, as the computer draws it: a path and its box. */
  mark?: { box: string; d: string };
  /** What drives the lane, by the name the computer gives it. */
  runs?: string;
  /** When the lane's conversation was last written, in seconds since the epoch. */
  at?: number;
  model?: string;
  effort?: string;
  running: boolean;
}

export interface Project {
  id: string;
  name: string;
  lanes: LaneInfo[];
  /** Lanes with a card waiting. */
  needs: string[];
}

/** Where pairing stands. `code` is the six digits both screens show. */
export type Pair =
  | { kind: "none" }
  | { kind: "bad" }
  | { kind: "connecting" }
  | { kind: "waiting"; code: string }
  | { kind: "used"; code: string }
  /** A code typed or scanned on the computer's own network that the computer would not take. */
  | { kind: "expired" }
  | { kind: "timeout" }
  | { kind: "revoked" }
  | { kind: "paired" };

/** Whether `address` is on a tailnet: Tailscale's own range, 100.64.0.0/10. Traffic there is
 *  encrypted between the two devices; on an ordinary Wi-Fi address it is not. */
export function tailnet(address: string): boolean {
  const [first, second] = address.split(".").map(Number);
  return first === TAILNET_FIRST && second >= TAILNET_FROM && second <= TAILNET_TO;
}
const TAILNET_FIRST = 100;
const TAILNET_FROM = 64;
const TAILNET_TO = 127;

/** One frame: incoming events are drawn at most this often. */
const FRAME_MS = 16;

/** How much of a followed lane's end the phone asks for: the turns it draws, not the session. */
const RECENT_BYTES = 600_000;
/** Each "Show earlier" reads this many times further back, up to what the computer sends at all. */
const FURTHER = 4;
const MOST_BYTES = 8 * 1024 * 1024;

export interface Open {
  project: string;
  lane: string;
  view: LaneView;
  /** Cards asked through the approval hook, read from the computer. */
  cards: Pending[];
  sending: boolean;
  /** Why the last send, stop or answer did not go through. */
  failed?: string;
  /** The agent in a terminal lane asked something in its own terminal, which only the computer can answer. */
  asking?: boolean;
  /** Messages sent while a turn was running: each goes when the turn before it ends. */
  queued: Queued[];
}

/** The account a computer is signed in to, as the phone needs it to sell the 4G plan: `apple_account`
 *  is what an App Store purchase for it carries (`account/src/apple.ts`). */
export interface PlanInfo {
  login: string;
  plan: "4g" | "none";
  apple: boolean;
  apple_account: string;
}

/** A message waiting for the running turn to end. */
export interface Queued {
  id: string;
  text: string;
  attachments: Attached[];
  /** Already handed to a terminal's own program, which holds it until its turn ends: shown so
   *  the person sees it went, and neither sent again nor removable. */
  handed?: true;
}

export interface State {
  name: string;
  /** How this pairing reaches the computer: a Wi-Fi one works only on that network. */
  reach?: "wifi" | "tailscale" | "relay";
  pair: Pair;
  status: Status;
  projects?: Project[];
  open?: Open;
}

/** A lane whose agent runs in a terminal, in Oya Factory or outside it. The phone follows its
 *  transcript and answers its cards; typing goes to the terminal, so only the computer types. */
export function readOnly(lane: LaneInfo): boolean {
  return lane.interface === "terminal" || lane.elsewhere;
}

/** A lane whose agent runs in a Keel terminal: the phone types into that terminal, as the
 *  person would at the computer, rather than starting a turn of its own. */
export function typed(lane: LaneInfo): boolean {
  return lane.interface === "terminal";
}

/** Why a lane cannot be opened on a phone; nothing when it can. */
export function closedBecause(lane: LaneInfo): string | undefined {
  if (lane.isolated && !lane.wt) return "Not started yet · send its first message on the computer";
  if (readOnly(lane) && !lane.follows) return "Nothing to show yet · start it on the computer";
  return undefined;
}

/** The cards holding the open lane: the hook's and the agent's own questions, once each. */
export function waiting(open: Open): Pending[] {
  return [...open.cards, ...open.view.asked.filter((asked) => !open.cards.some((card) => card.id === asked.id))];
}

/** What a lane is doing, in the one word the home row, the header and the composer all use.
 *  The open lane reads its own cards, which clear the moment one is answered; the polled
 *  `needs` would say "Needs you" for up to a poll after that. */
/** Whether a `terminal.attention` event (one lane's) or its snapshot (every lane's) says this
 *  lane's agent is waiting on a prompt in its own terminal: one that never reaches the card queue. */
function asking(event: { event: string; data: string }, laneId: string): boolean | undefined {
  try {
    const d = JSON.parse(event.data)?.data;
    if (event.event === "terminal.attention") return d?.lane === laneId ? !!d.attention : undefined;
    return !!d?.lanes?.[laneId];
  } catch {
    return undefined;
  }
}

export function laneState(project: Project | undefined, lane: LaneInfo | undefined, open?: Open): "needs" | "working" | "idle" {
  if (open) return waiting(open).length || open.asking ? "needs" : open.view.running ? "working" : "idle";
  if (lane && project?.needs.includes(lane.id)) return "needs";
  return lane?.running ? "working" : "idle";
}

interface Seams {
  /** Open a socket to rendezvous `r` on the relay. */
  dial(r: string): Socket;
  /** `fetch` against the computer that served this page, for a pairing made on its own network. */
  ask?: typeof fetch;
  /** Keep the pairing, or forget it. */
  keep(pairing: Pairing | undefined): void;
  deviceName: string;
  /** A development build under test says its link is protected, so what needs one can be
   *  exercised in a simulator that has only plain Wi-Fi. Never set by a release build. */
  trusted?(): boolean;
  now?(): number;
  uuid?(): string;
  /** Wait this long; a test waits less. */
  pause?(ms: number): Promise<void>;
}

/** A file the computer is holding for a message, as `/api/attach` names it. */
export interface Attached {
  path: string;
  name: string;
  mime: string;
}

export interface Controller {
  store: Store<State>;
  retry(): void;
  /** Forget this computer: the stored pairing goes, and the connection with it. */
  forget(): void;
  /** Tell the computer where to notify this phone: the app's push token. */
  notifyAt(push: { platform: string; token: string; sandbox: boolean } | undefined): Promise<boolean>;
  /** The account the computer is signed in to and its plan, for buying the plan on this phone;
   *  nothing when it has none or cannot be asked. */
  plan(): Promise<PlanInfo | undefined>;
  refresh(): Promise<void>;
  open(project: string, lane: string): void;
  leave(): void;
  /** Send the words, with any pictures already uploaded through `attach`. */
  send(text: string, attachments?: Attached[]): Promise<boolean>;
  /** Keep a picture on the computer for the open lane's next message. Nothing when it fails, and `failed` says why. */
  attach(bytes: Uint8Array, name: string): Promise<Attached | undefined>;
  stop(): Promise<void>;
  /** Take a message back out of the queue before it is sent. */
  unqueue(id: string): void;
  /** Read further back in the open lane, when its start was left out. */
  earlier(): void;
  /** Read something of the open lane's project: `path` is the project's own API path. */
  read<T>(path: string): Promise<T>;
  /** Follow a stream of the open lane's project until the returned function is called. `ended`
   *  says the stream closed for good (the computer refused it, or it finished). */
  watch(path: string, each: (event: { event: string; data: string }) => void, ended: (why?: string) => void): () => void;
  /** Post to the open lane's project: `path` is the project's own API path. Throws with the
   *  computer's own sentence when it refuses. */
  act<T>(path: string, body: unknown): Promise<T>;
  /** Whether what this phone sends is protected on its way to the computer: through the sealed
   *  relay, or over a tailnet. On plain Wi-Fi it is not, and a password is not typed there. */
  protectedLink(): boolean;
  /** Act on the open lane's terminal: press a named `key`, type `raw` keystrokes as they are,
   *  or `resize` it to the phone's grid. */
  term(act: { key: string } | { raw: string } | { resize: { cols: number; rows: number } }): Promise<void>;
  answer(card: Pending, choice: unknown): Promise<void>;
  /** Stop every timer and stream: the page is going away (tests). */
  close(): void;
}

/** A random id. `crypto.randomUUID` exists only on a secure page, and a page served over the
 *  local network is not one; random bytes are there either way. */
function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(UUID_BYTES))].map((b) => b.toString(HEX).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const said = (why: unknown, otherwise: string) => (why instanceof Refused && why.message ? why.message : otherwise);

/** Start the page's logic for `pairing`; `undefined` and `"bad"` are the two ways to have none. */
export function start(pairing: Pairing | "bad" | undefined, seams: Seams): Controller {
  const now = seams.now ?? Date.now;
  const pause = seams.pause ?? sleep;
  const store = create<State>({ name: "", pair: { kind: "none" }, status: { kind: "stopped", why: "offline" } });
  if (!pairing || pairing === "bad") {
    store.set({ pair: { kind: pairing ? "bad" : "none" } });
    const nothing = async () => undefined;
    return { store, retry() {}, forget() {}, notifyAt: async () => false, plan: async () => undefined, refresh: nothing, open() {}, leave() {}, send: async () => false, attach: async () => undefined, stop: nothing, unqueue() {}, earlier() {}, read: async () => undefined as never, watch: () => () => undefined, act: async () => undefined as never, protectedLink: () => false, term: nothing, answer: nothing, close() {} };
  }
  let kept: Pairing = pairing;
  let over = false;
  /** Bumped whenever the open lane changes, so a stream for the last one stops folding. */
  let watching = 0;
  let stops: (() => void)[] = [];
  let confirming = false;
  const keep = (next: Pairing | undefined) => {
    if (next) kept = next;
    seams.keep(next);
  };
  const heard = { now, changed: (status: Status) => store.set({ status }), began: (session: Begun) => void began(session) };
  const connection: Transport = kept.direct
    ? new Direct({ ...heard, ask: seams.ask ?? ((input, init) => fetch(input, init)) })
    : new Connection({ ...heard, dial: () => seams.dial(kept.r), r: kept.r, k: kept.k });
  const calls: Api = api(connection, () => kept.token, revoked);
  const reach = !kept.direct ? "relay" : tailnet(kept.address ?? globalThis.location?.host ?? "") ? "tailscale" : "wifi";
  store.set({ name: kept.name, reach, status: connection.status, pair: kept.confirmed ? { kind: "paired" } : { kind: "connecting" } });

  function end(pair: Pair) {
    over = true;
    // Only a pairing that was kept is forgotten: a link that never redeemed kept nothing, and
    // must not cost the phone the pairing it already had.
    if (kept.token) keep(undefined);
    leave();
    connection.close();
    store.set({ pair, projects: undefined });
  }

  /** A token the computer will not take, after it once did: the phone was removed there. */
  function revoked() {
    if (kept.confirmed && !over) end({ kind: "revoked" });
  }

  async function began(session: Begun) {
    if (kept.confirmed) return void refresh();
    if (!kept.token) await redeem(session);
    if (kept.token && !confirming) void confirm();
  }

  async function redeem(session: Begun) {
    try {
      const made = await calls.post<{ token: string }>("/api/pair/complete", { code: kept.secret, device_name: seams.deviceName });
      // Kept before anything else: a reload must show this same code, not a new session's.
      keep({ ...kept, secret: undefined, token: made.token, code: session.confirm, since: now() });
    } catch (why) {
      // Shown even now: a link someone else redeemed first is told apart by this code.
      // Any refusal ends it: a cut connection is retried by the next session, a "no" is not.
      if (why instanceof Refused) end(kept.direct ? { kind: "expired" } : { kind: "used", code: session.confirm });
    }
  }

  async function confirm() {
    confirming = true;
    // On the computer's own network there is nothing to confirm: the first answer lets it in.
    if (!kept.direct) store.set({ pair: { kind: "waiting", code: kept.code ?? "" } });
    while (!over && !kept.confirmed) {
      if (now() - (kept.since ?? 0) > CONFIRM_WITHIN_MS) return end({ kind: "timeout" });
      try {
        await calls.get("/api/projects");
        keep({ ...kept, confirmed: true, code: undefined });
        store.set({ pair: { kind: "paired" } });
        void refresh();
      } catch {
        await pause(CONFIRM_POLL_MS);
      }
    }
    confirming = false;
  }

  /** One project's lanes and who needs the person. A read that failed keeps what was known:
   *  "no lanes" must mean the computer said so, never that a request was cut. */
  async function project(listed: { id: string; name: string }): Promise<Project> {
    const before = store.get().projects?.find((p) => p.id === listed.id);
    const [lanes, cards] = await Promise.all([
      calls.get<LaneInfo[]>(`/p/${listed.id}/api/lanes`).catch(() => undefined),
      calls.get<Pending[]>(`/p/${listed.id}/api/approve/open`).catch(() => undefined),
    ]);
    const needs = cards ? [...new Set(cards.map((card) => card.lane))] : (before?.needs ?? []);
    return { ...listed, lanes: lanes ?? before?.lanes ?? [], needs };
  }

  let refreshing: Promise<void> | undefined;
  /** Read the projects and lanes again. One at a time: two at once would spend the session's streams. */
  function refresh(): Promise<void> {
    refreshing ??= read().finally(() => (refreshing = undefined));
    return refreshing;
  }

  async function read() {
    if (over || !kept.confirmed) return;
    try {
      const listed = await calls.get<{ id: string; name: string }[]>("/api/projects");
      // One project after another, so a computer with many open stays under the stream limit.
      const projects: Project[] = [];
      for (const each of listed) projects.push(await project(each));
      if (!over) store.set({ projects });
    } catch {
      // The status line already says why; the list stays as it was.
    }
  }

  const lane = (patch: Partial<Open> | ((open: Open) => Partial<Open>)) =>
    store.set((state) => (state.open ? { open: { ...state.open, ...(typeof patch === "function" ? patch(state.open) : patch) } } : {}));
  /** Reads the open lane further back; set by the lane that is open. */
  let further: (() => void) | undefined;
  const info = () => {
    const open = store.get().open;
    return open && store.get().projects?.find((p) => p.id === open.project)?.lanes.find((l) => l.id === open.lane);
  };

  /** Keep `path` open for as long as lane `id` is on screen, resuming whenever it is cut. */
  async function follow(id: number, path: () => string, each: (event: { event: string; data: string }) => void, began?: (again: () => void) => void) {
    while (id === watching && !over) {
      const stream = calls.stream(path());
      stops.push(stream.stop);
      let asked = false;
      began?.(() => ((asked = true), stream.stop()));
      try {
        for await (const event of stream.events) if (id === watching) each(event);
      } catch (why) {
        // A lane this computer no longer has: nothing to follow.
        if (why instanceof Refused && why.status === NOT_FOUND) return;
      } finally {
        stops = stops.filter((stop) => stop !== stream.stop);
      }
      // Asked to read again (further back): at once, not after the wait a dropped stream gets.
      if (asked) continue;
      await pause(STREAM_RETRY_MS);
    }
  }

  async function cards(id: number, project: string, laneId: string) {
    const read = await calls.get<Pending[]>(`/p/${project}/api/approve/open?lane=${encodeURIComponent(laneId)}`).catch(() => undefined);
    if (read && id === watching) lane({ cards: read });
  }

  function open(project: string, laneId: string) {
    leave();
    // Only a project the computer listed: the id goes into a path, and the address bar is not
    // somewhere to take one from.
    const listed = store.get().projects;
    if (listed && !listed.some((p) => p.id === project)) return;
    const id = ++watching;
    store.set({ open: { project, lane: laneId, view: EMPTY, cards: [], sending: false, queued: waitingFor.get(laneId) ?? [] } });
    const journal = () => {
      const view = store.get().open?.view ?? EMPTY;
      const l = info();
      const query = new URLSearchParams({ lane: laneId, after: String(view.cursor) });
      if (l?.agent) query.set("provider", l.agent);
      if (l?.wt) query.set("wt", l.wt);
      const session = view.session ?? (l?.known ? l.session : undefined);
      if (session) query.set("session", session);
      return `/p/${project}/api/chat/events?${query}`;
    };
    // A terminal lane's turns are its transcript, read from the start on every connect (an offset
    // with a fresh decoder would split the turn in flight); the first turn of a stream replaces
    // what was drawn. `reader=1`: the window that has the lane runs its lifecycle, not this.
    let fresh = false;
    let bytes = RECENT_BYTES;
    let reading: (() => void) | undefined;
    further = () => {
      bytes = Math.min(bytes * FURTHER, MOST_BYTES);
      // Ending the stream is what starts the next read: `follow` opens it again at the new size.
      reading?.();
    };
    const tail = () => {
      fresh = true;
      const l = info();
      const query = new URLSearchParams({ id: l?.session ?? "", agent: l?.agent ?? "", ops: "1", from: "0", reader: "1", window: String(bytes) });
      if (l?.wt) query.set("wt", l.wt);
      return `/p/${project}/api/session/tail?${query}`;
    };
    // Events are folded as they arrive and drawn once a frame: a replay is hundreds of them in
    // one burst, and a screen redrawn for each is the lane opening slowly.
    let staged: LaneView | undefined;
    let due: ReturnType<typeof setTimeout> | undefined;
    // A queued message has been sent and its turn has not been seen to start yet: the next one
    // waits for that turn, not for the moment between the two.
    let sent = false;
    // Read-aloud: a turn watched open on this screen and ended done, read once (`speak.ts`). A
    // followed lane's reconnect replays its transcript from nothing, which would look like a turn
    // opening and finishing: the watcher stands down from the reset until the replay catches up.
    let finished: ReturnType<typeof watcher> | undefined = watcher();
    const draw = () => {
      due = undefined;
      const view = staged;
      staged = undefined;
      if (!view || id !== watching) return;
      lane({ view });
      const done = finished?.(view);
      if (done) speak(done);
      if (view.running) sent = false;
      // A terminal's program has taken what was handed to it once its turn is over.
      if (!view.running && view.loaded && store.get().open?.queued.some((q) => q.handed)) queue(laneId, (waiting) => waiting.filter((q) => !q.handed));
      const next = store.get().open?.queued.find((q) => !q.handed);
      // The turn ended (every way one can: done, stopped, failed): the next message goes.
      if (!next || view.running || !view.loaded || sent || store.get().open?.sending) return;
      sent = true;
      queue(laneId, (waiting) => waiting.filter((q) => q.id !== next.id));
      void send(next.text, next.attachments).then((went) => {
        if (went || id !== watching) return;
        // Not sent: back at the head of the queue, with why above the field.
        sent = false;
        queue(laneId, (waiting) => [next, ...waiting]);
      });
    };
    const stage = (change: (view: LaneView) => LaneView) => {
      staged = change(staged ?? store.get().open?.view ?? EMPTY);
      due ??= setTimeout(draw, FRAME_MS);
    };
    stops.push(() => clearTimeout(due));
    let begun = false;
    const tailed = (event: { event: string; data: string }) =>
      stage((view) => {
        // A new read says again whether its start was cut.
        const first = fresh && !begun;
        if (first) begun = true;
        const clean = fresh && event.event === "turn";
        if (clean) { fresh = begun = false; finished = undefined; }
        if (event.event === "caught-up") finished = watcher();
        const from = first ? { ...view, cut: false } : view;
        return followed(clean ? { ...from, conv: EMPTY.conv } : from, event);
      });
    void (store.get().projects ? Promise.resolve() : refresh()).then(() => {
      const l = info();
      if (l && readOnly(l)) void follow(id, tail, tailed, (again) => (reading = again));
      else void follow(id, journal, (event) => stage((view) => fold(view, event)));
      // The project's own events say when a card was asked, answered or withdrawn.
      void follow(id, () => `/p/${project}/api/events`, (event) => {
        if (event.event === "pending" || event.event === "connected") void cards(id, project, laneId);
        else if (event.event === "terminal.attention" || event.event === "terminal.attention.snapshot") {
          const now = asking(event, laneId);
          if (now !== undefined) lane({ asking: now });
        }
      });
    });
  }

  function leave() {
    hush();
    further = undefined;
    watching++;
    stops.splice(0).forEach((stop) => stop());
    store.set({ open: undefined });
  }

  async function attach(bytes: Uint8Array, name: string): Promise<Attached | undefined> {
    const open = store.get().open;
    const l = info();
    if (!open || !l) return undefined;
    const query = new URLSearchParams({ name });
    if (l.wt) query.set("wt", l.wt);
    try {
      const kept = await calls.upload<{ path: string }>(`/p/${open.project}/api/attach?${query}`, bytes);
      return { path: kept.path, name, mime: "image/jpeg" };
    } catch (why) {
      lane({ failed: `Picture not attached. ${said(why, "The connection dropped.")}` });
      return undefined;
    }
  }

  async function send(text: string, attachments: Attached[] = []): Promise<boolean> {
    const open = store.get().open;
    if (!open || (!text.trim() && !attachments.length) || open.sending) return false;
    // Whatever comes back belongs to the lane it was sent from, which may no longer be on screen.
    const from = watching;
    const here = (patch: Partial<Open>) => void (from === watching && lane(patch));
    const l = info();
    if (!l) {
      here({ failed: "Not sent. This lane isn’t open on the computer right now." });
      return false;
    }
    if (readOnly(l) && !typed(l)) return false;
    // A turn is running: the message waits its turn, as it does on the computer.
    if (!typed(l) && open.view.running) {
      queue(open.lane, (waiting) => [...waiting, { id: `q${++queuedSoFar}`, text, attachments }]);
      here({ failed: undefined });
      return true;
    }
    here({ sending: true, failed: undefined });
    const base = `/p/${open.project}/api/chat`;
    try {
      // A terminal's own program takes what is typed while it works, and queues it itself.
      if (typed(l)) {
        await calls.post(`/p/${open.project}/api/term/send`, { lane: open.lane, text, attachments });
        // The transcript shows it only when the program reads it, so until then it is listed here.
        if (open.view.running) queue(open.lane, (waiting) => [...waiting, { id: `q${++queuedSoFar}`, text, attachments, handed: true }]);
      }
      else {
        const session = open.view.session ?? (l.known ? l.session : undefined);
        const body = { id: (seams.uuid ?? uuid)(), lane: open.lane, prompt: text, attachments, mode: "acceptEdits", provider: l.agent, session, wt: l.wt, model: l.model, effort: l.effort, auto_commit: true };
        await sent(`${base}/send`, body);
      }
      here({ sending: false });
      return from === watching;
    } catch (why) {
      here({ sending: false, failed: `Not sent. ${said(why, "The connection dropped.")}` });
      return false;
    }
  }

  /** Each lane's queue, kept while the page lives so leaving a lane does not lose it. */
  const waitingFor = new Map<string, Queued[]>();
  /** Numbers the queue's entries: only this page ever names one. */
  let queuedSoFar = 0;
  function queue(laneId: string, change: (waiting: Queued[]) => Queued[]) {
    const now = change(waitingFor.get(laneId) ?? []);
    waitingFor.set(laneId, now);
    if (store.get().open?.lane === laneId) lane({ queued: now });
  }

  /** Post once, and once more with the same id if the connection was cut: the id makes it one turn. */
  async function sent(path: string, body: unknown) {
    try {
      return await calls.post(path, body);
    } catch (why) {
      if (!(why instanceof Cut)) throw why;
      return calls.post(path, body);
    }
  }

  async function stop() {
    const open = store.get().open;
    const l = info();
    if (!open || (l && readOnly(l) && !typed(l))) return;
    const stopped = l && typed(l)
      // A terminal's agent stops on the key a person would press there.
      ? calls.post(`/p/${open.project}/api/term/send`, { lane: open.lane, key: "interrupt" })
      : calls.post(`/p/${open.project}/api/chat/stop?lane=${encodeURIComponent(open.lane)}`);
    await stopped.catch((why) => lane({ failed: said(why, "Couldn’t reach the computer to stop it.") }));
  }

  /** The request that answers `card` with `choice`, as the window would make it. */
  function answering(open: Open, card: Pending, choice: unknown): [string, unknown] {
    const base = `/p/${open.project}/api`;
    const question = typeof choice === "object" && choice !== null && "answers" in choice;
    if (card.provider) {
      const body = question ? choice : { decision: choice, content: null };
      return [`${base}/chat/control`, { lane: open.lane, method: "answer", id: card.id, answer: body }];
    }
    // An answer in words of the phone's own choosing: where a lane browses, a plan's approval.
    if (typeof choice === "object" && choice !== null && "say" in choice) {
      const said = choice as { say: string; decision: "allow" | "deny" };
      return [`${base}/approve/answer`, { id: card.id, decision: said.decision, session: card.session_id, rules: [], scope: "once", answer: said.say }];
    }
    if (question) {
      const text = Object.entries((choice as { answers: Record<string, string> }).answers).map(([q, a]) => `${q}: ${a}`).join("\n");
      return [`${base}/approve/answer`, { id: card.id, decision: "deny", session: card.session_id, rules: [], scope: "session", answer: text }];
    }
    return [`${base}/approve/answer`, { id: card.id, decision: choice === "deny" ? "deny" : "allow", session: card.session_id, rules: [], scope: "once", answer: "" }];
  }

  async function answer(card: Pending, choice: unknown) {
    const open = store.get().open;
    if (!open) return;
    const from = watching;
    try {
      const receipt = await calls.post<{ ok?: boolean } | undefined>(...answering(open, card, choice));
      if (from !== watching) return;
      // Not waiting any more: answered on the computer, or the turn moved on without it.
      const late = receipt?.ok === false ? "That was already answered, or the turn moved on." : undefined;
      lane((o) => ({ failed: late, cards: o.cards.filter((c) => c.id !== card.id), view: { ...o.view, asked: o.view.asked.filter((c) => c.id !== card.id) } }));
    } catch (why) {
      if (from === watching) lane({ failed: said(why, "Couldn’t deliver your answer. Try again.") });
    }
  }

  connection.retry();
  return {
    store,
    retry: () => connection.retry(),
    forget: () => end({ kind: "none" }),
    async notifyAt(push) {
      if (!kept.confirmed) return false;
      try {
        if (!push) return false;
        await calls.post("/api/push", push);
        return true;
      } catch {
        return false;
      }
    },
    async plan() {
      if (!kept.confirmed) return undefined;
      return calls.get<PlanInfo | null>("/api/account/plan").then((info) => info ?? undefined, () => undefined);
    },
    refresh,
    open,
    leave,
    send,
    attach,
    stop,
    unqueue(id) {
      const open = store.get().open;
      if (open) queue(open.lane, (waiting) => waiting.filter((q) => q.id !== id));
    },
    earlier: () => further?.(),
    read<T>(path: string) {
      const open = store.get().open;
      return open ? calls.get<T>(`/p/${open.project}${path}`) : Promise.reject(new Error("No lane is open."));
    },
    watch(path, each, ended) {
      const open = store.get().open;
      if (!open) return () => undefined;
      const stream = calls.stream(`/p/${open.project}${path}`);
      let stopped = false;
      void (async () => {
        try {
          for await (const event of stream.events) if (!stopped) each(event);
          if (!stopped) ended();
        } catch (why) {
          if (!stopped) ended(said(why, "The connection dropped."));
        }
      })();
      return () => ((stopped = true), stream.stop());
    },
    async act<T>(path: string, body: unknown) {
      const open = store.get().open;
      if (!open) throw new Error("No lane is open.");
      try {
        return await calls.post<T>(`/p/${open.project}${path}`, body);
      } catch (why) {
        throw new Error(said(why, "The connection dropped."));
      }
    },
    protectedLink: () => !kept.direct || tailnet(kept.address ?? "") || !!seams.trusted?.(),
    async term(act) {
      const open = store.get().open;
      if (!open) return;
      await calls.post(`/p/${open.project}/api/term/send`, { lane: open.lane, ...act }).catch((why) => lane({ failed: said(why, "Couldn’t reach the computer.") }));
    },
    answer,
    close() {
      over = true;
      leave();
      connection.close();
    },
  };
}
