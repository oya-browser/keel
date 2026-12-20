// What the page does: pair, stay connected, list projects and lanes, follow one lane, and send
// what the person types or answers. The screens draw the store and call these; nothing here
// touches the document, so all of it runs under test with a pretend computer.
import { treeChanged, validOptions, type ChatOptions } from "./chat-options";
import { api, REQUEST_MS, Refused, TERMINAL_REFUSALS, type Api } from "./api";
import { Connection, type Begun, type Status, type Transport } from "./connection";
import { Direct } from "./direct";
import { EMPTY, type LaneView, type Pending } from "./fold";
import { load as stored, type Pairing } from "./link";
import { type Socket } from "./session";
import { create, type Store } from "./store";
import { hush } from "./speak";
import { follow, type Reader } from "./follow";
import { readLane, type ReadState } from "./lane-read";
import { deliveryLine, Outbox, type Draft } from "./outbox";
import { canSteer, type SteerResult } from "./steer";
import type { Preview } from "./previews";
import { sessionActions, type Sessions } from "./sessions";
import { Drafts, LaneStorage, type Attempt } from "./work";

/** How often an unconfirmed phone asks whether it has been confirmed. */
const CONFIRM_POLL_MS = 3000;
/** The computer drops a pairing nobody confirmed within this long. */
const CONFIRM_WITHIN_MS = 120_000;
/** How often the list of lanes is read while it is on screen. It also keeps the session in use. */
export const HOME_POLL_MS = 15_000;
const UUID_BYTES = 16;
const HEX = 16;
const PROJECT_BATCH = 2;

export interface LaneInfo {
  id: string;
  title: string;
  /** Unsent work on this phone, independent of the computer’s approval count. */
  delivery?: string;
  agent: string;
  interface: string;
  session?: string;
  known: boolean;
  isolated: boolean;
  wt?: string;
  elsewhere: boolean;
  /** The window follows its transcript, so this phone can read it (`lane-publisher.ts`). */
  follows?: boolean;
  /** Absent on desktops that only mirror a terminal already open on the computer. */
  can_open_terminal?: boolean;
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
  stale?: boolean;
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
  | { kind: "unreachable" }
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

/** The current lane and its read state. Stale history stays visible during recovery. */
export interface Open {
  project: string;
  lane: string;
  scope: string;
  terminal?: boolean;
  readState: ReadState;
  view: LaneView;
  treeRevision?: number;
  confirmed?: Draft;
  canQueue?: boolean;
  canRetry?: boolean;
  storageFailed?: boolean;
  /** Cards asked through the approval hook, read from the computer. */
  cards: Pending[];
  sending: boolean;
  /** Why the last send, stop or answer did not go through. */
  failed?: string;
  /** The agent in a terminal lane asked something in its own terminal, which only the computer can answer. */
  asking?: boolean;
  /** Messages sent while a turn was running: each goes when the turn before it ends. */
  queued: Queued[];
  previews?: Preview[];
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
  failed?: boolean;
  changed?: true;
  attempt?: Attempt;
  options?: ChatOptions;
  steerAfter?: number;
}

export interface State {
  name: string;
  /** How this pairing reaches the computer: a Wi-Fi one works only on that network. */
  reach?: "wifi" | "tailscale" | "relay";
  pair: Pair;
  status: Status;
  projects?: Project[];
  refreshFailed?: boolean;
  open?: Open;
  /** A closed terminal cannot accept any input until its replacement paints. A pending
   *  launch is also shared across tab changes and returning from Home. */
  recovering?: ReadonlyMap<string, true | Promise<void>>;
}

/** A lane whose agent runs in a terminal, in Oya Factory or outside it. The phone follows its
 *  transcript and answers its cards; typing goes to the terminal, so only the computer types. */
export function readOnly(lane: LaneInfo): boolean {
  return lane.interface === "terminal" || lane.elsewhere;
}

/** A lane whose agent runs in a Keel terminal: the phone types into that terminal, as the
 *  person would at the computer, rather than starting a turn of its own. */
export function typed(lane: LaneInfo): boolean {
  return lane.interface === "terminal" && !lane.elsewhere;
}

/** Why a lane cannot be opened on a phone; nothing when it can. */
export function closedBecause(lane: LaneInfo): string | undefined {
  if (lane.isolated && !lane.wt) return "Not started yet · send its first message on the computer";
  if (readOnly(lane) && !typed(lane) && !lane.follows) return "Nothing to show yet · start it on the computer";
  return undefined;
}

/** The cards holding the open lane: the hook's and the agent's own questions, once each. */
export function waiting(open: Open): Pending[] {
  return [...open.cards, ...open.view.asked.filter((asked) => !open.cards.some((card) => card.id === asked.id))];
}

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

/** The open lane reads its own cards. The polled list can lag a successful answer. */
export function laneState(project: Project | undefined, lane: LaneInfo | undefined, open?: Open): "needs" | "working" | "idle" {
  if (open) return waiting(open).length || open.asking ? "needs" : open.view.running ? "working" : "idle";
  if (lane && project?.needs.includes(lane.id)) return "needs";
  return lane?.running ? "working" : "idle";
}

/** The first message can be on its way well before the first turn reaches the screen. */
export function emptyChat(open: Open) {
  return !open.view.conv.turns.length && !open.sending && !open.queued.length &&
    !open.previews?.length && laneState(undefined, undefined, open) === "idle";
}

interface Seams {
  /** Undefined for a memory-only demo, null when the phone denies storage. */
  storage?: Storage | null;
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
  drafts: Drafts;
  /** A distinct action to save text offline. It cannot carry a terminal command or an approval. */
  queue(text: string, attachments?: Attached[], options?: ChatOptions): boolean;
  /** A distinct action for live plain text. Never route an uncertain steer through Chat send. */
  steer(text: string): Promise<SteerResult>;
  retry(): void;
  /** Retire this controller when another tab replaces its computer. */
  checkPairing(): boolean;
  /** Forget this computer: the stored pairing goes, and the connection with it. */
  forget(): void;
  /** Tell the computer where to notify this phone: the app's push token. */
  notifyAt(push: { platform: string; token: string; sandbox: boolean } | undefined): Promise<boolean>;
  /** The account the computer is signed in to and its plan, for buying the plan on this phone;
   *  nothing when it has none or cannot be asked. */
  plan(): Promise<PlanInfo | undefined>;
  refresh(): Promise<void>;
  /** Home can open a live terminal directly while notifications still open the card. */
  open(project: string, lane: string, terminal?: boolean): void;
  /** Use the same secure request IDs on HTTP and HTTPS origins. */
  requestId(): string;
  /** A project the computer listed, with its own recent sessions and agents. */
  sessions(project: string): Sessions;
  leave(): void;
  /** Send the words, with any pictures already uploaded through `attach`. */
  send(text: string, attachments?: Attached[]): Promise<boolean>;
  /** Keep a picture on the computer for the open lane's next message. Nothing when it fails, and `failed` says why. */
  attach(bytes: Uint8Array, name: string): Promise<Attached | undefined>;
  stop(): Promise<void>;
  /** Take a message back out of the queue before it is sent. */
  unqueue(id: string): void;
  /** Forget a terminal warning locally. Dismissing it never writes to the terminal. */
  dismissPreview(id: string): void;
  /** Confirm only this message, especially if a lane now uses a different agent or checkout. */
  retryQueued(id: string): void;
  /** Read further back in the open lane, when its start was left out. */
  earlier(): void;
  /** Release deferred transcript work after the live terminal is visible. */
  startHistory?(): void;
  /** Read something of the open lane's project: `path` is the project's own API path. */
  read<T>(path: string, signal?: AbortSignal): Promise<T>;
  /** Follow a stream of the open lane's project until the returned function is called. `ended`
   *  says the stream closed for good (the computer refused it, or it finished). */
  watch(path: string, each: (event: { event: string; data: string }) => void, ended: (why?: string, retryable?: boolean, status?: number) => void): () => void;
  /** Post to the open lane's project: `path` is the project's own API path. Throws with the
   *  computer's own sentence when it refuses. */
  act<T>(path: string, body: unknown): Promise<T>;
  /** Whether what this phone sends is protected on its way to the computer: through the sealed
   *  relay, or over a tailnet. On plain Wi-Fi it is not, and a password is not typed there. */
  protectedLink(): boolean;
  /** The previous writer may still be finishing a key after the terminal tab unmounted. */
  readonly pendingInput?: Promise<unknown>;
  /** Act on the open lane's terminal: press a named `key`, type `raw` keystrokes as they are,
   *  or `resize` it to the phone's grid. */
  term(act: { key: string } | { raw: string } | { resize: { cols: number; rows: number } }): Promise<boolean>;
  answer(card: Pending, choice: unknown): Promise<boolean>;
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
    return { store, requestId: uuid, sessions: () => { throw Error("Pair this phone first."); }, drafts: new Drafts(), checkPairing: () => false, queue: () => false, steer: async () => "blocked", retry() {}, forget() {}, notifyAt: async () => false, plan: async () => undefined, refresh: nothing, open() {}, leave() {}, send: async () => false, attach: async () => undefined, stop: nothing, unqueue() {}, dismissPreview() {}, retryQueued() {}, earlier() {}, read: async () => undefined as never, watch: () => () => undefined, act: async () => undefined as never, protectedLink: () => false, term: async () => false, answer: async () => false, close() {} };
  }
  let kept: Pairing = pairing;
  let over = false;
  // A second tab can replace this pairing or sign out while a POST is in flight.
  const owner = () => stored(seams.storage ?? null)?.token;
  const initialOwner = owner();
  const owns = () => !seams.storage || owner() === kept.token;
  const active = () => !over && !!kept.confirmed && owns();
  const drafts = new Drafts(seams.storage, active);
  const nextId = seams.uuid ?? uuid;
  /** Bumped whenever the open lane changes, so a stream for the last one stops folding. */
  let watching = 0;
  let journal: ReturnType<typeof readLane> | undefined;
  let reading: string | undefined;
  // Retain one verified view in memory. The pairing, lane, checkout and session must match.
  let recent: { scope: string; target: string; view: LaneView } | undefined;
  let events: Reader | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let cardRead = 0;
  let cardRequest: AbortController | undefined;
  let queueReady = true;
  let verification = 0;
  let verifiedListing: number | undefined;
  let publication = 0;
  const boxes = new Map<string, Outbox>();
  const writing = new Map<string, Promise<unknown>>();
  const computer = kept.direct ? kept.address ?? globalThis.location?.host : kept.r;
  const scope = (project: string, lane: string) => JSON.stringify([computer, kept.deviceId, project, lane]);
  let confirmation = "";
  function boxFor(key: string, recheck = false) {
    const cached = boxes.get(key);
    if (cached && (!recheck || !cached.stale)) return cached;
    const box = new Outbox(new LaneStorage(seams.storage, key, active));
    boxes.set(key, box);
    return box;
  }
  function summaries(projects: Project[], check = false) {
    return projects.map((project) => ({
      ...project,
      lanes: project.lanes.map((lane) => {
        const key = scope(project.id, lane.id);
        const box = boxFor(key, check && store.get().open?.scope !== key);
        return { ...lane, delivery: deliveryLine(box.queued) };
      }),
    }));
  }
  let confirming = false;
  const keep = (next: Pairing | undefined) => {
    if (next) kept = next;
    seams.keep(next);
  };
  if (seams.storage && kept.token && owns() && !kept.deviceId) keep({ ...kept, deviceId: uuid() });
  const heard = { now, changed: (status: Status) => {
    if (status.kind !== "online") holdQueue();
    store.set({ status });
  }, began: (session: Begun) => void began(session) };
  const connection: Transport = kept.direct
    ? new Direct({ ...heard, ask: seams.ask ?? ((input, init) => fetch(input, init)) })
    : new Connection({ ...heard, dial: () => { currentToken(); return seams.dial(kept.r); }, r: kept.r, k: kept.k });
  const calls: Api = api(connection, currentToken, revoked);
  const reach = !kept.direct ? "relay" : tailnet(kept.address ?? globalThis.location?.host ?? "") ? "tailscale" : "wifi";
  store.set({ name: kept.name, reach, status: connection.status, pair: kept.confirmed ? { kind: "paired" } : { kind: "connecting" } });

  // A sleeping tab can miss a storage event. Recheck at dispatch and before reconnecting.
  function checkPairing() {
    if (over) return false;
    if (kept.token ? owns() : owner() === initialOwner) return true;
    end({ kind: "revoked" });
    return false;
  }

  function currentToken() {
    if (!checkPairing()) throw new Error("This pairing has changed.");
    return kept.token;
  }

  function end(pair: Pair) {
    over = true;
    // Only a pairing that was kept is forgotten: a link that never redeemed kept nothing, and
    // must not cost the phone the pairing it already had.
    if (kept.token && owns()) keep(undefined);
    boxes.clear();
    leave();
    connection.close();
    store.set({ pair, projects: undefined });
  }

  /** A token the computer will not take, after it once did: the phone was removed there. */
  function revoked() {
    if (kept.confirmed && !over) end({ kind: "revoked" });
  }

  async function began(session: Begun) {
    if (!checkPairing()) return;
    confirmation = session.confirm;
    if (kept.confirmed) {
      // A previously stopped transport may have outlived the stream retry budget.
      const state = store.get().open?.readState;
      if (state === "reconnecting" || state === "failed") resume();
      void refresh();
      return;
    }
    if (!kept.token) await redeem(session);
    if (kept.token && !confirming) void confirm();
  }

  async function redeem(session: Begun) {
    if (owner() !== initialOwner) return end({ kind: "revoked" });
    store.set({ pair: { kind: "connecting" } });
    try {
      const made = await calls.post<{ token: string; device_id?: string }>("/api/pair/complete", { code: kept.secret, device_name: seams.deviceName });
      if (over) return;
      if (owner() !== initialOwner) return end({ kind: "revoked" });
      // Kept before anything else: a reload must show this same code, not a new session's.
      keep({ ...kept, secret: undefined, token: made.token, deviceId: made.device_id ?? uuid(), code: session.confirm, since: now() });
    } catch (why) {
      if (over) return;
      // Shown even now: a link someone else redeemed first is told apart by this code.
      // Any refusal ends it: a cut connection is retried by the next session, a "no" is not.
      if (why instanceof Refused) end(kept.direct ? { kind: "expired" } : { kind: "used", code: session.confirm });
      else store.set({ pair: { kind: "unreachable" } });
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
        if (over) return;
        if (!owns()) return end({ kind: "revoked" });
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
    const read = cardRead;
    const [lanes, cards] = await Promise.all([
      calls.get<LaneInfo[]>(`/p/${listed.id}/api/lanes`).catch(() => undefined),
      calls.get<Pending[]>(`/p/${listed.id}/api/approve/open`).catch(() => undefined),
    ]);
    // Polling is the recovery path when the separate pending event or its read was lost.
    const open = store.get().open;
    if (!over && cards && read === cardRead && open?.project === listed.id) {
      cancelCards();
      lane({ cards: cards.filter((card) => card.lane === open.lane) });
    }
    const needs = cards ? [...new Set(cards.map((card) => card.lane))] : (before?.needs ?? []);
    return { ...listed, lanes: lanes ?? before?.lanes ?? [], needs, stale: !lanes || !cards };
  }

  let refreshing: { result: Promise<void>; version: number } | undefined;
  // A refresh begun before the phone slept cannot validate a resumed queue.
  function holdQueue(opening = false) {
    const open = store.get().open;
    if (opening && !open?.queued.length) return;
    verification++;
    queueReady = false;
    lane({ canRetry: false });
  }

  /** Coalesce a wake, a manual retry and the next poll so they share the same refresh. */
  function refresh(): Promise<void> {
    if (refreshing && refreshing.version !== verification) return refreshing.result.then(refresh);
    refreshing ??= { version: verification, result: read(verification).finally(() => (refreshing = undefined)) };
    return refreshing.result;
  }

  async function read(version: number) {
    if (over || !kept.confirmed) return;
    const started = publication;
    try {
      const listed = await calls.get<{ id: string; name: string }[]>("/api/projects");
      // Two projects at once leave room for the lane, terminal and a foreground action.
      const projects: Project[] = [];
      for (let at = 0; !over && at < listed.length; at += PROJECT_BATCH) {
        projects.push(...await Promise.all(listed.slice(at, at + PROJECT_BATCH).map(project)));
      }
      // A Home poll can predate a newly adopted chat. It must not close that lane.
      if (!over && started === publication) {
        // Retain the generation with the cached listing. Reopening a lane during a wake
        // refresh may show old rows, but those rows cannot authorize an upload.
        verifiedListing = version;
        store.set({ projects: summaries(projects, true), refreshFailed: projects.some((p) => p.stale) });
        const current = info();
        if (journal?.waitingForTranscript && current?.follows && typed(current) && !closedBecause(current) &&
            reading === target({ ...current, known: false, session: undefined })) {
          // A terminal can receive keys before the agent creates a conversation.
          const open = store.get().open!;
          boxes.get(open.scope)!.bind(target(current), current, reading);
          reading = target(current);
          // Only the transcript reader changes. The live terminal still owns this watch.
          cancelReads();
          listen(watching);
        }
        if (journal && (!current || closedBecause(current) || !sameDestination(current))) return unavailable();
        const active = projects.find((p) => p.id === store.get().open?.project);
        if (version === verification && active) {
          queueReady = !!current && !active.stale;
          lane({ canRetry: queueReady });
          if (queueReady) drain();
        }
      }
    } catch {
      if (!over && started === publication) {
        queueReady = false;
        lane({ canRetry: false });
        store.set({ refreshFailed: true });
      }
    }
  }

  const lane = (patch: Partial<Open> | ((open: Open) => Partial<Open>)) =>
    store.set((state) => (state.open ? { open: { ...state.open, ...(typeof patch === "function" ? patch(state.open) : patch) } } : {}));
  const info = () => {
    const open = store.get().open;
    return open && store.get().projects?.find((p) => p.id === open.project)?.lanes.find((l) => l.id === open.lane);
  };

  function cancelCards() {
    cardRead++;
    cardRequest?.abort();
    cardRequest = undefined;
  }

  function cancelReads() {
    // A replacement session can retire the reader without navigating away.
    hush();
    clearTimeout(deadline);
    cancelCards();
    journal?.close();
    events?.close();
    journal = events = undefined;
  }

  function unavailable() {
    watching++;
    cancelReads();
    lane({ readState: "unavailable", canQueue: false, canRetry: false });
  }

  // A new provider or checkout must not inherit another stream's cursor or unsent work.
  function target(l: LaneInfo) {
    return JSON.stringify([l.agent, l.wt, l.interface, !!l.elsewhere, typed(l) && !l.follows ? undefined : readOnly(l) || l.known ? l.session : undefined]);
  }

  // A new conversation learns its session from its first turn. Only that promotion
  // may keep the live cursor. Replacing a known session still pauses delivery.
  function unassigned(l: LaneInfo) {
    if (typed(l) && l.follows && l.session) return target({ ...l, follows: false });
    return l.interface === "chat" && !readOnly(l) && l.known && l.session
      ? target({ ...l, known: false }) : undefined;
  }

  function sameDestination(l: LaneInfo) {
    if (reading === target(l)) return true;
    const open = store.get().open;
    if (!open || !reading || reading !== unassigned(l) || (open.view.session && open.view.session !== l.session)) return false;
    boxes.get(open.scope)!.bind(target(l), l, reading);
    reading = target(l);
    return true;
  }

  async function cards(id: number, base: string, laneId: string, dismissed?: string) {
    cancelCards();
    const request = cardRequest = new AbortController();
    const read = await calls.get<Pending[]>(`${base}/approve/open?lane=${encodeURIComponent(laneId)}`, request.signal).catch(() => undefined);
    if (request !== cardRequest || id !== watching) return;
    cardRequest = undefined;
    if (read) lane({ cards: read.filter((card) => card.lane === laneId && card.id !== dismissed) });
  }

  function listen(id: number) {
    const open = store.get().open;
    if (!open || over || watching !== id || journal) return;
    const initial = info();
    if (!initial || closedBecause(initial)) return unavailable();
    const base = `/p/${open.project}/api`;
    const box = boxes.get(open.scope)!;
    const destination = target(initial);
    if (reading && reading !== destination) lane({ view: EMPTY, cards: [], asking: undefined });
    reading = destination;
    box.bind(destination, initial, unassigned(initial));
    const reconcile = box.busy || box.sending || !!box.previews.rows.length ||
      box.queued.some((item) => item.attempt || item.steerAfter !== undefined);
    if (!reconcile && queueReady && initial.known && !readOnly(initial) && !open.view.loaded &&
        recent?.scope === open.scope && recent.target === destination) {
      lane({ view: recent.view, readState: "reconnecting" });
    }
    recent = undefined;
    lane({ queued: box.queued, previews: box.previews.rows, storageFailed: box.storageFailed });
    journal = readLane(calls, {
      project: open.project, info: () => info() ?? initial, initial: store.get().open!.view, transcript: readOnly(initial),
      reconcile, defer: open.terminal && typed(initial) && initial.follows && !open.view.loaded,
      shown: (id) => box.shown(id),
      steered: (seq, text) => box.steered(seq, text),
      accepted(receipt) {
        const accepted = box.accept(receipt);
        if (accepted) {
          lane({ failed: undefined, confirmed: accepted, queued: box.queued, previews: box.previews.rows, storageFailed: box.storageFailed });
          publish();
        }
      },
      draw(view, readState) {
        if (id !== watching) return;
        if (readState === "unavailable") hush();
        box.painted();
        const previous = store.get().open?.readState;
        if (previous === "live" && readState !== "live") holdQueue();
        if (readState !== "opening") clearTimeout(deadline);
        if (typed(initial) && readState === "live") box.previews.transcript(view);
        const canQueue = readState === "live" ? !readOnly(initial) && initial.interface === "chat" :
          readState !== "unavailable" && store.get().open?.canQueue;
        lane({ view, readState, queued: box.queued, previews: box.previews.rows, canQueue, canRetry: queueReady });
        if (readState !== "live") return;
        if (!queueReady && previous !== "live") void refresh();
        drain();
      },
    });
    events = follow(calls, {
      path: () => `${base}/events`,
      each(event) {
        if (!readOnly(initial) && treeChanged(event, initial.wt)) lane((o) => ({ treeRevision: (o.treeRevision ?? 0) + 1 }));
        if (["pending", "connected", "lagged"].includes(event.event)) void cards(id, base, open.lane);
        if (event.event.startsWith("terminal.attention")) {
          const asked = asking(event, open.lane);
          if (asked !== undefined) lane({ asking: asked });
        }
      },
    });
  }

  function load(id: number, refreshFirst: boolean) {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      if (id === watching && store.get().open?.readState === "opening") lane({ readState: "failed" });
    }, REQUEST_MS);
    if (refreshFirst) void refresh().then(() => listen(id));
    else listen(id);
  }

  function open(project: string, laneId: string, terminal = false) {
    leave();
    const { projects: listed, refreshFailed } = store.get();
    if (!/^[\w-]+$/.test(project)) return;
    const selected = listed?.find((p) => p.id === project);
    const known = selected?.lanes.some((l) => l.id === laneId);
    const key = scope(project, laneId);
    const box = boxFor(key, true);
    store.set({ open: { project, lane: laneId, terminal, scope: key, readState: "opening", view: EMPTY, cards: [], sending: box.sending, failed: box.failed, queued: box.queued, previews: box.previews.rows, storageFailed: box.storageFailed } });
    // A cached lane is useful for reading history after a failed poll. It cannot
    // authorize even the first new message until the checkout is current.
    queueReady = verifiedListing === verification && !!known && !refreshFailed && !selected?.stale;
    holdQueue(true);
    if (known && !queueReady) void refresh();
    load(++watching, !known);
  }

  function resume() {
    const open = store.get().open;
    // The old poll can outlive sleep even while the reader is still opening or reconnecting.
    // In those states restart does not transition away from live, so invalidate it here too.
    holdQueue();
    if (!open) return;
    if (!journal || open.readState === "unavailable") {
      cancelReads();
      lane({ readState: "opening" });
      load(watching, true);
    } else {
      journal.restart();
      events?.restart();
    }
  }

  function retry() {
    if (!checkPairing()) return;
    connection.retry();
    if (store.get().pair.kind === "unreachable") {
      if (connection.status.kind === "online") void began({ confirm: confirmation });
    } else if (kept.confirmed) {
      resume();
      void refresh();
    }
  }

  function leave() {
    const open = store.get().open;
    if (open?.readState === "live" && reading && open.view.cursor && !open.view.paging) {
      recent = { scope: open.scope, target: reading, view: open.view };
    }
    watching++;
    reading = undefined;
    cancelReads();
    store.set({ open: undefined });
  }

  // Unlike a draft, selecting a photo writes to a checkout immediately. A stale Home
  // listing cannot authorize that write or a later submission of the uploaded path.
  function verifiedPhotos() {
    if (queueReady) return true;
    lane({ failed: "Couldn’t verify this checkout. Reconnect and try again." });
    void refresh();
    return false;
  }

  async function attach(bytes: Uint8Array, name: string): Promise<Attached | undefined> {
    const open = store.get().open;
    const l = info();
    if (!open || !l || !writable(open, l) || !verifiedPhotos()) return undefined;
    const from = watching;
    const query = new URLSearchParams({ name });
    if (l.wt) query.set("wt", l.wt);
    try {
      const kept = await calls.upload<{ path: string }>(`/p/${open.project}/api/attach?${query}`, bytes);
      const current = info();
      if (from !== watching || !queueReady || !current || current.wt !== l.wt || current.agent !== l.agent ||
        current.interface !== l.interface || current.elsewhere || (l.known && current.session !== l.session)) return undefined;
      lane({ failed: boxes.get(open.scope)?.failed });
      return { path: kept.path, name, mime: "image/jpeg" };
    } catch (why) {
      if (from === watching) lane({ failed: `Picture not attached. ${said(why, "The connection dropped.")}` });
      return undefined;
    }
  }

  function writable(open: Open, l: LaneInfo) {
    if (typed(l) && store.get().recovering?.has(open.scope)) return false;
    return !over && reading === target(l) && store.get().status.kind === "online" && !closedBecause(l) &&
      (!readOnly(l) || typed(l)) && (open.readState === "live" || open.readState === "opening");
  }

  // Home also needs changes made by a POST that completes after leaving a lane.
  function publish() {
    if (over) return;
    const { projects, open } = store.get();
    if (projects) store.set({ projects: summaries(projects) });
    if (!open) return;
    const box = boxes.get(open.scope)!;
    lane({ sending: box.sending, queued: box.queued, previews: box.previews.rows, failed: box.failed, storageFailed: box.storageFailed });
  }

  function queue(text: string, attachments: Attached[] = [], options?: ChatOptions) {
    const open = store.get().open;
    const l = info();
    const online = store.get().status.kind === "online" && open?.readState === "live";
    if (!active() || !open?.canQueue || !l || readOnly(l) || open.sending ||
      (!text.trim() && !attachments.length) || (!online && attachments.length) ||
      reading !== target(l) || open.readState === "unavailable") return false;
    const box = boxes.get(open.scope)!;
    if (attachments.length && !verifiedPhotos()) return false;
    if (!online) holdQueue();
    if (options && !validOptions(options, l.agent, l.model)) return false;
    const saved = box.enqueue({ id: nextId(), text, attachments, options: options && { ...options } });
    publish();
    if (saved && !queueReady && store.get().status.kind === "online") void refresh();
    if (saved && online) drain();
    return saved;
  }

  function drain() {
    const open = store.get().open;
    if (!queueReady || !open || open.readState !== "live" || open.view.running || open.sending) return;
    const box = boxes.get(open.scope)!;
    const first = box.queued[0];
    const l = info();
    if (!first || first.failed || first.steerAfter !== undefined || box.busy || !l || readOnly(l) || reading !== target(l) || !active()) return;
    void send(first.text, first.attachments, first);
  }

  async function steer(text: string): Promise<SteerResult> {
    const open = store.get().open;
    const l = info();
    const view = journal?.current;
    if (!open || !view || !l || !active() || !queueReady || !writable(open, l) ||
      !canSteer({ ...open, view }, l, text, 0)) return "blocked";
    const box = boxes.get(open.scope)!;
    if (box.sending || box.busy || box.queued.length) return "blocked";
    box.sending = true;
    box.failed = undefined;
    let owned = false;
    const result = box.steer(calls, { ...open, view }, { id: nextId(), text, attachments: [] }, () => {
      // A restart after this point restores a pending send, never a second sendable draft.
      owned = drafts.read(open.scope) === text;
      if (owned && !drafts.write(open.scope, "")) box.storageFailed = true;
    });
    publish();
    try {
      const delivered = await result;
      // An explicit refusal returns the text to its original lane unless someone edited it.
      if (owned && delivered === "declined" && !drafts.read(open.scope)) {
        if (!drafts.write(open.scope, text)) box.storageFailed = true;
      }
      return delivered;
    } finally {
      box.sending = false;
      publish();
      drain();
    }
  }

  async function send(text: string, attachments: Attached[] = [], queued?: Queued): Promise<boolean> {
    const open = store.get().open;
    const l = info();
    if (!open || !l || !writable(open, l) || (!text.trim() && !attachments.length) || open.sending) return false;
    if (attachments.length && !verifiedPhotos()) return false;
    const box = boxes.get(open.scope)!;
    const item = queued ?? { id: nextId(), text, attachments };
    if (typed(l) && writing.has(open.scope)) {
      lane({ failed: "Finishing earlier input. Check the terminal before sending." });
      return false;
    }
    if (!typed(l) && !queued && (!queueReady || open.view.running || box.busy || box.queued.length)) {
      const saved = box.enqueue(item);
      publish();
      return saved;
    }
    box.sending = true;
    box.failed = undefined;
    const previews = box.previews;
    try {
      if (!typed(l)) {
        const sent = box.submit(calls, open, l, item);
        publish();
        return await sent;
      }
      if (!previews.typing(item, open.view)) return false;
      publish();
      const reply = await calls.post<{ ok: boolean }>(`/p/${open.project}/api/term/send`, { lane: open.lane, text, attachments });
      // A failed write may have already put the prompt in the terminal. Only a
      // pre-write HTTP refusal below is safe to treat as a rejected submission.
      if (reply?.ok !== true) throw new Error("Missing terminal acknowledgment");
      return previews.settle(item.id);
    } catch (why) {
      const refusal = why instanceof Refused ? said(why, "Message refused.") : undefined;
      if (typed(l)) {
        if (box.previews !== previews) return false;
        if (why instanceof Refused && TERMINAL_REFUSALS.has(why.status)) {
          if (!previews.shown(item.id)) return true;
          box.failed = refusal;
          return false;
        }
        return previews.settle(item.id, "Submission unconfirmed. Your message may still be in the terminal. Check the terminal before sending again.");
      }
      box.failed = refusal ?? "Delivery unconfirmed. Check the conversation before retrying.";
      return false;
    } finally {
      box.sending = false;
      publish();
      if (!box.storageFailed) drain();
    }
  }

  function unqueue(id: string) {
    const open = store.get().open;
    if (!open || open.sending) return;
    boxes.get(open.scope)!.remove(id);
    publish();
    drain();
  }

  function dismissPreview(id: string) {
    const open = store.get().open;
    const previews = open && boxes.get(open.scope)?.previews;
    if (!previews?.rows.some((row) => row.id === id && row.terminal && row.unconfirmed)) return;
    previews.shown(id);
    lane({ previews: previews.rows });
  }

  function retryQueued(id: string) {
    const open = store.get().open;
    const l = info();
    if (!open || !l || readOnly(l) || open.sending || !queueReady || open.readState !== "live" ||
      store.get().status.kind !== "online" || reading !== target(l)) return;
    const box = boxes.get(open.scope)!;
    const head = box.queued[0];
    const model = head?.attempt && !head.changed ? head.attempt.model : l.model;
    if (head?.options && !validOptions(head.options, l.agent, model)) {
      lane({ failed: "These options don’t match the current agent. Remove the message and choose new options." });
      return;
    }
    box.retry(id, nextId);
    publish();
    drain();
  }

  async function stop() {
    const open = store.get().open;
    const l = info();
    if (!open || !l || !writable(open, l)) return;
    const from = watching;
    const stopped = typed(l)
      // A terminal's agent stops on the key a person would press there.
      ? calls.post<{ ok: boolean }>(`/p/${open.project}/api/term/send`, { lane: open.lane, key: "interrupt" })
        .then((result) => { if (!result?.ok) throw new Error("terminal closed"); })
      : calls.post(`/p/${open.project}/api/chat/stop?lane=${encodeURIComponent(open.lane)}`);
    await stopped.catch((why) => from === watching && lane({ failed: said(why, "Couldn’t reach the computer to stop it.") }));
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
    const l = info();
    if (!open || !l || closedBecause(l) || card.lane !== open.lane || store.get().status.kind !== "online" || ["failed", "unavailable", "reconnecting"].includes(open.readState)) return false;
    const from = watching;
    try {
      const receipt = await calls.post<{ ok?: boolean } | undefined>(...answering(open, card, choice));
      if (from !== watching) return false;
      if (typeof receipt?.ok !== "boolean") throw new Error("No receipt");
      journal?.dismiss(card.id);
      // Not waiting any more: answered on the computer, or the turn moved on without it.
      const late = receipt?.ok === false ? "That was already answered, or the turn moved on." : undefined;
      lane((o) => ({ failed: late, cards: o.cards.filter((c) => c.id !== card.id), view: { ...o.view, asked: o.view.asked.filter((c) => c.id !== card.id) } }));
      // A new pending event can arrive while the previous card's POST is still in flight.
      void cards(from, `/p/${open.project}/api`, open.lane, card.id);
      return receipt.ok;
    } catch (why) {
      if (from === watching) lane({ failed: said(why, "Couldn’t deliver your answer. Try again.") });
      return false;
    }
  }

  connection.retry();
  return {
    store,
    drafts,
    requestId: nextId,
    sessions(project) {
      const available = () => active() && store.get().status.kind === "online" &&
        !!store.get().projects?.some((p) => p.id === project);
      return sessionActions(calls, project, available, (lanes) => {
        publication++;
        store.set(({ projects }) => ({
          projects: projects && summaries(projects.map((p) => p.id === project ? { ...p, lanes } : p)),
        }));
      });
    },
    queue,
    checkPairing,
    retry,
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
    steer,
    attach,
    stop,
    unqueue,
    dismissPreview,
    retryQueued,
    earlier: () => journal?.earlier(),
    startHistory: () => journal?.start(),
    read<T>(path: string, signal?: AbortSignal) {
      const open = store.get().open;
      return open && info() ? calls.get<T>(`/p/${open.project}${path}`, signal) : Promise.reject(new Error("No lane is open."));
    },
    watch(path, each, ended) {
      const open = store.get().open;
      if (!open || !info()) return () => undefined;
      const from = watching;
      const ready = path.startsWith("/api/term/watch") ? (e: { event: string }) => e.event === "size" : undefined;
      const stream = calls.stream(`/p/${open.project}${path}`, ready);
      let stopped = false;
      void (async () => {
        try {
          for await (const event of stream.events) if (!stopped && from === watching) each(event);
          if (!stopped && from === watching) ended(undefined, true);
        } catch (why) {
          if (!stopped && from === watching) ended(said(why, "The connection dropped."), !(why instanceof Refused), why instanceof Refused ? why.status : undefined);
        }
      })();
      return () => ((stopped = true), stream.stop());
    },
    async act<T>(path: string, body: unknown) {
      const open = store.get().open;
      if (!open || !info() || open.readState === "unavailable" || store.get().status.kind !== "online") throw new Error("No lane is open.");
      try {
        return await calls.post<T>(`/p/${open.project}${path}`, body);
      } catch (why) {
        if (why instanceof Refused) throw why;
        throw new Error("The connection dropped.");
      }
    },
    protectedLink: () => !kept.direct || tailnet(kept.address ?? "") || !!seams.trusted?.(),
    get pendingInput() {
      const open = store.get().open;
      return open && writing.get(open.scope);
    },
    async term(act) {
      const open = store.get().open;
      const l = info();
      if (!open || !l || !typed(l) || closedBecause(l) || open.readState === "unavailable" || store.get().status.kind !== "online") return false;
      const from = watching;
      // A replacement watch cannot slip a byte into the daemon's paste-to-Enter gap.
      const typing = !("resize" in act);
      if (typing && (store.get().recovering?.has(open.scope) || writing.has(open.scope) || boxes.get(open.scope)?.sending)) return false;
      const posted = calls.post<{ ok: boolean }>(`/p/${open.project}/api/term/send`, { lane: open.lane, ...act }).catch(() => undefined);
      if (typing) writing.set(open.scope, posted);
      const result = await posted;
      if (typing) writing.delete(open.scope);
      return from === watching && !!result?.ok;
    },
    answer,
    close() {
      over = true;
      leave();
      connection.close();
    },
  };
}
